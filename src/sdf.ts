import * as THREE from 'three';
import { retireGeometry } from './geometry-leases';
import { sdfDistanceScale } from './sdf-distance';
export { sdfDistanceScale } from './sdf-distance';
import { MAX_DECIMATION_TRIANGLES } from './sdf-decimate';
import { finishTriangles, type Finished, type FinishOwner } from './geometry-core';
import { sdfGeometry } from './sdf-buffers';
import { FIELD_RESULT, type SDFDeformation, type SDFDescriptor, type SDFJob, type SDFRunner } from './sdf-job';
import { volumeDescriptor, retainVolumeResult, volumeSourcePositions } from './volume-source';
import type { Softened } from './thin-shape';
import { sourceGeometry } from './modifiers';
import { isCage, isGridShape, smoothLight } from './grid-shape';
import { cageAwaited, cageBounds, cageWaiting } from './cage-volumes';
import { cageSurfaceFailure, cagesSent } from './cage-surface';
import { instanceModels, isInstance, resolveInstanceSources } from './instances';
import { cageFormless, formlessSaid, isObjectHidden, isObjectVisible } from './object-visibility';
import { parentOf } from './hierarchy';
import { isCurve } from './modifier-objects';
import type { CurveData } from './curve-geometry';
import { deformationDescriptor, deformers, latticeReach, scopedModifiers } from './sdf-deformation';
import { SDF_SHAPES, absorbedPrimitive, primitiveBounds, primitiveDistance, primitiveParameters, primitiveRecord, SDF_SHAPE_RECORD, normalizePrimitiveParameters, type PlacedParameters,
  type SDFPrimitiveParameters } from './sdf-primitives';
import { MAX_SHELL_WALL, MIN_SCOPE_LENGTH, sdfAssemblies, sdfAssemblyReaches, sdfPiecePaths, sdfPiecesApart, sdfScopeEncode, sdfScopeGroups, sdfScopeReaches, sdfShells, type SDFAssembly, type SDFShell } from './sdf-scope';
import { inUpdatePass, passMemo } from './update-pass';
import { buildLayers, canSpread, finishLayers, joinFinished, latticeCells, layerWork, LIMIT_MESSAGE, setAssemblies, splitLayers, SPREAD_CELLS, type LayerHelpers,
  type LayersRequest } from './sdf-layers';
import type { PreviewSource, PreviewVolume } from './sdf-raymarch';
import { deformationReach, PREVIEW_WARPS } from './sdf-warp';
export type { SDFShape } from './sdf-primitives';

// Same order as localeCompare without arguments, without per-call setup.
const collator = new Intl.Collator();
export const SDF_OPERATIONS = ['union', 'subtract', 'intersect'] as const;
// `wall`: an additive SDF hollowed by itself, to a wall this thick inside
// its surface (a shell of one, sdf-scope.ts); absent, it is solid.
// `hardCut` (a Subtract) and `hardEdge` (an Intersect, the Inspector's Hard
// edge): a cut with no blend, after the form's own blends and cuts (operations
// 3 and 4 in the records). Each is read only on its own operation, so a plug
// a Slice made, whose Intersect carries the hard cut it was copied from,
// stays as it was until Hard edge is ticked (docs/hard-edge-cutter.md).
export type SDFParameters = { blend: number; operation: typeof SDF_OPERATIONS[number]; hardCut?: boolean; hardEdge?: boolean; wall?: number } & SDFPrimitiveParameters;
export const DEFAULT_SDF: SDFParameters = { blend: .25, operation: 'union' };
/** What a new shape is made with: a Blend of 6 mm (Esper is millimetres; DEFAULT_SDF's is what a file leaves out). */
export const NEW_SDF: SDFParameters = { blend: 6, operation: 'union' };
// fastDrag: drag previews of primitives skip crease sharpening (rims and
// corners turn crisp when the drag ends) for faster updates.
export type SDFMeshing = { resolution: number; decimation: number; fastDrag?: boolean };
type LiveQuality = SDFMeshing & { interactive?: number };
// Drag-preview coarsening levels (see recordDragUpdate); 1 is a fast
// scene's full drag-preview resolution.
const DRAG_LEVELS = [1, 1.5, 2, 2.5, 3];
// A group whose settled update took under this many milliseconds drags at
// its settled quality: every drag update is the final result, so nothing
// changes on release. Above EXACT_DRAG_LIMIT_MS during a drag it falls back
// to the preview levels until the next drag.
const EXACT_DRAG_MS = 40, EXACT_DRAG_LIMIT_MS = 45;
export const DEFAULT_SDF_MESHING: SDFMeshing = { resolution: 2, decimation: 0 };
export function normalizeSDFMeshing(value: Partial<SDFMeshing> = {}): SDFMeshing {
  return {
    resolution: Number.isFinite(value.resolution) ? THREE.MathUtils.clamp(Math.round(value.resolution!), 1, 4) : DEFAULT_SDF_MESHING.resolution,
    decimation: Number.isFinite(value.decimation) ? THREE.MathUtils.clamp(value.decimation!, 0, .9) : 0,
    ...(value.fastDrag === true ? { fastDrag: true } : {}),
  };
}
export function isSDF(object: THREE.Mesh): boolean {
  return isGridShape(object) || SDF_SHAPES.some(shape => object.userData.kind === `sdf-${shape}`);
}
export function normalizeSDF(value: Partial<SDFParameters> = {}): SDFParameters {
  const operation = SDF_OPERATIONS.includes(value.operation!) ? value.operation! : 'union';
  // (A wall within what a project keeps, as a shell's: normalizeShellSDF.)
  const wall = operation === 'union' && typeof value.wall === 'number' && Number.isFinite(value.wall) && value.wall > 0
    ? Math.min(MAX_SHELL_WALL, Math.max(MIN_SCOPE_LENGTH, value.wall)) : 0;
  return { blend: Number.isFinite(value.blend) ? THREE.MathUtils.clamp(value.blend!, 0, 1000) : DEFAULT_SDF.blend,
    operation,
    ...normalizePrimitiveParameters(value), ...(value.hardCut === true ? { hardCut: true } : {}), ...(value.hardEdge === true && operation === 'intersect' ? { hardEdge: true } : {}),
    ...(wall ? { wall } : {}) };
}
export function sdfSeed(): THREE.BufferGeometry {
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([], 3))
    .setAttribute('normal', new THREE.Float32BufferAttribute([], 3));
}

export interface SDFWasm {
  memory: WebAssembly.Memory;
  sdf_alloc(count: number): number;
  sdf_free(pointer: number, count: number): void;
  sdf_build(input: number, count: number, bounds: number, step: number): number;
  sdf_build_shapes?(input: number, count: number, contour: number, contourCount: number, bounds: number, step: number): number;
  sdf_mesh_samples(values: number, nx: number, ny: number, nz: number, bounds: number): number;
  sdf_result_count(): number;
  sdf_result_status?(): number;
  sdf_set_sharpening?(enabled: number): void;
  // Builds that leave Esper (SDFJob.outgoing) on, others off (rust/src/sdf.rs).
  sdf_set_export?(enabled: number): void;
  sdf_set_assemblies?(input: number, count: number): number;
  sdf_evaluate_points?(input: number, count: number, contour: number, contourCount: number, points: number, pointCount: number): number;
  sdf_result_free(pointer: number, count: number): void;
}


// `groups`: its group path for grouped cutters; `assemblies` and `shells`:
// the assemblies and shells holding it, outermost first (see sdf-scope.ts);
// `reach`: for the GPU display's groups, how far its deformers can move it
// (its bounds grown by that much). `primitive`: its sizes as its record
// takes them, in the space `inverse` leads to: its own, or for one scaled
// unevenly along its own axes a rigid frame with the scale in its sizes
// (sdf-primitives.ts absorbedPrimitive; `absorbed`), where its distance is
// true and a wall cut from it even. `frame`: from that space to the world
// (the object's own matrix unless absorbed).
type Shape = { mesh: THREE.Mesh; inverse: THREE.Matrix4; localBounds: THREE.Box3; bounds: THREE.Box3; blend: number; scale: number; kind: number; operation: number;
  primitive: PlacedParameters; absorbed: boolean; frame: THREE.Matrix4;
  groups?: string[]; assemblies?: SDFAssembly[]; shells?: SDFShell[]; reach?: number };
// A shape with a surface of its own: additive, and in no assembly (an
// assembly's shapes only cut).
const solid = (entry: Shape) => entry.operation === 0 && !entry.assemblies?.length;
// A fresh entry each call (callers set its groups); its pose and bounds are
// worked out once per update pass (update-pass.ts) and never modified.
function shape(mesh: THREE.Mesh): Shape | null {
  const known = passMemo('sdf-shape', mesh, () => placed(mesh));
  return known && { ...known };
}
function placed(mesh: THREE.Mesh): Shape | null {
  mesh.updateWorldMatrix(true, false);
  const matrix = mesh.matrixWorld;
  if (!matrix.elements.every(Number.isFinite) || Math.abs(matrix.determinant()) < 1e-15) return null;
  const kind = SDF_SHAPES.findIndex(shape => mesh.userData.kind === `sdf-${shape}`);
  const absorbed = kind >= 0 ? absorbedPrimitive(mesh.userData.kind, mesh.userData.sdf, matrix) : null;
  const frame = absorbed?.matrix ?? matrix, primitive: PlacedParameters = absorbed?.parameters ?? mesh.userData.sdf;
  const localBounds = isCage(mesh) ? cageBounds(mesh) : isGridShape(mesh)
    ? (sourceGeometry(mesh).boundingBox ?? (sourceGeometry(mesh).computeBoundingBox(), sourceGeometry(mesh).boundingBox!)).clone()
    : primitiveBounds(mesh.userData.kind, primitive);
  const bounds = localBounds.clone().applyMatrix4(frame);
  const inverse = frame.clone().invert();
  const parameters = normalizeSDF(mesh.userData.sdf);
  return { mesh, kind, localBounds, bounds, inverse, blend: parameters.blend, operation: sdfOperationCode(parameters),
    scale: absorbed ? 1 : sdfDistanceScale(inverse), primitive, absorbed: !!absorbed, frame };
}

/** A shape's operation as the records give it: 0 add, 1 subtract, 2 intersect, 3 a hard subtract, 4 a hard intersect. */
export function sdfOperationCode(parameters: Pick<SDFParameters, 'operation' | 'hardCut' | 'hardEdge'>): number {
  return parameters.operation === 'subtract' && parameters.hardCut ? 3 : parameters.operation === 'intersect' && parameters.hardEdge ? 4
    : SDF_OPERATIONS.indexOf(parameters.operation);
}

function expandedBounds(shape: Shape, distance: number) {
  // The distance estimate uses minimum scale, so a blend can extend farther
  // along stretched axes. Expand in local space before applying the affine pose.
  const box = shape.localBounds.clone().expandByScalar(distance / shape.scale).applyMatrix4(shape.frame);
  return shape.reach ? box.expandByScalar(shape.reach) : box;
}

// A worker's meshes carry the group paths and assemblies their descriptors
// brought; scene meshes find theirs from `hierarchy` (every scene object).
function scopeGroups(meshes: THREE.Mesh[], hierarchy: THREE.Mesh[]) {
  return meshes.some(mesh => Array.isArray(mesh.userData.sdfGroups))
    ? new Map(meshes.flatMap(mesh => Array.isArray(mesh.userData.sdfGroups) ? [[mesh, mesh.userData.sdfGroups as string[]] as const] : []))
    : sdfScopeGroups(meshes, hierarchy);
}
function assembliesOf(meshes: THREE.Mesh[], hierarchy: THREE.Mesh[]) {
  return meshes.some(mesh => Array.isArray(mesh.userData.sdfAssemblies))
    ? new Map(meshes.flatMap(mesh => Array.isArray(mesh.userData.sdfAssemblies) ? [[mesh, mesh.userData.sdfAssemblies as SDFAssembly[]] as const] : []))
    : sdfAssemblies(meshes, hierarchy);
}
function shellsOf(meshes: THREE.Mesh[], hierarchy: THREE.Mesh[]) {
  return meshes.some(mesh => Array.isArray(mesh.userData.sdfShells))
    ? new Map(meshes.flatMap(mesh => Array.isArray(mesh.userData.sdfShells) ? [[mesh, mesh.userData.sdfShells as SDFShell[]] as const] : []))
    : sdfShells(meshes, hierarchy);
}

// Whether a shape that cuts (a cutter, or a shape in an assembly) reaches an
// additive shape: a grouped cutter reaches its group, an assembly the group
// it is scoped to (sdf-scope.ts).
function cuts(cutting: Shape, member: Shape) {
  return cutting.assemblies?.length ? sdfAssemblyReaches(cutting.assemblies[0].scope, member.groups) : sdfScopeReaches(cutting.groups, member.groups);
}

// What bounds a solid's share of a piece of a Slice it stands in (for
// `piecesApart`): each plain cutter whose group is that piece or lies within
// it on the solid's path. One that keeps (Intersect) holds the piece's
// material inside it; one that takes away (Subtract, rounded or not), outside
// it. Neither reaches a shape outside the piece. A bent solid or cutter is
// left unjudged.
type PieceLimit = { piece: string; cutter: Shape; keeps: boolean };
function pieceLimits(entry: Shape, cutting: Shape[]): PieceLimit[] {
  if (entry.reach) return [];
  return sdfPiecePaths(entry.groups).flatMap(({ piece, inner }) => cutting.flatMap(cutter => {
    if (cutter.assemblies?.length || cutter.reach || !cutter.groups?.length || !inner.includes(cutter.groups[0])) return [];
    const keeps = cutter.operation === 2 || cutter.operation === 4, takes = cutter.operation === 1 || cutter.operation === 3;
    return keeps || takes ? [{ piece, cutter, keeps }] : [];
  }));
}
// The corners of a box, or of a shape's own box in its pose.
const cornersOf = (box: THREE.Box3, matrix?: THREE.Matrix4) => [0, 1, 2, 3, 4, 5, 6, 7].map(i => {
  const corner = new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
  return matrix ? corner.applyMatrix4(matrix) : corner;
});
// Whether a box can meet a cutter: its own box in its pose, a slanted box,
// against the box, by separating axes (none separates: they may meet).
function meetsCutter(box: THREE.Box3, cutter: Shape): boolean {
  const ours = cornersOf(box), theirs = cornersOf(cutter.localBounds, cutter.frame);
  const edges = [1, 2, 4].map(i => theirs[i].clone().sub(theirs[0]));
  const world = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];
  const axes = [...world, edges[0].clone().cross(edges[1]), edges[1].clone().cross(edges[2]), edges[2].clone().cross(edges[0]),
    ...world.flatMap(axis => edges.map(edge => axis.clone().cross(edge)))];
  return axes.every(axis => {
    if (axis.lengthSq() < 1e-24) return true;
    const span = (points: THREE.Vector3[]) => points.reduce(([low, high], point) => { const at = point.dot(axis); return [Math.min(low, at), Math.max(high, at)]; }, [Infinity, -Infinity]);
    const [a, b] = span(ours), [c, d] = span(theirs);
    return !(b < c || d < a);
  });
}
// Whether a box lies wholly inside a cutter whose solid is convex (a box, a
// ball, a cylinder or cone swept the whole way round): every corner inside
// its own distance. Any other cutter: not told.
function withinCutter(box: THREE.Box3, cutter: Shape): boolean {
  const kind = cutter.mesh.userData.kind as string;
  const convex = ['sdf-cube', 'sdf-sphere'].includes(kind) || (['sdf-cylinder', 'sdf-cone'].includes(kind) && (normalizePrimitiveParameters(cutter.primitive).sweep ?? 360) >= 360);
  return convex && cornersOf(box).every(corner => { corner.applyMatrix4(cutter.inverse); return primitiveDistance(kind, corner.x, corner.y, corner.z, cutter.primitive) < 0; });
}

