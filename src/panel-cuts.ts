import * as THREE from 'three';
import { isSDF, normalizeSDF, sdfSolidBounds } from './sdf';
import { sdfAddingSolids, sdfShells, type SDFPanelSettings } from './sdf-scope';
import { roundLength } from './hollower';
import { isObjectHidden } from './object-visibility';
import { deformationDescriptor } from './sdf-deformation';
import { deformationReach } from './sdf-warp';
import { isGridShape } from './grid-shape';

// Panels: a form split by Panel cuts (nulls set to Panel, sdf-scope.ts) into
// pieces that print apart and go together again. Each cut is a plane, its
// null's local XZ plane facing +Y; the pieces are the parts of the form
// between the planes, with flat faces where they meet. A cut set to Keys
// gives those faces registration keys: half balls standing out of the piece
// below the plane, at the middle of the wall (where the form is deepest
// within the plane), into sockets a little larger in the piece above.
//
// Every piece is the form with what lies across its planes taken away by
// hard cuts, as SDFs, so it meshes as any SDF does: a block over the far
// side of each plane, less the keys where this piece keeps them; and the
// sockets, where the piece above takes them.

/** A cut as Make Panels uses it: its plane in world space, a point on it and
 * its unit normal (the null's local +Y), and its settings. */
export type PanelPlane = { id: string; origin: THREE.Vector3; normal: THREE.Vector3; settings: SDFPanelSettings };

/** The field of the form at world points, xyz each: sdf.ts sdfFieldAt, or
 * for converted meshes sdfFieldAtAsync, whose distances to their triangles
 * are exact within `reach` of their surfaces. */
export type FieldAt = (points: Float32Array, reach?: number) => Float32Array | Promise<Float32Array>;

/** A cell of the planes: for each plane, whether it lies above it. */
export type PanelSides = boolean[];

/** A registration key: on plane `plane`, a ball of the cut's key size
 * centred at `center`; `sides` is the cell of the other planes it lies in
 * (its own entry unused). */
export type PanelKey = { plane: number; center: THREE.Vector3; sides: PanelSides };

/** The most samples one search takes (pieces, or one plane's keys), and
 * the most points one request for the field takes. */
const MAX_SAMPLES = 2_000_000, CHUNK = 1 << 18;

/** A new Panel cut's sizes (main.ts: Create's Panel cut, and a null set to
 * Panel), from the thinnest shell wall among the SDFs among `models` it is
 * to cut (or, with no shell, a twentieth of their smallest side as it comes:
 * not rounded as the wall a new Shell starts with is, hollower.ts
 * defaultWall): keys 0.6 of it across and 5 of it apart, their sockets 4% of
 * it larger. `objects`: every scene object.
 * The SDFs not hidden (a hidden one takes no part: the originals a bake hid
 * sized a null's keys), or with none of them, all. One isolated out of view
 * counts: isolation is only a way of looking. */
export function panelDefaults(models: THREE.Mesh[], objects: THREE.Mesh[]) {
  const adding = (list: THREE.Mesh[]) => sdfAddingSolids(list.filter(mesh => isSDF(mesh) && normalizeSDF(mesh.userData.sdf).operation === 'union'), objects);
  const shown = adding(models.filter(mesh => !isObjectHidden(mesh, objects)));
  const solids = shown.length ? shown : adding(models);
  const walls = [...sdfShells(solids, objects).values()].flat().map(shell => shell.wall);
  let wall = walls.length ? Math.min(...walls) : 0;
  if (!(wall > 0)) {
    const size = sdfSolidBounds(solids).getSize(new THREE.Vector3());
    wall = Math.min(size.x, size.y, size.z) / 20 || 2.5;
  }
  const nice = (value: number) => roundLength(value) || value;
  return { key: nice(wall * .6), spacing: nice(wall * 5), clearance: nice(wall * .04) };
}

/** How far above `plane` a point lies (negative: below). */
export function heightAbove(plane: PanelPlane, point: THREE.Vector3): number {
  return plane.normal.dot(new THREE.Vector3().subVectors(point, plane.origin));
}

