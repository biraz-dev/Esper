import * as THREE from 'three';
import { bakeCeramic, COAT_ROUGHNESS, FILM, linearColor, roughnessOf, studioFrame, type CeramicSettings, type Studio } from './ceramic';
import { diffuseTerms, roughnessLevel, roughnessShare, type EnvironmentMap } from './environment-map';

// A ceramic's picture lit on the graphics card: bakeCeramic (ceramic.ts) as a
// fragment shader. The processor's bake takes milliseconds a picture, so
// while a light moves only a few pictures could follow it, small; the card
// lights every picture shown at full size in every frame. The processor's
// bake stays the reference (the tests compare the two) and the fallback, and
// its canvas the picture kept at rest.
//
// The shader follows bakeCeramic term for term: read the two side by side.

/** The most lights a studio has (the key, the fill and the rim). */
export const PAINTER_LIGHTS = 3;

export const CERAMIC_VERTEX = /* glsl */`
void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;

export const CERAMIC_FRAGMENT = /* glsl */`
precision highp float;
precision highp sampler2D;
uniform float side;
uniform vec3 base;
uniform float finish, glaze, metal, lustre;
uniform int lightCount;
uniform vec3 lightDirection[${PAINTER_LIGHTS}];
uniform vec3 lightColor[${PAINTER_LIGHTS}];
uniform float lightRadius[${PAINTER_LIGHTS}];
uniform float strength;
uniform mat3 frame;
uniform float room;
uniform vec3 diffuse[9];
uniform sampler2D bodyLow, bodyHigh, coatLow, coatHigh;
uniform float bodyShare, coatShare;

const float PI = 3.141592653589793;
const float COAT = ${COAT_ROUGHNESS.toFixed(4)};
const float FILM_INDEX = ${FILM.index.toFixed(1)}, FILM_THICKNESS = ${FILM.thickness.toFixed(1)}, FILM_F0 = ${FILM.f0.toFixed(4)}, FILM_COLOUR = ${FILM.colour.toFixed(4)};
const vec3 WAVELENGTHS = vec3(${FILM.wavelengths.map(w => w.toFixed(1)).join(', ')});

float schlick(float c) { float x = 1.0 - c, x2 = x * x; return x2 * x2 * x; }

// The film's reflection by colour, seen at an angle (its cosine).
vec3 interference(float c) {
  float inside = sqrt(1.0 - (1.0 - c * c) / (FILM_INDEX * FILM_INDEX)), path = 2.0 * FILM_INDEX * FILM_THICKNESS * inside;
  return 1.0 - FILM_COLOUR * cos(2.0 * PI * path / WAVELENGTHS);
}

// The simple studio's sky and floor a direction sees, blurred as a rough surface sees it.
vec3 skyAndFloor(float dy, float blur) {
  float soft = blur * blur, sky = clamp(dy * (0.5 + 1.5 * (1.0 - soft)) + 0.5, 0.0, 1.0), t = sky * sky * (3.0 - 2.0 * sky);
  vec3 c = mix(vec3(0.18, 0.15, 0.13), vec3(0.62, 0.66, 0.74), t);
  return mix(c, vec3(0.4, 0.4, 0.43), soft);
}

// A level of the environment at a place, read between its four texels as the
// processor reads it: across the seam, held at the poles.
vec3 readLevel(sampler2D level, vec2 place) {
  ivec2 size = textureSize(level, 0);
  float fx = place.x * float(size.x) - 0.5, fy = clamp(place.y * float(size.y) - 0.5, 0.0, float(size.y - 1));
  float x0 = floor(fx), y0 = floor(fy), tx = fx - x0, ty = fy - y0;
  int xa = int(mod(x0, float(size.x))), xb = xa + 1 == size.x ? 0 : xa + 1, ya = int(y0), yb = min(size.y - 1, ya + 1);
  vec3 a = texelFetch(level, ivec2(xa, ya), 0).rgb, b = texelFetch(level, ivec2(xb, ya), 0).rgb;
  vec3 c = texelFetch(level, ivec2(xa, yb), 0).rgb, e = texelFetch(level, ivec2(xb, yb), 0).rgb;
  return mix(mix(a, b, tx), mix(c, e, tx), ty);
}

// A view direction in the environment's own frame (ceramic.ts studioFrame): its turn about its vertical, and
// the view's place in the world where the environment stays put in it.
vec3 turned(vec3 d) { return frame * d; }

