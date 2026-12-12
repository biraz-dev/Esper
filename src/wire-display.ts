import * as THREE from 'three';
import { configureAffineBounds } from './affine-bounds';

/** Edges drawn over a model's surface, smooth or flat shaded. */
export type WireOverlay = 'shaded' | 'flat';
/** How a model is drawn: its surface, its triangle edges over the surface
 * (smooth or flat shaded), or the edges alone. */
export type WireDisplay = 'off' | WireOverlay | 'wire';

/** The order the Wireframe button steps through, back to the start. */
export const WIRE_DISPLAYS: readonly WireDisplay[] = ['off', 'shaded', 'flat', 'wire'];
export const nextWireDisplay = (mode: WireDisplay): WireDisplay => WIRE_DISPLAYS[(WIRE_DISPLAYS.indexOf(mode) + 1) % WIRE_DISPLAYS.length];
export const WIRE_LABELS: Record<WireDisplay, string> = { off: 'off', shaded: 'on shaded', flat: 'on flat', wire: 'only' };

type Material = THREE.Material & { wireframe?: boolean; flatShading?: boolean };
const isOverlay = (mode: WireDisplay): mode is WireOverlay => mode === 'shaded' || mode === 'flat';

/** The mode a model's material draws it in (set by setWireDisplay; a
 * material with three.js's own wireframe on reads as edges alone). */
export function wireDisplay(material: Material | Material[]): WireDisplay {
  if (Array.isArray(material)) return material.length ? wireDisplay(material[0]) : 'off';
  const mode = material.userData.wire;
  if (mode === 'shaded' || mode === 'flat' || mode === 'wire') return mode;
  return material.wireframe ? 'wire' : 'off';
}

/**
 * Draw a model in `mode`. Its edges are lines createWireOverlay adds over it,
 * never three.js's own wireframe, which takes every float of an interleaved
 * buffer for a vertex and, on a mesh without an index (Suzanne, imported
 * STL), draws lines to vertices that do not exist. Edges alone hide the
 * surface itself: nothing of it is drawn, ambient occlusion included.
 */
export function setWireDisplay(material: Material, mode: WireDisplay) {
  if (mode === 'off') delete material.userData.wire; else material.userData.wire = mode;
  material.wireframe = false;
  material.visible = mode !== 'wire';
  const flat = mode === 'flat';
  // Flat shading is a separate shader program.
  if (!!material.flatShading !== flat) { material.flatShading = flat; material.needsUpdate = true; }
  // Under its edges the surface steps back by a sliver of depth, so the
  // edges, drawn at the same depth, are not lost in it (polygon offset).
  const overlay = isOverlay(mode);
  material.polygonOffset = overlay; material.polygonOffsetFactor = overlay ? 1 : 0; material.polygonOffsetUnits = overlay ? 1 : 0;
}

/** As a document stores it: `wireframe` keeps its meaning (edges alone) for
 * files and versions from before the overlays, which open them as plain
 * surfaces; `wireframeOn` names an overlay. */
export type SavedWire = { wireframe: boolean; wireframeOn?: WireOverlay };
export function saveWire(mode: WireDisplay): SavedWire {
  return isOverlay(mode) ? { wireframe: false, wireframeOn: mode } : { wireframe: mode === 'wire' };
}
export function loadWire(wireframe: boolean, on?: WireOverlay | null): WireDisplay {
  return wireframe ? 'wire' : on ?? 'off';
}

/** Each triangle's three edges as pairs of vertices: from the index, or
 * without one from consecutive vertices, counted by vertex (an interleaved
 * buffer holds other values between positions). */
export function wireIndex(geometry: THREE.BufferGeometry): Uint16Array | Uint32Array {
  const position = geometry.getAttribute('position'), index = geometry.index;
  const triangles = Math.floor((index ? index.count : position?.count ?? 0) / 3);
  const edges = position && position.count > 65_536 ? new Uint32Array(triangles * 6) : new Uint16Array(triangles * 6);
  const corners = index?.array;
  for (let t = 0, k = 0, o = 0; t < triangles; t++, k += 3) {
    const a = corners ? corners[k] : k, b = corners ? corners[k + 1] : k + 1, c = corners ? corners[k + 2] : k + 2;
    edges[o++] = a; edges[o++] = b; edges[o++] = b; edges[o++] = c; edges[o++] = c; edges[o++] = a;
  }
  return edges;
}

/** A typical edge length of a mesh, in its own units: the median edge of
 * up to `samples` triangles spread through it (0 for no triangles). */