// Solids that can touch, each component with the shapes that cut it (a
// grouped cutter only the components holding part of its group, an
// assembly's shapes those its assembly reaches). Cutting shapes never create
// a huge empty sampling grid or connect otherwise distant solids.
// `piecesApart`: two pieces of one Slice are not joined by touching each
// other, only through another shape that touches both (what Export STL
// writes as solids of their own: export-selection.ts). A shape outside a
// piece is judged against it by the piece's own reach, the box narrowed by
// the piece's cutters (pieceLimits): a handle blended into one half joins
// that half alone. Where that cannot be told, by the box, as drawn.
function connected(shapes: Shape[], piecesApart = false): Shape[][] {
  const cutting = shapes.filter(entry => !solid(entry)), solids = shapes.filter(solid);
  const limits = piecesApart ? new Map(solids.map(entry => [entry, pieceLimits(entry, cutting)] as const)) : null;
  // Each shape's bounds grown by a blend, built once rather than per pair tested.
  const grown = new Map<Shape, Map<number, THREE.Box3>>();
  const reach = (entry: Shape, k: number) => {
    let boxes = grown.get(entry);
    if (!boxes) grown.set(entry, boxes = new Map());
    let box = boxes.get(k);
    if (!box) boxes.set(k, box = expandedBounds(entry, k));
    return box;
  };
  const touch = (a: Shape, b: Shape) => {
    const k = Math.max(a.blend, b.blend);
    return (reach(a, k).intersectsBox(b.bounds) || reach(b, k).intersectsBox(a.bounds)) && !(limits && (beyond(a, b, k) || beyond(b, a, k)));
  };
  // Whether `other`, outside a piece `own` stands in, stays beyond that
  // piece's reach: its box grown by the blend clear of a cutter that keeps
  // the piece, or wholly inside one that takes it away.
  const beyond = (own: Shape, other: Shape, k: number) => !other.reach && limits!.get(own)!.some(limit => !other.groups?.includes(limit.piece)
    && (limit.keeps ? !meetsCutter(reach(other, k), limit.cutter) : withinCutter(reach(other, k), limit.cutter)));
  // Solids that touch join one component (union-find). Candidate pairs come
  // from a sweep along x over each solid's bounds grown by the largest blend,
  // which holds every pair that touches, so far apart solids are never tested.
  const root = solids.map((_, i) => i);
  const find = (i: number): number => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; };
  const widest = solids.reduce((largest, entry) => Math.max(largest, entry.blend), 0);
  const boxes = solids.map(entry => reach(entry, widest)), active: number[] = [];
  for (const i of solids.map((_, i) => i).sort((a, b) => boxes[a].min.x - boxes[b].min.x)) {
    const box = boxes[i];
    for (let j = active.length - 1; j >= 0; j--) if (boxes[active[j]].max.x < box.min.x) active.splice(j, 1);
    for (const j of active) {
      const other = boxes[j];
      if (other.max.y < box.min.y || box.max.y < other.min.y || other.max.z < box.min.z || box.max.z < other.min.z) continue;
      if (find(i) !== find(j) && touch(solids[i], solids[j]) && !(piecesApart && sdfPiecesApart(solids[i].groups, solids[j].groups))) root[find(i)] = find(j);
    }
    active.push(i);
  }
  // In the order the step-by-step merge gave them: by each component's last
  // solid in the shapes' order, members by id.
  const members = new Map<number, Shape[]>();
  solids.forEach((entry, i) => { const key = find(i); members.set(key, [...members.get(key) ?? [], entry]); });
  const last = (group: Shape[]) => solids.indexOf(group[group.length - 1]);
  const components = [...members.values()].sort((a, b) => last(a) - last(b));
  return components.map(group => [...group.sort((a, b) => collator.compare(a.mesh.uuid, b.mesh.uuid)),
    ...cutting.filter(entry => group.some(member => cuts(entry, member)))]);
}

/**
 * Components whose lattices bend their finished surface instead of each
 * shape before it blends, with the shapes that take part (cutters that
 * cannot reach them left out). Every additive shape in such a component has
 * the same lattices (no Field: one is often used to push a shape into
 * another), the cutters reaching it have them too, and nothing else is
 * within reach once bent (bounds grown by the farthest any cage point
 * moved). A lattice maps space one to one, so the surface is the same;
 * bending it is a mesh operation (modifiers.ts) that keeps pace with a drag,
 * gives the same result while dragging and settled, and cannot tear a shape
 * apart. Otherwise the worker bends each shape first, which takes far longer.
 */
function bentWhole(components: Shape[][], shapes: Shape[], context: THREE.Mesh[]): { component: Shape[]; members: Shape[] }[] {
  const keys = new Map<THREE.Mesh, string>(), reaches = new Map<string, number>();
  const key = (mesh: THREE.Mesh) => {
    let value = keys.get(mesh);
    if (value === undefined) {
      const stack = isGridShape(mesh) ? null : deformers(mesh, context);
      value = !stack || stack.some(modifier => modifier.userData.kind !== 'lattice') ? '!' : stack.map(modifier => modifier.uuid).join(' ');
      if (stack && value !== '!' && !reaches.has(value)) reaches.set(value, stack.reduce((sum, lattice) => sum + latticeReach(lattice), 0));
      keys.set(mesh, value);
    }
    return value;
  };
  // Bounds grown by a blend, once per shape and blend rather than per pair.
  const grown = new Map<Shape, Map<number, THREE.Box3>>();
  const grownBy = (entry: Shape, k: number) => {
    let boxes = grown.get(entry);
    if (!boxes) grown.set(entry, boxes = new Map());
    let box = boxes.get(k);
    if (!box) boxes.set(k, box = expandedBounds(entry, k));
    return box;
  };
  const near = (a: Shape, b: Shape, reach: number) => {
    const k = Math.max(a.blend, b.blend);
    return grownBy(a, k).clone().expandByScalar(reach).intersectsBox(b.bounds) || grownBy(b, k).intersectsBox(a.bounds.clone().expandByScalar(reach));
  };
  // Intersections always apply, an assembly's by its outermost assembly.
  const always = (entry: Shape) => entry.assemblies?.length ? entry.assemblies[0].operation === 'intersect' : entry.operation === 2 || entry.operation === 4;
  const blocked = new Set<string>(), candidates: { component: Shape[]; members: Shape[]; key: string }[] = [];
  for (const component of components) {
    const additives = component.filter(solid), found = new Set(additives.map(entry => key(entry.mesh)));
    const shared = found.size === 1 ? [...found][0] : '', reach = reaches.get(shared) ?? 0;
    // Without one set of lattices shared by its solids it cannot be bent whole.
    if (shared === '' || shared === '!') { for (const entry of component) blocked.add(key(entry.mesh)); continue; }
    // A cut matters where it meets a bent shape; an assembly that does takes
    // part whole, since its shapes blend into one.
    const meets = component.filter(entry => !solid(entry) && (always(entry) || additives.some(shape => near(shape, entry, reach))));
    const assemblies = new Set(meets.flatMap(entry => entry.assemblies?.length ? [entry.assemblies[0].id] : []));
    const relevant = component.filter(entry => meets.includes(entry) || !!entry.assemblies?.length && assemblies.has(entry.assemblies[0].id));
    const closed = relevant.every(entry => key(entry.mesh) === shared)
      && !shapes.some(other => solid(other) && !component.includes(other) && additives.some(shape => near(shape, other, reach)));
    if (closed) candidates.push({ component, members: [...additives, ...relevant], key: shared });
    else for (const entry of component) blocked.add(key(entry.mesh));
  }
  return candidates.filter(candidate => !blocked.has(candidate.key));
}

// The most shapes one connected group can hold, its cutters among them
// (rust/src/sdf.rs MAX_OBJECTS). Rust refuses more without saying why, which
// read as a sampling limit whose advice (lower the detail) would not help.
export const MAX_SDF_SHAPES = 256;
function withinShapeLimit(group: Shape[]) {
  if (group.length > MAX_SDF_SHAPES) throw new Error(`At most ${MAX_SDF_SHAPES} shapes can meet in one connected SDF shape (this one has ${group.length}). Move some of them apart, or use fewer.`);
}

// A converted mesh rounded first (Smooth, smooth-source.ts) is converted from
// its rounded triangles, which reach past its own mesh's box (a coarse
// ball's by 7% on each side): its box takes theirs in, as the
// worker's does (volume.ts prepare), so the GPU display draws all of it and
// groups it with what it reaches, as the worker groups them. Null where its
// triangles are its own (Smooth off, or a mesh dense enough already) or hold
// nothing more. The box of an array, once (the same array every pass).
const roundedBoxes = new WeakMap<Float32Array, THREE.Box3>();
function roundedBounds(entry: Shape): THREE.Box3 | null {
  if (entry.mesh.userData.kind !== 'sdf-volume') return null;
  const positions = volumeSourcePositions(entry.mesh);
  if (positions === volumeSourcePositions(entry.mesh, false)) return null;
  let box = roundedBoxes.get(positions);
  if (!box) {
    box = new THREE.Box3();
    const point = new THREE.Vector3();
    for (let i = 0; i + 2 < positions.length; i += 3) {
      point.fromArray(positions, i);
      if (Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z)) box.expandByPoint(point);
    }
    roundedBoxes.set(positions, box);
  }
  return entry.localBounds.containsBox(box) ? null : entry.localBounds.clone().union(box);
}

// Shapes with their group paths and assemblies, in a stable order.
function shapesOf(objects: THREE.Mesh[], hierarchy: THREE.Mesh[]) {
  const shapes = objects.filter(isSDF).map(shape).filter((entry): entry is Shape => entry !== null);
  shapes.sort((a, b) => collator.compare(a.mesh.uuid, b.mesh.uuid));
  const meshes = shapes.map(entry => entry.mesh), groups = scopeGroups(meshes, hierarchy), assemblies = assembliesOf(meshes, hierarchy);
  const shells = shellsOf(meshes, hierarchy);
  for (const entry of shapes) {
    const path = groups.get(entry.mesh), above = assemblies.get(entry.mesh), shelled = shells.get(entry.mesh);
    if (path) entry.groups = path;
    if (above?.length) entry.assemblies = above;
    if (shelled?.length) entry.shells = shelled;
    const rounded = roundedBounds(entry);
    if (rounded) { entry.localBounds = rounded; entry.bounds = rounded.clone().applyMatrix4(entry.frame); }
  }
  return shapes;
}

/** The field of `models` (every scene object in `hierarchy`, for their
 * groups, assemblies and shells) at world points, xyz each, as the mesher
 * evaluates it: each connected group on its own, its shapes in the mesher's
 * order (sdfGroups), and the least of the groups' values (a blend far away
 * rounds nothing here, and a group's cutting shapes fold after its solids
 * whatever their ids). For Panels (panels.ts), which look for where a form's
 * wall is and which pieces hold material. Null where it cannot be evaluated
 * here: a converted mesh or a bent shape among them (their distances come
 * from the worker), or a module without the export. */
export function sdfFieldAt(wasm: SDFWasm, models: THREE.Mesh[], hierarchy: THREE.Mesh[]): ((points: Float32Array) => Float32Array) | null {
  if (!wasm.sdf_evaluate_points) return null;
  const shapes = shapesOf(models, hierarchy);
  if (!shapes.some(solid) || shapes.some(entry => isGridShape(entry.mesh) || !!deformationDescriptor(entry.mesh, hierarchy)?.length)) return null;
  const groups = sdfGroups(models, models, hierarchy).map(group => {
    const encoded = sdfScopeEncode(group.map(entry => ({ groups: entry.groups, operator: entry.operation !== 0, assemblies: entry.assemblies, shells: entry.shells })));
    const records: number[] = [], contour: number[] = [];
    for (const [i, entry] of group.entries()) {
      const packed = primitiveRecord(entry.mesh.userData.kind, entry.primitive, entry.operation, entry.blend, entry.scale,
        entry.inverse.elements, contour.length / 2, encoded.masks[i]);
      records.push(...packed.row); contour.push(...packed.contour);
    }
    return { group, assemblies: encoded.assemblies, head: Float32Array.from([...records, ...contour]), records: records.length, contour: contour.length / 2 };
  });
  return points => {
    const count = points.length / 3;
    let least: Float32Array | undefined;
    for (const { group, assemblies, head, records, contour } of groups) {
      withinShapeLimit(group);
      const data = new Float32Array(head.length + points.length);
      data.set(head); data.set(points, head.length);
      const pointer = wasm.sdf_alloc(data.length);
      if (!pointer) throw new Error('Rust could not allocate the field\'s points');
      try {
        new Float32Array(wasm.memory.buffer, pointer, data.length).set(data);
        setAssemblies(wasm, assemblies);
        const result = wasm.sdf_evaluate_points!(pointer, group.length, pointer + records * 4, contour, pointer + head.length * 4, count);
        const floats = wasm.sdf_result_count();
        if (!result || floats !== count) throw new Error('The field could not be evaluated there.');
        try {
          const values = new Float32Array(wasm.memory.buffer, result, floats);
          if (!least) least = values.slice();
          else for (let i = 0; i < count; i++) if (values[i] < least[i]) least[i] = values[i];
        } finally { wasm.sdf_result_free(result, floats); }
      } finally { wasm.sdf_free(pointer, data.length); }
    }
    return least ?? new Float32Array(count).fill(Infinity);
  };
}

/** The world box of the SDF solids among `meshes` (additive shapes, as
 * placed for meshing); empty with none. */
export function sdfSolidBounds(meshes: THREE.Mesh[]): THREE.Box3 {
  const box = new THREE.Box3();
  for (const mesh of meshes) {
    if (!isSDF(mesh) || normalizeSDF(mesh.userData.sdf).operation !== 'union') continue;
    const entry = shape(mesh);
    if (entry) box.union(entry.bounds);
  }
  return box;
}