// GGX with Smith-Schlick visibility, times n.l, before Fresnel: a light of colour 1's highlight at a width.
float highlightOf(float width, float nl, float nh, float nv) {
  float w2 = width * width, spread = nh * nh * (w2 - 1.0) + 1.0, d = w2 / (PI * spread * spread), k = width / 2.0;
  float g = (nl / (nl * (1.0 - k) + k)) * (nv / (nv * (1.0 - k) + k));
  return d * g / (4.0 * nv);
}

void main() {
  // The ball's pixel: its normal, held just inside the rim (and past it, the rim's own colour).
  vec2 at = 2.0 * gl_FragCoord.xy / side - 1.0;
  float limit = 1.0 - 1.0 / side, radius = length(at);
  if (radius > limit) at *= limit / radius;
  vec3 n = vec3(at, sqrt(max(0.0, 1.0 - dot(at, at))));
  float nv = max(1e-3, n.z), glance = schlick(nv);

  float roughness = 0.95 + (0.12 - 0.95) * clamp(finish, 0.0, 1.0), alpha = max(roughness * roughness, 0.002), coatAlpha = COAT * COAT;
  float wrap = 0.3 * (1.0 - finish) * (1.0 - metal);
  vec3 f0 = 0.04 + (base - 0.04) * metal, albedo = base * (1.0 - metal);
  bool sharpen = glaze > 0.0 || lustre > 0.0;

  // The glaze reflects some of the light at its surface; what passes lights the body below.
  float coatFresnel = glaze * (0.04 + 0.96 * glance), through = 1.0 - coatFresnel;
  // A lustre's film reflects some of everything over the glaze, in its colours; the rest passes.
  float film = lustre > 0.0 ? lustre * (FILM_F0 + (1.0 - FILM_F0) * glance) : 0.0;

  // What the lights do not change: the environment's light on the body, and its reflections.
  vec3 r = vec3(2.0 * n.z * n.x, 2.0 * n.z * n.y, 2.0 * n.z * n.z - 1.0), lit, seen, mirrored = vec3(0.0);
  if (room > 0.5) {
    vec3 d = turned(n);
    float b0 = 0.282095, b1 = 0.488603 * d.y, b2 = 0.488603 * d.z, b3 = 0.488603 * d.x, b4 = 1.092548 * d.x * d.y, b5 = 1.092548 * d.y * d.z;
    float b6 = 0.315392 * (3.0 * d.z * d.z - 1.0), b7 = 1.092548 * d.x * d.z, b8 = 0.546274 * (d.x * d.x - d.y * d.y);
    lit = max(vec3(0.0), diffuse[0] * b0 + diffuse[1] * b1 + diffuse[2] * b2 + diffuse[3] * b3 + diffuse[4] * b4 + diffuse[5] * b5 + diffuse[6] * b6 + diffuse[7] * b7 + diffuse[8] * b8) * strength;
    vec3 e = turned(r);
    vec2 place = vec2(0.5 + atan(e.x, -e.z) / (2.0 * PI), 0.5 - asin(clamp(e.y, -1.0, 1.0)) / PI);
    seen = mix(readLevel(bodyLow, place), readLevel(bodyHigh, place), bodyShare) * strength;
    if (sharpen) mirrored = mix(readLevel(coatLow, place), readLevel(coatHigh, place), coatShare) * strength;
  } else {
    // (The simple studio's sky is dim beside its key: a quarter of it.)
    float up = turned(n).y, toward = turned(r).y;
    lit = skyAndFloor(up, 1.0) * 0.28 * strength;
    seen = skyAndFloor(toward, roughness) * strength;
    if (sharpen) mirrored = skyAndFloor(toward, COAT) * strength;
  }
  // The share of the environment a rough surface reflects is f0 * scale + bias (Karis's fit).
  float r0 = 1.0 - roughness, a004 = min(r0 * r0, exp2(-9.28 * nv)) * r0 + (roughness * -0.0275 + 0.0425);
  float reflectance0 = -1.04 * a004 + (roughness * -0.572 + 1.04), reflectance1 = 1.04 * a004 + (roughness * 0.022 - 0.04);
  vec3 color = (albedo * lit + seen * (f0 * reflectance0 + reflectance1)) * through;
  if (glaze > 0.0) color += mirrored * coatFresnel;
  vec3 filmed = lustre > 0.0 ? mirrored * film * interference(nv) : vec3(0.0);

  // Each light, as the eye (0, 0, 1) sees it.
  for (int i = 0; i < ${PAINTER_LIGHTS}; i++) {
    if (i >= lightCount) break;
    vec3 l = lightDirection[i], towards = vec3(l.xy, l.z + 1.0);
    float reach = length(towards);
    if (reach == 0.0) reach = 1.0;
    vec3 h = towards / reach;
    float vh = max(0.0, h.z), fresnel = schlick(vh);
    // Its highlights' widths, broadened by its size, and its terminator softened.
    float body = min(1.0, alpha + lightRadius[i] / 2.0), coat = min(1.0, coatAlpha + lightRadius[i] / 2.0), lightWrap = min(0.9, wrap + 0.3 * lightRadius[i]);
    float nl = dot(n, l), nh = max(0.0, dot(n, h));
    float matte = max(0.0, (nl + lightWrap) / (1.0 + lightWrap)) / PI * 1.3;
    float highlight = 0.0, sharp = 0.0;
    if (nl > 0.0) {
      highlight = highlightOf(body, nl, nh, nv);
      if (sharpen) sharp = highlightOf(coat, nl, nh, nv);
    }
    color += lightColor[i] * ((albedo * matte + highlight * (f0 + (1.0 - f0) * fresnel)) * through + sharp * (0.04 + 0.96 * fresnel) * glaze);
    if (lustre > 0.0) filmed += lightColor[i] * sharp * interference(vh) * lustre * (FILM_F0 + (1.0 - FILM_F0) * fresnel);
  }
  if (lustre > 0.0) color = color * (1.0 - film) + filmed;

  // Tone mapped (a gentle filmic shoulder), linear: the target encodes it as sRGB.
  vec3 x = color * 0.85, mapped = clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  gl_FragColor = vec4(mapped, 1.0);
}`;

/** What the shader is told of a ceramic and a studio, but the environment's own pictures. */
export type CeramicUniforms = {
  base: [number, number, number]; finish: number; glaze: number; metal: number; lustre: number;
  lightCount: number; lightDirection: number[]; lightColor: number[]; lightRadius: number[];
  strength: number;
  /** What takes a view direction into the environment's frame (studioFrame: nine numbers, a row for each of its axes). */
  frame: number[]; room: number;
  /** The two levels of the environment the body's roughness reads between (the first's number) and how far toward the second; the glaze's. */
  bodyLevel: number; bodyShare: number; coatLevel: number; coatShare: number;
};

/** The shader's numbers for a ceramic in a studio: what bakeCeramic works out before its pixels. */
export function ceramicUniforms(settings: CeramicSettings, studio: Studio): CeramicUniforms {
  const lights = studio.lights.slice(0, PAINTER_LIGHTS), environment = studio.environment, roughness = roughnessOf(settings.finish);
  const flat = (rows: number[][]) => Array.from({ length: PAINTER_LIGHTS * 3 }, (_, i) => rows[Math.floor(i / 3)]?.[i % 3] ?? 0);
  const bodyLevel = environment ? roughnessLevel(environment, roughness) : 0, coatLevel = environment ? roughnessLevel(environment, COAT_ROUGHNESS) : 0;
  return {
    base: linearColor(settings.color), finish: settings.finish, glaze: settings.glaze, metal: settings.metal, lustre: settings.lustre,
    lightCount: lights.length, lightDirection: flat(lights.map(light => light.direction)), lightColor: flat(lights.map(light => light.color)),
    lightRadius: Array.from({ length: PAINTER_LIGHTS }, (_, i) => lights[i]?.radius ?? 0),
    strength: studio.strength, frame: [...studioFrame(studio)], room: environment ? 1 : 0,
    bodyLevel, bodyShare: environment ? roughnessShare(environment, roughness, bodyLevel) : 0,
    coatLevel, coatShare: environment ? roughnessShare(environment, COAT_ROUGHNESS, coatLevel) : 0,
  };
}

/**
 * Paints ceramics' pictures on the graphics card. `paint` lights a picture
 * into a matcap's own texture, where it is shown at once (its canvas is not
 * drawn: whoever owns it draws that when the light settles); `read` gives a
 * picture's bytes, rows from the top (for tests). Either says no (false,
 * null) where the card cannot: the processor's bake then stands in.
 */
export function createCeramicPainter(renderer: THREE.WebGLRenderer) {
  const scene = new THREE.Scene(), camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3));
  // (A texel of nothing: what the environment's samplers hold in the simple studio.)
  const none = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType);
  none.needsUpdate = true;
  const material = new THREE.ShaderMaterial({
    name: 'CeramicPaint', vertexShader: CERAMIC_VERTEX, fragmentShader: CERAMIC_FRAGMENT, depthTest: false, depthWrite: false,
    uniforms: {
      side: { value: 256 }, base: { value: new THREE.Vector3() }, finish: { value: 0 }, glaze: { value: 0 }, metal: { value: 0 }, lustre: { value: 0 },
      lightCount: { value: 0 }, lightDirection: { value: new Float32Array(PAINTER_LIGHTS * 3) }, lightColor: { value: new Float32Array(PAINTER_LIGHTS * 3) },
      lightRadius: { value: new Float32Array(PAINTER_LIGHTS) }, strength: { value: 1 }, frame: { value: new THREE.Matrix3() }, room: { value: 0 },
      diffuse: { value: new Float32Array(27) }, bodyLow: { value: none }, bodyHigh: { value: none }, coatLow: { value: none }, coatHigh: { value: none },
      bodyShare: { value: 0 }, coatShare: { value: 0 },
    },
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false; scene.add(mesh);
  // Pictures are painted here (sRGB, as a matcap's own texture is kept), then copied into the matcap's texture.
  const targets = new Map<number, THREE.WebGLRenderTarget>();
  const targetOf = (side: number) => {
    let target = targets.get(side);
    if (!target) {
      target = new THREE.WebGLRenderTarget(side, side, { depthBuffer: false, stencilBuffer: false, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
      target.texture.colorSpace = THREE.SRGBColorSpace;
      targets.set(side, target);
    }
    return target;
  };
  // An environment's levels and diffuse terms as the shader reads them, made once an environment.
  const rooms = new WeakMap<EnvironmentMap, { levels: THREE.DataTexture[]; diffuse: Float32Array }>();
  const roomOf = (environment: EnvironmentMap) => {
    let room = rooms.get(environment);
    if (!room) {
      const levels = environment.levels.map(({ width, height, data }) => {
        const texels = new Float32Array(width * height * 4);
        for (let i = 0, o = 0; i < width * height; i++, o += 4) { texels[o] = data[i * 3]; texels[o + 1] = data[i * 3 + 1]; texels[o + 2] = data[i * 3 + 2]; texels[o + 3] = 1; }
        const texture = new THREE.DataTexture(texels, width, height, THREE.RGBAFormat, THREE.FloatType);
        texture.minFilter = texture.magFilter = THREE.NearestFilter; texture.generateMipmaps = false; texture.needsUpdate = true;
        return texture;
      });
      rooms.set(environment, room = { levels, diffuse: diffuseTerms(environment) });
    }
    return room;
  };
  let failed = false;
  renderer.domElement?.addEventListener?.('webglcontextrestored', () => { failed = false; });
  /** Draws a ceramic's picture into the target of its size, left bound. */
  function draw(settings: CeramicSettings, studio: Studio, side: number) {
    const u = material.uniforms, values = ceramicUniforms(settings, studio);
    u.side.value = side; u.base.value.set(...values.base); u.finish.value = values.finish; u.glaze.value = values.glaze; u.metal.value = values.metal; u.lustre.value = values.lustre;
    u.lightCount.value = values.lightCount; u.lightDirection.value.set(values.lightDirection); u.lightColor.value.set(values.lightColor); u.lightRadius.value.set(values.lightRadius);
    u.strength.value = values.strength; (u.frame.value as THREE.Matrix3).set(...(values.frame as [number, number, number, number, number, number, number, number, number])); u.room.value = values.room; u.bodyShare.value = values.bodyShare; u.coatShare.value = values.coatShare;
    if (studio.environment) {
      const room = roomOf(studio.environment);
      u.diffuse.value = room.diffuse;
      u.bodyLow.value = room.levels[values.bodyLevel]; u.bodyHigh.value = room.levels[values.bodyLevel + 1];
      u.coatLow.value = room.levels[values.coatLevel]; u.coatHigh.value = room.levels[values.coatLevel + 1];
    } else { u.bodyLow.value = u.bodyHigh.value = u.coatLow.value = u.coatHigh.value = none; }
    const target = targetOf(side);
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    return target;
  }
  /** Runs `work` with the renderer's target and clearing put back after. */
  function kept<T>(work: () => T): T {
    const target = renderer.getRenderTarget(), autoClear = renderer.autoClear;
    renderer.autoClear = false;
    try { return work(); } finally { renderer.setRenderTarget(target); renderer.autoClear = autoClear; }
  }
  return {
    paint(texture: THREE.Texture, settings: CeramicSettings, studio: Studio): boolean {
      const image = texture.image as { width?: number; height?: number } | null, side = image?.width ?? 0;
      if (failed || !side || image?.height !== side || renderer.getContext().isContextLost()) return false;
      try {
        return kept(() => {
          draw(settings, studio, side);
          // Into the matcap's own texture (made on the card first, if it never was), and its smaller copies after it.
          renderer.copyFramebufferToTexture(texture);
          const gl = renderer.getContext() as WebGL2RenderingContext, own = (renderer.properties.get(texture) as { __webglTexture?: WebGLTexture }).__webglTexture;
          if (!own) return false;
          if (texture.generateMipmaps) { renderer.state.bindTexture(gl.TEXTURE_2D, own); gl.generateMipmap(gl.TEXTURE_2D); renderer.state.unbindTexture(); }
          return true;
        });
      } catch { failed = true; return false; }
    },
    read(settings: CeramicSettings, studio: Studio, side: number): Uint8Array | null {
      if (failed || renderer.getContext().isContextLost()) return null;
      try {
        return kept(() => {
          const target = draw(settings, studio, side), bytes = new Uint8Array(side * side * 4), rows = new Uint8Array(side * side * 4);
          renderer.readRenderTargetPixels(target, 0, 0, side, side, bytes);
          // (Read from the bottom row up: turned to rows from the top, as a picture's are.)
          for (let y = 0; y < side; y++) rows.set(bytes.subarray((side - 1 - y) * side * 4, (side - y) * side * 4), y * side * 4);
          return rows;
        });
      } catch { failed = true; return null; }
    },
    dispose() { for (const target of targets.values()) target.dispose(); targets.clear(); geometry.dispose(); material.dispose(); none.dispose(); },
  };
}
export type CeramicPainter = ReturnType<typeof createCeramicPainter>;

/** How far two pictures of a ball `side` across differ within its rim, of 255: on average and at most. */
export function paintDifference(a: ArrayLike<number>, b: ArrayLike<number>, side: number): { mean: number; most: number } {
  let sum = 0, most = 0, count = 0;
  const limit = 1 - 2 / side;
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
    if (Math.hypot(2 * (x + 0.5) / side - 1, 1 - 2 * (y + 0.5) / side) > limit) continue;
    for (let c = 0, o = (y * side + x) * 4; c < 3; c++) { const d = Math.abs(a[o + c] - b[o + c]); sum += d; most = Math.max(most, d); count++; }
  }
  return { mean: count ? sum / count : Infinity, most };
}

/** A surface that takes every term of the bake (colour, a satin body part metal, a glaze, a lustre's film): what the card's picture is checked on. */
export const PAINT_CHECK: CeramicSettings = { color: '#7a9a8a', finish: 0.7, glaze: 0.8, metal: 0.3, lustre: 0.5 };
/** The side of the checked picture, and how far the card's may differ from the processor's (of 255: on average, at most). */
export const PAINT_CHECK_SIDE = 32, PAINT_CHECK_MEAN = 1.5, PAINT_CHECK_MOST = 10;

/**
 * A painter trusted only where it agrees with the processor. The shader is
 * new to every graphics card it meets: before its pictures are shown in a
 * studio's environment (or the simple studio), one small picture is painted,
 * read back and compared with the processor's bake of the same (once an
 * environment). Where they differ the card is not used for that environment,
 * and `said` hears why.
 */
export function createCheckedPainter(painter: Pick<CeramicPainter, 'paint' | 'read'>, said: (state: { agrees: boolean; mean: number; most: number }) => void = () => {}) {
  const simple = {}, checked = new WeakMap<object, boolean>();
  return {
    paint(texture: THREE.Texture, settings: CeramicSettings, studio: Studio): boolean {
      const key = studio.environment ?? simple;
      let agrees = checked.get(key);
      if (agrees === undefined) {
        const painted = painter.read(PAINT_CHECK, studio, PAINT_CHECK_SIDE);
        const { mean, most } = painted ? paintDifference(painted, bakeCeramic(PAINT_CHECK, PAINT_CHECK_SIDE, studio), PAINT_CHECK_SIDE) : { mean: Infinity, most: Infinity };
        agrees = mean <= PAINT_CHECK_MEAN && most <= PAINT_CHECK_MOST;
        checked.set(key, agrees); said({ agrees, mean, most });
      }
      return agrees && painter.paint(texture, settings, studio);
    },
  };
}
