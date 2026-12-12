import * as THREE from 'three';
import { withDescendants } from './hierarchy';
import { instanceModels, isInstance, isInstanceSource, resolveInstanceSources } from './instances';

// A Scatter object spreads copies of its child models over a target surface:
// the picked target, or else its model parent. Each copy is one child, chosen
// at random, placed on a random point of the surface (by area), turned and
// sized within the ranges set here. The child's pose relative to the Scatter
// object is its pose relative to the surface point, so moving a child up lifts
// every copy of it. The same seed always gives the same layout.

export type ScatterData = {
  count: number; seed: number;
  /** Only the surface within this distance of the Scatter object; 0 = all. */
  radius: number;
  scaleMin: number; scaleMax: number;
  /** Random difference between the three axes' scale, 0..1. */
  stretch: number;
  /** 0 keeps the Scatter object's up; 1 follows the surface normal. */
  align: number;
  /** Random turn around the up axis, in degrees (0..360). */
  spin: number;
  /** Random lean away from the up axis, in degrees (0..90). */
  tilt: number;
  /** Distance along the up axis, in scene units (negative sinks in). */
  lift: number;
  /** 0: copies keep clear of each other (by their bounding spheres); 1: any overlap. */
  overlap: number;
  /** A picked target surface (an object id); null uses the model parent. */
  targetId: string | null;
};

export const DEFAULT_SCATTER: Readonly<ScatterData> = {
  count: 40, seed: 1, radius: 0, scaleMin: .6, scaleMax: 1.2, stretch: 0, align: 1, spin: 360, tilt: 0, lift: 0, overlap: 0, targetId: null,
};
export const SCATTER_LIMITS = {
  count: [1, 5000], seed: [0, 1e9], radius: [0, 1e6], scaleMin: [.001, 1000], scaleMax: [.001, 1000], stretch: [0, 1],
  align: [0, 1], spin: [0, 360], tilt: [0, 90], lift: [-1e6, 1e6], overlap: [0, 1],
} as const;

export function normalizeScatter(data: Partial<ScatterData> = {}): ScatterData {
  const result = { ...DEFAULT_SCATTER } as ScatterData;
  for (const [key, [min, max]] of Object.entries(SCATTER_LIMITS) as [keyof typeof SCATTER_LIMITS, readonly [number, number]][]) {
    const value = data[key];
    if (typeof value === 'number' && Number.isFinite(value)) result[key] = Math.max(min, Math.min(max, value));
  }
  result.count = Math.round(result.count); result.seed = Math.round(result.seed);
  if (result.scaleMax < result.scaleMin) result.scaleMax = result.scaleMin;
  result.targetId = typeof data.targetId === 'string' ? data.targetId : null;
  return result;
}

// What each Scatter object last placed, by id: background SDF evaluation
// works on copies that share their originals' ids.
const statuses = new Map<string, string>();
export const scatterStatus = (id: string) => statuses.get(id);
export const setScatterStatus = (id: string, status: string) => { statuses.set(id, status); };
/** One with no pieces places nothing: the Inspector says what it needs. */
export const clearScatterStatus = (id: string) => { statuses.delete(id); };

/** The models a Scatter object copies: its direct child models. */
export function scatterPieces(scatter: THREE.Mesh, objects: THREE.Mesh[]): THREE.Mesh[] {
  return objects.filter(object => object.userData.parentId === scatter.uuid && (isInstanceSource(object) || isInstance(object)));
}

/** The model a Scatter object is set to cover, whether or not it has a
 * surface yet (an SDF shape the GPU draws, one just opened, an instance:
 * an empty mesh until it is made): its picked target, else its model
 * parent. Nothing inside its own hierarchy can be the target. */
export function scatterSurface(scatter: THREE.Mesh, objects: THREE.Mesh[]): THREE.Mesh | null {
  const data = normalizeScatter(scatter.userData.scatter);
  if (data.targetId) {
    const picked = objects.find(object => object.uuid === data.targetId);
    return picked && !withDescendants([scatter], objects).includes(picked) ? picked : null;
  }
  const parent = objects.find(object => object.uuid === scatter.userData.parentId);
  return parent && isInstanceSource(parent) ? parent : null;
}