/** The SDFs among `models` whose lattices bend their finished surface (see
 * bentWhole). `cutter`: a Split's (sdf-slice.ts), which cuts them as meshSDF
 * adds it, a hard cut at the top level: a bent shape it meets is bent whole
 * only when the same lattices bend it too, and it is then among them. */
export function sdfBentWhole(models: THREE.Mesh[], context: THREE.Mesh[], hierarchy: THREE.Mesh[] = context, cutter?: THREE.Mesh): Set<THREE.Mesh> {
  // Only a lattice bends a finished surface: without one there is nothing to find.
  if (!models.some(mesh => !isGridShape(mesh) && deformers(mesh, context).some(modifier => modifier.userData.kind === 'lattice'))) return new Set();
  const shapes = shapesOf(models, hierarchy), cut = cutter && shape(cutter);
  if (cut) shapes.push({ ...cut, operation: 3, blend: 0 });
  return new Set(bentWhole(connected(shapes), shapes, context).flatMap(entry => entry.members.map(shape => shape.mesh)));
}

// Disconnected shapes get separate grids. Distant copies cannot reduce the
// sampling resolution or allocate a grid across a mostly empty installation.
// `hierarchy` is every scene object, for grouped cutters' parents.
// `volumesApart`: converted meshes, whose bounds are known here, join their
// components as any shape does (the GPU display's groups), rather than
// sending everything as one request the worker partitions. `bentApart`
// does the same for bent shapes, by their bounds grown as far as their
// deformers can move them (the GPU display's groups too). `piecesApart`:
// the pieces of a Slice that touch only each other are groups of their own
// (connected).
export function sdfGroups(objects: THREE.Mesh[], context: THREE.Mesh[] = objects, hierarchy: THREE.Mesh[] = context, volumesApart = false,
  bentApart = false, piecesApart = false): Shape[][] {
  const shapes = shapesOf(objects, hierarchy);
  if (bentApart) for (const entry of shapes) {
    const reach = (deformationDescriptor(entry.mesh, context) ?? []).reduce((sum, deformation) => sum + deformationReach(deformation), 0);
    if (reach > 0) { entry.reach = reach; entry.bounds = entry.bounds.clone().expandByScalar(reach); }
  }
  const components = connected(shapes, piecesApart);
  if (bentApart) return components;
  const bent = bentWhole(components, shapes, context);
  const apart = new Set(bent.flatMap(entry => entry.members)), whole = new Set([...apart].map(entry => entry.mesh));
  const separate = bent.map(entry => entry.members), plain = components.filter(component => !bent.some(entry => entry.component === component));
  const bentFirst = (entry: Shape) => (!volumesApart && isGridShape(entry.mesh))
    || !whole.has(entry.mesh) && !!deformationDescriptor(entry.mesh, context)?.length;
  if (!shapes.some(bentFirst)) return [...separate, ...plain];
  // Deformed operand bounds are known inside the worker. Submit one request
  // for everything not bent whole; the evaluator partitions its actual bounds.
  return [...separate, shapes.filter(entry => !apart.has(entry))];
}

// A ball's middle and radius in world units, where its distance is a true one: a sphere scaled alike every way (one
// scaled unevenly is evaluated as an ellipsoid: absorbedPrimitive), not slanted, not bent. Null for any other shape.
function trueBall(entry: Shape): { centre: THREE.Vector3; radius: number } | null {
  if (entry.mesh.userData.kind !== 'sdf-sphere' || entry.absorbed || entry.reach) return null;
  const e = entry.frame.elements, columns = [0, 4, 8].map(i => new THREE.Vector3(e[i], e[i + 1], e[i + 2])), [sx, sy, sz] = columns.map(column => column.length());
  const alike = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(a, b);
  if (!(sx > 0) || !alike(sx, sy) || !alike(sx, sz) || [[0, 1], [0, 2], [1, 2]].some(([a, b]) => Math.abs(columns[a].dot(columns[b])) > 1e-6 * sx * sx)) return null;
  return { centre: new THREE.Vector3(e[12], e[13], e[14]), radius: primitiveParameters('sdf-sphere', entry.primitive).radius * sx };
}

/**
 * Whether a cutter cuts a solid, as the mesher folds them (rust/src/sdf.rs scoped_group), for Bake SDF's refusal
 * (main-bake.ts cutsTaken): 'no' where it cannot, 'yes' where it does, 'may' where boxes alone cannot tell. `models`: the
 * shapes that take part (the solids as though shown, and the cutters that cut); `hierarchy`: every scene object;
 * `stays`: the cutters that go on cutting (one that is hidden too can hide nothing a cutter hidden with it cut).
 * A cut reaches past its cutter's surface by the Blend it is made with: none for a hard one, else the larger of the
 * cutter's own (its cutting null's, for a shape in one) and the Blend its group folds, the largest of the solids in its
 * scope that make one form with the solid (connected). (The review of 19 December: a cutter of Blend 0 among shapes of
 * Blend 10 mm bit a neighbour up to 10 mm past its own surface, where its box was grown by its own Blend alone.)
 * Within that reach it changes the form where the solid's surface is, or its fillet with another shape of its form,
 * within the largest Blend of that form. So it is judged by boxes grown by those Blends in each shape's own frame (as
 * connected() grows them): apart, 'no'; else 'may'. Two balls (scaled alike every way, not bent; the solid with no wall,
 * in no Shell) are told exactly: 'no' where the reach is clear of the solid and its fillets; 'yes' where the cutter
 * overlaps the solid, or reaches it with the solid alone in its form; else 'may'. One that keeps only what is inside it
 * (Intersect) takes away all of a solid its box is apart from: 'yes'; else 'may'. 'yes' only where no other cutter that
 * stays may have taken that part away already. A bent shape is judged by its box grown as far as it can be moved; a
 * mirror or array that copies a shape elsewhere is the caller's to judge: it copies the finished mesh, cut where its
 * original stands (modifiers.ts), and Bake SDF and the Hollower judge such a pair by this reach, anything but 'no' taken
 * as 'may' (main-bake.ts cutJudge).
 */
export function sdfCutReach(models: THREE.Mesh[], hierarchy: THREE.Mesh[], stays: (cutter: THREE.Mesh) => boolean = () => true,
  boxes?: (mesh: THREE.Mesh) => THREE.Box3 | undefined): (cutter: THREE.Mesh, target: THREE.Mesh) => 'no' | 'may' | 'yes' {
  const shapes = shapesOf(models, hierarchy), byMesh = new Map(shapes.map(entry => [entry.mesh, entry] as const));
  // (Bent shapes join their forms by their bounds grown as far as their deformers can move them, as sdfGroups' bentApart.
  // `boxes`: a box in a shape's own frame that it is judged by in place of the one it shows, for a Cage whose newest grid
  // is still to come, main-bake.ts.)
  for (const entry of shapes) {
    const own = boxes?.(entry.mesh);
    if (own) { entry.localBounds = own; entry.bounds = own.clone().applyMatrix4(entry.frame); }
    const reach = (deformationDescriptor(entry.mesh, hierarchy) ?? []).reduce((sum, deformation) => sum + deformationReach(deformation), 0);
    if (reach > 0) { entry.reach = reach; entry.bounds = entry.bounds.clone().expandByScalar(reach); }
  }
  const forms = new Map<Shape, Shape[]>();
  for (const component of connected(shapes)) { const solids = component.filter(solid); for (const entry of solids) forms.set(entry, solids); }
  const largest = (some: Shape[]) => some.reduce((most, entry) => Math.max(most, entry.blend), 0);
  // An assembly's shapes blend into one before it cuts, which lies within a quarter of their largest Blend of them.
  const united = new Map<string, number>();
  for (const entry of shapes) { const id = entry.assemblies?.[0]?.id; if (id !== undefined) united.set(id, Math.max(united.get(id) ?? 0, entry.blend)); }
  const cutting = shapes.filter(entry => !solid(entry)), known = new Map<Shape, Map<Shape[], { keeps: boolean; k: number; grown: number }>>();
  // How a cutter cuts a form: whether it keeps what is inside it, the Blend it cuts with (`k`), and how far past its own
  // box its shape can cut (never less than its own Blend and its cutting nulls', as these were judged before).
  const cutOf = (cutter: Shape, form: Shape[]) => {
    let byForm = known.get(cutter), found = byForm?.get(form);
    if (found) return found;
    const assembly = cutter.assemblies?.[0], code = assembly ? assembly.operation === 'intersect' ? 2 : assembly.hardCut ? 3 : 1 : cutter.operation;
    const k = code === 3 || code === 4 ? 0 : Math.max(assembly?.blend ?? cutter.blend, largest(form.filter(other => cuts(cutter, other))));
    found = { keeps: code === 2 || code === 4, k, grown: Math.max(cutter.blend, ...(cutter.assemblies ?? []).map(above => above.blend), k + (assembly ? (united.get(assembly.id) ?? 0) / 4 : 0)) };
    if (!byForm) known.set(cutter, byForm = new Map());
    byForm.set(form, found);
    return found;
  };
  return (cutterMesh, targetMesh) => {
    const cutter = byMesh.get(cutterMesh), target = byMesh.get(targetMesh);
    if (!cutter || !target || solid(cutter) || !solid(target)) return 'may';
    if (!cuts(cutter, target)) return 'no';
    const form = forms.get(target) ?? [target], { keeps, k, grown } = cutOf(cutter, form), fillet = form.length > 1 ? largest(form) : 0;
    const alone = () => !cutting.some(other => other !== cutter && stays(other.mesh) && cuts(other, target)
      && (cutOf(other, form).keeps || expandedBounds(other, cutOf(other, form).grown).intersectsBox(target.bounds)));
    if (keeps) return !cutter.assemblies?.length && !cutter.bounds.intersectsBox(target.bounds) && alone() ? 'yes' : 'may';
    const a = !cutter.assemblies?.length && trueBall(cutter), b = !target.shells?.length && trueBall(target);
    if (a && b) {
      const apart = a.centre.distanceTo(b.centre);
      if (apart >= a.radius + k + b.radius + fillet) return 'no';
      return (apart < a.radius + b.radius || form.length === 1 && apart < a.radius + k + b.radius) && alone() ? 'yes' : 'may';
    }
    return expandedBounds(cutter, grown).intersectsBox(expandedBounds(target, fillet)) ? 'may' : 'no';
  };
}

/**
 * Whether the shapes `going`, cutters among them, can go into a group of their own with the form as it was. A cutter in a
 * group cuts only there, so none of theirs may reach a solid that stays (sdfCutReach). And a group with a cutter of its
 * own is folded before it joins the rest (sdf-scope.ts), so no solid that stays may make one form with theirs (its
 * fillets, and the Blend the cuts are made with, would come out otherwise), nor may a cutter that stays reach one of
 * theirs: where two rounded cuts meet, it tells which was made first. Nor may the group they leave lose the last cutter
 * it was folded by itself for, where shapes that stay in it make one form with others outside it. A hidden shape counts
 * as though it were shown.
 * With a Cage whose newest form is still to come nobody can tell, so the answer is no.
 */
export function sdfStandsApart(going: ReadonlySet<THREE.Mesh>, objects: THREE.Mesh[]): boolean {
  const models = objects.filter(isSDF), held = sdfAssemblies(models, objects);
  const cutter = (mesh: THREE.Mesh) => held.has(mesh) || normalizeSDF(mesh.userData.sdf).operation !== 'union';
  const cutters = models.filter(cutter), solids = models.filter(mesh => !cutter(mesh));
  if (!cutters.some(mesh => going.has(mesh)) || models.every(mesh => going.has(mesh))) return true;
  const reach = sdfCutReach(models, objects);
  if (models.some(mesh => isCage(mesh) && (cageAwaited(mesh) || cageBounds(mesh).isEmpty()))
    || cutters.some(cut => solids.some(shape => going.has(cut) !== going.has(shape) && reach(cut, shape) !== 'no'))) return false;
  const forms = sdfGroups(models, objects, objects, true, true).map(form => form.filter(solid).map(entry => entry.mesh));
  if (forms.some(form => new Set(form.map(mesh => going.has(mesh))).size > 1)) return false;
  const taking = models.filter(mesh => !cutter(mesh) || !isObjectHidden(mesh, objects)), ids = new Set(objects.map(object => object.uuid));
  const before = sdfScopeGroups(taking, objects), after = sdfScopeGroups(taking.filter(mesh => !going.has(mesh)), objects);
  const inside = (groups: Map<THREE.Mesh, string[]>, mesh: THREE.Mesh, id: string) => !!groups.get(mesh)?.includes(id);
  return !forms.some(form => form.some(mesh => !going.has(mesh) && before.get(mesh)?.some(id => ids.has(id) && !inside(after, mesh, id) && form.some(other => !inside(before, other, id)))));
}

// One group's build: its records, lattice and what finishing it needs.
type GroupBuild = {
  group: Shape[]; meshing: SDFMeshing; unit: number; frame: THREE.Matrix4; modern: boolean;
  request: LayersRequest; step: number; requestedStep: number; minimum: number;
};