/** The plane of a Panel cut null: through its origin, facing its local +Y. */
export function panelPlane(object: THREE.Object3D, settings: SDFPanelSettings): PanelPlane {
  object.updateWorldMatrix(true, false);
  const origin = new THREE.Vector3().setFromMatrixPosition(object.matrixWorld);
  const normal = new THREE.Vector3(0, 1, 0).transformDirection(object.matrixWorld);
  return { id: object.uuid, origin, normal, settings };
}

const sidesKey = (sides: PanelSides) => sides.map(above => above ? '1' : '0').join('');

/** The sides of every plane a point lies on. */
export function sidesOf(planes: PanelPlane[], point: THREE.Vector3): PanelSides {
  return planes.map(plane => heightAbove(plane, point) > 0);
}

/** The field at many points (xyz each), a request at a time. */
async function sample(field: FieldAt, points: Float32Array, reach = 0): Promise<Float32Array> {
  const count = points.length / 3, values = new Float32Array(count);
  for (let start = 0; start < count; start += CHUNK) {
    const end = Math.min(count, start + CHUNK);
    values.set(await field(points.slice(start * 3, end * 3), reach), start);
  }
  return values;
}

/** The page's own work in a search runs in stretches of about this many
 * milliseconds at the most, with a break for its input and drawing between;
 * whether one is due is looked at every STRIDE points, or ROWS rows. */
const SLICE = 10, STRIDE = 4096, ROWS = 16;

/** A break for the page, its input and drawing: the browser's own
 * scheduler.yield where it has one, which costs no wait; else a timer. None
 * while the page is hidden: it draws nothing then, and a hidden tab's timers
 * are held back to one a second or less, which would only slow the search. */
function pause(): Promise<void> | undefined {
  if ((globalThis as { document?: { hidden?: boolean } }).document?.hidden) return undefined;
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  return scheduler?.yield ? scheduler.yield() : new Promise(resolve => setTimeout(resolve, 0));
}

/** A search's breaks: one is taken once SLICE ms have passed since the last.
 * (A request for the field counts as work: a break follows it at once, which
 * costs nothing where the worker answered it and the page waited idle.) */
function breaks(): () => Promise<void> {
  let since = performance.now();
  return async () => { if (performance.now() - since >= SLICE) { await pause(); since = performance.now(); } };
}

/** The pieces the planes make of the form: the cells of the planes that
 * hold some of it, found from the field on a lattice over `bounds` with
 * cells of `step` (or coarser, to keep within the samples one search takes),
 * ordered by their sides, below before above. `reach`: how far a Field or
 * lattice can pull the form out past `bounds` (bendReach). Only a form that
 * reaches the lattice's outermost points can run on past them: the box grown
 * by `reach` is then searched as well, while a cell the planes make there
 * (boxCells) is not found yet. */
export async function panelPieces(planes: PanelPlane[], field: FieldAt, bounds: THREE.Box3, step: number, reach = 0): Promise<PanelSides[]> {
  const found = new Map<string, PanelSides>();
  const outermost = await findCells(planes, field, bounds, step, found);
  if (outermost && reach > 0) {
    const grown = bounds.clone().expandByScalar(reach), cells = await boxCells(planes, grown);
    if (!cells || [...cells].some(cell => !found.has(cell))) await findCells(planes, field, grown, step, found, cells);
  }
  return [...found.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, sides]) => sides);
}

/** panelPieces' search of one lattice over `bounds`: the cells it finds are
 * added to `found`. Whether the form reaches the lattice's outermost points.
 * `wanted` (searching the grown box): the cells the planes make of it
 * (boxCells; null where there were too many to work out, as if any could be
 * there). A point is then asked for only where it could add a cell, one not
 * found yet: its own, or, near a plane while a cell of `wanted` is not found,
 * the one across (below); and the search ends once every cell of `wanted` is
 * found. The cells found are those the whole lattice would find, with fewer
 * requests. The page has a break every SLICE ms (`breaks`). */