/** The surface a Scatter object covers: its picked target, while it has a
 * surface, else its model parent. Nothing inside its own hierarchy can be
 * the target. */
export function scatterTarget(scatter: THREE.Mesh, objects: THREE.Mesh[]): THREE.Mesh | null {
  const surface = scatterSurface(scatter, objects);
  return surface && (!normalizeScatter(scatter.userData.scatter).targetId || surface.geometry.getAttribute('position')?.count) ? surface : null;
}

/** The models copies are made from, which need meshes even where the GPU
 * draws shapes without them (main.ts meshlessModels): every model an
 * instance shows, and the surface each Scatter object is set to cover (one
 * not meshed yet included: it would never be covered). */
export function copiedModels(objects: THREE.Mesh[]): Set<THREE.Mesh> {
  const links = resolveInstanceSources(objects), needed = new Set<THREE.Mesh>();
  for (const mesh of objects) {
    if (isInstance(mesh)) for (const model of instanceModels(mesh, objects, links)) needed.add(model);
    if (mesh.userData.kind === 'scatter') { const target = scatterSurface(mesh, objects); if (target) needed.add(target); }
  }
  return needed;
}

// A small, fast, seeded generator (mulberry32): the same seed, the same layout.
function random(seed: number) {
  let state = (seed >>> 0) || 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Placement = { piece: number; matrix: THREE.Matrix4 };

/**
 * World placements for `pieces` copies on the target surface. `extents` is,
 * per piece, how far it reaches from the Scatter object's origin, which keeps
 * copies clear of each other as `overlap` asks.
 */
export function scatterPlacements(data: ScatterData, target: THREE.BufferGeometry, targetWorld: THREE.Matrix4,
  scatterWorld: THREE.Matrix4, extents: number[]): Placement[] {
  const position = target.getAttribute('position');
  if (!position?.count || !extents.length) return [];
  const index = target.index;
  const triangles = (index ? index.count : position.count) / 3;
  const corner = (t: number, c: number) => index ? index.getX(t * 3 + c) : t * 3 + c;
  const centre = new THREE.Vector3().setFromMatrixPosition(scatterWorld);
  const mirrored = targetWorld.determinant() < 0;
  // Triangles by area (world space), within the radius when one is set.
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), ab = new THREE.Vector3(), ac = new THREE.Vector3();
  const chosen: number[] = [], cumulative: number[] = [];
  let total = 0;
  for (let t = 0; t < triangles; t++) {
    a.fromBufferAttribute(position, corner(t, 0)).applyMatrix4(targetWorld);
    b.fromBufferAttribute(position, corner(t, 1)).applyMatrix4(targetWorld);
    c.fromBufferAttribute(position, corner(t, 2)).applyMatrix4(targetWorld);
    if (data.radius > 0 && ab.copy(a).add(b).add(c).divideScalar(3).distanceTo(centre) > data.radius) continue;
    const area = ab.subVectors(b, a).cross(ac.subVectors(c, a)).length() / 2;
    if (!(area > 0) || !Number.isFinite(area)) continue;
    total += area; chosen.push(t); cumulative.push(total);
  }
  if (!chosen.length) return [];
  const next = random(data.seed);
  const up = new THREE.Vector3(0, 1, 0).transformDirection(scatterWorld);
  const side = new THREE.Vector3(1, 0, 0).transformDirection(scatterWorld);
  const largest = Math.max(...extents) * data.scaleMax * (1 + data.stretch);
  // Accepted copies in a grid of cells as large as the largest copy, so the
  // spacing check only looks at neighbouring cells.
  const cell = Math.max(largest * 2, 1e-9);
  const grid = new Map<string, { at: THREE.Vector3; reach: number }[]>();
  const key = (p: THREE.Vector3, dx = 0, dy = 0, dz = 0) =>
    `${Math.floor(p.x / cell) + dx},${Math.floor(p.y / cell) + dy},${Math.floor(p.z / cell) + dz}`;
  const placements: Placement[] = [];
  const normal = new THREE.Vector3(), point = new THREE.Vector3(), axis = new THREE.Vector3(), tangent = new THREE.Vector3();
  const attempts = data.count * (data.overlap >= 1 ? 1 : 30);
  for (let attempt = 0; attempt < attempts && placements.length < data.count; attempt++) {
    // A point on a triangle chosen by area.
    const pick = next() * total;
    let lo = 0, hi = cumulative.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cumulative[mid] < pick) lo = mid + 1; else hi = mid; }
    const t = chosen[lo];
    a.fromBufferAttribute(position, corner(t, 0)).applyMatrix4(targetWorld);
    b.fromBufferAttribute(position, corner(t, 1)).applyMatrix4(targetWorld);
    c.fromBufferAttribute(position, corner(t, 2)).applyMatrix4(targetWorld);
    let u = next(), v = next();
    if (u + v > 1) { u = 1 - u; v = 1 - v; }
    point.copy(a).addScaledVector(ab.subVectors(b, a), u).addScaledVector(ac.subVectors(c, a), v);
    normal.crossVectors(ab, ac).normalize();
    if (mirrored) normal.negate();
    // The piece, its size and its reach.
    const piece = Math.min(extents.length - 1, Math.floor(next() * extents.length));
    const size = data.scaleMin + (data.scaleMax - data.scaleMin) * next();
    const stretch = [0, 1, 2].map(() => 1 + (next() * 2 - 1) * data.stretch);
    const reach = extents[piece] * size * Math.max(...stretch);
    const spin = (next() - .5) * data.spin * Math.PI / 180;
    const lean = next() * data.tilt * Math.PI / 180, leanAround = next() * Math.PI * 2;
    if (data.overlap < 1) {
      const clear = (reach: number, other: { at: THREE.Vector3; reach: number }) =>
        point.distanceTo(other.at) >= (reach + other.reach) * (1 - data.overlap);
      let free = true;
      for (let dx = -1; dx <= 1 && free; dx++) for (let dy = -1; dy <= 1 && free; dy++) for (let dz = -1; dz <= 1 && free; dz++) {
        for (const other of grid.get(key(point, dx, dy, dz)) ?? []) if (!clear(reach, other)) { free = false; break; }
      }
      if (!free) continue;
      const list = grid.get(key(point)) ?? [];
      list.push({ at: point.clone(), reach }); grid.set(key(point), list);
    }
    // Up: between the Scatter object's up and the surface normal; then lean.
    const direction = up.clone().lerp(normal, data.align);
    if (direction.lengthSq() < 1e-12) direction.copy(normal);
    direction.normalize();
    tangent.copy(side).addScaledVector(direction, -side.dot(direction));
    if (tangent.lengthSq() < 1e-8) tangent.set(1, 0, 0).addScaledVector(direction, -direction.x);
    if (tangent.lengthSq() < 1e-8) tangent.set(0, 0, 1).addScaledVector(direction, -direction.z);
    tangent.normalize();
    axis.copy(tangent).applyAxisAngle(direction, leanAround);
    const lift = point.clone().addScaledVector(direction, data.lift);
    const rotation = new THREE.Quaternion().setFromAxisAngle(axis, lean)
      .multiply(new THREE.Quaternion().setFromAxisAngle(direction, spin))
      .multiply(new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(
        tangent, direction, new THREE.Vector3().crossVectors(tangent, direction))));
    const matrix = new THREE.Matrix4().compose(lift, rotation, new THREE.Vector3(size * stretch[0], size * stretch[1], size * stretch[2]));
    placements.push({ piece, matrix });
  }
  return placements;
}

/** How far a piece reaches from the Scatter object's origin. */
export function pieceExtent(geometry: THREE.BufferGeometry, pieceWorld: THREE.Matrix4, scatterWorld: THREE.Matrix4): number {
  if (!geometry.boundingSphere) geometry.computeBoundingSphere();
  const sphere = geometry.boundingSphere;
  if (!sphere || !Number.isFinite(sphere.radius)) return 0;
  const relative = scatterWorld.clone().invert().multiply(pieceWorld);
  const centre = sphere.center.clone().applyMatrix4(relative);
  return centre.length() + sphere.radius * relative.getMaxScaleOnAxis();
}