// `coarsening` > 1 for a drag preview: cells that many times larger, as for
// volumes (see recordDragUpdate); the result after release is unchanged.
// `modern` uses the versioned record for every shape, which a spread build needs.
function planGroup(wasm: SDFWasm, group: Shape[], meshing: SDFMeshing, coarsening = 1, modern = false, outgoing = false): GroupBuild {
  if (group.some(entry => isGridShape(entry.mesh))) throw new Error('SDF volumes require the CPU geometry worker.');
  withinShapeLimit(group);
  const additive = group.filter(solid);
  const bounds = additive.reduce((box, entry) => box.union(entry.bounds), new THREE.Box3());
  const size = bounds.getSize(new THREE.Vector3());
  const unit = Math.max(size.x, size.y, size.z);
  const center = bounds.getCenter(new THREE.Vector3());
  const frame = new THREE.Matrix4().makeScale(unit, unit, unit).setPosition(center);
  // Normalized component coordinates protect Wasm's f32 arithmetic far from 0.
  // A folded polynomial smooth min stays within max(k) of a primitive's
  // distance field, regardless of input count. Leave two sampling cells too.
  // Pieces of one Slice never blend with each other, so where every shape that adds is such a piece the form is one
  // shape cut, as before the Slice, and needs no margin either. (Only for what leaves Esper: the view is unchanged.)
  const apart = outgoing && additive.every((entry, i) => additive.slice(i + 1).every(other => sdfPiecesApart(entry.groups, other.groups)));
  const margin = additive.length > 1 && !apart ? Math.max(...additive.map(entry => entry.blend)) : 0;
  const samplingBounds = additive.reduce((box, entry) => box.union(expandedBounds(entry, margin)), new THREE.Box3());
  // The thinnest feature: a shape's smallest side, or a shell's wall.
  const minimum = Math.min(...additive.map(entry => {
    const s = entry.bounds.getSize(new THREE.Vector3()); return Math.min(s.x, s.y, s.z);
  }), ...group.flatMap(entry => (entry.shells ?? []).map(shell => shell.wall)));
  // Grouped cutters' masks and assemblies (rust/src/scope.rs) need the versioned record.
  const encoded = sdfScopeEncode(group.map(entry => ({ groups: entry.groups, operator: entry.operation !== 0, assemblies: entry.assemblies, shells: entry.shells })));
  const scopes = encoded.masks;
  modern ||= scopes.some(Boolean) || group.some(entry => entry.kind >= 3 || entry.absorbed || Object.keys(normalizePrimitiveParameters(entry.mesh.userData.sdf)).length > 0);
  // Finer cells improve the actual contour and narrow the normal transition at
  // sharp rims. Keep a bounded low tier for interactive edits and mobile GPUs.
  const samples = [40, 56, 80, 112][meshing.resolution - 1];
  // A drag preview's cells are `coarsening` times larger, so it fits in that
  // many times fewer of them, cubed, even where the budget sets the step.
  const budget = [200_000, 600_000, 1_100_000, 1_800_000][meshing.resolution - 1] / Math.max(1, coarsening) ** 3;
  const requestedStep = Math.max(minimum / samples, unit / (samples * 4)) * Math.max(1, coarsening);
  let step = requestedStep;
  const padded = samplingBounds.getSize(new THREE.Vector3()).addScalar(4 * step);
  // Bound work while dragging, even for a long chain of touching primitives.
  while (Math.ceil(padded.x / step) * Math.ceil(padded.y / step) * Math.ceil(padded.z / step) > budget) step *= 1.05;
  bounds.copy(samplingBounds).expandByScalar(2 * step);
  // A surface through grid nodes can create tiny triangles that collapse
  // during Float32 STL welding. Shift the sampling grid by a small, stable
  // fraction of a cell without changing its extent. This avoids those ties
  // while retaining enough axial samples for a cone's narrow tip.
  bounds.translate(new THREE.Vector3(.071, .113, .137).multiplyScalar(-step));
  // Recheck the actual padding after adjusting step to respect Rust's guard.
  const span = bounds.getSize(new THREE.Vector3());
  while (Math.ceil(span.x / step) * Math.ceil(span.y / step) * Math.ceil(span.z / step) > budget) step *= 1.05;
  // Keep the original ABI for unchanged legacy shapes. Expanded primitives use
  // a versioned record rather than silently changing existing WASM callers.
  if (modern && !wasm.sdf_build_shapes) throw new Error('This geometry build does not support editable SDF primitives. Rebuild the Rust WASM module.');
  if (encoded.assemblies.length && !wasm.sdf_set_assemblies) throw new Error('This geometry build does not support subtracting groups. Rebuild the Rust WASM module.');
  const records: number[] = [], contour: number[] = [];
  for (const [i, entry] of group.entries()) {
    const inverse = entry.inverse.clone().multiply(frame).elements;
    if (modern) {
      const packed = primitiveRecord(entry.mesh.userData.kind, entry.primitive, entry.operation, entry.blend / unit, entry.scale / unit, inverse, contour.length / 2, scopes[i]);
      records.push(...packed.row); contour.push(...packed.contour);
    } else records.push(entry.kind + 3 * entry.operation, entry.blend / unit, entry.scale / unit, ...inverse);
  }
  const boundsOffset = records.length + contour.length;
  const data = Float32Array.from([...records, ...contour, ...bounds.min.clone().sub(center).divideScalar(unit).toArray(),
    ...bounds.max.clone().sub(center).divideScalar(unit).toArray()]);
  // A cutting group's blend is a width in scene units, like a shape's: here,
  // in the group's frame, both are divided by its unit. (The GPU preview and
  // converted-mesh volumes evaluate in scene units and take them as they are.)
  const assemblies = encoded.assemblies.map(([bit, scope, operation, blend]) => [bit, scope, operation, blend / unit]);
  return { group, meshing, unit, frame, modern, step, requestedStep, minimum,
    request: { data, count: group.length, contourCount: contour.length / 2, boundsOffset, step: step / unit, assemblies } };
}

// The group's triangles from one build call.
function runGroup(wasm: SDFWasm, build: GroupBuild, interactive: boolean, outgoing = false): Float32Array {
  const { data, count, contourCount, boundsOffset, step } = build.request;
  const recordSize = build.modern ? SDF_SHAPE_RECORD : 19;
  const pointer = wasm.sdf_alloc(data.length);
  if (!pointer) throw new Error('Rust could not allocate the SDF sampling buffer');
  try {
    new Float32Array(wasm.memory.buffer, pointer, data.length).set(data);
    // A drag preview with fast drag on leaves creases to the settled mesh.
    const plain = interactive && build.meshing.fastDrag === true && !!wasm.sdf_set_sharpening;
    if (plain) wasm.sdf_set_sharpening!(0);
    // Triangles that leave Esper take the care along a Slice's cut (SDFJob.outgoing).
    if (outgoing) wasm.sdf_set_export?.(1);
    let result: number;
    try {
      if (build.modern) setAssemblies(wasm, build.request.assemblies);
      result = build.modern ? wasm.sdf_build_shapes!(pointer, count, pointer + count * recordSize * 4, contourCount, pointer + boundsOffset * 4, step)
        : wasm.sdf_build(pointer, count, pointer + boundsOffset * 4, step);
    } finally { if (plain) wasm.sdf_set_sharpening!(1); if (outgoing) wasm.sdf_set_export?.(0); }
    const floats = wasm.sdf_result_count();
    if (wasm.sdf_result_status?.() || (!result && !wasm.sdf_result_status)) throw new Error(LIMIT_MESSAGE);
    if (!result || !floats) return new Float32Array(); // A valid empty Boolean result.
    try { return new Float32Array(wasm.memory.buffer, result, floats).slice(); }
    finally { wasm.sdf_result_free(result, floats); }
  } finally { wasm.sdf_free(pointer, data.length); }
}

// Each shape's way back from the group's frame to its own space (winding
// kept outward for mirrored frames), as finishing reads it.
function finishOwners(build: GroupBuild): FinishOwner[] {
  return build.group.map(entry => {
    // (Its geometry is the object's own: where its field has a frame of its own, not that one.)
    const toLocal = (entry.absorbed ? entry.mesh.matrixWorld.clone().invert() : entry.inverse).clone().multiply(build.frame);
    return { inverse: toLocal.elements, normal: new THREE.Matrix3().getNormalMatrix(toLocal).elements, mirrored: toLocal.determinant() < 0 };
  });
}

// Each solid's geometry from the group's triangles; `indexed` welds each
// one's corners into shared vertices, as indexSDFGeometry does.
function finishGroup(build: GroupBuild, vertices: Float32Array, indexed = false): Map<THREE.Mesh, THREE.BufferGeometry> {
  // Simplified, split by owner, returned to each object's local space and
  // welded in Rust, rust/src/post.rs.
  return groupGeometry(build, finishTriangles(vertices, build.meshing.decimation, indexed, finishOwners(build)));
}

// Each solid's geometry from its finished triangles.
function groupGeometry(build: GroupBuild, finished: Finished): Map<THREE.Mesh, THREE.BufferGeometry> {
  const { group, meshing, step, requestedStep, minimum } = build;
  const sampledTriangles = finished.sampled;
  const simplificationLimited = meshing.decimation > 0 && finished.kept > Math.max(4, sampledTriangles * (1 - meshing.decimation) + 2);
  return new Map(group.flatMap((entry, i) => {
    if (!solid(entry)) return [];
    const { vertices: data, index } = finished.outputs[i], buffer = new THREE.InterleavedBuffer(data, 6);
    const geometry = new THREE.BufferGeometry()
      .setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 0))
      .setAttribute('normal', new THREE.InterleavedBufferAttribute(buffer, 3, 3));
    if (index) geometry.setIndex(new THREE.BufferAttribute(data.length / 6 <= 65535 ? new Uint16Array(index) : index, 1));
    geometry.computeBoundingSphere();
    // The aspect-ratio clamp can leave fewer than four cells across a thin
    // additive extent even when the overall sampling budget was not reached.
    // Surface closure alone does not imply that its thickness is preserved.
    const featureLimited = minimum < 4 * step;
    geometry.userData.sdfLimited = step > requestedStep * 1.001 || simplificationLimited || featureLimited;
    const reasons: string[] = [];
    if (featureLimited) reasons.push('Thin features may be under-resolved at this detail. Inspect thickness; increase detail or adjust proportions.');
    if (step > requestedStep * 1.001) reasons.push('Preview detail was reduced to fit the sampling budget. Lower detail or separate the connected shapes.');
    if (simplificationLimited) reasons.push(sampledTriangles > MAX_DECIMATION_TRIANGLES
      ? `Simplification skipped: ${Math.round(sampledTriangles).toLocaleString()} triangles exceeds its ${MAX_DECIMATION_TRIANGLES.toLocaleString()}-triangle limit. Reduce detail first.`
      : 'Simplification stopped early to preserve the surface and its connections.');
    if (reasons.length) geometry.userData.sdfLimitReason = reasons.join(' ');
    geometry.userData.sdfSmoothNormals = true; geometry.userData.sdfStep = step;
    return [[entry.mesh, geometry] as const];
  }));
}

function buildGroup(wasm: SDFWasm, group: Shape[], meshing: SDFMeshing, coarsening = 1, interactive = false,
  indexed = false, outgoing = false): Map<THREE.Mesh, THREE.BufferGeometry> {
  const build = planGroup(wasm, group, meshing, coarsening, false, outgoing);
  return finishGroup(build, runGroup(wasm, build, interactive, outgoing), indexed);
}

// buildGroup with its cell layers spread over `helpers` and this worker: the
// same bytes (sdf-layers.ts). Small lattices, and builds of the module that
// cannot spread, build at once.
async function buildGroupSpread(wasm: SDFWasm, group: Shape[], meshing: SDFMeshing, coarsening: number, interactive: boolean,
  helpers: LayerHelpers, indexed: boolean, outgoing = false): Promise<Map<THREE.Mesh, THREE.BufferGeometry>> {
  if (!canSpread(wasm) || helpers.count < 2) return buildGroup(wasm, group, meshing, coarsening, interactive, indexed, outgoing);
  const build = planGroup(wasm, group, meshing, coarsening, true, outgoing), [x, y, z] = latticeCells(wasm, build.request);
  const whole = () => runGroup(wasm, build, interactive, outgoing);
  if (x * y * z < SPREAD_CELLS || splitLayers(z, helpers.count).length < 2) return finishGroup(build, whole(), indexed);
  // Parts of about equal work: an even split by layers can leave one part
  // all the detail (a row of holes in the middle, say).
  const parts = () => splitLayers(z, helpers.count, layerWork(wasm, build.request, z) ?? undefined);
  // A drag preview with fast drag on leaves creases to the settled mesh.
  // Otherwise each part works out what it can of the sharpening ahead.
  const sharpen = !(interactive && meshing.fastDrag === true), request = { ...build.request, ahead: sharpen, ...(outgoing ? { outgoing } : {}) };
  const triangles = await helpers.build(request, parts, x * y * z, {
    whole, part: part => buildLayers(wasm, request, part), join: built => finishLayers(wasm, request, built, sharpen) });
  // Welding without simplifying (which reads the whole mesh) spreads too:
  // slices finished on their own and joined give the same bytes.
  if (!indexed || meshing.decimation > 0 || !helpers.finish) return finishGroup(build, triangles, indexed);
  const owners = finishOwners(build);
  return groupGeometry(build, await helpers.finish(triangles, owners, {
    whole: () => finishTriangles(triangles, 0, true, owners), slice: slice => finishTriangles(slice, 0, true, owners), join: joinFinished }));
}

/** Each SDF's geometry; `indexed` welds it into shared vertices (indexSDFGeometry). */
export function meshSDF(wasm: SDFWasm, objects: THREE.Mesh[], settings: Partial<SDFMeshing> = {},
  cut?: { cutter: THREE.Mesh; inside: boolean }, coarsening = 1, interactive = false, hierarchy: THREE.Mesh[] = objects,
  indexed = false, outgoing = false): Map<THREE.Mesh, THREE.BufferGeometry> {
  const meshing = normalizeSDFMeshing(settings);
  const result = new Map(objects.filter(isSDF).map(object => [object, sdfSeed()]));
  try {
    for (const group of sdfGroups(objects, objects, hierarchy)) {
      if (cut) {
        const cutter = shape(cut.cutter);
        if (!cutter) throw new Error('The cutting SDF has a degenerate transform');
        group.push({ ...cutter, operation: cut.inside ? 4 : 3, blend: 0 });
      }
      for (const [object, geometry] of buildGroup(wasm, group, meshing, coarsening, interactive, indexed, outgoing)) {
        result.get(object)!.dispose(); result.set(object, geometry);
      }
    }
    return result;
  } catch (error) { result.forEach(geometry => retireGeometry(geometry)); throw error; }
}

/** meshSDF with each group's cell layers spread over `helpers` too: the same geometry. */
export async function meshSDFSpread(wasm: SDFWasm, objects: THREE.Mesh[], settings: Partial<SDFMeshing>,
  cut: { cutter: THREE.Mesh; inside: boolean } | undefined, coarsening: number, interactive: boolean, helpers: LayerHelpers,
  hierarchy: THREE.Mesh[] = objects, indexed = false, outgoing = false): Promise<Map<THREE.Mesh, THREE.BufferGeometry>> {
  const meshing = normalizeSDFMeshing(settings);
  const result = new Map(objects.filter(isSDF).map(object => [object, sdfSeed()]));
  try {
    for (const group of sdfGroups(objects, objects, hierarchy)) {
      if (cut) {
        const cutter = shape(cut.cutter);
        if (!cutter) throw new Error('The cutting SDF has a degenerate transform');
        group.push({ ...cutter, operation: cut.inside ? 4 : 3, blend: 0 });
      }
      for (const [object, geometry] of await buildGroupSpread(wasm, group, meshing, coarsening, interactive, helpers, indexed, outgoing)) {
        result.get(object)!.dispose(); result.set(object, geometry);
      }
    }
    return result;
  } catch (error) { result.forEach(geometry => retireGeometry(geometry)); throw error; }
}

const PREVIEW_KINDS = new Set(['sdf-sphere', 'sdf-cube', 'sdf-cone', 'sdf-cylinder', 'sdf-torus', 'sdf-polygon']);

/** Whether a path copies the shape it is on. One with no length does not: one
 * knot, or every knot and handle in one place (sampleCurve finds no places on
 * it, and curveGeometry leaves the mesh as it is). Anything else is taken to
 * copy, as before. */