async function findCells(planes: PanelPlane[], field: FieldAt, bounds: THREE.Box3, step: number, found: Map<string, PanelSides>,
  wanted?: Set<string> | null): Promise<boolean> {
  const size = bounds.getSize(new THREE.Vector3());
  let spacing = Math.max(step, 1e-9);
  const counts = () => [size.x, size.y, size.z].map(extent => Math.max(2, Math.ceil(extent / spacing) + 1));
  while (counts().reduce((a, b) => a * b, 1) > MAX_SAMPLES) spacing *= 1.25;
  const [nx, ny, nz] = counts(), rest = breaks();
  // The lattice's places along each axis, as a request holds them (in single precision).
  const along = (axis: 'x' | 'y' | 'z', n: number) => Float32Array.from({ length: n }, (_, i) => bounds.min[axis] + size[axis] * i / (n - 1));
  const xs = along('x', nx), ys = along('y', ny), zs = along('z', nz);
  // A point's heights above the planes, as heightAbove works them out, put in
  // `heights`; and its cell, as a number with a bit for each plane it lies
  // above (or past 52 planes, as sidesKey's text).
  const count = planes.length, numeric = count <= 52, bits = planes.map((_, p) => 2 ** p);
  const normals = planes.map(plane => plane.normal), origins = planes.map(plane => plane.origin);
  const measure = (x: number, y: number, z: number, heights: Float64Array): number | string => {
    let code = 0;
    for (let p = 0; p < count; p++) {
      const normal = normals[p], origin = origins[p];
      const height = normal.x * (x - origin.x) + normal.y * (y - origin.y) + normal.z * (z - origin.z);
      heights[p] = height;
      if (height > 0) code += bits[p];
    }
    return numeric ? code : sidesKey(Array.from(heights, height => height > 0));
  };
  const near = (heights: Float64Array) => { for (let p = 0; p < count; p++) if (Math.abs(heights[p]) < spacing) return true; return false; };
  // (`known`: the cells of `found`, as `measure` gives them; `left`: how many of `wanted` are not found.)
  const known = new Set<number | string>([...found.keys()].map(key => numeric ? [...key].reduce((code, bit, p) => bit === '1' ? code + bits[p] : code, 0) : key));
  let left = wanted ? [...wanted].filter(cell => !found.has(cell)).length : Infinity;
  const add = (heights: Float64Array, code: number | string) => {
    const sides = Array.from(heights, height => height > 0), key = sidesKey(sides);
    found.set(key, sides); known.add(code);
    if (wanted?.has(key)) left--;
  };
  // What lies across a plane can be thinner than the spacing (the cap a cut
  // takes off just below the top of a form) and hold no point of the
  // lattice. A point within a spacing of the plane that lies deeper in the
  // form than it lies from the plane shows it is there, as the field changes
  // no faster than the distance moved: for each cell not found, the place
  // across the plane with the most depth to spare is asked for afterwards.
  const across = new Map<number | string, { at: THREE.Vector3; margin: number }>();
  const heights = new Float64Array(count), elsewhere = new Float64Array(count);
  const take = async (points: Float32Array, values: Float32Array) => {
    for (let n = 0; n < values.length; n++) {
      if (n % STRIDE === 0) await rest();
      if (!(values[n] < 0)) continue;
      const x = points[n * 3], y = points[n * 3 + 1], z = points[n * 3 + 2], code = measure(x, y, z, heights);
      if (!known.has(code)) add(heights, code);
      for (let p = 0; p < count; p++) {
        // (Depth to spare by a rounding's width alone, at a face the plane lies on, is none.)
        const height = heights[p], margin = -values[n] - Math.abs(height);
        if (!(margin > spacing * 1e-3) || Math.abs(height) >= spacing) continue;
        const normal = normals[p], shift = (height > 0 ? -1 : 1) * (Math.abs(height) + margin / 2);
        const px = x + normal.x * shift, py = y + normal.y * shift, pz = z + normal.z * shift;
        const cell = measure(px, py, pz, elsewhere), best = across.get(cell);
        if (!known.has(cell) && !(best && best.margin >= margin)) across.set(cell, { at: new THREE.Vector3(px, py, pz), margin });
      }
    }
  };
  let outermost = false;
  if (wanted === undefined) {
    // Whole layers at a time, as many as one request takes.
    const layers = Math.max(1, Math.floor(CHUNK / (nx * ny)));
    for (let first = 0; first < nz; first += layers) {
      const last = Math.min(nz, first + layers), points = new Float32Array((last - first) * nx * ny * 3);
      let at = 0;
      for (let k = first; k < last; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        points[at++] = xs[i]; points[at++] = ys[j]; points[at++] = zs[k];
      }
      const values = await sample(field, points);
      await take(points, values);
      // (The first and last point of each row, column and layer.)
      for (let n = 0; n < values.length && !outermost; n++) {
        if (!(values[n] < 0)) continue;
        const i = n % nx, j = Math.floor(n / nx) % ny, k = first + Math.floor(n / (nx * ny));
        outermost = i === 0 || i === nx - 1 || j === 0 || j === ny - 1 || k === 0 || k === nz - 1;
      }
    }
  } else {
    // As many points as one request takes, from whichever layers, until each
    // cell of `wanted` is found. (A point in a cell found is wanted only for
    // the place across a plane near it, of use only while one is not.)
    const points = new Float32Array(CHUNK * 3);
    let at = 0;
    const ask = async () => { const asked = points.slice(0, at); at = 0; await take(asked, await sample(field, asked)); };
    // Along a row, a point's height above a plane only rises, or only falls,
    // or stays (as `measure` works it out from places that only rise), so
    // the side it lies on changes at most once, and whether it lies within a
    // spacing of the plane at most twice: those places, found by halving,
    // part the row into stretches whose points all lie alike, each looked at
    // once (and again after a request, which can find a cell).
    const first = (test: (i: number) => boolean) => { let low = 0, high = nx; while (low < high) { const middle = (low + high) >> 1; if (test(middle)) high = middle; else low = middle + 1; } return low; };
    const edges: number[] = [];
    for (let k = 0; k < nz && left > 0; k++) for (let j = 0; j < ny; j++) {
      if (j % ROWS === 0) await rest();
      const y = ys[j], z = zs[k];
      edges.length = 0; edges.push(0, nx);
      for (let p = 0; p < count; p++) {
        const normal = normals[p], origin = origins[p], rising = normal.x > 0;
        if (!(normal.x !== 0)) continue;
        const height = (i: number) => normal.x * (xs[i] - origin.x) + normal.y * (y - origin.y) + normal.z * (z - origin.z);
        edges.push(first(i => height(i) > 0 === rising), first(i => rising ? height(i) > -spacing : height(i) < spacing),
          first(i => rising ? !(height(i) < spacing) : !(height(i) > -spacing)));
      }
      edges.sort((a, b) => a - b);
      for (let e = 0; e + 1 < edges.length; e++) {
        const from = edges[e], to = edges[e + 1];
        if (from >= to) continue;
        const code = measure(xs[from], y, z, heights), close = near(heights);
        for (let i = from; i < to && !(known.has(code) && !(left > 0 && close)); i++) {
          points[at++] = xs[i]; points[at++] = y; points[at++] = z;
          if (at === points.length) await ask();
        }
      }
    }
    if (at && left > 0) await ask();
  }
  const missed = [...across.entries()].filter(([cell]) => !known.has(cell));
  if (missed.length) {
    const values = await sample(field, Float32Array.from(missed.flatMap(([, { at }]) => at.toArray())));
    missed.forEach(([, { at }], n) => { if (values[n] < 0) { const sides = sidesOf(planes, at); found.set(sidesKey(sides), sides); } });
  }
  return outermost;
}

