import * as THREE from 'three';
import { AA_SAMPLES, RENDER_PASSES, finishRange, jitterOffset, materialColor, objectColor, passOf, shownRange, stepPass, type PassId, type PassRange } from './render-passes';
import { exportRender, type Capture } from './render-export';
import { ceramicKey } from './ceramic';
import { ceramicOf } from './ceramic-materials';
import { boxHoldsPage } from './box-presses';

// Render mode: the viewport as a render, as ZBrush's was. At rest, the pass
// shown (render-passes.ts) is drawn again and again, each time a fraction of
// a pixel aside (the camera's projection jittered), and the frames averaged:
// every edge antialiased, whatever drew it. The look passes are the
// display's own frame (its occlusion first refined to the end, then held);
// the data passes come from each pixel's surface (where its ray meets it,
// its normal, how thick the solid is there, whose it is), drawn into a
// geometry buffer and read into the pass. While the view moves, the display
// as ever. Decorations (the grid, handles, outlines, helpers) are left out.

type Camera = THREE.PerspectiveCamera | THREE.OrthographicCamera;
type Look = 'combined' | 'occlusion' | 'shadow' | 'plain';

export type RenderModeHost = {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  /** The surfaces drawn (the display's, as the occlusion's depth has them). */
  surfaces: readonly THREE.Mesh[];
  /** The models, in the scene's order (an object's colour in the Objects pass). */
  models: () => readonly THREE.Object3D[];
  /** The shapes the GPU draws: their boxes (scene children), their surface data, their look. */
  raymarch: {
    boxes: readonly THREE.Object3D[];
    shapes: readonly THREE.Mesh[][];
    drawData(renderer: THREE.WebGLRenderer, camera: THREE.Camera, pass: 1 | 3): void;
    withLook(matcap: THREE.Texture, color: THREE.Color, draw: () => void): void;
  };
  ambientOcclusion: {
    /** `sample` of `samples`: which of the render's samples a frame drawn into `target` is. */
    renderStill(camera: Camera, look: Look, worldSpace: boolean, target: THREE.WebGLRenderTarget | null, sample?: number, samples?: number): void;
    readonly refined: { frames: number; done: boolean };
    readonly settings: readonly [boolean, ...number[]];
  };
  /** The greyball's matcap and colour (the White material). */
  greyball: () => { matcap: THREE.Texture | null; color: THREE.Color };
  /** Asks for another frame (the render goes on refining). */
  refine: () => void;
  /** Everything a render's picture depends on besides the pass, for its key. */
  key: (out: number[]) => void;
  /** The render mode was switched on or off, or its pass changed. */
  onChange?: () => void;
};