function pathCopies(path: THREE.Mesh) {
  const data = path.userData.curve as CurveData | undefined;
  if (!data || data.circle !== undefined || !Array.isArray(data.points)) return true;
  const first = data.points[0]?.position;
  return data.points.length > 1 && data.points.some(point => [point.position, point.in, point.out].some(at => at.some((value, axis) => value !== first[axis])));
}

/** The mirrors above a shape, innermost first, as its finished mesh is
 * mirrored (modifiers.ts; a flat one does nothing), or null when another
 * modifier remakes that mesh: a radial array above it, a path array on it,
 * a Scatter copying it. The ray marcher folds space by mirrors, but draws
 * no copies, and it hides the mesh: such groups keep their meshes. */
export function previewMirrors(mesh: THREE.Mesh, objects: THREE.Mesh[]): THREE.Mesh[] | null {
  if (objects.some(modifier => isCurve(modifier) && parentOf(modifier, objects) === mesh && pathCopies(modifier))) return null;
  const mirrors: THREE.Mesh[] = [], visited = new Set<THREE.Mesh>();
  for (let parent = parentOf(mesh, objects); parent && !visited.has(parent); parent = parentOf(parent, objects)) {
    visited.add(parent);
    const kind = String(parent.userData.kind);
    if (kind === 'radial' || kind === 'scatter') return null;
    if (kind !== 'symmetry') continue;
    parent.updateWorldMatrix(true, false);
    if (!(Math.abs(parent.matrixWorld.determinant()) < 1e-12)) mirrors.push(parent);
  }
  return mirrors;
}

// A converted mesh takes Fields alone (volume-source.ts `unsupported`; the
// mesher refuses the rest too): what bends, mirrors or copies one otherwise,
// in Stats' words.
const UNTAKEN: Record<string, string> = { lattice: 'bent by a Lattice', symmetry: 'mirrored by a Symmetry', radial: 'copied by a Radial array',
  curve: 'laid along a path', circle: 'laid along a path' };
/** Why converted meshes among `meshes` have no textures, for Stats: a
 * modifier they do not take, where one is on them, or else none to be had. */
function volumeLacks(meshes: THREE.Mesh[], objects: THREE.Mesh[]): string {
  const untaken = [...new Set(meshes.filter(isGridShape).flatMap(mesh => scopedModifiers(mesh, objects))
    .flatMap(modifier => UNTAKEN[String(modifier.userData.kind)] ?? []))];
  return untaken.length ? `a converted mesh in it is ${untaken.join(' and ')}, which converted meshes do not take (only Fields bend them)`
    : 'a converted mesh in it has no textures on this graphics card';
}

/** How far outside and inside its surface a converted mesh's near texture is drawn as holding exact distances
 * (PreviewShape reach): as far as its group asks now (`asked`, volumeReach's `near`), two texels past the ask as
 * the texture is built (volume-texture.ts widen), at most as far as the texture holds; its band where nothing is
 * asked past it, where the texture holds only that, and in a bent group (`bent`): software WebGL lost the page
 * its graphics context drawing a widened lookup through the bent shader that stands in for a group's own
 * program. Drawn short of what it holds, a texture's values to that reach are the same, and past it the far one
 * is taken: a blend narrowed, or one copy blended wide and another not, draws what is asked now. */
export function drawnReach(volume: Pick<PreviewVolume, 'reach' | 'band' | 'nearSpacing'>, asked: readonly [number, number] | undefined, bent = false): [number, number] {
  const { reach, band } = volume;
  if (bent || !reach || !asked) return [band, band];
  return [0, 1].map(side => Math.min(reach[side], Math.max(band, asked[side] > 0 ? asked[side] + 2 * volume.nearSpacing : 0))) as [number, number];
}

/** For the converted mesh `entry` of a group the GPU display draws, in its
 * own units: how far from it the group's surface can lie where its value
 * still moves that surface (`surface`), and how far its textures must hold
 * distances (`textures`). A smooth union, or a cut, of blend k moves the
 * surface only where the two values are within k of one another and the
 * lesser within k / 4 of it (rust/src/sdf.rs smooth_min), so up to 1.25 k
 * from either; a shell's wall lays its inner surface that deep, and a shape
 * blended into the hollow moves that surface deeper by as much again. The
 * blends it meets are every shape's of a group of more than one (a shape
 * alone meets none, whatever its own; and its own counts though only hard
 * cutters meet it, which errs toward the gradual hand-over), and the grouped
 * cutters' (their assemblies'). The walls are the shells' over it (its own,
 * and its groups'); a converted mesh that cuts, in a group nested under a
 * Shell, is not counted under that Shell's wall, though the shell's inner
 * skin lies that far from its cut face (a known gap, left as it was). Where its own Field or
 * Lattice stretches it, its own units are stretched too: that is not counted. The textures reach at least
 * as far as they always did (every blend of the group, and every wall), so
 * that a form whose reach is the same builds the textures it always built. */
function volumeReach(group: Shape[], entry: Shape): { surface: number; textures: number; near: [number, number] } {
  const met = group.length > 1 ? Math.max(0, ...group.map(other => other.blend), ...group.flatMap(other => (other.assemblies ?? []).map(assembly => assembly.blend))) : 0;
  const wall = Math.max(0, ...(entry.shells ?? []).map(shell => shell.wall));
  const always = Math.max(0, ...group.map(other => other.blend), ...group.flatMap(other => (other.shells ?? []).map(shell => shell.wall)));
  // And `near`: how far outside and inside it its near texture must hold exact distances (volume-texture.ts
  // widen), where its value moves the surface most: a quarter of the blends it meets, where its value is the
  // lesser (beyond, the other shape's moves it more). Inside only where the surface can lie inside it: past a
  // wall over it, where a blended cutter cuts it, or where it cuts as an intersection does. None where only
  // hard cuts meet it (Subtract with a hard cut, Intersect with a hard edge: sdfOperationCode 3 and 4), which
  // blend nothing: its near texture is not widened for its own blend alone (a build of seconds).
  const soft = group.some(other => other !== entry && other.operation !== 3 && other.operation !== 4)
    || group.some(other => other.assemblies?.some(assembly => assembly.blend > 0));
  const cut = wall > 0 || entry.operation !== 0 || group.some(other => other !== entry && other.operation !== 0 && other.blend > 0)
    || group.some(other => other.assemblies?.some(assembly => assembly.blend > 0));
  const near: [number, number] = met > 0 && soft ? [met / 4 / entry.scale, cut ? (wall + met / 4) / entry.scale : 0] : [0, 0];
  return { surface: (1.25 * met + wall) / entry.scale, textures: Math.max(always, met + wall) / entry.scale, near };
}

/** A converted mesh's GPU textures (volume-textures.ts) holding distances
 * `reach` beyond its surface (its local units); undefined while they are
 * being made, null when it cannot have them (a deformer the display cannot
 * apply bends it, or they could not be made). */
export type PreviewVolumes = (mesh: THREE.Mesh, reach: number, near?: readonly [number, number]) => PreviewVolume | null | undefined;
/** What the GPU display asks of the converted mesh `mesh`'s textures when it draws `objects` (sdfPreviewShapes:
 * how far they reach, and how far its near texture holds exact distances), or null where it is drawn in no group:
 * for a bake (main-bake.ts), which waits for the textures its object's first frame draws. */
export function volumeAsk(objects: THREE.Mesh[], mesh: THREE.Mesh): { reach: number; near: readonly [number, number] } | null {
  let asked: { reach: number; near: readonly [number, number] } | null = null;
  sdfPreviewShapes(objects, new Set([mesh]), undefined, (shape, reach, near) => { if (shape === mesh) asked = { reach, near: near ?? [0, 0] }; return null; });
  return asked;
}

/** What the display draws, and its groups that hold any of `moving` (sdfPreviewShapes). `without`: shapes that take no
 * part, as hidden ones take none. */
function displayGroups(objects: THREE.Mesh[], moving: ReadonlySet<THREE.Mesh>, without?: ReadonlySet<THREE.Mesh>) {
  const models = objects.filter(isSDF), held = sdfAssemblies(models, objects);
  // (Cutters whose eye is closed take no part: see `update`.)
  const operators = models.filter(mesh => (normalizeSDF(mesh.userData.sdf).operation !== 'union' || held.has(mesh)) && !isObjectHidden(mesh, objects));
  const displayed = models.filter(mesh => (isObjectVisible(mesh, objects) || operators.includes(mesh)) && !without?.has(mesh));
  return { displayed, groups: sdfGroups(displayed, objects, objects, true, true).filter(group => group.some(entry => moving.has(entry.mesh))) };
}
/** Each distinct stack of deformers that bends a group's shapes, in the order they bend, and which of them bends each.
 * Told apart by which Fields and Lattices they are, or, where that makes more than the display has room for, by what
 * those do: the pieces of a form that was pulled and then sliced each have a pull of their own (main-tools.ts), which
 * is the same one for all of them until one is moved. */
function groupStacks(group: Shape[], objects: THREE.Mesh[]) {
  const bent = group.flatMap(({ mesh }) => { const stack = deformationDescriptor(mesh, objects); return stack?.length ? [{ mesh, stack }] : []; });
  const told = (name: (deformation: SDFDeformation) => string) => {
    const stacks: string[] = [], warps: SDFDeformation[][] = [], warpOf = new Map<THREE.Mesh, number>();
    for (const { mesh, stack } of bent) {
      const key = stack.map(name).join(' ');
      if (!stacks.includes(key)) { stacks.push(key); warps.push(stack); }
      warpOf.set(mesh, stacks.indexOf(key));
    }
    return { warps, warpOf };
  };
  const apart = told(({ id }) => id);
  return apart.warps.length > PREVIEW_WARPS ? told(({ id, ...change }) => JSON.stringify(change)) : apart;
}
/** What bends each group of the display's that holds any of `shapes`: its stacks of lattices and Fields, which the
 * graphics card may be unable to bend by (sdf-warp.ts packDeformers), and the shapes in it, too many of which may be
 * converted meshes or Cages. As the scene is now, before any frame shows it. */
export function sdfDisplayBends(objects: THREE.Mesh[], shapes: ReadonlySet<THREE.Mesh>): { warps: SDFDeformation[][]; shapes: THREE.Mesh[] }[] {
  return inUpdatePass(() => displayGroups(objects, shapes).groups.map(group => ({ warps: groupStacks(group, objects).warps, shapes: group.map(({ mesh }) => mesh) })));
}

/** The primitive groups holding any of `moving`, as the GPU drag preview
 * draws them (sdf-raymarch.ts): grouped as meshSDF groups them, but with
 * converted meshes and bent shapes in their own components (a bent one by
 * its bounds grown as far as its deformers move it), each shape's record in
 * world units with its scope, the polygons' contour points, the group's
 * assemblies, and the stacks of deformers bending its shapes (whether they
 * bend its finished surface, as sdfBentWhole finds). A group holding what
 * the preview cannot draw (a kind it has no shader for, a converted mesh
 * `volumes` has no textures for) is null, its shapes added to `undrawable`
 * when given; so is one that lacks only textures being made, its shapes
 * added to neither. But where `waiting` is given, the shapes those textures
 * are for are added to it and left out until they come, as hidden ones are:
 * the others are grouped and drawn as they were before, with a null at the
 * end for each group that waits. (A Cage added to a scene took the blends
 * and the other Cages of the group it came into off the screen, for as long
 * as its form and that group's next program took.) */
export function sdfPreviewShapes(objects: THREE.Mesh[], moving: Set<THREE.Mesh>, undrawable?: Set<THREE.Mesh>, volumes?: PreviewVolumes,
  waiting?: Set<THREE.Mesh>, why?: string[]): (PreviewSource | null)[] {
  return inUpdatePass(() => {
    // (Each group asks for its shapes' textures once a frame, as far as it needs them: a cutter is in the group of every
    // form it may cut, and their blends differ. Grouped again without those that wait, nothing is asked anew: each group
    // is told what the one it is a part of was, the nearest answer that reaches as far.)
    const answers: { mesh: THREE.Mesh; reach: number; found: PreviewVolume | null | undefined }[] = [];
    const ask: PreviewVolumes = (mesh, reach, near) => { const found = volumes ? volumes(mesh, reach, near) : null; answers.push({ mesh, reach, found }); return found; };
    const told: PreviewVolumes = (mesh, reach) => answers.find(answer => answer.mesh === mesh && answer.reach >= reach)?.found;
    let made = previewSources(displayGroups(objects, moving), objects, ask), waits = 0;
    if (waiting && made.coming.size) {
      for (const mesh of made.coming) waiting.add(mesh);
      answers.sort((a, b) => a.reach - b.reach);
      waits = made.waits; made = previewSources(displayGroups(objects, moving, made.coming), objects, told);
    }
    if (undrawable) for (const mesh of made.cannot) undrawable.add(mesh);
    why?.push(...made.why);
    return [...made.sources, ...Array.from({ length: waits }, () => null)];
  });
}
/** Each of the display's groups as it is drawn, or null (sdfPreviewShapes); the shapes of those it cannot draw, and why; the
 * shapes whose textures are being made, and how many groups wait for them. */