/** The side of a plane where normal · x ≥ offset. */
type Face = { normal: THREE.Vector3; offset: number };

/** Where the plane normal · x = offset meets the planes of two faces, or
 * null where the three meet in no one point. */
function meeting(normal: THREE.Vector3, offset: number, a: Face, b: Face): THREE.Vector3 | null {
  const ab = new THREE.Vector3().crossVectors(a.normal, b.normal), det = normal.dot(ab);
  if (!(Math.abs(det) > 1e-9)) return null;
  return ab.multiplyScalar(offset)
    .addScaledVector(new THREE.Vector3().crossVectors(b.normal, normal), a.offset)
    .addScaledVector(new THREE.Vector3().crossVectors(normal, a.normal), b.offset)
    .divideScalar(det);
}

/** The most cells boxCells works out, more than any form is cut into: past
 * it, any cell may be there. */
const MAX_CELLS = 4096;

/** The cells of the planes that hold some of `box` (their keys, as sidesKey
 * gives them), worked out from the planes alone, with no field: the box is
 * parted by each plane in turn, a part kept on a side of it where one of its
 * corners lies past the plane by more than a millionth of the box (a sliver
 * thinner than that could make no piece). A part is its corners and the
 * faces bounding it. Null past MAX_CELLS cells. */
export async function boxCells(planes: PanelPlane[], box: THREE.Box3): Promise<Set<string> | null> {
  const extent = box.getSize(new THREE.Vector3()).length(), past = extent * 1e-6, near = extent * 1e-7, on = extent * 1e-9, rest = breaks();
  const faces: Face[] = [0, 1, 2].flatMap(axis => {
    const normal = new THREE.Vector3().setComponent(axis, 1);
    return [{ normal, offset: box.min.getComponent(axis) }, { normal: normal.clone().negate(), offset: -box.max.getComponent(axis) }];
  });
  const corners = Array.from({ length: 8 }, (_, i) => new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z));
  const distinct = (points: THREE.Vector3[]) => points.filter((point, n) => points.findIndex(other => other.distanceTo(point) <= on) === n);
  let parts: { sides: PanelSides; faces: Face[]; corners: THREE.Vector3[] }[] = [{ sides: [], faces, corners }];
  for (const plane of planes) {
    const next: typeof parts = [], offset = plane.normal.dot(plane.origin);
    for (const [index, part] of parts.entries()) {
      if (index % 64 === 63) await rest();
      const heights = part.corners.map(corner => heightAbove(plane, corner));
      const above = Math.max(...heights) > past, below = Math.min(...heights) < -past || !above;
      if (!(above && below)) { next.push({ ...part, sides: [...part.sides, above] }); continue; }
      // Where the plane crosses the part: where it meets two of its faces, within the rest.
      const crossing: THREE.Vector3[] = [];
      for (let a = 0; a < part.faces.length; a++) for (let b = a + 1; b < part.faces.length; b++) {
        const corner = meeting(plane.normal, offset, part.faces[a], part.faces[b]);
        if (corner && part.faces.every(face => face.normal.dot(corner) >= face.offset - near)) crossing.push(corner);
      }
      for (const side of [false, true]) {
        const sign = side ? 1 : -1, cut = { normal: plane.normal.clone().multiplyScalar(sign), offset: offset * sign };
        const kept = distinct([...part.corners.filter((_, n) => heights[n] * sign >= -on), ...crossing]);
        // (A face that holds fewer than three of its corners bounds the part no longer.)
        const bounding = [...part.faces, cut].filter(face => kept.filter(corner => Math.abs(face.normal.dot(corner) - face.offset) <= near).length >= 3);
        next.push({ sides: [...part.sides, side], faces: bounding, corners: kept });
      }
    }
    if (next.length > MAX_CELLS) return null;
    parts = next;
  }
  return new Set(parts.map(part => sidesKey(part.sides)));
}