export function typicalEdge(geometry: THREE.BufferGeometry, samples = 256): number {
  const position = geometry.getAttribute('position'), index = geometry.index;
  const triangles = Math.floor((index ? index.count : position?.count ?? 0) / 3);
  if (!position || !triangles) return 0;
  const corner = (k: number) => index ? index.getX(k) : k;
  const lengths: number[] = [], step = Math.max(1, Math.floor(triangles / samples));
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  for (let t = 0; t < triangles && lengths.length < samples * 3; t += step) {
    for (let e = 0; e < 3; e++) {
      a.fromBufferAttribute(position, corner(3 * t + e)); b.fromBufferAttribute(position, corner(3 * t + (e + 1) % 3));
      lengths.push(a.distanceTo(b));
    }
  }
  lengths.sort((x, y) => x - y);
  return lengths[lengths.length >> 1];
}

/** Edges FADE_TO pixels long or longer are drawn in full; shorter ones in
 * proportion to their length. A triangle mesh's edges run three ways, so
 * its lines cover a share of the surface of about four pixels over their
 * length, and where they are a pixel or two apart several fall on each
 * pixel: in proportion, that ink stays about the same at any density, so a
 * mesh too dense to read edge by edge tints its surface instead of turning
 * it dark, while edges far enough apart keep the crisp look. */
export const FADE_TO = 8;

type Attribute = THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
type Lines = { source: THREE.BufferGeometry; geometry: THREE.BufferGeometry; refs: number; edge: number;
  position: Attribute; normal: Attribute | undefined; index: THREE.BufferAttribute | null; revision: string };
const version = (attribute: Attribute | null | undefined) => attribute instanceof THREE.InterleavedBufferAttribute ? attribute.data.version : attribute?.version;