function previewSources({ displayed, groups }: ReturnType<typeof displayGroups>, objects: THREE.Mesh[], volumes: PreviewVolumes) {
  const cannot = new Set<THREE.Mesh>(), coming = new Set<THREE.Mesh>(), why: string[] = [], whole = sdfBentWhole(displayed, objects);
  let waits = 0;
  const sources = groups.map((group): PreviewSource | null => {
    const { warps, warpOf } = groupStacks(group, objects);
    // For each converted mesh, how far its textures must reach and whether
    // its lookup goes over to the far texture gradually (volumeReach). In a
    // bent group its near texture is not widened (sdf-raymarch.ts
    // widenedSlots: software WebGL lost the page its graphics context
    // drawing such a lookup through the bent shader), and one widened
    // already is drawn as one of its band.
    const reaches = new Map(group.filter(entry => isGridShape(entry.mesh)).map(entry => [entry.mesh, volumeReach(group, entry)]));
    const textures = new Map<THREE.Mesh, PreviewVolume>(), late: THREE.Mesh[] = [];
    for (const [mesh, { textures: reach, near }] of reaches) {
      const found = volumes(mesh, reach, warps.length ? [0, 0] : near);
      if (found) textures.set(mesh, found); else if (found === undefined) late.push(mesh);
    }
    // Every shape mirrored alike, or the group's mesh is not one surface mirrored.
    const mirrored = group.map(entry => previewMirrors(entry.mesh, objects)), mirrors = mirrored[0];
    const alike = mirrored.every(list => list && mirrors && list.length === mirrors.length && list.every((mirror, i) => mirror === mirrors[i]));
    if (!alike || group.some(entry => isGridShape(entry.mesh)
      ? !textures.has(entry.mesh) && !late.includes(entry.mesh) : !PREVIEW_KINDS.has(entry.mesh.userData.kind))) {
      for (const entry of group) cannot.add(entry.mesh);
      // (Why, for Stats: a line a group left to its mesh. Every shape
      // mirrored, not alike: by different Symmetries, or one inside another.)
      why.push(mirrored.some(list => !list) ? 'a Radial array, a path or a Scatter copies it, and the graphics card draws no copies'
        : !alike ? mirrored.every(list => list?.length) ? 'its shapes are mirrored by different Symmetries' : 'some of its shapes are mirrored and others are not'
        : group.some(entry => isGridShape(entry.mesh)) ? volumeLacks(group.filter(entry => !textures.has(entry.mesh)).map(entry => entry.mesh), objects)
        : 'a shape in it is of a kind the graphics card does not draw');
      return null;
    }
    if (late.length) { waits++; for (const mesh of late) coming.add(mesh); return null; }
    // One stack bending the finished surface: the group blends at rest, then bends.
    const bentWhole = warps.length === 1 && group.every(entry => whole.has(entry.mesh) && warpOf.get(entry.mesh) === 0);
    // The scopes and the records refuse what the mesher refuses too (more
    // groups with their own cutters than can meet, a polygon whose outline
    // crosses itself). This runs in every frame, which must go on: such a
    // group is left to its mesh, and the mesher's message says what is wrong.
    try {
      const encoded = sdfScopeEncode(group.map(entry => ({ groups: entry.groups, operator: entry.operation !== 0, assemblies: entry.assemblies, shells: entry.shells })));
      const contour: number[] = [];
      const shapes = group.map((entry, i) => {
        // Rust makes the group's program from its records' operations and
        // scopes alone: a converted mesh's record is a sphere's for that.
        const volume = textures.get(entry.mesh);
        const packed = primitiveRecord(volume ? 'sdf-sphere' : entry.mesh.userData.kind, volume ? {} : entry.primitive, entry.operation, entry.blend, entry.scale,
          entry.inverse.elements, contour.length / 2, encoded.masks[i]);
        contour.push(...packed.contour);
        const warp = warpOf.get(entry.mesh);
        // (Gradually where the group's surface can lie as far from it as its near texture hands over, and
        // always where it is drawn holding exact distances past its band.)
        const reach = volume && drawnReach(volume, reaches.get(entry.mesh)!.near, warps.length > 0);
        const widened = !!reach && (reach[0] > volume.band || reach[1] > volume.band);
        const gradual = volume && (reaches.get(entry.mesh)!.surface > (volume.reach ? Math.max(0, volume.band - volume.nearSpacing) : volume.threshold) || widened);
        return { mesh: entry.mesh, bounds: entry.bounds, localBounds: entry.localBounds, row: packed.row, solid: solid(entry),
          ...(volume ? { volume } : {}), ...(gradual ? { gradual: true } : {}), ...(widened ? { reach } : {}), ...(volume && smoothLight(entry.mesh) ? { shaded: smoothLight(entry.mesh) } : {}), ...(warp !== undefined ? { warp } : {}) };
      });
      return { shapes, contour, assemblies: encoded.assemblies, ...(warps.length ? { warps, whole: bentWhole } : {}),
        ...(mirrors?.length ? { mirrors: [...mirrors].reverse().map(mirror => mirror.matrixWorld.toArray()) } : {}) };
    } catch {
      for (const entry of group) cannot.add(entry.mesh);
      why.push('its groups and cutters do not combine (the message below the view says what is wrong)');
      return null;
    }
  });
  return { sources, cannot, coming, waits, why };
}

// `groups`: group paths of the meshes evaluated together (sdfScopeGroups);
// `whole`: meshes whose deformers bend the finished surface (sdfBentWhole);
// `assemblies` and `shells`: the assemblies and shells holding them
// (sdfAssemblies, sdfShells).
function descriptor(mesh: THREE.Mesh, objects: THREE.Mesh[], groups?: Map<THREE.Mesh, string[]>, whole?: Set<THREE.Mesh>,
  assemblies?: Map<THREE.Mesh, SDFAssembly[]>, shells?: Map<THREE.Mesh, SDFShell[]>): SDFDescriptor {
  mesh.updateWorldMatrix(true, false);
  const path = groups?.get(mesh), above = assemblies?.get(mesh), shelled = shells?.get(mesh);
  return { id: mesh.uuid, kind: mesh.userData.kind, matrix: mesh.matrixWorld.toArray(), parameters: normalizeSDF(mesh.userData.sdf),
    volume: isGridShape(mesh) ? volumeDescriptor(mesh, objects, shells ? (shelled ?? []).map(shell => shell.wall) : undefined) : undefined,
    deformation: isGridShape(mesh) || whole?.has(mesh) ? undefined : deformationDescriptor(mesh, objects),
    ...(path ? { groups: path } : {}), ...(above?.length ? { assemblies: above } : {}), ...(shelled?.length ? { shells: shelled } : {}) };
}

// Explicit commands keep the raw triangle contract used by Slice/STL, while
// their costly distance sampling and simplification run in the same worker.
export async function meshSDFAsync(objects: THREE.Mesh[], settings: Partial<SDFMeshing>,
  cut: { cutter: THREE.Mesh; inside: boolean } | undefined, runner: SDFRunner,
  indexed = false, key = `command-${THREE.MathUtils.generateUUID()}`, quality: 'preview' | 'export' = 'preview',
  context: THREE.Mesh[] = objects, interactive = 0, finer = false): Promise<Map<THREE.Mesh, THREE.BufferGeometry>> {
  // (A cut's cutter bent whole with them is cut at rest too: the lattice bends the cut once, as the scene does.)
  const models = objects.filter(isSDF), groups = sdfScopeGroups(models, context), whole = sdfBentWhole(models, context, context, cut?.cutter), assemblies = sdfAssemblies(models, context);
  const shells = sdfShells(models, context);
  const job: SDFJob = { objects: models.map(mesh => descriptor(mesh, context, groups, whole, assemblies, shells)), settings: normalizeSDFMeshing(settings), indexed, quality,
    ...(interactive ? { interactive } : {}),
    // Export STL only (SDFJob.finer, SDFJob.outgoing).
    ...(finer && quality === 'export' ? { finer: models.filter(mesh => mesh.userData.volume?.finer === true).map(mesh => mesh.uuid), outgoing: true as const } : {}),
    cut: cut ? { cutter: descriptor(cut.cutter, context, undefined, whole), inside: cut.inside } : undefined };
  // (Where the volume kernel could not read a Cage's surface, the Cage is named, with a way out: cage-surface.ts. Its
  // grid's level is the one it shows now, as the job is made.)
  const cages = cagesSent(cut ? [...models, cut.cutter] : models, job);
  const buffers = await runner.run(job, key).catch(error => { throw cageSurfaceFailure(error, cages); }), result = new Map<THREE.Mesh, THREE.BufferGeometry>();
  const identities = new Map(models.map(mesh => [mesh.uuid, mesh]));
  try {
    if (!Array.isArray(buffers)) throw new Error('The worker returned invalid SDF results.');
    for (const buffer of buffers) {
      if (!buffer || typeof buffer.id !== 'string') throw new Error('The worker returned invalid SDF results.');
      const mesh = identities.get(buffer.id); if (mesh) {
        if (result.has(mesh)) throw new Error('The worker returned a duplicate SDF result.');
        const geometry = sdfGeometry(buffer);
        // Thin shapes given fewer steps than they asked for beside this converted form (thin-shape.ts): the display says so.
        if (buffer.volume?.metrics.softened) geometry.userData.softened = buffer.volume.metrics.softened;
        // What Finer where detailed did in this job, all of it (each converted shape of a job carries the job's total):
        // an export adds each job's once (export-selection.ts meshExportSDFs).
        if (buffer.volume?.metrics.refined) geometry.userData.refined = buffer.volume.metrics.refined;
        // These surfaces already evaluated operand deformation before blending,
        // unless their deformers bend the finished surface (sdfBentWhole).
        geometry.userData.preBooleanDeformation = !whole.has(mesh);
        result.set(mesh, geometry);
      }
    }
    if (result.size !== identities.size) throw new Error('The worker returned incomplete SDF results.');
    // Do not adopt source-cache metadata from a partially valid geometry batch.
    for (const buffer of buffers) {
      const mesh = identities.get(buffer.id);
      if (mesh && buffer.volume) retainVolumeResult(mesh, buffer.volume, context);
    }
    return result;
  } catch (error) {
    result.forEach(geometry => geometry.dispose());
    throw error;
  }
}

/** To SDF: `objects`' volume sources converted in `runner`'s worker and
 * their grids kept (retainVolumeResult), nothing meshed (SDFJob.convertOnly):
 * the update after the conversion meshes them. Refused for a source whose
 * grid holds nothing inside, as its mesh would show nothing. */
export async function convertSDFVolumes(objects: THREE.Mesh[], settings: Partial<SDFMeshing>, runner: SDFRunner, key: string,
  context: THREE.Mesh[] = objects): Promise<void> {
  const models = objects.filter(isSDF), groups = sdfScopeGroups(models, context), whole = sdfBentWhole(models, context), assemblies = sdfAssemblies(models, context);
  const shells = sdfShells(models, context);
  const job: SDFJob = { objects: models.map(mesh => descriptor(mesh, context, groups, whole, assemblies, shells)), settings: normalizeSDFMeshing(settings),
    indexed: true, quality: 'preview', convertOnly: true };
  const buffers = await runner.run(job, key);
  if (!Array.isArray(buffers)) throw new Error('The worker returned invalid SDF results.');
  const volumes = models.filter(mesh => mesh.userData.kind === 'sdf-volume').map(mesh => {
    const volume = buffers.find(buffer => buffer?.id === mesh.uuid)?.volume;
    // A grid this page sent the worker comes back as none (kept-sources.ts).
    const sent = job.objects.find(object => object.id === mesh.uuid)?.volume?.source.grid;
    if (!volume?.source || !volume.source.grid && !sent) throw new Error('The worker returned no volume for the source.');
    if (volume.encloses === false) throw new Error('The source has no resolvable volume surface. Choose a closed mesh with thicker features.');
    return [mesh, volume] as const;
  });
  for (const [mesh, volume] of volumes) retainVolumeResult(mesh, volume, context);
}

/** The SDFs that make the form as the GPU display draws it (sdfPreviewShapes):
 * shapes that are shown, and cutters (an assembly's shapes among them)
 * whose eye is open, which cut even while isolated out of view. What
 * Matrix checks (main.ts). */
export function sdfFormParts<T extends THREE.Mesh>(objects: T[]): T[] {
  return inUpdatePass(() => {
    const models = objects.filter(isSDF), held = sdfAssemblies(models, objects);
    return models.filter(mesh => normalizeSDF(mesh.userData.sdf).operation !== 'union' || held.has(mesh)
      ? !isObjectHidden(mesh, objects) : isObjectVisible(mesh, objects));
  });
}

/** The shapes among `parts` that add to the form: Add shapes, but not one
 * inside a cutting group (a group set to Subtract or Intersect, whose
 * shapes are Add among themselves but cut the form together), which is a
 * cutter as a Subtract shape is. `hierarchy`: every scene object. */
export function sdfAddingParts<T extends THREE.Mesh>(parts: T[], hierarchy: THREE.Object3D[]): T[] {
  const models = parts.filter(mesh => isSDF(mesh) && normalizeSDF(mesh.userData.sdf).operation === 'union');
  if (!models.length) return models;
  const held = sdfAssemblies(models, hierarchy);
  return held.size ? models.filter(mesh => !held.has(mesh)) : models;
}

/** Why Matrix has nothing to check, for its line (matrix-preview.ts): see sdfFormOutOfView. */
export type FormOutOfView = '' | 'hidden' | 'isolated' | { said: string };

/** Matrix with nothing to check (no shape that adds to the form on view): why, for its line. 'hidden': each shape
 * that would add to it is hidden; 'isolated': one at least is only isolated out of view; '' where there are none,
 * or where one is on view after all (as the moment a hidden shape is shown again, before Matrix has looked). Where
 * Cages on show with no form are among them (a Cage still being made is hidden to isObjectHidden until its grid has
 * come), what to say of those (`said`: "Cage 1's form is still being made", object-visibility.ts formlessSaid), never
 * that they are hidden: one still being made in view first, as the form comes with it; else, where the rest are
 * hidden, one whose form could not be made. Then, where any of the others is hidden by its eye, in view or not, that they
 * are hidden, as 'hidden' says it (matrix-preview.ts). */
export function sdfFormOutOfView(objects: THREE.Mesh[]): FormOutOfView {
  const adding = sdfAddingParts(objects.filter(isSDF), objects);
  if (!adding.length || adding.some(mesh => isObjectVisible(mesh, objects))) return '';
  const inView = adding.filter(mesh => mesh.userData.isolatedOut !== true), hidden = 'the other shapes that make the form are hidden (show them)';
  if (inView.some(mesh => cageFormless(mesh, objects) === 'coming')) return { said: formlessSaid(inView, objects, '', hidden, adding) };
  if (adding.every(mesh => isObjectHidden(mesh, objects))) { const said = formlessSaid(inView, objects, '', hidden, adding); return said ? { said } : 'hidden'; }
  return adding.some(mesh => mesh.userData.isolatedOut === true && !isObjectHidden(mesh, objects)) ? 'isolated' : '';
}

/** Matrix's pins: the shape under a place of the form, of those that add to
 * it (sdfAddingParts), the one whose own surface is nearest (inside one
 * counts for it); with one alone, that one. Null where it cannot be told,
 * as with a converted mesh among several (no quick field here). */
export function sdfShapeAt(wasm: SDFWasm, parts: THREE.Mesh[], hierarchy: THREE.Mesh[], point: THREE.Vector3): THREE.Mesh | null {
  const adding = sdfAddingParts(parts, hierarchy);
  let best: THREE.Mesh | null = adding.length === 1 ? adding[0] : null, least = Infinity;
  if (!best) for (const mesh of adding) {
    let value: number | undefined;
    try { value = sdfFieldAt(wasm, [mesh], hierarchy)?.(Float32Array.from(point.toArray()))[0]; } catch { /* No field to ask. */ }
    if (value === undefined || !Number.isFinite(value)) return null;
    if (value < least) { least = value; best = mesh; }
  }
  return best;
}

/** Matrix's names for areas ("on Nose"): of the named shapes that add to the
 * form (sdfAddingParts), the one whose own surface is nearest the point, or
 * null (a converted mesh has no quick field here and is skipped). */