/** Whether plane `index` parts any of `pieces` (panelPieces) from another: a
 * cut that misses the form has every piece on one side of it. */
export function planeCrosses(pieces: PanelSides[], index: number): boolean {
  return pieces.some(sides => sides[index]) && pieces.some(sides => !sides[index]);
}

/** Whether two cuts lie on one plane, facing either way (Create's second
 * Panel cut lands on the first): each keeps its keys clear of the other, so
 * neither has any, whatever their size. */
export function samePlane(a: PanelPlane, b: PanelPlane): boolean {
  return 1 - Math.abs(a.normal.dot(b.normal)) < 1e-9
    && Math.abs(heightAbove(a, b.origin)) <= 1e-9 * Math.max(1, a.origin.length(), b.origin.length());
}

/** How far the Fields and lattices bending `models` (each before they
 * blend) can move any point of them, at the most: the form reaches no
 * farther past their own box (sdfSolidBounds). Converted meshes are not
 * bent so. `hierarchy`: every scene object. */
export function bendReach(models: THREE.Mesh[], hierarchy: THREE.Mesh[]): number {
  return models.reduce((most, mesh) => isGridShape(mesh) ? most
    : Math.max(most, (deformationDescriptor(mesh, hierarchy) ?? []).reduce((sum, deformation) => sum + deformationReach(deformation), 0)), 0);
}

/** Two unit vectors across a plane's normal: its in-plane axes. */
function planeAxes(normal: THREE.Vector3): [THREE.Vector3, THREE.Vector3] {
  const helper = Math.abs(normal.y) < .9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const u = new THREE.Vector3().crossVectors(helper, normal).normalize();
  return [u, new THREE.Vector3().crossVectors(normal, u).normalize()];
}