// Pass codes as the shaders read them: colour as light (encoded for the
// display), a look's multiplier as it is, and the data passes.
const COLOUR = 0, MULTIPLIER = 11;
const RENDER_STORAGE = 'esper-render-v1';
/** A backdrop's colour as kept: six hexadecimal digits after a hash. */
const BACKDROP_COLOUR = /^#[0-9a-f]{6}$/i;
/** The backdrops offered (render bar): the view's own background, or a colour. */
export const BACKDROPS: readonly { label: string; color: string | null }[] = [
  { label: 'View', color: null }, { label: 'White', color: '#ffffff' }, { label: 'Paper', color: '#ece8e1' }, { label: 'Grey', color: '#7f7f7f' }, { label: 'Black', color: '#000000' },
];
/** The lines' detail (lineAt): outlines alone, sharp creases too, rounded ones, broad rounded ones. */
export const LINE_DETAILS = ['Outlines', 'Creases', 'Rounded', 'All'] as const;
const DATA_CODES: Partial<Record<PassId, number>> = { lines: 1, depth: 2, height: 3, position: 4, normals: 5, fresnel: 6, thickness: 7, objects: 8, materials: 9, alpha: 10 };
const LOOKS: Partial<Record<PassId, Look>> = { beauty: 'combined', greyball: 'plain', occlusion: 'occlusion', shadow: 'shadow' };
const quadVertex = /* glsl */`
in vec3 position;
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// One sample into the running average: the display's frame (mode 0), or a
// data pass read from the geometry buffer (its code), premultiplied by
// coverage (the background 0), the lines over every pixel.
const accumulateFragment = /* glsl */`
precision highp float;
precision highp int;
uniform sampler2D tPrevious;
uniform sampler2D tSample;
uniform sampler2D tPosition;
uniform sampler2D tNormal;
uniform sampler2D tIds;
uniform int idRows;
uniform float weight;
uniform int mode;
uniform mat4 view;
uniform vec3 eye;
uniform vec3 forward;
uniform float perspective;
uniform float pixelScale;
uniform int lineDetail;
out vec4 fragColor;
float groupOf(float code) { return floor((code - 1.0) / 32.0); }
float depthOf(vec3 p) { return -(view * vec4(p, 1.0)).z; }
vec3 idColor(float code, int row) {
  float group = groupOf(code), owner = code - 1.0 - 32.0 * group;
  return texelFetch(tIds, ivec2(int(owner + 0.5), int(group + 0.5) + row * idRows), 0).rgb;
}
// (lineDetail: 0, outlines alone; 1, sharp creases too; 2, rounded ones two
// pixels either side; 3, four.)
// A line where the surface breaks beside this pixel: a form against the
// background or another form (drawn on the nearer side), a step off this
// surface's plane (a form passing over itself), or a crease. A crease is
// sharp (the normals on either side of the pixel 50 degrees or more apart,
// across it, as a pixel on a sharp edge has a normal between its faces') or
// rounded, a few pixels wide, as a converted mesh's grid rounds its edges and
// valleys: where the normals two, or four, pixels either side bend 50
// degrees or more, and most there along the axis (thinned to one pixel, as
// an edge detector does). A rounded crease turns a little at every pixel;
// where one step turns sharply, the sharp test draws it (no line beside it).
const float CREASE = 0.357; // 1 - cos(50 degrees)
bool sameSurface(vec4 p, vec4 n, vec4 q, float footprint, float apart) {
  return q.w > 0.5 && abs(groupOf(p.w) - groupOf(q.w)) < 0.5 && abs(dot(q.xyz - p.xyz, n.xyz)) <= 2.5 * footprint * apart;
}
float lineAt(ivec2 at, vec4 p, vec4 n) {
  if (p.w < 0.5) return 0.0;
  ivec2 top = textureSize(tPosition, 0) - 1;
  float z = depthOf(p.xyz);
  float footprint = pixelScale * (perspective > 0.5 ? max(z, 1e-4) : 1.0);
  for (int axis = 0; axis < 2; axis++) {
    ivec2 along = axis == 0 ? ivec2(1, 0) : ivec2(0, 1);
    bool same = true;
    for (int k = 0; k < 2; k++) {
      ivec2 q = clamp(at + (k == 0 ? along : -along), ivec2(0), top);
      vec4 pq = texelFetch(tPosition, q, 0);
      if (pq.w < 0.5) return 1.0;
      float zq = depthOf(pq.xyz);
      if (abs(groupOf(p.w) - groupOf(pq.w)) > 0.5) { if (z <= zq) return 1.0; same = false; continue; }
      if (abs(dot(pq.xyz - p.xyz, n.xyz)) > 2.5 * footprint) { if (z <= zq) return 1.0; same = false; continue; }
    }
    if (!same || lineDetail < 1) continue;
    // The normals along the axis, five pixels either way, as far as they lie on this surface.
    vec3 m[11];
    int reach = 5;
    m[5] = n.xyz;
    for (int j = 1; j <= 5; j++) {
      ivec2 a = clamp(at + along * j, ivec2(0), top), b = clamp(at - along * j, ivec2(0), top);
      if (!sameSurface(p, n, texelFetch(tPosition, a, 0), footprint, float(j)) || !sameSurface(p, n, texelFetch(tPosition, b, 0), footprint, float(j))) { reach = j - 1; break; }
      m[5 + j] = texelFetch(tNormal, a, 0).xyz; m[5 - j] = texelFetch(tNormal, b, 0).xyz;
    }
    if (1.0 - dot(m[4], m[6]) > CREASE) return 1.0;
    for (int scale = 2; scale <= 4; scale += 2) {
      if (lineDetail < scale / 2 + 1 || reach < scale + 1) break;
      // A step that turns sharply nearby is the sharp test's.
      float steepest = 0.0;
      for (int j = 4 - scale; j < 6 + scale; j++) steepest = max(steepest, 1.0 - dot(m[j], m[j + 1]));
      if (steepest > 0.095) break; // (25 degrees)
      float before = 1.0 - dot(m[4 - scale], m[4 + scale]), here = 1.0 - dot(m[5 - scale], m[5 + scale]), after = 1.0 - dot(m[6 - scale], m[6 + scale]);
      if (here > CREASE && here > before && here >= after) return 1.0;
    }
  }
  return 0.0;
}
void main() {
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec4 previous = texelFetch(tPrevious, at, 0), value;
  if (mode == 0) value = texelFetch(tSample, at, 0);
  else {
    vec4 p = texelFetch(tPosition, at, 0), n = texelFetch(tNormal, at, 0);
    float covered = p.w > 0.5 ? 1.0 : 0.0;
    vec3 v = vec3(0.0);
    vec3 normal = normalize(n.xyz);
    vec3 toEye = perspective > 0.5 ? normalize(eye - p.xyz) : -forward;
    if (mode == 1) { float l = lineAt(at, p, n); value = vec4(l, l, l, 1.0); }
    else {
      if (mode == 2) v = vec3(depthOf(p.xyz));
      else if (mode == 3) v = vec3(p.y);
      else if (mode == 4) v = p.xyz;
      else if (mode == 5) v = normalize((view * vec4(normal, 0.0)).xyz);
      else if (mode == 6) v = vec3(1.0 - clamp(dot(normal, toEye), 0.0, 1.0));
      else if (mode == 7) v = vec3(max(n.w, 0.0));
      else if (mode == 8) v = idColor(p.w, 0);
      else if (mode == 9) v = idColor(p.w, 1);
      else v = vec3(1.0);
      value = covered > 0.5 ? vec4(v, 1.0) : vec4(0.0);
    }
  }
  fragColor = mix(previous, value, weight);
}`;

// The running average as the pass shows it: colour encoded for the display;
// a look's multiplier as it is; data over its range, premultiplied by
// coverage (edges fade to the black background); lines black on white.
const presentFragment = /* glsl */`
precision highp float;
precision highp int;
uniform sampler2D tAccum;
uniform int mode;
uniform float encode;
uniform vec3 rangeMin;
uniform vec3 rangeMax;
uniform vec2 offset;
out vec4 fragColor;
vec3 toDisplay(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, vec3(greaterThan(c, vec3(0.0031308))));
}
void main() {
  vec4 a = texelFetch(tAccum, ivec2(gl_FragCoord.xy - offset), 0);
  vec3 c;
  float cover = a.a, inverse = cover > 1e-6 ? 1.0 / cover : 0.0;
  vec3 span = max(rangeMax - rangeMin, vec3(1e-9));
  if (mode == 0) c = encode > 0.5 ? toDisplay(a.rgb) : a.rgb;
  else if (mode == 11) c = a.rgb;
  else if (mode == 1) c = vec3(1.0 - a.r);
  else if (mode == 2) c = vec3(clamp((rangeMax.x - a.r * inverse) / span.x, 0.0, 1.0) * cover);
  else if (mode == 3 || mode == 4 || mode == 7) c = clamp((a.rgb * inverse - rangeMin) / span, 0.0, 1.0) * cover;
  else if (mode == 5) c = (dot(a.rgb, a.rgb) > 0.0 ? normalize(a.rgb) * 0.5 + 0.5 : vec3(0.5)) * cover;
  else if (mode == 10) c = vec3(cover);
  else c = a.rgb;
  fragColor = vec4(c, 1.0);
}`;

// A level of the range's reduction: the lowest (or highest) covered value of
// each block of 8 x 8 texels below, unpremultiplied; alpha 1 where any is.
const reduceFragment = /* glsl */`
precision highp float;
precision highp int;
uniform sampler2D tSource;
uniform float wantMax;
out vec4 fragColor;
void main() {
  ivec2 size = textureSize(tSource, 0), base = ivec2(gl_FragCoord.xy) * 8;
  vec3 best = vec3(wantMax > 0.5 ? -1e30 : 1e30);
  float any = 0.0;
  for (int y = 0; y < 8; y++) for (int x = 0; x < 8; x++) {
    ivec2 at = base + ivec2(x, y);
    if (at.x >= size.x || at.y >= size.y) continue;
    vec4 v = texelFetch(tSource, at, 0);
    if (v.a <= 1e-4) continue;
    vec3 value = v.rgb / v.a;
    best = wantMax > 0.5 ? max(best, value) : min(best, value);
    any = 1.0;
  }
  fragColor = vec4(best, any);
}`;

// Meshes into the geometry buffer, as the GPU display's shapes write theirs
// (sdf-raymarch.ts drawData): 1, where in the world and whose; 3, the normal
// (thickness is the distance field's alone).
function meshDataMaterial() {
  return new THREE.ShaderMaterial({
    name: 'RenderMeshData',
    uniforms: { code: { value: 0 }, pass: { value: 1 }, cameraWorld: { value: new THREE.Matrix4() } },
    vertexShader: /* glsl */`
      #include <common>
      uniform mat4 cameraWorld;
      varying vec3 vWorld;
      varying vec3 vNormalWorld;
      void main() {
        #include <beginnormal_vertex>
        #include <defaultnormal_vertex>
        #include <begin_vertex>
        #include <project_vertex>
        vWorld = (cameraWorld * mvPosition).xyz;
        vNormalWorld = (cameraWorld * vec4(transformedNormal, 0.0)).xyz;
      }`,
    fragmentShader: /* glsl */`
      uniform float code;
      uniform float pass;
      varying vec3 vWorld;
      varying vec3 vNormalWorld;
      void main() {
        vec3 n = normalize(vNormalWorld);
        if (!gl_FrontFacing) n = -n;
        gl_FragColor = pass < 1.5 ? vec4(vWorld, code) : vec4(n, 0.0);
      }`,
    side: THREE.DoubleSide,
  });
}

function floatTarget(width: number, height: number, depth = false) {
  return new THREE.WebGLRenderTarget(width, height, {
    type: THREE.FloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter,
    depthBuffer: depth, stencilBuffer: false, generateMipmaps: false,
  });
}

export function createRenderMode(host: RenderModeHost) {
  const { renderer, scene } = host;
  let active = false, pass: PassId = 'beauty', aa = true, lineDetail = 2;
  // What the render's looks stand before: a colour of its own (the forms on
  // seamless paper, the floor's shadow falling on it), or the view's own
  // background (null).
  let backdrop: string | null = null;
  const backdropColor = new THREE.Color();
  // AA, the lines' detail and the backdrop are remembered on this computer.
  try {
    const kept = JSON.parse(localStorage.getItem(RENDER_STORAGE) ?? 'null') as { aa?: unknown; lineDetail?: unknown; backdrop?: unknown } | null;
    if (typeof kept?.aa === 'boolean') aa = kept.aa;
    if (typeof kept?.lineDetail === 'number' && kept.lineDetail >= 0 && kept.lineDetail <= 3) lineDetail = Math.round(kept.lineDetail);
    if (typeof kept?.backdrop === 'string' && BACKDROP_COLOUR.test(kept.backdrop)) backdrop = kept.backdrop.toLowerCase();
  } catch { /* Defaults. */ }
  const remember = () => { try { localStorage.setItem(RENDER_STORAGE, JSON.stringify({ aa, lineDetail, backdrop })); } catch { /* Not kept. */ } };
  // The looks drawn as the display's own frame in colour (the beauty and the
  // grey ball) stand before the backdrop; the occlusion and the shadows are
  // what they take away (white where nothing), and the data passes their own.
  const backed = () => backdrop !== null && (LOOKS[pass] === 'combined' || LOOKS[pass] === 'plain');
  function withBackdrop<T>(drawFrame: () => T): T {
    if (!backed()) return drawFrame();
    const background = scene.background;
    scene.background = backdropColor.set(backdrop!);
    try { return drawFrame(); } finally { scene.background = background; }
  }
  let samples = 0, occlusionReady = false, phase: 'off' | 'moving' | 'occlusion' | 'sampling' | 'done' = 'off';
  let range: PassRange | null = null;
  const key: number[] = [], lastKey: number[] = [];
  let keyed = false, lastDetail = -1;
  const size = new THREE.Vector2();
  // GPU resources, made when first needed and freed when the mode ends.
  let accum: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null = null, latest = 0;
  let sampleTarget: THREE.WebGLRenderTarget | null = null;
  let gPosition: THREE.WebGLRenderTarget | null = null, gNormal: THREE.WebGLRenderTarget | null = null;
  let ids: THREE.DataTexture | null = null, idRows = 1;
  const reductions: { min: THREE.WebGLRenderTarget[]; max: THREE.WebGLRenderTarget[] } = { min: [], max: [] };
  // A pass asked for (capture), handed over once rendered to the end.
  let waiting: { pass: PassId; resolve: (result: { capture: Capture; range: PassRange | null; epoch: number }) => void; reject: (error: Error) => void } | null = null;
  // Counts up whenever the picture starts over for anything but another pass
  // (the view, the scene, the light, a setting): passes captured under one
  // count are of one picture (an export checks that they are).
  let epoch = 0;
  let captureTarget: THREE.WebGLRenderTarget | null = null;
  // (The graphics card's context lost or restored: every buffer is empty, so the picture starts over; a pass
  // waiting to be handed over would be read back from nothing, so it is refused.)
  const emptied = () => {
    keyed = false; epoch++;
    if (waiting) { const asked = waiting; waiting = null; asked.reject(new Error('The graphics card was reset')); }
  };
  renderer.domElement?.addEventListener?.('webglcontextlost', emptied);
  renderer.domElement?.addEventListener?.('webglcontextrestored', emptied);
  const quad = new THREE.Mesh(new THREE.BufferGeometry(), undefined);
  quad.geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3));
  quad.frustumCulled = false;
  const quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const raw = (name: string, fragmentShader: string, uniforms: Record<string, THREE.IUniform>) => new THREE.RawShaderMaterial({
    name, glslVersion: THREE.GLSL3, vertexShader: quadVertex, fragmentShader, uniforms, depthTest: false, depthWrite: false,
  });
  const accumulate = raw('RenderAccumulate', accumulateFragment, {
    tPrevious: { value: null }, tSample: { value: null }, tPosition: { value: null }, tNormal: { value: null }, tIds: { value: null },
    idRows: { value: 1 }, weight: { value: 1 }, mode: { value: 0 }, view: { value: new THREE.Matrix4() }, eye: { value: new THREE.Vector3() },
    forward: { value: new THREE.Vector3() }, perspective: { value: 1 }, pixelScale: { value: 1 }, lineDetail: { value: 2 },
  });
  const present = raw('RenderPresent', presentFragment, {
    tAccum: { value: null }, mode: { value: 0 }, encode: { value: 1 }, rangeMin: { value: new THREE.Vector3() }, rangeMax: { value: new THREE.Vector3(1, 1, 1) },
    offset: { value: new THREE.Vector2() },
  });
  const reduce = raw('RenderReduce', reduceFragment, { tSource: { value: null }, wantMax: { value: 0 } });
  const meshData = meshDataMaterial();
  const greyMaterial = new THREE.MeshMatcapMaterial();

  const draw = (material: THREE.Material, target: THREE.WebGLRenderTarget | null) => {
    renderer.setRenderTarget(target); quad.material = material; renderer.render(quad, quadCamera);
  };
  function release() {
    accum?.forEach(target => target.dispose()); accum = null;
    sampleTarget?.dispose(); sampleTarget = null; gPosition?.dispose(); gPosition = null; gNormal?.dispose(); gNormal = null;
    ids?.dispose(); ids = null; captureTarget?.dispose(); captureTarget = null;
    for (const chain of [reductions.min, reductions.max]) { chain.forEach(target => target.dispose()); chain.length = 0; }
  }
  function sized<T extends THREE.WebGLRenderTarget>(target: T | null, make: () => T): T {
    const t = target ?? make();
    if (t.width !== size.x || t.height !== size.y) t.setSize(size.x, size.y);
    return t;
  }

  // Everything but the drawn surfaces and the GPU display's boxes is hidden
  // while a render draws, and the surfaces' own decorations (outlines).
  function clean<T>(drawFrame: () => T): T {
    const hidden: THREE.Object3D[] = [];
    const hide = (object: THREE.Object3D) => { if (object.visible) { hidden.push(object); object.visible = false; } };
    const kept = new Set<THREE.Object3D>([...host.surfaces, ...host.raymarch.boxes]);
    for (const child of scene.children) if (!kept.has(child) || child.userData.kind === 'null') hide(child);
    for (const surface of host.surfaces) for (const child of surface.children) hide(child);
    try { return drawFrame(); } finally { for (const object of hidden) object.visible = true; }
  }
  // The meshes drawn as surfaces this frame (the GPU's shapes are its own).
  function drawnMeshes(camera: THREE.Camera) {
    return host.surfaces.filter(mesh => {
      if (!mesh.isMesh || !mesh.visible || !mesh.layers.test(camera.layers) || mesh.userData.kind === 'null') return false;
      const geometry = mesh.geometry, count = geometry.index ? geometry.index.count : geometry.attributes.position?.count ?? 0;
      const material = mesh.material as THREE.Material | THREE.Material[];
      return count > 0 && (Array.isArray(material) ? material.some(entry => entry.visible) : material.visible !== false);
    });
  }

  // Each surface code's colours (objects, then materials), as the Objects
  // and Materials passes show them: GPU shapes by group and shape, meshes
  // after them, one group each.
  function idTexture(meshes: readonly THREE.Mesh[]) {
    const groups = host.raymarch.shapes, rows = Math.max(1, groups.length + meshes.length);
    const order = new Map<THREE.Object3D, number>();
    host.models().forEach((model, index) => order.set(model, index));
    const data = new Float32Array(32 * rows * 2 * 4);
    const put = (row: number, column: number, model: THREE.Object3D | undefined) => {
      if (!model) return;
      const ceramic = model instanceof THREE.Mesh && model.userData.shading === 'ceramic' ? ceramicOf(model.material) : null;
      const object = objectColor(order.get(model) ?? row * 32 + column), material = materialColor(model.userData.shading as string | undefined, ceramic ? ceramicKey(ceramic) : undefined);
      data.set([...object, 1], (row * 32 + column) * 4);
      data.set([...material, 1], ((rows + row) * 32 + column) * 4);
    };
    groups.forEach((shapes, row) => shapes.forEach((shape, column) => { if (column < 32) put(row, column, shape); }));
    meshes.forEach((mesh, k) => put(groups.length + k, 0, modelOf(mesh)));
    if (!ids || ids.image.height !== rows * 2) { ids?.dispose(); ids = new THREE.DataTexture(data, 32, rows * 2, THREE.RGBAFormat, THREE.FloatType); }
    else (ids.image.data as Float32Array).set(data);
    ids.needsUpdate = true; idRows = rows;
    return ids;
  }
  // A display proxy's model (it shares the model's userData).
  const modelOf = (surface: THREE.Mesh) => host.models().find(model => model.userData === surface.userData) ?? surface;

  // The geometry buffer for this (jittered) view: where each pixel's ray
  // meets a surface and whose it is, then its normal and thickness.
  function drawGeometry(camera: Camera) {
    gPosition = sized(gPosition, () => floatTarget(size.x, size.y, true));
    gNormal = sized(gNormal, () => floatTarget(size.x, size.y, true));
    const meshes = drawnMeshes(camera);
    const clear = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha(), autoClear = renderer.autoClear;
    (meshData.uniforms.cameraWorld.value as THREE.Matrix4).copy(camera.matrixWorld);
    try {
      renderer.autoClear = false; renderer.setClearColor(0x000000, 0);
      for (const [target, data] of [[gPosition, 1], [gNormal, 3]] as const) {
        renderer.setRenderTarget(target); renderer.clear(true, true, false);
        meshData.uniforms.pass.value = data;
        meshes.forEach((mesh, k) => {
          const material = mesh.material;
          meshData.uniforms.code.value = 1 + 32 * (host.raymarch.shapes.length + k); meshData.uniformsNeedUpdate = true;
          mesh.material = meshData;
          try { renderer.render(mesh, camera); } finally { mesh.material = material; }
        });
        host.raymarch.drawData(renderer, camera, data);
      }
    } finally { renderer.setClearColor(clear, alpha); renderer.autoClear = autoClear; }
    return idTexture(meshes);
  }

  // The range a data pass's picture holds (its covered pixels), reduced on
  // the GPU to a few texels and read back.
  function measureRange(source: THREE.WebGLRenderTarget): PassRange | null {
    const read = (wantMax: boolean) => {
      const chain = wantMax ? reductions.max : reductions.min;
      let input: THREE.WebGLRenderTarget = source, level = 0;
      reduce.uniforms.wantMax.value = wantMax ? 1 : 0;
      do {
        const width = Math.ceil(input.width / 8), height = Math.ceil(input.height / 8);
        const target = chain[level] ??= floatTarget(width, height);
        if (target.width !== width || target.height !== height) target.setSize(width, height);
        reduce.uniforms.tSource.value = input.texture;
        draw(reduce, target);
        input = target; level++;
      } while (input.width > 8 || input.height > 8);
      const out = new Float32Array(input.width * input.height * 4);
      renderer.readRenderTargetPixels(input, 0, 0, input.width, input.height, out);
      return out;
    };
    return finishRange(read(false), read(true));
  }

  function accumulateInto(mode: number, camera: Camera, idsTexture: THREE.Texture | null) {
    accum ??= [floatTarget(size.x, size.y), floatTarget(size.x, size.y)];
    for (const target of accum) if (target.width !== size.x || target.height !== size.y) target.setSize(size.x, size.y);
    const u = accumulate.uniforms, from = accum[latest], to = accum[1 - latest];
    u.tPrevious.value = from.texture; u.weight.value = 1 / (samples + 1); u.mode.value = mode;
    u.tSample.value = sampleTarget?.texture ?? null;
    u.tPosition.value = gPosition?.texture ?? null; u.tNormal.value = gNormal?.texture ?? null;
    u.tIds.value = idsTexture; u.idRows.value = idRows; u.lineDetail.value = lineDetail;
    (u.view.value as THREE.Matrix4).copy(camera.matrixWorldInverse);
    camera.getWorldPosition(u.eye.value as THREE.Vector3);
    camera.getWorldDirection(u.forward.value as THREE.Vector3);
    const perspective = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    u.perspective.value = perspective ? 1 : 0;
    u.pixelScale.value = perspective ? 2 * Math.tan(THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov) / 2) / camera.zoom / size.y
      : ((camera as THREE.OrthographicCamera).top - (camera as THREE.OrthographicCamera).bottom) / camera.zoom / size.y;
    draw(accumulate, to);
    latest = 1 - latest;
  }

  // One sample of the pass, a fraction of a pixel aside.
  function sample(camera: Camera, worldSpace: boolean, index: number) {
    const [jx, jy] = aa ? jitterOffset(index) : [0, 0];
    const projection = camera.projectionMatrix.clone(), inverse = camera.projectionMatrixInverse.clone();
    const p = camera.projectionMatrix.elements;
    if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera) { p[8] += 2 * jx / size.x; p[9] += 2 * jy / size.y; }
    else { p[12] += 2 * jx / size.x; p[13] += 2 * jy / size.y; }
    camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    try {
      const look = LOOKS[pass];
      if (look) {
        sampleTarget = sized(sampleTarget, () => new THREE.WebGLRenderTarget(size.x, size.y, {
          type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, generateMipmaps: false,
        }));
        const frame = () => host.ambientOcclusion.renderStill(camera, look, worldSpace, sampleTarget, index, api.target);
        if (look === 'plain') greyball(frame); else frame();
        accumulateInto(COLOUR, camera, null);
      } else {
        const texture = drawGeometry(camera);
        accumulateInto(DATA_CODES[pass]!, camera, texture);
      }
    } finally { camera.projectionMatrix.copy(projection); camera.projectionMatrixInverse.copy(inverse); }
  }
  // Every surface in the greyball's matcap, the GPU's shapes and the meshes.
  function greyball(drawFrame: () => void) {
    const { matcap, color } = host.greyball();
    greyMaterial.matcap = matcap; greyMaterial.color.copy(color); greyMaterial.needsUpdate = true;
    // (A surface whose material is not drawn, a mesh shown as its edges alone (wire-display.ts), stays undrawn, as in every other pass.)
    const drawn = (material: THREE.Material | THREE.Material[]) => Array.isArray(material) ? material.some(entry => entry.visible) : material.visible;
    host.raymarch.withLook(matcap ?? new THREE.Texture(), color, () => {
      const swapped = host.surfaces.filter(mesh => drawn(mesh.material)).map(mesh => [mesh, mesh.material] as const);
      for (const [mesh] of swapped) mesh.material = greyMaterial;
      try { drawFrame(); } finally { for (const [mesh, material] of swapped) mesh.material = material; }
    });
  }

  function showAccumulated() {
    if (!accum) return;
    const u = present.uniforms, look = LOOKS[pass];
    u.tAccum.value = accum[latest].texture;
    u.mode.value = look ? (look === 'occlusion' || look === 'shadow' ? MULTIPLIER : COLOUR) : DATA_CODES[pass]!;
    u.encode.value = THREE.ColorManagement.getTransfer(renderer.outputColorSpace) === THREE.SRGBTransfer ? 1 : 0;
    const shown = range ? shownRange(pass, range) : null;
    (u.rangeMin.value as THREE.Vector3).fromArray(shown?.min ?? [0, 0, 0]);
    (u.rangeMax.value as THREE.Vector3).fromArray(shown?.max ?? [1, 1, 1]);
    draw(present, null);
  }

  function restart() { samples = 0; occlusionReady = false; range = null; latest = 0; }
  // The pass as shown, read back (its values 0 to 1, as written to a file).
  function capture(): Capture {
    captureTarget = sized(captureTarget, () => floatTarget(size.x, size.y));
    const target = captureTarget, bound = renderer.getRenderTarget();
    present.uniforms.tAccum.value = accum![latest].texture;
    // (The renderer is left drawing where it was: the capture's own buffer may be let go before the next frame.)
    try {
      draw(present, target);
      const data = new Float32Array(target.width * target.height * 4);
      renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, data);
      return { width: target.width, height: target.height, data };
    } finally { renderer.setRenderTarget(bound); }
  }

  const api = {
    get active() { return active; },
    get pass() { return pass; },
    get aa() { return aa; },
    get samples() { return samples; },
    get target() { return aa ? AA_SAMPLES : 1; },
    get phase() { return phase; },
    /** The range the shown data pass is drawn over (null for the looks). */
    get range() { return passOf(pass)?.ranged && range ? shownRange(pass, range) : null; },
    setActive(on: boolean) {
      if (on === active) return;
      active = on; keyed = false; restart(); phase = on ? 'moving' : 'off';
      if (!on) { waiting?.reject(new Error('The render was left')); waiting = null; release(); }
      host.onChange?.(); host.refine();
    },
    setPass(id: PassId) {
      if (!passOf(id) || id === pass) return;
      // (A capture waiting for another pass would wait for good.)
      if (waiting && waiting.pass !== id) { const asked = waiting; waiting = null; asked.reject(new Error('Another pass was chosen')); }
      pass = id; keyed = false; host.onChange?.(); host.refine();
    },
    step(delta: number) { api.setPass(stepPass(pass, delta)); },
    /** Pass `id` rendered to the end (with the AA chosen) and read back, with the range it is shown over. */
    capture(id: PassId): Promise<{ capture: Capture; range: PassRange | null; epoch: number }> {
      if (!active) return Promise.reject(new Error('Render is off'));
      if (waiting) { const asked = waiting; waiting = null; asked.reject(new Error('Another pass was asked for')); }
      api.setPass(id);
      return new Promise((resolve, reject) => { waiting = { pass: id, resolve, reject }; host.refine(); });
    },
    setAA(on: boolean) { if (on === aa) return; aa = on; remember(); keyed = false; host.onChange?.(); host.refine(); },
    /** The backdrop the beauty and the grey ball stand before: a colour (#rrggbb), or null for the view's own background. */
    get backdrop() { return backdrop; },
    setBackdrop(color: string | null) {
      const next = color && BACKDROP_COLOUR.test(color) ? color.toLowerCase() : null;
      if (next === backdrop) return;
      backdrop = next; remember(); keyed = false; host.onChange?.(); host.refine();
    },
    get lineDetail() { return lineDetail; },
    setLineDetail(level: number) {
      const next = Math.max(0, Math.min(3, Math.round(level)));
      if (next === lineDetail) return;
      lineDetail = next; remember(); keyed = false; host.onChange?.(); host.refine();
    },
    /** Draws the frame: `still`, the render refining; else the display's
     * own (`moving`), with the render's decorations left out. */
    frame(camera: Camera, o: { still: boolean; worldSpace: boolean; moving: () => void }) {
      clean(() => withBackdrop(() => {
        if (!o.still) { phase = 'moving'; keyed = false; epoch++; restart(); o.moving(); return; }
        renderer.getDrawingBufferSize(size).floor().max(new THREE.Vector2(1, 1));
        key.length = 0; key.push(RENDER_PASSES.findIndex(entry => entry.id === pass), aa ? 1 : 0, pass === 'lines' ? lineDetail : -1, size.x, size.y,
          ...camera.matrixWorld.elements, ...camera.projectionMatrix.elements, ...host.ambientOcclusion.settings.map(Number), backdrop === null ? -1 : parseInt(backdrop.slice(1), 16));
        host.key(key);
        if (!keyed || key.length !== lastKey.length || key.some((value, i) => value !== lastKey[i])) {
          // (Anything but the pass: another picture. The pass is the key's first
          // entry, and its third follows it: the lines' detail, for the lines alone.)
          if (key.length !== lastKey.length || lineDetail !== lastDetail || key.some((value, i) => i !== 0 && i !== 2 && value !== lastKey[i])) epoch++;
          restart(); keyed = true; lastKey.length = 0; lastKey.push(...key); lastDetail = lineDetail;
        }
        const look = LOOKS[pass];
        const [aoOn] = host.ambientOcclusion.settings;
        // The occlusion refined to the end first (shown as it refines), then held.
        if (!occlusionReady && (look === 'occlusion' || look === 'combined' && aoOn)) {
          phase = 'occlusion';
          host.ambientOcclusion.renderStill(camera, look, o.worldSpace, null);
          if (host.ambientOcclusion.refined.done) { occlusionReady = true; host.refine(); }
          return;
        }
        const goal = api.target;
        if (samples < goal) {
          phase = 'sampling';
          sample(camera, o.worldSpace, samples);
          samples++;
          // Data shown over their range: measured from the first sample, and again from the last.
          if (passOf(pass)?.ranged && (samples === 1 || samples === goal)) range = measureRange(accum![latest]) ?? range;
          if (samples < goal) host.refine();
          else { phase = 'done'; host.onChange?.(); }
        } else phase = 'done';
        showAccumulated();
        if (phase === 'done' && waiting?.pass === pass) {
          const asked = waiting; waiting = null;
          // (A read-back that throws, as one too large to hold may, is told to whoever asked: they are not left waiting.)
          try { asked.resolve({ capture: capture(), range: api.range, epoch }); } catch (error) { asked.reject(error instanceof Error ? error : new Error(String(error))); }
        }
      }));
    },
    dispose() {
      release(); quad.geometry.dispose();
      for (const material of [accumulate, present, reduce, meshData, greyMaterial]) material.dispose();
    },
  };
  return api;
}

/** The render bar (in the viewport while the mode is on): the passes, AA,
 * what the render is doing, and a way out. `[` and `]` step through the
 * passes, Escape leaves. */
export function createRenderBar(host: HTMLElement, mode: ReturnType<typeof createRenderMode>, toggle: HTMLButtonElement | null, info: () => Record<string, unknown> = () => ({})) {
  const bar = document.createElement('div');
  bar.id = 'render-bar'; bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'Render passes'); bar.hidden = true;
  bar.innerHTML = `<div class="render-passes" role="group" aria-label="Pass shown">${RENDER_PASSES.map(entry =>
    `<button type="button" data-render-pass="${entry.id}" title="${entry.title.replace(/"/g, '&quot;')}" aria-pressed="false">${entry.label}</button>`).join('')}</div>
    <button type="button" id="render-aa" aria-pressed="true" title="Antialiasing: each pixel the average of ${AA_SAMPLES} samples, a fraction of a pixel apart">AA: on</button>
    <label id="render-line-detail-label" hidden title="How much the lines draw: outlines alone (where forms meet the background, each other or themselves), sharp creases too, rounded creases (a converted mesh's edges and valleys), or broad rounded ones">Detail <select id="render-line-detail">${LINE_DETAILS.map((label, level) => `<option value="${level}">${label}</option>`).join('')}</select></label>
    <label id="render-backdrop-label" title="What the beauty and the grey ball stand before: the view's own background, or a colour of the render's own (the floor's shadow falls on it, as on seamless paper)">Backdrop <select id="render-backdrop">${BACKDROPS.map(entry => `<option value="${entry.color ?? ''}">${entry.label}</option>`).join('')}<option value="custom">Custom…</option></select>
      <input type="color" id="render-backdrop-color" aria-label="Backdrop colour" value="#ece8e1" hidden /></label>
    <span id="render-status" aria-live="polite"></span>
    <button type="button" id="render-export" title="Export every pass, rendered to the end, into a new folder (a ZIP where this browser cannot write folders), with render.json saying what their values mean">Export…</button>
    <button type="button" id="render-close" aria-label="Leave the render" title="Leave the render · Escape">✕</button>`;
  host.append(bar);
  const status = bar.querySelector<HTMLElement>('#render-status')!, aaButton = bar.querySelector<HTMLButtonElement>('#render-aa')!;
  bar.querySelectorAll<HTMLButtonElement>('[data-render-pass]').forEach(button => { button.onclick = () => mode.setPass(button.dataset.renderPass as PassId); });
  aaButton.onclick = () => mode.setAA(!mode.aa);
  const detailLabel = bar.querySelector<HTMLElement>('#render-line-detail-label')!, detail = bar.querySelector<HTMLSelectElement>('#render-line-detail')!;
  detail.onchange = () => mode.setLineDetail(Number(detail.value));
  const backdrop = bar.querySelector<HTMLSelectElement>('#render-backdrop')!, backdropColor = bar.querySelector<HTMLInputElement>('#render-backdrop-color')!;
  // (Custom: the colour picker's colour, the picker shown beside the list while Custom is chosen, or the colour is none of the list's.)
  let custom = false;
  backdrop.onchange = () => { custom = backdrop.value === 'custom'; mode.setBackdrop(custom ? backdropColor.value : backdrop.value || null); api.sync(); };
  backdropColor.oninput = () => { custom = true; mode.setBackdrop(backdropColor.value); };
  // Export: each pass in turn, then the pass shown before.
  let note: string | null = null;
  const exportButton = bar.querySelector<HTMLButtonElement>('#render-export')!;
  exportButton.onclick = async () => {
    const shown = mode.pass;
    // (The pass the export asked for last. Another on show at the end was chosen meanwhile, stopping it: it stays.)
    let asked = null as PassId | null;
    exportButton.disabled = true;
    try {
      const where = await exportRender({ capture: id => { asked = id; return mode.capture(id); }, info: { ...info(), backdrop: mode.backdrop ?? 'the view\'s background' }, progress: text => { note = text; api.sync(); } });
      note = where ? `Exported to ${where}` : null;
    } catch (error) { note = `Export stopped: ${(error as Error).message}`; }
    finally { exportButton.disabled = false; if (mode.active && asked !== null && mode.pass === asked) mode.setPass(shown); api.sync(); setTimeout(() => { note = null; api.sync(); }, 6000); }
  };
  bar.querySelector<HTMLButtonElement>('#render-close')!.onclick = () => mode.setActive(false);
  if (toggle) toggle.onclick = () => mode.setActive(!mode.active);
  // (An open dialog takes Escape first, to close: all but the View panel kept open, which takes it only from inside
  // it, as workspace.ts has it. From the view, Escape is the render's.)
  const takesEscape = (dialog: Element, target: Node | null) =>
    !(dialog.id === 'view-sheet' && !!document.querySelector<HTMLInputElement>('#view-keep-open')?.checked && !dialog.contains(target));
  window.addEventListener('keydown', event => {
    // (A box that holds the page, open over the render, has its keys: [ and ] are recorded in Hotkeys, not stepped to.
    // The page is asked for one only by a key that would be the render's: every other key passes without.)
    if (!mode.active || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    // (Keys typed in a field are the field's. The bar's own lists and colour, just chosen from, have none of these.)
    if (target && !bar.contains(target) && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return;
    if (event.key !== '[' && event.key !== ']' && event.key !== 'Escape' || boxHoldsPage()) return;
    if (event.key === '[' || event.key === ']') { mode.step(event.key === ']' ? 1 : -1); event.preventDefault(); event.stopPropagation(); }
    else if (event.key === 'Escape' && !Array.from(document.querySelectorAll('dialog[open]')).some(dialog => takesEscape(dialog, target))) {
      mode.setActive(false); event.preventDefault(); event.stopPropagation();
    }
  }, { capture: true });
  const api = {
    /** Shows the mode as it is (on a change, and as samples add up). */
    sync() {
      bar.hidden = !mode.active;
      toggle?.setAttribute('aria-pressed', String(mode.active));
      bar.querySelectorAll<HTMLButtonElement>('[data-render-pass]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.renderPass === mode.pass)));
      aaButton.setAttribute('aria-pressed', String(mode.aa)); aaButton.textContent = `AA: ${mode.aa ? 'on' : 'off'}`;
      detailLabel.hidden = mode.pass !== 'lines';
      if (detail.value !== String(mode.lineDetail)) detail.value = String(mode.lineDetail);
      const offered = !custom && BACKDROPS.some(entry => entry.color === mode.backdrop), chosen = offered ? mode.backdrop ?? '' : 'custom';
      if (backdrop.value !== chosen) backdrop.value = chosen;
      backdropColor.hidden = offered;
      if (!offered && backdropColor.value !== mode.backdrop) backdropColor.value = mode.backdrop!;
      const phase = mode.phase;
      const text = note ?? (phase === 'occlusion' ? 'Refining occlusion…' : phase === 'sampling' ? `Antialiasing ${mode.samples}/${mode.target}`
        : phase === 'done' ? (mode.aa ? `Done · ${mode.target} samples` : 'Done') : phase === 'moving' ? 'Rendering when the view rests' : '');
      if (status.textContent !== text) status.textContent = text;
      const range = mode.range;
      status.title = range ? `Shown over ${range.min.map(value => value.toFixed(3)).join(', ')} to ${range.max.map(value => value.toFixed(3)).join(', ')}` : '';
    },
  };
  return api;
}