// Dark edge lines whose strength follows their length on screen (FADE_TO):
// `edge` is the mesh's typical edge in world units, `rows` the target's
// height in pixels. One pixel at a vertex measures 2w / (P[1][1] rows) in
// world units: w is the depth in perspective, 1 in orthographic.
function edgeMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color(0x000000) }, opacity: { value: .7 }, edge: { value: 1 }, rows: { value: 1 } },
    vertexShader: /* glsl */`
      uniform float edge;
      uniform float rows;
      varying float strength;
      void main() {
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        float pixel = 2.0 * gl_Position.w / (projectionMatrix[1][1] * rows);
        strength = min(1.0, edge / (pixel * ${FADE_TO.toFixed(1)}));
      }
    `,
    fragmentShader: /* glsl */`
      uniform vec3 color;
      uniform float opacity;
      varying float strength;
      void main() {
        gl_FragColor = vec4(color, opacity * strength);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
    transparent: true, depthFunc: THREE.LessDepth, fog: false,
  });
}

/**
 * The edges of every drawn surface whose material asks for them: thin dark
 * lines over the shaded or flat surface (antialiased by the frame's
 * multisampling; an edge two triangles share is drawn once, the second
 * failing the depth test), or for edges alone, lines shaded as the surface
 * would be. Each is a child of its surface, as selection outlines are
 * (selection.ts): it follows display proxies, is left out of ambient
 * occlusion's depth with the surface's other children (ambient-occlusion.ts)
 * and is never picked. Lines borrow the surface's vertex buffers and add
 * only their edge index. `update` before each frame. `letGo`: how a look
 * made for edges alone is let go with its model's material (the page's way
 * keeps a shader program it is the last to hold: program-keeper.ts).
 */
export function createWireOverlay(letGo: (material: THREE.Material) => unknown = material => material.dispose()) {
  const material = edgeMaterial();
  const lines = new WeakMap<THREE.BufferGeometry, Lines>();
  function linesFor(source: THREE.BufferGeometry): Lines {
    const position = source.getAttribute('position') as Attribute, normal = source.getAttribute('normal') as Attribute | undefined, index = source.index;
    const revision = `${version(position)},${version(normal)},${version(index)}`;
    const cached = lines.get(source);
    if (cached && cached.position === position && cached.normal === normal && cached.index === index && cached.revision === revision) return cached;
    const geometry = new THREE.BufferGeometry().setAttribute('position', position);
    if (normal) geometry.setAttribute('normal', normal);
    geometry.setIndex(new THREE.BufferAttribute(wireIndex(source), 1));
    if (!source.boundingSphere) source.computeBoundingSphere();
    geometry.boundingSphere = source.boundingSphere;
    const record = { source, geometry, refs: 0, edge: typicalEdge(source), position, normal, index, revision };
    lines.set(source, record);
    return record;
  }
  function release(record: Lines) {
    if (--record.refs > 0) return;
    // The vertex buffers are the model's: free only the edge index.
    record.geometry.deleteAttribute('position'); record.geometry.deleteAttribute('normal');
    record.geometry.dispose();
    if (lines.get(record.source) === record) lines.delete(record.source);
  }
  // Edges alone: the model's own look (its matcap) on lines.
  // (Kept in step with it: a model's look changes in place, a ceramic's
  // picture or a colour, and the lines follow: `seen` is what was copied.)
  const looks = new WeakMap<THREE.Material, { line: Material; seen: [number, THREE.Texture | null, number] }>();
  const dress = (made: Material) => { made.visible = true; made.wireframe = false; made.flatShading = false; made.polygonOffset = false; made.userData = {}; };
  function look(surface: Material): THREE.Material {
    const matcap = (surface as Partial<THREE.MeshMatcapMaterial>).matcap ?? null, colour = (surface as Partial<THREE.MeshMatcapMaterial>).color?.getHex() ?? -1;
    let kept = looks.get(surface);
    if (!kept) {
      const made = surface.clone() as Material;
      dress(made);
      looks.set(surface, kept = { line: made, seen: [surface.version, matcap, colour] });
      surface.addEventListener('dispose', () => { letGo(made); looks.delete(surface); });
    } else if (kept.seen[0] !== surface.version || kept.seen[1] !== matcap || kept.seen[2] !== colour) {
      kept.line.copy(surface); dress(kept.line); kept.line.needsUpdate = true;
      kept.seen = [surface.version, matcap, colour];
    }
    return kept.line;
  }
  type Entry = { object: THREE.LineSegments; lines: Lines };
  const entries = new WeakMap<THREE.Mesh, Entry>();
  let shown = new Set<THREE.Mesh>();
  const ignore = () => {}, viewport = new THREE.Vector4();
  // Just before an object's dark lines draw: its typical edge in world units
  // (scaled by its mean scale) and the height of what is drawn into.
  function measure(entry: Entry): THREE.Object3D['onBeforeRender'] {
    return (renderer, _scene, _camera, _geometry, drawn) => {
      if (drawn !== material) return;
      renderer.getCurrentViewport(viewport);
      material.uniforms.edge.value = entry.lines.edge * Math.cbrt(Math.abs(entry.object.matrixWorld.determinant()));
      material.uniforms.rows.value = Math.max(1, viewport.w);
      material.uniformsNeedUpdate = true;
    };
  }
  function remove(surface: THREE.Mesh) {
    const entry = entries.get(surface);
    if (!entry) return;
    entry.object.removeFromParent(); release(entry.lines); entries.delete(surface);
  }
  return {
    material,
    /** `surfaces`: what the frame draws for each model; `enabled` false shows no edges (surface analysis). */
    update(surfaces: readonly THREE.Mesh[], enabled = true) {
      const next = new Set<THREE.Mesh>();
      if (enabled) for (const surface of surfaces) {
        const own = (Array.isArray(surface.material) ? surface.material[0] : surface.material) as Material | undefined;
        const mode = own ? wireDisplay(own) : 'off';
        if (mode === 'off' || !surface.geometry.getAttribute('position')?.count) continue;
        const record = linesFor(surface.geometry);
        let entry = entries.get(surface);
        if (!entry) {
          const object = new THREE.LineSegments(record.geometry, material);
          object.matrixAutoUpdate = false; object.raycast = ignore; configureAffineBounds(object);
          entries.set(surface, entry = { object, lines: record }); record.refs++;
          object.onBeforeRender = measure(entry);
        } else if (entry.lines !== record) {
          record.refs++; release(entry.lines);
          entry.lines = record; entry.object.geometry = record.geometry;
        }
        const object = entry.object;
        object.material = mode === 'wire' ? look(own!) : material;
        object.layers.mask = surface.layers.mask; object.renderOrder = surface.renderOrder;
        // Placed at once: a display proxy updates its children only when it moves.
        if (object.parent !== surface) { surface.add(object); object.matrixWorldNeedsUpdate = true; object.updateWorldMatrix(false, false); }
        next.add(surface);
      }
      for (const surface of shown) if (!next.has(surface)) remove(surface);
      shown = next;
    },
    dispose() {
      for (const surface of shown) remove(surface);
      shown.clear(); material.dispose();
    },
  };
}