/** How deep in the form a key's centre must lie: its socket and a fifth more. */
export function keyDepth(settings: SDFPanelSettings): number {
  return (settings.key / 2 + settings.clearance) * 1.2;
}

/** Registration keys for the cuts set to Keys: centres on each such plane
 * where the form is deep enough for the key's ball and its socket, the
 * deepest first, `spacing` or more apart, and twice that depth from the
 * other planes.
 * In a wall that is along its middle; on a solid face, over the face.
 * Depths are exact across the whole form (`bounds`). */
export async function panelKeys(planes: PanelPlane[], field: FieldAt, bounds: THREE.Box3): Promise<PanelKey[]> {
  const keys: PanelKey[] = [];
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(i => new THREE.Vector3(
    i & 1 ? bounds.max.x : bounds.min.x, i & 2 ? bounds.max.y : bounds.min.y, i & 4 ? bounds.max.z : bounds.min.z));
  const reach = bounds.getSize(new THREE.Vector3()).length();
  for (const [index, plane] of planes.entries()) {
    const { settings } = plane;
    if (settings.joint !== 'keys') continue;
    const [u, v] = planeAxes(plane.normal), need = keyDepth(settings);
    // The form's extent within the plane.
    let [u0, u1, v0, v1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const corner of corners) {
      const offset = new THREE.Vector3().subVectors(corner, plane.origin), a = offset.dot(u), b = offset.dot(v);
      [u0, u1, v0, v1] = [Math.min(u0, a), Math.max(u1, a), Math.min(v0, b), Math.max(v1, b)];
    }
    let grid = Math.max(settings.key / 4, 1e-9);
    while (Math.ceil((u1 - u0) / grid + 1) * Math.ceil((v1 - v0) / grid + 1) > MAX_SAMPLES) grid *= 1.25;
    const points: THREE.Vector3[] = [];
    for (let a = u0; a <= u1 + grid / 2; a += grid) for (let b = v0; b <= v1 + grid / 2; b += grid) {
      points.push(plane.origin.clone().addScaledVector(u, a).addScaledVector(v, b));
    }
    const depths = async (places: THREE.Vector3[]) => {
      const data = new Float32Array(places.length * 3);
      places.forEach((point, n) => point.toArray(data, n * 3));
      const values = await sample(field, data, reach);
      return places.map((point, n) => ({ point, depth: values[n] }));
    };
    let tried = await depths(points);
    // None deep enough: the middle of a flat wall square to the grid can run
    // between its lines (4 mm keys fit a 6 mm wall only within 0.36 mm of its
    // middle, the lines 1 mm apart). Each square of the grid that could hold
    // a place deep enough (the field changes no faster than the distance
    // moved) is looked at again as four squares half as large, down to a
    // 64th of the key.
    for (let side = grid; !tried.some(({ depth }) => depth <= -need) && side / 2 >= settings.key / 64; side /= 2) {
      const quarter = side / 4, finer = tried.filter(({ depth }) => depth <= -need + side * Math.SQRT1_2).flatMap(({ point }) =>
        [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([a, b]) => point.clone().addScaledVector(u, a * quarter).addScaledVector(v, b * quarter)));
      if (!finer.length || finer.length > MAX_SAMPLES) break;
      tried = await depths(finer);
    }
    const candidates = tried
      // Twice as far from the other cuts: a socket beside a cut where two
      // meet would leave a sliver of wall.
      .filter(({ point, depth }) => depth <= -need && planes.every((other, k) => k === index || Math.abs(heightAbove(other, point)) >= 2 * need))
      .sort((a, b) => a.depth - b.depth);
    // The deepest first, none nearer than the spacing to one chosen (a hash
    // of cells as large as the spacing finds the near ones).
    const spacing = settings.spacing, chosen = new Map<string, THREE.Vector3[]>();
    const cell = (point: THREE.Vector3) => [Math.floor(point.x / spacing), Math.floor(point.y / spacing), Math.floor(point.z / spacing)];
    for (const { point } of candidates) {
      const [cx, cy, cz] = cell(point);
      let near = false;
      for (let dx = -1; dx <= 1 && !near; dx++) for (let dy = -1; dy <= 1 && !near; dy++) for (let dz = -1; dz <= 1 && !near; dz++) {
        near = (chosen.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []).some(other => other.distanceTo(point) < spacing);
      }
      if (near) continue;
      const key = `${cx},${cy},${cz}`;
      chosen.set(key, [...(chosen.get(key) ?? []), point]);
      keys.push({ plane: index, center: point, sides: sidesOf(planes, point) });
    }
  }
  return keys;
}