export function sdfNearestShape(wasm: SDFWasm, parts: THREE.Mesh[], hierarchy: THREE.Mesh[], point: THREE.Vector3): string | null {
  let best: string | null = null, least = Infinity;
  for (const mesh of sdfAddingParts(parts, hierarchy)) {
    if (!mesh.name) continue;
    try {
      const value = sdfFieldAt(wasm, [mesh], hierarchy)?.(Float32Array.from(point.toArray()))[0];
      if (value !== undefined && Math.abs(value) < least) { least = Math.abs(value); best = mesh.name; }
    } catch { /* That shape is skipped. */ }
  }
  return best;
}

/** The SDF shapes among `models` as a worker job describes them (with
 * their groups, assemblies and shells in `hierarchy`): what a field job or
 * Matrix (matrix-job.ts) is sent. */
export function sdfJobObjects(models: THREE.Mesh[], hierarchy: THREE.Mesh[]): SDFDescriptor[] {
  const sdfs = models.filter(isSDF), groups = sdfScopeGroups(sdfs, hierarchy), whole = sdfBentWhole(sdfs, hierarchy);
  const assemblies = sdfAssemblies(sdfs, hierarchy), shells = sdfShells(sdfs, hierarchy);
  return sdfs.map(mesh => descriptor(mesh, hierarchy, groups, whole, assemblies, shells));
}

/** A text that changes whenever the form these shapes make does (shapes,
 * deformers, shells, groups, converted meshes' settings): as the mesher's
 * own key, with converted meshes' sources by key only (no buffers). */
export function sdfFormSignature(models: THREE.Mesh[], hierarchy: THREE.Mesh[]): string {
  return JSON.stringify(sdfJobObjects(models, hierarchy).map(entry =>
    entry.volume ? { ...entry, volume: { ...entry.volume, source: { key: entry.volume.source.key } } } : entry));
}

/** sdfFieldAt for shapes it cannot take, converted meshes and bent
 * primitives among them: the field at world points (xyz each), worked out
 * by `runner`'s worker as an export meshes it (SDFJob.field). Converted
 * meshes give exact distances to their triangles within `reach` of their
 * surfaces; further, their stored values or that reach. */
export function sdfFieldAtAsync(models: THREE.Mesh[], hierarchy: THREE.Mesh[], runner: SDFRunner, settings: Partial<SDFMeshing> = {}) {
  const objects = sdfJobObjects(models, hierarchy), key = `field-${THREE.MathUtils.generateUUID()}`;
  return async (points: Float32Array, reach = 0): Promise<Float32Array> => {
    const buffers = await runner.run({ objects, settings: normalizeSDFMeshing(settings), indexed: false, quality: 'export', field: { points, reach } }, key);
    const values = Array.isArray(buffers) ? buffers.find(buffer => buffer?.id === FIELD_RESULT)?.vertices : undefined;
    if (!(values instanceof Float32Array) || values.length !== points.length / 3) throw new Error('The worker returned no field.');
    return values;
  };
}

/**
 * A model's own mesh as the surface its group shows until it has one made
 * (a converted mesh, until its volume is drawn): the same buffers under a
 * geometry of the group's own, not a copy. A sculpt's are tens of megabytes
 * (94 MB for 1.3 million triangles); a copy held as many again for as long
 * as the group lived, and was sent to the graphics card a second time.
 *
 * Disposing a geometry frees its attributes' buffers on the card, whoever
 * else draws them: this one lets go of the borrowed attributes first.
 */
export function standIn(source: THREE.BufferGeometry): THREE.BufferGeometry {
  const result = new THREE.BufferGeometry();
  for (const [name, attribute] of Object.entries(source.attributes)) result.setAttribute(name, attribute);
  result.setIndex(source.index);
  for (const group of source.groups) result.addGroup(group.start, group.count, group.materialIndex);
  result.setDrawRange(source.drawRange.start, source.drawRange.count);
  result.boundingBox = source.boundingBox?.clone() ?? null; result.boundingSphere = source.boundingSphere?.clone() ?? null;
  result.name = source.name; result.userData = source.userData;
  result.addEventListener('dispose', () => { for (const name of Object.keys(result.attributes)) result.deleteAttribute(name); result.setIndex(null); });
  return result;
}