/** The keys of plane `index` that join the piece with `sides` to its
 * neighbour across that plane. */
export function keysBetween(keys: PanelKey[], sides: PanelSides, index: number): PanelKey[] {
  return keys.filter(key => key.plane === index && key.sides.every((above, k) => k === index || above === sides[k]));
}

/** The default cube's side (sdf-primitives.ts). */
const CUBE = 2 / Math.sqrt(3);

/** A temporary SDF for a piece's cuts, parented (by id) to `parent`. */
function cutterShape(kind: 'cube' | 'sphere', operation: 'union' | 'subtract', parent: string | null): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  mesh.userData = { kind: `sdf-${kind}`, sdf: { blend: 0, operation, ...(operation === 'subtract' ? { hardCut: true } : {}) }, parentId: parent };
  return mesh;
}

/** A block over the side of `plane` given by `above`, `reach` across,
 * standing on the plane at `foot`. */
function sideBlock(plane: PanelPlane, foot: THREE.Vector3, above: boolean, reach: number, operation: 'union' | 'subtract', parent: string | null): THREE.Mesh {
  const block = cutterShape('cube', operation, parent), toward = above ? 1 : -1;
  block.position.copy(foot).addScaledVector(plane.normal, toward * reach / 2);
  block.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), plane.normal);
  block.scale.setScalar(reach / CUBE);
  block.updateMatrixWorld(true);
  return block;
}

/** A ball of `radius` at `center`. */
function ball(center: THREE.Vector3, radius: number, operation: 'union' | 'subtract', parent: string | null): THREE.Mesh {
  const sphere = cutterShape('sphere', operation, parent);
  sphere.position.copy(center); sphere.scale.setScalar(radius);
  sphere.updateMatrixWorld(true);
  return sphere;
}

/** The temporary SDFs that make the piece with `sides` of the form: for each
 * plane, a hard cut taking away its far side. A piece below a cut with keys
 * keeps them: that cut is a hard-cutting group (a null set to Subtract)
 * holding the block, the keys' balls cutting holes in it. A piece above
 * takes the sockets: balls larger by the clearance, cut hard. `reach`: how
 * far the blocks reach across (well past the form). `centre`: the form's
 * middle, which the blocks stand over (a plane is endless, and its cut's
 * plus may have been moved far along it from the form); without it, over
 * the plus. Returns them, and the nulls among them (for the hierarchy, not
 * for meshing). */
export function pieceCutters(planes: PanelPlane[], keys: PanelKey[], sides: PanelSides, reach: number, centre?: THREE.Vector3): { shapes: THREE.Mesh[]; nulls: THREE.Mesh[] } {
  const shapes: THREE.Mesh[] = [], nulls: THREE.Mesh[] = [];
  planes.forEach((plane, index) => {
    const above = sides[index], joined = keysBetween(keys, sides, index), radius = plane.settings.key / 2;
    // Where the form's middle meets the plane, straight across it.
    const foot = centre ? centre.clone().addScaledVector(plane.normal, -heightAbove(plane, centre)) : plane.origin;
    if (above) {
      shapes.push(sideBlock(plane, foot, false, reach, 'subtract', null));
      for (const key of joined) shapes.push(ball(key.center, radius + plane.settings.clearance, 'subtract', null));
    } else if (!joined.length) shapes.push(sideBlock(plane, foot, true, reach, 'subtract', null));
    else {
      const group = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
      group.userData = { kind: 'null', sdf: { blend: 0, operation: 'subtract', hardCut: true }, parentId: null };
      nulls.push(group);
      shapes.push(sideBlock(plane, foot, true, reach, 'union', group.uuid));
      for (const key of joined) shapes.push(ball(key.center, radius, 'subtract', group.uuid));
    }
  });
  return { shapes, nulls };
}

/** Names the pieces by where they lie: "Panel 1" and so on, in order. */
export function pieceNames(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `Panel ${i + 1}`);
}