// Generated surfaces are owned here; immutable empty seeds and analytic
// parameters are what history/clipboard store. Modifiers borrow these buffers.
/** `softenedWords`: thin shapes meshed more coarsely than they asked for, in a sentence with their names (thin-shape.ts softenedSaid). */
export function createSDF(wasm: SDFWasm, objects: THREE.Mesh[], report: (message: string) => void = () => {}, runner?: SDFRunner,
  softenedWords: (softened: Softened) => string = () => '') {
  type Cache = { definition: string; quality: string; data: Map<THREE.Mesh, THREE.BufferGeometry> };
  type Group = {
    definition: string; models: THREE.Mesh[]; data: Map<THREE.Mesh, THREE.BufferGeometry>;
    full?: Cache; preview?: Cache; quality?: LiveQuality; requested?: string; version: number;
    // This group's drag-preview level and recent drag update times (recordDragUpdate);
    // `exact` false once this drag's settled-quality updates came too slowly.
    drag?: { level: number; times: number[]; exact?: boolean; exactTimes?: number[] };
    // How long its last settled-quality update took, in milliseconds.
    settledMs?: number;
    ready?: Cache; failureFeedback?: boolean; failed?: { key: string; message: string; reported: boolean };
    // Thin shapes its latest mesh shows softened, so that the converted form
    // beside them could be meshed at all (volume.ts volumeJob), and whether
    // the status line has said so (their key): once for each such set of shapes, never silently.
    softened?: string;
  };
  let previous = '', identities: THREE.Mesh[] = [], disposed = false;
  // Drag previews sample DRAG_LEVELS[level] times more coarsely, with a level
  // per preview group: dragging a Field-deformed volume costs more than a
  // sphere elsewhere.
  // The level rises while drag updates take over 45 ms (median of the last
  // three to five) and falls while the finer level is predicted to stay under
  // 40 ms (cost grows about as the factor to the power 2.5), so a slower
  // device trades detail for responsiveness. The first two updates of each
  // drag start cold and are not counted. Released results are always full quality.
  // The last level reached is remembered on this device as new groups' start,
  // separately for groups with volumes and analytic ones, which cost very
  // differently. Version 2 added the 1x level, so stored indices changed meaning.
  const DRAG_LEVEL_KEY = 'esper-drag-level-v2';
  type DragKind = 'volume' | 'analytic';
  const dragLevels: Record<DragKind, number> = { volume: 1, analytic: 1 };
  let dragSkip = 0, wasInteracting = false;
  for (const kind of ['volume', 'analytic'] as const) {
    try {
      const stored = Number(globalThis.localStorage?.getItem(`${DRAG_LEVEL_KEY}-${kind}`) ?? NaN);
      if (Number.isInteger(stored) && stored >= 0 && stored < DRAG_LEVELS.length) dragLevels[kind] = stored;
    } catch { /* Storage may be unavailable; start at the default level. */ }
  }
  const dragKind = (state: Group): DragKind => state.models.some(isGridShape) ? 'volume' : 'analytic';
  // After a volume group settles, compute one drag-quality preview of it in
  // the background and discard it: its samples and chunk meshes then wait in
  // the worker's caches, so grabbing an object starts from warm caches
  // (about 33 instead of 63 ms for the first update in Node). A queued warm-up
  // is dropped when a drag begins; a running one finishes rather than
  // restarting the worker, which would lose every cache.
  const dragState = (state: Group) => state.drag ??= { level: dragLevels[dragKind(state)], times: [] };
  function warmDrag(meshes: THREE.Mesh[], id: string, level: number) {
    if (!runner || !meshes.some(isGridShape)) return;
    const models = meshes.filter(isSDF), groups = sdfScopeGroups(models, objects), whole = sdfBentWhole(models, objects), assemblies = sdfAssemblies(models, objects);
    const shells = sdfShells(models, objects);
    const job: SDFJob = { objects: models.map(mesh => descriptor(mesh, objects, groups, whole, assemblies, shells)),
      settings: { resolution: 1, decimation: 0 }, indexed: true, quality: 'preview', interactive: DRAG_LEVELS[level], warm: true };
    runner.run(job, `warm:${id}`).catch(() => { /* A warm-up only fills caches. */ });
  }
  function recordDragUpdate(state: Group, ms: number) {
    if (dragSkip > 0) { dragSkip--; return; }
    const drag = dragState(state), times = drag.times;
    times.push(ms);
    if (times.length > 5) times.shift();
    if (times.length < 3) return;
    const median = [...times].sort((a, b) => a - b)[times.length >> 1];
    const finer = drag.level > 0 ? median * (DRAG_LEVELS[drag.level] / DRAG_LEVELS[drag.level - 1]) ** 2.5 : Infinity;
    const next = median > 45 ? Math.min(DRAG_LEVELS.length - 1, drag.level + 1) : finer < 40 ? drag.level - 1 : drag.level;
    if (next !== drag.level) {
      const kind = dragKind(state);
      drag.level = dragLevels[kind] = next; times.length = 0;
      try { globalThis.localStorage?.setItem(`${DRAG_LEVEL_KEY}-${kind}`, String(next)); } catch { /* Remembering is optional. */ }
    }
  }
  const groups = new Map<string, Group>(), owned = new Set<THREE.BufferGeometry>();
  const pending = new Set<Promise<void>>(), empty = new WeakMap<THREE.Mesh, THREE.BufferGeometry>();
  // The surfaces given out for models not meshed yet: a copy of an import, or none.
  const unmade = new WeakSet<THREE.BufferGeometry>();
  let geometries = new Map<THREE.Mesh, THREE.BufferGeometry>();
  const memberships = new Map<THREE.Mesh, THREE.Mesh[]>();
  let displayGroups: { members: THREE.Mesh[]; dependencies: THREE.Mesh[]; ready: boolean }[] = [];
  let formless: ReadonlySet<THREE.Mesh> = new Set();
  let meshing = { ...DEFAULT_SDF_MESHING };
  let triangles = 0, limited = false;
  let limitReason: string | undefined;
  // The worker's time for the latest finished update and drag update (the
  // Stats readout): `coarser` is the drag preview's cell factor, 1 when the
  // drag ran at finished quality.
  const timing: { settled?: number; drag?: { ms: number; coarser: number } } = {};
  const signature = (models: THREE.Mesh[]) => {
    const groups = sdfScopeGroups(models, objects), whole = runner ? sdfBentWhole(models, objects) : undefined, assemblies = sdfAssemblies(models, objects);
    const shells = sdfShells(models, objects);
    return JSON.stringify(models.map(mesh => {
    const entry = descriptor(mesh, objects, groups, whole, assemblies, shells);
    // Source triangles and NanoVDB bytes are immutable, potentially large.
    // Their source key identifies them without serializing buffers per frame.
    return { ...entry, deformation: runner ? entry.deformation : undefined,
      volume: entry.volume ? { ...entry.volume, source: { key: entry.volume.source.key } } : undefined };
  })); };
  const adopt = (data: Map<THREE.Mesh, THREE.BufferGeometry>) => { data.forEach(geometry => owned.add(geometry)); return data; };
  const matches = (cache: Cache | undefined, definition: string, quality: string, models: THREE.Mesh[]) =>
    cache?.definition === definition && cache.quality === quality && models.every(mesh => cache.data.has(mesh));
  function releaseUnused() {
    const retained = new Set(geometries.values());
    for (const state of groups.values()) for (const data of [state.data, state.full?.data, state.preview?.data, state.ready?.data]) {
      data?.forEach(geometry => retained.add(geometry));
    }
    for (const geometry of owned) if (!retained.has(geometry)) { retireGeometry(geometry); owned.delete(geometry); }
  }
  let requiredSources: THREE.Mesh[] = [];
  // Models the GPU draws (sdf-raymarch.ts), which need no mesh (see `skip`).
  let skipped: ReadonlySet<THREE.Mesh> = new Set();
  const api = {
    geometry: (object: THREE.Mesh) => geometries.get(object),
    /** Whether the surface given out for a model only stands in until it is meshed: a copy of its import, or none. */
    standsIn: (object: THREE.Mesh) => { const geometry = geometries.get(object); return !!geometry && unmade.has(geometry); },
    requireSources(sources: THREE.Mesh[]) { requiredSources = sources; },
    /** Models drawn without a mesh: a group the GPU draws apart all of whose
     * shapes are here makes none (see `update`). A hidden model an instance
     * shows is meshed regardless. */
    skip(models: ReadonlySet<THREE.Mesh>) { skipped = models; },
    get displayGroups() { return displayGroups; },
    /** The Cages with no form to give at the latest update, on show or shown by a linked copy: they have no surface. */
    get formless() { return formless; },
    get meshing() { return { ...meshing }; },
    get triangles() { return triangles; },
    get timing() { return { ...timing }; },
    get limited() { return limited; },
    get limitReason() { return limitReason; },
    get busy() { return pending.size > 0; },
    setMeshing(patch: Partial<SDFMeshing>) { meshing = normalizeSDFMeshing({ ...meshing, ...patch }); },
    // One update pass (update-pass.ts): the scene stands still while it runs.
    update(interacting = false) { return inUpdatePass(() => {
      if (disposed) return false;
      if (interacting && !wasInteracting) {
        dragSkip = 2; for (const id of groups.keys()) runner?.drop?.(`warm:${id}`);
        for (const state of groups.values()) if (state.drag) { state.drag.exact = undefined; state.drag.exactTimes = []; }
      }
      wasInteracting = interacting;
      const models = objects.filter(isSDF);
      const visible = new Set(models.filter(mesh => isObjectVisible(mesh, objects)));
      // Cutters, and the shapes of assemblies (sdf-scope.ts), which only cut.
      const held = sdfAssemblies(models, objects);
      // A cutter whose eye (or an ancestor's) is closed takes no part: hidden
      // is out of the scene, for cutters as for solids. One only isolated
      // out of view still cuts: isolation is a way of looking.
      const operators = models.filter(mesh => (normalizeSDF(mesh.userData.sdf).operation !== 'union' || held.has(mesh)) && !isObjectHidden(mesh, objects));
      // Hidden additive operands must not leave holes in the surviving
      // owners of a shared Boolean surface.
      const displayed = models.filter(mesh => visible.has(mesh) || operators.includes(mesh));
      const unseen = (mesh: THREE.Mesh) => !visible.has(mesh) && !operators.includes(mesh);
      const copied = new Set<THREE.Mesh>(requiredSources.filter(mesh => models.includes(mesh) && unseen(mesh)));
      const needsSources = models.some(mesh => !visible.has(mesh) && !operators.includes(mesh));
      const instances = needsSources ? objects.filter(mesh => isInstance(mesh) && isObjectVisible(mesh, objects)) : [];
      const links = instances.length ? resolveInstanceSources(objects) : new Map<THREE.Mesh, THREE.Mesh | null>();
      for (const instance of instances) for (const model of instanceModels(instance, objects, links)) {
        if (isSDF(model) && unseen(model)) copied.add(model);
      }
      // (A Cage with no form to give, still being made or refused, is not shown either, but it is no hidden source: it is
      // in no group, and a job of its own fails, "The volume source has no finite surface". With a linked copy of such a
      // Cage on show, that stopped every command, on any other shape: the review of the joined branch's mends, 24 December.)
      formless = new Set(models.filter(mesh => isCage(mesh) && unseen(mesh) && (copied.has(mesh) ? cageWaiting(mesh) : !!cageFormless(mesh, objects))));
      const linkedSources = new Set([...copied].filter(mesh => !formless.has(mesh)));
      const sources = [...linkedSources].sort((a, b) => collator.compare(a.uuid, b.uuid));
      const unmeshed = models.filter(mesh => skipped.has(mesh));
      const key = JSON.stringify([signature(models), meshing, interacting, displayed.map(mesh => mesh.uuid), sources.map(mesh => mesh.uuid), unmeshed.map(mesh => mesh.uuid)]);
      if (key === previous && models.length === identities.length && models.every((mesh, i) => mesh === identities[i]) &&
        ![...groups.values()].some(state => state.ready || state.failed && !state.failed.reported)) return false;
      previous = key; identities = [...models];
      const alive = new Set<string>();
      const output = new Map<THREE.Mesh, THREE.BufferGeometry>();
      const candidates: { members: THREE.Mesh[]; dependencies: THREE.Mesh[]; cache?: Cache; drawn?: boolean }[] = [];
      // The groups the GPU draws apart (sdfPreviewShapes) all of whose shapes
      // it draws make no mesh, and are left out of the groups meshed: apart
      // there, they do not meet the others. (The mesher would hold a scene's
      // converted meshes in one group with every shape not bent whole.)
      // A cutter (or an assembly's shape) is in every group it cuts: one that
      // also cuts a group that is meshed stays with it, or that group's mesh
      // would come out uncut.
      const drawable = unmeshed.length ? sdfGroups(displayed, objects, objects, true, true) : [];
      const drawnApart = drawable.filter(group => group.every(entry => skipped.has(entry.mesh)));
      const meshedToo = new Set(drawable.filter(group => !drawnApart.includes(group)).flatMap(group => group.map(entry => entry.mesh)));
      const apart = new Set(drawnApart.flatMap(group => group.map(entry => entry.mesh)).filter(mesh => !meshedToo.has(mesh)));
      // A visible linked copy can use a hidden source. Evaluate that source in
      // its own group so it keeps updating without joining the visible union.
      const previewGroups = [
        ...drawnApart.map(group => ({ group, source: false, drawn: true })),
        ...sdfGroups(apart.size ? displayed.filter(mesh => !apart.has(mesh)) : displayed, runner ? objects : [], objects).map(group => ({ group, source: false, drawn: false })),
        ...sources.flatMap(source => sdfGroups([source, ...operators], runner ? objects : [], objects).map(group => ({ group, source: true, drawn: false }))),
      ];
      for (const preview of previewGroups) {
        const group = preview.group;
        const meshes = group.map(entry => entry.mesh), additive = group.filter(solid).map(entry => entry.mesh);
        const id = `${preview.source ? 'source:' : ''}${meshes.map(mesh => mesh.uuid).join(',')}`, definition = signature(meshes);
        alive.add(id);
        let state = groups.get(id);
        if (!state) {
          // A changed group membership must not blank its last successful parts.
          const fallback = new Map(additive.flatMap(mesh => {
            let geometry = geometries.get(mesh);
            if (!geometry && mesh.geometry.getAttribute('position')?.count) { geometry = standIn(mesh.geometry); owned.add(geometry); unmade.add(geometry); }
            return geometry ? [[mesh, geometry] as const] : [];
          }));
          state = { definition: '', models: [], data: fallback, version: 0 }; groups.set(id, state);
        }
        // Drawn by the GPU: no mesh. A job asked for before stops (one done
        // since is kept, as below); the group keeps the surfaces it had, for a
        // quick fallback should the GPU stop drawing it, and never holds up
        // another's publication. Its definition is left as it was meshed, so
        // the update that meshes it again sees whether it changed.
        if (preview.drawn) {
          if (state.requested !== undefined) { state.version++; runner?.cancel?.(`live:${id}`); state.requested = undefined; }
          if (state.ready) {
            const ready = state.ready; state.ready = undefined;
            if (ready.definition === definition && additive.every(mesh => ready.data.has(mesh))) {
              state.data = ready.data;
              if (ready.quality === JSON.stringify(meshing)) state.full = ready; else state.preview = ready;
            }
          }
          state.failed = undefined;
          candidates.push({ members: additive, dependencies: meshes, drawn: true });
          for (const mesh of additive) if (state.data.has(mesh)) output.set(mesh, state.data.get(mesh)!);
          continue;
        }
        const changed = state.definition !== definition || meshes.some((mesh, i) => state!.models[i] !== mesh);
        // Only a changing SDF group needs a preview. Starting an ordinary cube
        // drag or a camera gesture leaves every unchanged SDF buffer intact.
        // The drag preview is marked so it never stands in for the settled result.
        // A group fast enough at its settled quality drags at it: no preview to replace on release.
        const exact = runner !== undefined && dragState(state).exact !== false && state.settledMs !== undefined && state.settledMs < EXACT_DRAG_MS;
        const quality: LiveQuality = interacting ? changed ? exact ? { ...meshing }
          : { resolution: 1, decimation: 0, interactive: DRAG_LEVELS[dragState(state).level], ...(meshing.fastDrag ? { fastDrag: true } : {}) }
          : state.quality ?? meshing : meshing;
        const qualityKey = JSON.stringify(quality), requested = JSON.stringify([definition, qualityKey]);
        state.definition = definition; state.models = meshes; state.quality = { ...quality };
        if (state.ready) {
          const ready = state.ready; state.ready = undefined;
          if (ready.definition === definition && ready.quality === qualityKey && additive.every(mesh => ready.data.has(mesh))) {
            state.data = ready.data;
            if (qualityKey === JSON.stringify(meshing)) state.full = ready; else state.preview = ready;
          }
        }
        const cached = matches(state.full, definition, qualityKey, additive) ? state.full
          : matches(state.preview, definition, qualityKey, additive) ? state.preview : undefined;
        if (cached) {
          if (state.requested !== requested) { state.version++; runner?.cancel?.(`live:${id}`); }
          state.data = cached.data; state.requested = requested; state.failed = undefined;
          if (state.failureFeedback) { report('SDF preview updated'); state.failureFeedback = false; }
        }
        else if (state.requested !== requested || changed) {
          state.requested = requested; state.failed = undefined;
          const version = ++state.version, current = state, requestedAt = performance.now();
          const finish = (data: Map<THREE.Mesh, THREE.BufferGeometry>) => {
            // The worker's own time for the job where it reports one: waiting
            // behind slow frames on this thread says nothing about its cost.
            const reported = [...data.values()].map(geometry => geometry.userData.elapsedMs as number | undefined).find(Number.isFinite);
            const ms = reported ?? performance.now() - requestedAt;
            if (quality.interactive) { recordDragUpdate(current, ms); timing.drag = { ms, coarser: quality.interactive }; }
            else if (!interacting) { current.settledMs = ms; timing.settled = ms; }
            else {
              timing.drag = { ms, coarser: 1 };
              // Settled-quality drag updates that come too slowly (median of
              // three, so one hiccup does not count) hand this drag to the preview levels.
              const drag = current.drag;
              if (drag && drag.exact !== false) {
                const times = drag.exactTimes ??= []; times.push(ms); if (times.length > 3) times.shift();
                if (times.length === 3 && [...times].sort((a, b) => a - b)[1] > EXACT_DRAG_LIMIT_MS) drag.exact = false;
              }
            }
            if (disposed || groups.get(id) !== current || current.version !== version || current.requested !== requested) {
              data.forEach(geometry => retireGeometry(geometry)); return;
            }
            for (const [mesh, geometry] of data) if (!additive.includes(mesh)) { retireGeometry(geometry); data.delete(mesh); }
            current.ready = { definition, quality: qualityKey, data: adopt(data) };
            if (!quality.interactive && !wasInteracting) warmDrag(meshes, id, dragState(current).level);
            if (current.failureFeedback) { report('SDF preview updated'); current.failureFeedback = false; }
          };
          const fail = (error: unknown) => {
            if (disposed || current.version !== version || current.requested !== requested || groups.get(id) !== current || (error as Error)?.name === 'AbortError') return;
            current.failed = { key: requested, message: error instanceof Error ? error.message : String(error), reported: false };
          };
          if (runner) {
            const promise = meshSDFAsync(meshes, quality, undefined, runner, true, `live:${id}`, 'preview', objects, quality.interactive ?? 0)
              .then(finish, fail).finally(() => pending.delete(promise));
            pending.add(promise);
          } else {
            try {
              finish(buildGroup(wasm, group, quality, quality.interactive, quality.interactive !== undefined, true));
            } catch (error) { fail(error); }
          }
          if (current.ready) {
            const ready = current.ready; current.ready = undefined; current.data = ready.data;
            if (qualityKey === JSON.stringify(meshing)) current.full = ready; else current.preview = ready;
          }
        }
        if (state.failed && !state.failed.reported) { report(`SDF: ${state.failed.message} · Keeping the last successful mesh`); state.failed.reported = true; state.failureFeedback = true; }
        // A mesh that shows a thin shape softened is never accepted silently (said at rest, not over a drag's own words).
        // (Read from the mesh in hand, so one brought back from the cache says it again.)
        else if (!state.failed && !interacting) {
          const note = [...state.data.values()].map(geometry => geometry.userData.softened as Softened | undefined).find(Boolean), key = JSON.stringify(note);
          if (note && state.softened !== key) { const words = softenedWords(note); if (words) report(`SDF · ${words}`); }
          state.softened = note && key;
        }
        candidates.push({ members: additive, dependencies: meshes, cache: matches(state.full, definition, qualityKey, additive) ? state.full
          : matches(state.preview, definition, qualityKey, additive) ? state.preview : undefined });
        for (const mesh of additive) if (state.data.has(mesh)) output.set(mesh, state.data.get(mesh)!);
      }
      for (const [id, state] of groups) if (!alive.has(id)) { state.version++; groups.delete(id); runner?.cancel?.(`live:${id}`); }
      for (const mesh of models) if (!output.has(mesh)) {
        // Keep a hidden object's last completed surface for a quick reveal.
        // A visible instance source above is refreshed even while hidden.
        // (A Cage with no form is not hidden: it takes no part, and has no
        // surface. It kept the one of its form before, and stayed on screen.)
        const previous = geometries.get(mesh);
        if (unseen(mesh) && !formless.has(mesh) && previous) {
          output.set(mesh, previous); continue;
        }
        let seed = empty.get(mesh); if (!seed || !owned.has(seed)) { seed = sdfSeed(); empty.set(mesh, seed); owned.add(seed); unmade.add(seed); }
        output.set(mesh, seed);
      }
      // Connected components of old AND new ownership prevent split/join
      // publication from mixing completed scene revisions. Unrelated work is free.
      const parent = new Map<THREE.Mesh, THREE.Mesh>();
      const root = (mesh: THREE.Mesh): THREE.Mesh => {
        const p = parent.get(mesh);
        if (!p) { parent.set(mesh, mesh); return mesh; }
        if (p === mesh) return mesh;
        const r = root(p); parent.set(mesh, r); return r;
      };
      const connect = (members: THREE.Mesh[]) => { for (const mesh of members) parent.set(root(mesh), root(members[0])); };
      for (const members of new Set(memberships.values())) connect(members.filter(mesh => output.has(mesh)));
      for (const candidate of candidates) connect(candidate.members);
      const blocked = new Set(candidates.filter(candidate => !candidate.cache && !candidate.drawn).flatMap(candidate => candidate.members.map(root)));
      const components = new Map<THREE.Mesh, { members: THREE.Mesh[]; dependencies: THREE.Mesh[]; ready: boolean }>();
      for (const candidate of candidates) {
        if (!candidate.members.length) continue;
        const key = root(candidate.members[0]), component = components.get(key) ?? { members: [], dependencies: [], ready: !blocked.has(key) };
        component.members.push(...candidate.members);
        for (const dependency of candidate.dependencies) if (!component.dependencies.includes(dependency)) component.dependencies.push(dependency);
        components.set(key, component);
      }
      displayGroups = [...components.values()];
      for (const candidate of candidates) {
        if (candidate.members.some(mesh => blocked.has(root(mesh)))) {
          for (const mesh of candidate.members) { const old = geometries.get(mesh); if (old) output.set(mesh, old); }
        } else if (candidate.cache) {
          for (const mesh of candidate.members) {
            memberships.set(mesh, candidate.members);
          }
        }
      }
      for (const mesh of memberships.keys()) if (!output.has(mesh)) memberships.delete(mesh);
      const updated = output.size !== geometries.size || [...output].some(([mesh, geometry]) => geometries.get(mesh) !== geometry);
      geometries = output; releaseUnused();
      // Triangles of the meshes made: a group the GPU draws has none.
      const shown = [...output].filter(([mesh]) => (visible.has(mesh) || linkedSources.has(mesh)) && !apart.has(mesh)).map(([, geometry]) => geometry);
      triangles = shown.reduce((sum, geometry) => sum + (geometry.index?.count ?? geometry.getAttribute('position').count) / 3, 0);
      limited = shown.some(geometry => geometry.userData.sdfLimited);
      limitReason = [...new Set(shown.map(geometry => geometry.userData.sdfLimitReason as string | undefined).filter(Boolean))].join(' ') || undefined;
      return updated;
    }); },
    /** Resolves when no job is pending. `current` false stops the wait
     * quietly, without updating again: a newer caller owns the evaluator. */
    async whenIdle(interacting = false, current: () => boolean = () => true) {
      api.update(interacting);
      while (pending.size && current()) {
        await Promise.allSettled([...pending]);
        if (!current()) return;
        api.update(interacting);
      }
      if (!current()) return;
      const failed = [...groups.values()].find(state => state.failed);
      if (failed) throw new Error(`SDF: ${failed.failed!.message}`);
    },
    retry() { for (const state of groups.values()) { state.requested = undefined; state.failed = undefined; } previous = ''; },
    dispose() {
      disposed = true; for (const [id, state] of groups) { state.version++; runner?.cancel?.(`live:${id}`); }
      displayGroups = []; formless = new Set(); memberships.clear(); groups.clear(); geometries.clear(); for (const geometry of owned) retireGeometry(geometry); owned.clear(); runner?.dispose?.();
    },
  };
  return api;
}
