import * as THREE from 'three';
import type { CageRecord } from './cage-record';
import { CAGE_MM_PER_UNIT } from './grid-shape';
import { pinnedPoints } from './cage-edit';
import { cageLinks, cagePointsAfter } from './cage-parts';
import { SOFT_LEAST_WEIGHT, nearestPlace, softAlong, softReach, softWeight, type SoftCurve } from './cage-soft';
import { FIELD_SOFT_STRETCHES, normalizeField, type FieldAlong, type FieldData } from './field';
import { turnMemory, turnShareAbout } from './turn-share';

// A soft selection's move kept as a Field (docs/soft-selection.md, "The Cage: the Field moves the cage's points").
// A soft Field stands under its Cage in the Scene list. It bends no clay: it moves the Cage's points, each by the
// falloff from the stretches the Field keeps, so the Cage's own record (`userData.cage`) stays as it was and the form
// is made from the record with its Fields' moves in it (`cageForm`). Hiding or deleting the Field gives the form
// back; Collapse writes the moves into the record. The sums are a soft drag's own (cage-edit.ts, transform-math.ts):
// a point goes its weight's share of a move, of a turn's angle, and of a scale.

type Point = [number, number, number];

/** A Field that holds a soft move of a Cage's points. (One that moves shapes whole is none: whole-fields.ts.) */
export const isSoftField = (object: THREE.Object3D): boolean => object.userData.kind === 'field' && !!(object.userData.field as FieldData | undefined)?.soft && !(object.userData.field as FieldData).whole;

/** A soft Field as the sums take it: `frame` takes a point of the Cage's record into the Field's own frame. */
export type CageField = { frame: THREE.Matrix4; data: FieldData };

const idle = (data: FieldData) => !data.strength || data.translation.every(value => value === 0) && data.rotation.every(value => value === 0)
  && data.scale.every(value => value === 1);

/** The falloff's weight at `x` (in the Field's own frame), from the stretches of what was chosen (`core`). */
export function softShareAt(core: readonly number[], reach: number, curve: SoftCurve, x: THREE.Vector3): number {
  let most = 0;
  for (let k = 0; k < core.length; k += 7) {
    const weight = core[k + 6];
    if (weight <= most) continue;
    // (How far from the stretch: cage-soft.ts distanceToStretch, without its lists.)
    const ax = core[k], ay = core[k + 1], az = core[k + 2], dx = core[k + 3] - ax, dy = core[k + 4] - ay, dz = core[k + 5] - az;
    const length = dx * dx + dy * dy + dz * dz, px = x.x - ax, py = x.y - ay, pz = x.z - az;
    const t = length > 0 ? Math.min(1, Math.max(0, (px * dx + py * dy + pz * dz) / length)) : 0;
    most = Math.max(most, weight * softWeight(Math.hypot(px - t * dx, py - t * dy, pz - t * dz), reach, curve));
  }
  return most;
}

/** Whether a Field still stands on its cage as it did when its points were told (FieldAlong). */
const holds = (along: FieldAlong, frame: THREE.Matrix4) => along.frame.every((value, i) => Math.abs(value - frame.elements[i]) <= 1e-5 * (1 + Math.abs(value)));

/** The falloff's weight for each point of the record where the Field's reach goes along the cage (Surface), by where
 * the points stand as this Field takes them (`points`); null where it goes straight through space. */
function sharesAlong(field: CageField, record: CageRecord, points: readonly THREE.Vector3[]): number[] | null {
  const { soft, radius } = field.data;
  if (!soft?.along) return null;
  const at = new THREE.Vector3(), core = soft.core, stretches: { a: Point; b: Point; weight: number; ends?: [number, number] }[] = [], { ends } = soft.along, held = holds(soft.along, field.frame);
  for (let k = 0, i = 0; k < core.length; k += 7, i += 2) {
    stretches.push({ a: [core[k], core[k + 1], core[k + 2]], b: [core[k + 3], core[k + 4], core[k + 5]], weight: core[k + 6], ...(held ? { ends: [ends[i], ends[i + 1]] } : {}) });
  }
  return softAlong(points.map(point => at.copy(point).applyMatrix4(field.frame).toArray() as Point), cageLinks(record), stretches, radius, soft.curve);
}

/** One Field's move of a point of the record, in place; null where the Field moves nothing. `shares`: each point's
 * weight, where it is not told by the place alone (sharesAlong). */
type Mover = (point: THREE.Vector3, id: number) => void;
function mover(field: CageField, shares: readonly number[] | null = null): Mover | null {
  const { data, frame } = field, soft = data.soft;
  if (!soft || idle(data) || !(Math.abs(frame.determinant()) > 1e-12)) return null;
  const back = frame.clone().invert(), core = soft.core, reach = data.radius, [tx, ty, tz] = data.translation, [sx, sy, sz] = data.scale;
  const [rx, ry, rz] = data.rotation.map(angle => angle * Math.PI / 180), turns = rx !== 0 || ry !== 0 || rz !== 0;
  const x = new THREE.Vector3(), euler = new THREE.Euler(), turn = new THREE.Quaternion();
  return (point, id) => {
    x.copy(point).applyMatrix4(frame);
    const w = (shares ? shares[id] ?? 0 : softShareAt(core, reach, soft.curve, x)) * data.strength;
    if (w < SOFT_LEAST_WEIGHT) return;
    x.set(x.x * (1 + w * (sx - 1)), x.y * (1 + w * (sy - 1)), x.z * (1 + w * (sz - 1)));
    if (turns) x.applyQuaternion(turn.setFromEuler(euler.set(rx * w, ry * w, rz * w, 'XYZ')));
    x.x += w * tx; x.y += w * ty; x.z += w * tz;
    point.copy(x).applyMatrix4(back);
  };
}

/** A record with these points, as a drag leaves one (cage-edit.ts movedCage): folds allowed, a frozen guide dropped. */
function withPoints(record: CageRecord, verts: Point[]): CageRecord {
  const next: CageRecord = { ...record, verts, freeform: true };
  delete next.frozen;
  return next;
}

/** `base` with each point moved by the Fields, in their order; a pinned point stays. `base` itself where none moves
 * anything. */
export function cageUnderFields(base: CageRecord, fields: readonly CageField[]): CageRecord {
  const { points, movers } = carried(base, fields);
  if (!movers.length) return base;
  let verts: Point[] | undefined;
  base.verts.forEach((at, id) => {
    const point = points[id];
    if ((point.x !== at[0] || point.y !== at[1] || point.z !== at[2]) && point.toArray().every(Number.isFinite)) (verts ??= base.verts.slice() as Point[])[id] = [point.x, point.y, point.z];
  });
  return verts ? withPoints(base, verts) : base;
}

/** Where the Fields, one after another, bring each point of `base`, and each Field's move as it was made there. */
function carried(base: CageRecord, fields: readonly CageField[]): { points: THREE.Vector3[]; movers: Mover[] } {
  const pinned = pinnedPoints(base), points = base.verts.map(at => new THREE.Vector3(at[0], at[1], at[2])), movers: Mover[] = [];
  for (const field of fields) {
    if (!field.data.soft || idle(field.data)) continue;
    const move = mover(field, sharesAlong(field, base, points));
    if (!move) continue;
    movers.push(move);
    points.forEach((point, id) => { if (!pinned.has(id)) move(point, id); });
  }
  return { points, movers };
}

/** `base` with the points of `wanted` put where the Fields then show them at the places asked (the record's units):
 * a point dragged under its Fields goes where the hand put it. Each is found from where the point is now, by
 * steps on the Fields' move measured about it, or failing that by plain ones. Where neither arrives, the nearest
 * found: a Field that moves farther than it reaches folds space over, and some places are then shown by no point. */
export function cageBaseUnder(base: CageRecord, fields: readonly CageField[], wanted: ReadonlyMap<number, Point>): CageRecord {
  if (!fields.some(field => field.data.soft?.along)) return baseUnder(base, fields, wanted);
  // (Along the cage a point's weight goes by where its neighbours stand too, so no point can be solved by itself. All
  // are, together, by Anderson's sums: each round's miss is taken off, less what the last few rounds show such a step
  // to overshoot by. The best round is kept.)
  const pinned = pinnedPoints(base), ids = [...wanted.keys()].filter(id => !pinned.has(id) && base.verts[id] && wanted.get(id)!.every(Number.isFinite));
  if (!ids.length) return base;
  const goal = ids.flatMap(id => wanted.get(id)!), most = (values: readonly number[]) => values.reduce((best, value) => Math.max(best, Math.abs(value)), 0);
  const dot = (one: readonly number[], other: readonly number[]) => one.reduce((sum, value, k) => sum + value * other[k], 0);
  const put = (x: readonly number[]) => { const verts = base.verts.slice() as Point[]; ids.forEach((id, k) => { verts[id] = [x[3 * k], x[3 * k + 1], x[3 * k + 2]]; }); return withPoints(base, verts); };
  const missed = (x: readonly number[]) => { const { verts } = cageUnderFields(put(x), fields); return ids.flatMap((id, k) => verts[id].map((value, axis) => goal[3 * k + axis] - value)); };
  const size = 1 + most(goal), start = ids.flatMap(id => base.verts[id]);
  let best = start, least = Infinity;
  for (let x = start, miss = missed(x), steps: number[][] = [], turns: number[][] = [], round = 0; ; round++) {
    const off = most(miss);
    if (off < least) { best = x; least = off; }
    if (least <= 1e-9 * size || round >= 40) break;
    // What of each of the last steps to take back: the least squares of the misses' changes against this miss.
    const sums = turns.map((one, i) => [...turns.map((other, j) => dot(one, other) * (i === j ? 1 + 1e-12 : 1)), dot(one, miss)]), count = sums.length;
    for (let i = 0; i < count; i++) for (let j = i + 1; j < count; j++) { const by = sums[i][i] ? sums[j][i] / sums[i][i] : 0; for (let k = i; k <= count; k++) sums[j][k] -= by * sums[i][k]; }
    const parts = turns.map(() => 0);
    for (let i = count - 1; i >= 0; i--) { let rest = sums[i][count]; for (let j = i + 1; j < count; j++) rest -= sums[i][j] * parts[j]; parts[i] = sums[i][i] ? rest / sums[i][i] : 0; }
    let step = miss.map((value, k) => parts.reduce((sum, part, i) => sum - part * (steps[i][k] + turns[i][k]), value));
    const long = most(step);
    if (!Number.isFinite(long)) break;
    if (long > size) step = step.map(value => value * size / long);
    const next = x.map((value, k) => value + step[k]), then = missed(next);
    steps = [...steps, step].slice(-5); turns = [...turns, then.map((value, k) => value - miss[k])].slice(-5);
    x = next; miss = then;
  }
  return best === start ? base : put(best);
}
function baseUnder(base: CageRecord, fields: readonly CageField[], wanted: ReadonlyMap<number, Point>): CageRecord {
  const { movers } = carried(base, fields);
  const pinned = pinnedPoints(base), verts = base.verts.slice() as Point[];
  const showFor = (id: number) => (from: THREE.Vector3) => { const point = from.clone(); for (const move of movers) move(point, id); return point; };
  let changed = false;
  for (const [id, place] of wanted) {
    if (pinned.has(id) || !base.verts[id] || !place.every(Number.isFinite)) continue;
    const goal = new THREE.Vector3(...place), size = 1 + goal.length(), show = showFor(id);
    // Two ways from where the point is now, the second where the first does not arrive: by the measured step and
    // the plain one, and by the plain one alone (as if the Fields moved the point as they move it here). The
    // measured step arrives where the Fields move as far as they reach and the plain one never settles; the plain
    // one where the point stands on what was chosen, a corner of a falloff, and a measure to one side of it says
    // nothing of the other and leads away.
    const found = (measured: boolean) => {
      const at = movers.length ? new THREE.Vector3(...base.verts[id]) : goal.clone();
      let shown = show(at), least = shown.distanceTo(goal);
      for (let step = 0; step < 40 && least > 1e-12 * size; step++) {
        const rest = goal.clone().sub(shown), strides = [rest];
        if (measured) {
          // How the shown place changes with the point's own, by small steps along each axis.
          const h = 1e-6 * size, columns = [0, 1, 2].map(axis => show(at.clone().setComponent(axis, at.getComponent(axis) + h)).sub(shown).divideScalar(h));
          const change = new THREE.Matrix3().set(columns[0].x, columns[1].x, columns[2].x, columns[0].y, columns[1].y, columns[2].y, columns[0].z, columns[1].z, columns[2].z);
          if (Math.abs(change.determinant()) > 1e-9) strides.unshift(rest.clone().applyMatrix3(change.invert()));
        }
        let came = false;
        for (const stride of strides) {
          // (Each step shortened until it comes nearer.)
          for (let part = 1; part > 1e-4 && !came; part /= 2) {
            const tried = at.clone().addScaledVector(stride, part), there = show(tried), off = there.distanceTo(goal);
            if (off < least) { at.copy(tried); shown = there; least = off; came = true; }
          }
          if (came) break;
        }
        if (!came) break;
      }
      return { at, least };
    };
    const first = found(true), second = first.least > 1e-9 * size ? found(false) : first;
    const best = second.least < first.least ? second.at : first.at;
    const [x, y, z] = base.verts[id];
    if (best.x !== x || best.y !== y || best.z !== z) { verts[id] = [best.x, best.y, best.z]; changed = true; }
  }
  return changed ? withPoints(base, verts) : base;
}

// ---- The scene's side: which Fields move a Cage, and the form they make of it ----

let scene: () => readonly THREE.Mesh[] = () => [];
/** The page's objects, for `cageForm`: main.ts sets it once. */
export function setCageFieldScene(objects: () => readonly THREE.Mesh[]) { scene = objects; }

/** A Field shown before it is kept (a gesture under way): the Field it stands for, or null for one more after the
 * Cage's others; its pose in the world and its data. */
export type CageFieldPreview = { field: THREE.Mesh | null; matrix: THREE.Matrix4; data: FieldData };
const previews = new WeakMap<THREE.Object3D, CageFieldPreview>();
export function previewCageField(mesh: THREE.Object3D, preview: CageFieldPreview | null) {
  if (preview) previews.set(mesh, preview); else previews.delete(mesh);
}

/** The soft Fields that move a Cage's points, in the Scene list's order: those that stand under it and are not
 * hidden (a hidden shape takes no part). */
export function cageFieldsOf(mesh: THREE.Object3D, objects: readonly THREE.Mesh[] = scene()): THREE.Mesh[] {
  return objects.filter(object => object.userData.parentId === mesh.uuid && object.userData.hidden !== true && isSoftField(object));
}

// (A pose is taken to a ten-millionth, a place to a millionth of a millimetre: a Cage moved with its Fields keeps
// them where they were on it but for the last bits of the sums, which must not make its form anew.)
const fine = (value: number) => Math.round(value * 1e7) / 1e7, near = (value: number) => Math.round(value * 1e6) / 1e6;
function frameOf(mesh: THREE.Object3D, matrix: THREE.Matrix4): THREE.Matrix4 {
  const frame = matrix.clone().invert().multiply(mesh.matrixWorld).multiply(new THREE.Matrix4().makeScale(CAGE_MM_PER_UNIT, CAGE_MM_PER_UNIT, CAGE_MM_PER_UNIT));
  const e = frame.elements;
  for (let i = 0; i < 12; i++) e[i] = fine(e[i]);
  for (let i = 12; i < 15; i++) e[i] = near(e[i]);
  // (The last row is 0 0 0 1 but for the sums' last bits, which would else count as another pose and, in the
  // sharing out that a point's place ends with, move every point by a hair.)
  e[3] = e[7] = e[11] = 0; e[15] = 1;
  return frame;
}
const cores = new WeakMap<number[], number>();
let coreCount = 0;
const coreId = (core: number[]) => { let id = cores.get(core); if (id === undefined) cores.set(core, id = ++coreCount); return id; };

/** The Fields that move `mesh`'s points now, as the sums take them (a gesture's preview among them), and a text
 * that changes when any of it does. */
export function cageFieldsActing(mesh: THREE.Object3D, objects: readonly THREE.Mesh[] = scene()): { fields: CageField[]; signature: string } {
  const preview = previews.get(mesh), kept = cageFieldsOf(mesh, objects);
  if (!kept.length && !preview) return { fields: [], signature: '' };
  mesh.updateWorldMatrix(true, false);
  const list: { matrix: THREE.Matrix4; data: FieldData }[] = kept.map(field => {
    field.updateWorldMatrix(true, false);
    return preview?.field === field ? preview : { matrix: field.matrixWorld, data: field.userData.field as FieldData };
  });
  if (preview && !preview.field) list.push(preview);
  const fields: CageField[] = [], parts: string[] = [];
  for (const { matrix, data } of list) {
    if (!data.soft || idle(data) || !(Math.abs(matrix.determinant()) > 1e-12)) continue;
    const frame = frameOf(mesh, matrix);
    fields.push({ frame, data });
    parts.push(`${frame.elements.join(',')};${data.radius};${data.strength};${data.translation};${data.rotation};${data.scale};${data.soft.curve};${data.soft.along ? holds(data.soft.along, frame) ? `along ${coreId(data.soft.along.ends)}` : 'along' : ''};${coreId(data.soft.core)}`);
  }
  return { fields, signature: parts.join('|') };
}

// (Two forms of each Cage, the one its kept Fields make and the one a gesture's preview makes: the preview comes and
// goes, a new one at every move of the hand, and the form before it is then the same object as it was.)
type Held = { base: CageRecord; signature: string; form: CageRecord };
const forms = new WeakMap<THREE.Object3D, { kept?: Held; preview?: Held }>();
/** The record a Cage's form is made from: its own, with its soft Fields' moves in it. The same object while neither
 * the record nor a Field has changed; the Cage's own record where no Field moves it. */
export function cageForm(mesh: THREE.Object3D): CageRecord {
  const base = mesh.userData.cage as CageRecord, { fields, signature } = cageFieldsActing(mesh);
  if (!fields.length || !base) { if (!previews.has(mesh)) forms.delete(mesh); return base; }
  let held = forms.get(mesh);
  if (!held) forms.set(mesh, held = {});
  const slot = previews.has(mesh) ? 'preview' : 'kept', had = held[slot];
  if (had && had.base === base && had.signature === signature) return had.form;
  const form = cageUnderFields(base, fields);
  held[slot] = { base, signature, form };
  return form;
}

/** The record with the moves of the Cage's soft Fields written into it, from the first down to `last`, and those
 * Fields: Collapse (the page removes them and keeps the record, as one step). `hidden` instead where a hidden soft
 * Field stands above `last`, or `last` is hidden itself: it would be left to act after the moves it acted before,
 * and the form would change when it is shown again. Null where `last` moves no points of this Cage. */
export function cageCollapsed(mesh: THREE.Object3D, last: THREE.Mesh, objects: readonly THREE.Mesh[] = scene()): { record: CageRecord; fields: THREE.Mesh[] } | { hidden: THREE.Mesh } | null {
  const under = objects.filter(object => object.userData.parentId === mesh.uuid && isSoftField(object)), place = under.indexOf(last);
  if (place < 0) return null;
  const hidden = under.slice(0, place + 1).find(object => object.userData.hidden === true);
  if (hidden) return { hidden };
  const kept = cageFieldsOf(mesh, objects), end = kept.indexOf(last);
  if (end < 0) return null;
  mesh.updateWorldMatrix(true, false);
  const fields = kept.slice(0, end + 1);
  return { record: cageUnderFields(mesh.userData.cage as CageRecord, fields.map(field => {
    field.updateWorldMatrix(true, false);
    return { frame: frameOf(mesh, field.matrixWorld), data: field.userData.field as FieldData };
  })), fields };
}

/** A soft Field's stretches in the world, its reach there and its falloff: what the display tints its Cage by while
 * the Field is selected (soft-tint.ts). The stretches are shown where the Field has moved them to (what was chosen
 * moves whole), so the gradient lies on the clay that moved, not where it came from. */
export function softFieldShown(field: THREE.Object3D): { stretches: { a: Point; b: Point; weight: number }[]; reach: number; curve: SoftCurve } | null {
  const data = field.userData.field as FieldData | undefined, core = data?.soft?.core;
  if (!data || !core) return null;
  field.updateWorldMatrix(true, false);
  const stretches: { a: Point; b: Point; weight: number }[] = [], point = new THREE.Vector3();
  const whole = new THREE.Matrix4().compose(new THREE.Vector3(...data.translation), new THREE.Quaternion().setFromEuler(new THREE.Euler(...data.rotation.map(angle => angle * Math.PI / 180) as Point, 'XYZ')),
    new THREE.Vector3(...data.scale)).premultiply(field.matrixWorld);
  for (let k = 0; k < core.length; k += 7) {
    stretches.push({ a: point.set(core[k], core[k + 1], core[k + 2]).applyMatrix4(whole).toArray(), b: point.set(core[k + 3], core[k + 4], core[k + 5]).applyMatrix4(whole).toArray(),
      weight: core[k + 6] * data.strength });
  }
  return { stretches, reach: data.radius * field.matrixWorld.getMaxScaleOnAxis(), curve: data.soft!.curve };
}

/** The Fields under a Cage that act before `field`, as the sums take them. */
function fieldsBefore(mesh: THREE.Object3D, field: THREE.Mesh, objects: readonly THREE.Mesh[]): CageField[] {
  const place = objects.indexOf(field);
  return cageFieldsOf(mesh, objects).filter(each => objects.indexOf(each) < place).map(each => {
    each.updateWorldMatrix(true, false);
    return { frame: frameOf(mesh, each.matrixWorld), data: each.userData.field as FieldData };
  });
}
/** How a Field that stands at `matrix` in the world stands on the Cage (FieldAlong). */
export const softFieldFrame = (mesh: THREE.Object3D, matrix: THREE.Matrix4): number[] => { mesh.updateWorldMatrix(true, false); return [...frameOf(mesh, matrix).elements]; };

/** What a soft Field that stands under the Cage takes hold of there, for its reach to go along the cage: the points
 * nearest the ends of its stretches. */
export function softFieldAlong(mesh: THREE.Object3D, field: THREE.Mesh, objects: readonly THREE.Mesh[] = scene()): FieldAlong | null {
  const core = (field.userData.field as FieldData | undefined)?.soft?.core, base = mesh.userData.cage as CageRecord | undefined;
  if (!core || !base) return null;
  field.updateWorldMatrix(true, false);
  const frame = softFieldFrame(mesh, field.matrixWorld), into = new THREE.Matrix4().fromArray(frame), points = carried(base, fieldsBefore(mesh, field, objects)).points.map(point => point.applyMatrix4(into).toArray() as Point);
  const ends: number[] = [];
  for (let k = 0; k < core.length; k += 7) ends.push(nearestPlace(points, [core[k], core[k + 1], core[k + 2]]), nearestPlace(points, [core[k + 3], core[k + 4], core[k + 5]]));
  return ends.every(id => id >= 0) ? { ends, frame } : null;
}

/** Tells the Cage's soft Fields whose reach goes along it, hidden ones too, which of its points they stand on now, in
 * the Undo step that is open: a Field that was itself moved takes hold where it now stands, and where the Cage's points
 * have other numbers than in `before` (a tool has cut or merged it) each keeps the points it had. */
export function softFieldsHold(mesh: THREE.Object3D, before: CageRecord | null = null, objects: readonly THREE.Mesh[] = scene()) {
  for (const field of objects) {
    const data = field.userData.field as FieldData | undefined, along = data?.soft?.along;
    if (!along || field.userData.parentId !== mesh.uuid || !isSoftField(field)) continue;
    field.updateWorldMatrix(true, false);
    const frame = softFieldFrame(mesh, field.matrixWorld), held = holds(along, new THREE.Matrix4().fromArray(frame));
    if (held && !before) continue;
    const ends = held ? cagePointsAfter(before!, mesh.userData.cage as CageRecord, along.ends) : null;
    const next = ends?.every(id => id >= 0) ? { ends, frame } : softFieldAlong(mesh, field, objects);
    if (next) field.userData.field = normalizeField({ ...data, soft: { ...data!.soft!, along: next } });
  }
}

/** What the Cage's soft Fields hold now, hidden ones too: calling it puts that back (a gesture that changed the Cage's
 * cells, taken back: cage-handles.ts). */
export function softFieldsKept(mesh: THREE.Object3D, objects: readonly THREE.Mesh[] = scene()): () => void {
  const kept = objects.filter(field => field.userData.parentId === mesh.uuid && isSoftField(field)).map(field => [field, field.userData.field as FieldData] as const);
  return () => { for (const [field, data] of kept) field.userData.field = data; };
}

const shownPoints = new WeakMap<THREE.Object3D, { base: CageRecord; data: FieldData; pose: string; points: { at: Point; weight: number }[] }>();
/** Of a soft Field whose reach goes along the cage: every point of its Cage where it shows now, in the world, with how
 * much of the move it takes. The same list while nothing of it changes (the page asks at every frame). Null for any
 * other Field. */
export function softFieldPoints(mesh: THREE.Object3D, field: THREE.Mesh, objects: readonly THREE.Mesh[] = scene()): { at: Point; weight: number }[] | null {
  const data = field.userData.field as FieldData | undefined, base = mesh.userData.cage as CageRecord | undefined;
  if (!data?.soft?.along || !base) return null;
  field.updateWorldMatrix(true, false); mesh.updateWorldMatrix(true, false);
  const pose = `${cageFieldsActing(mesh, objects).signature}|${field.matrixWorld.elements}|${mesh.matrixWorld.elements}`, had = shownPoints.get(field);
  if (had && had.base === base && had.data === data && had.pose === pose) return had.points;
  const shares = sharesAlong({ frame: frameOf(mesh, field.matrixWorld), data }, base, carried(base, fieldsBefore(mesh, field, objects)).points)!, point = new THREE.Vector3(), pinned = pinnedPoints(base);
  const points = cageForm(mesh).verts.map((at, id) => ({ at: point.set(at[0], at[1], at[2]).multiplyScalar(CAGE_MM_PER_UNIT).applyMatrix4(mesh.matrixWorld).toArray() as Point, weight: pinned.has(id) ? 0 : shares[id] * data.strength }));
  shownPoints.set(field, { base, data, pose, points });
  return points;
}

// ---- From a gesture to a Field ----

/** What a gesture did to what is chosen, in the world: a point x of it went to linear x + travel. */
export type SoftChange = { linear: THREE.Matrix3; travel: THREE.Vector3 };
export type SoftKind = 'move' | 'turn' | 'scale';
export const SOFT_FIELD_NAMES: Readonly<Record<SoftKind, string>> = { move: 'Soft move', turn: 'Soft turn', scale: 'Soft scale' };

const IDENTITY = new THREE.Matrix3();
// (How nearly along a turn Field's own line a nudge must turn to join it: the cosine of half a degree.)
const SAME_WAY = Math.cos(.5 * Math.PI / 180);
const same = (a: THREE.Matrix3, b: THREE.Matrix3, within = 1e-9) => a.elements.every((value, i) => Math.abs(value - b.elements[i]) <= within);

/** What a soft Field holds: a move, a turn about its own Y, a scale along its own axes; null for a mix of them, or
 * for none. */
export function softFieldKind(data: FieldData): SoftKind | null {
  const moves = data.translation.some(value => value !== 0), turns = data.rotation.some(value => value !== 0), scales = data.scale.some(value => value !== 1);
  return moves && !turns && !scales ? 'move' : turns && !scales && !moves && data.rotation[0] === 0 && data.rotation[2] === 0 ? 'turn' : scales && !moves && !turns ? 'scale' : null;
}

/** A point that `linear x + travel` leaves where it is, the nearest to `about`: the pivot of a turn or a scale. */
function fixedPoint(linear: THREE.Matrix3, travel: THREE.Vector3, about: THREE.Vector3): THREE.Vector3 | null {
  // (I - L) p = travel: p = about + A^T (A A^T + e)^-1 (travel - A about), the least step from `about`.
  const a = new THREE.Matrix3().set(1, 0, 0, 0, 1, 0, 0, 0, 1), l = linear.elements;
  a.elements.forEach((value, i) => { a.elements[i] = value - l[i]; });
  const at = a.clone().transpose(), aat = a.clone().multiply(at), size = Math.max(...aat.elements.map(Math.abs));
  if (!(size > 1e-18)) return null;
  [0, 4, 8].forEach(i => { aat.elements[i] += size * 1e-12; });
  const rest = travel.clone().sub(about.clone().applyMatrix3(a));
  const step = rest.applyMatrix3(aat.invert()).applyMatrix3(at);
  return step.toArray().every(Number.isFinite) ? about.clone().add(step) : null;
}

/** The axes and values of a symmetric matrix (a scale along some axes), by Jacobi's turns; null where it is not one. */
function axesOf(linear: THREE.Matrix3): { axes: THREE.Matrix4; values: Point } | null {
  const e = linear.elements, m = [[e[0], e[3], e[6]], [e[1], e[4], e[7]], [e[2], e[5], e[8]]];
  const size = Math.max(...e.map(Math.abs));
  if (Math.abs(m[0][1] - m[1][0]) > 1e-9 * size || Math.abs(m[0][2] - m[2][0]) > 1e-9 * size || Math.abs(m[1][2] - m[2][1]) > 1e-9 * size) return null;
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 32; sweep++) {
    let off = 0;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      off = Math.max(off, Math.abs(m[p][q]));
      if (Math.abs(m[p][q]) <= 1e-14 * size) continue;
      const theta = (m[q][q] - m[p][p]) / (2 * m[p][q]), t = Math.sign(theta || 1) / (Math.abs(theta) + Math.hypot(theta, 1)), c = 1 / Math.hypot(t, 1), s = t * c;
      for (let k = 0; k < 3; k++) { const kp = m[k][p], kq = m[k][q]; m[k][p] = c * kp - s * kq; m[k][q] = s * kp + c * kq; }
      for (let k = 0; k < 3; k++) { const pk = m[p][k], qk = m[q][k]; m[p][k] = c * pk - s * qk; m[q][k] = s * pk + c * qk; }
      for (let k = 0; k < 3; k++) { const kp = v[k][p], kq = v[k][q]; v[k][p] = c * kp - s * kq; v[k][q] = s * kp + c * kq; }
    }
    if (off <= 1e-14 * size) break;
  }
  const axes = new THREE.Matrix4().set(v[0][0], v[0][1], v[0][2], 0, v[1][0], v[1][1], v[1][2], 0, v[2][0], v[2][1], v[2][2], 0, 0, 0, 0, 1);
  // (A turn, not a mirror: one axis the other way round is the same scale.)
  if (axes.determinant() < 0) { axes.elements[8] *= -1; axes.elements[9] *= -1; axes.elements[10] *= -1; }
  return { axes, values: [m[0][0], m[1][1], m[2][2]] };
}

/** A soft Field as a gesture leaves it: where it stands in the world and what it holds. */
export type SoftFieldMade = { matrix: THREE.Matrix4; data: FieldData; kind: SoftKind };
const pivots = new WeakMap<object, THREE.Vector3>();

/**
 * The Field that holds `change` (a gesture's change of what is chosen): a move, a pure turn or a scale along some
 * axes, as the gizmo makes them. `core` is what was chosen as the gesture began (seven numbers a stretch: from, to,
 * in the world, and its weight), `centre` its middle; `gesture` is any object that lasts the gesture, by which a
 * turn past half a turn is followed (turn-share.ts). The Field stands at the change's own pivot, turned so that a
 * turn is about its Y and a scale along its axes: the Inspector's boxes then hold the whole of it, a turn of any
 * angle too. Null for nothing done, or a change that is none of the three.
 */
export function softFieldMade(change: SoftChange, core: readonly number[], centre: THREE.Vector3, reach: number, curve: SoftCurve, gesture: object): SoftFieldMade | null {
  if (!core.length || core.length % 7 || core.length > 7 * FIELD_SOFT_STRETCHES) return null;
  const { linear, travel } = change, memory = turnMemory(gesture);
  const delta = new THREE.Matrix4().setFromMatrix3(linear).setPosition(travel);
  const turned = turnShareAbout(delta, 1, memory);
  let position: THREE.Vector3, quaternion = new THREE.Quaternion(), kind: SoftKind;
  const data: Partial<FieldData> = {};
  if (turned && memory.axis && memory.centre && Math.abs(memory.angle) > 1e-9) {
    // (The turn's line passes through `memory.centre`; the Field stands on it, as near what is chosen as it comes.)
    // (A turn about a point goes nowhere along its axis, but for the sums' last bits.)
    // (A turn that slides along its line as well is none of the three: no gizmo makes one.)
    const axis = memory.axis;
    if (Math.abs(travel.dot(axis)) > 1e-9 * (1 + travel.length())) return null;
    position = memory.centre.clone().addScaledVector(axis, centre.clone().sub(memory.centre).dot(axis));
    quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
    data.rotation = [0, memory.angle * 180 / Math.PI, 0];
    kind = 'turn';
  } else if (same(linear, IDENTITY)) {
    if (!(travel.lengthSq() > 0)) return null;
    position = centre.clone();
    data.translation = travel.toArray();
    kind = 'move';
  } else {
    const scale = axesOf(linear), pivot = fixedPoint(linear, travel, centre) ?? pivots.get(gesture);
    if (!scale || !pivot) return null;
    position = pivot;
    quaternion.setFromRotationMatrix(scale.axes);
    data.scale = scale.values;
    kind = 'scale';
  }
  pivots.set(gesture, position);
  const matrix = new THREE.Matrix4().compose(position, quaternion, new THREE.Vector3(1, 1, 1)), inverse = matrix.clone().invert();
  const own: number[] = [], point = new THREE.Vector3();
  for (let k = 0; k < core.length; k += 7) {
    own.push(...point.set(core[k], core[k + 1], core[k + 2]).applyMatrix4(inverse).toArray(), ...point.set(core[k + 3], core[k + 4], core[k + 5]).applyMatrix4(inverse).toArray(), core[k + 6]);
  }
  const made = normalizeField({ radius: softReach(reach), strength: 1, ...data, soft: { core: own, curve } });
  return made.soft ? { matrix, data: made, kind } : null;
}

/** A kept Field after one more nudge: what it then holds and where it then stands. */
export type SoftFieldJoin = { data: FieldData; matrix: THREE.Matrix4 };

/**
 * A kept Field after one more nudge of the same kind (`change`, in the world; `matrix` is the Field's pose there):
 * a move added to its move, a turn about a line along its own to its turn, a scale along its own axes to its scale.
 * A turn about another line along the same way, or a scale about another point, is with the Field's own one turn
 * or one scale about a third line or point: the Field goes to stand there, what was chosen staying where it is (the
 * gizmo stands on the surface, which shifts a little with every nudge, so the next turn is seldom about the very
 * same line). Null where the nudge is another kind of change, turns about another way or scales along other axes,
 * or would set the Field farther off than it reaches: it then leaves a Field of its own. `kind` is what the Field
 * was made as (one whose nudges have come back to nothing holds no kind to read).
 */
export function softFieldJoined(matrix: THREE.Matrix4, data: FieldData, change: SoftChange, gesture: object, kind: SoftKind | null = softFieldKind(data)): SoftFieldJoin | null {
  if (!kind || !data.soft || !(Math.abs(matrix.determinant()) > 1e-12)) return null;
  // The change in the Field's own frame: M^-1 (L (M x) + travel).
  const frame = new THREE.Matrix3().setFromMatrix4(matrix), back = frame.clone().invert(), at = new THREE.Vector3().setFromMatrixPosition(matrix);
  const linear = back.clone().multiply(change.linear).multiply(frame);
  const travel = at.clone().applyMatrix3(change.linear).add(change.travel).sub(at).applyMatrix3(back);
  const slack = 1e-6 * (data.radius + 1), memory = turnMemory(gesture), soft = data.soft;
  // The Field with `next` in it, gone to stand at `to` (its own frame) with what was chosen left where it is.
  const stood = (to: THREE.Vector3, next: Partial<FieldData>): SoftFieldJoin | null => {
    if (!to.toArray().every(Number.isFinite) || to.length() > data.radius) return null;
    if (!(to.length() > slack)) return { data: normalizeField({ ...data, ...next }), matrix };
    const core = soft.core.map((value, i) => i % 7 === 6 ? value : value - to.getComponent(i % 7 % 3));
    // (The points it stands on are the same: how it stands on the cage has changed by as much.)
    const along = soft.along && { ends: soft.along.ends, frame: [...new THREE.Matrix4().fromArray(soft.along.frame).premultiply(new THREE.Matrix4().makeTranslation(-to.x, -to.y, -to.z)).elements] };
    const joined = normalizeField({ ...data, ...next, soft: { ...soft, core, ...(along ? { along } : {}) } });
    return joined.soft ? { data: joined, matrix: matrix.clone().multiply(new THREE.Matrix4().makeTranslation(to.x, to.y, to.z)) } : null;
  };
  if (kind === 'move') {
    if (!same(linear, IDENTITY)) return null;
    return stood(new THREE.Vector3(), { translation: data.translation.map((value, i) => value + travel.getComponent(i)) as Point });
  }
  if (kind === 'turn') {
    const turned = turnShareAbout(new THREE.Matrix4().setFromMatrix3(linear).setPosition(travel), 1, memory);
    if (!turned || !memory.axis || !memory.centre) return null;
    // The same way round, to within half a degree: the gizmo's ring that faces the eye turns about the line from the
    // eye to the gizmo, which leans by a hair as the gizmo shifts. The nudge is then taken as a turn about the
    // Field's own direction (what is chosen comes within a quarter of a millimetre of the hand's turn for a
    // radian at 30 mm from the line; the form shown while dragging is the Field's, so nothing jumps at the let-go).
    if (Math.abs(memory.axis.y) < SAME_WAY || Math.abs(travel.dot(memory.axis)) > slack + 1e-9 * travel.length()) return null;
    const nudge = Math.sign(memory.axis.y) * memory.angle, whole = data.rotation[1] * Math.PI / 180 + nudge;
    // Where the nudge's line crosses the Field's own level. A point of what is chosen goes R2 (R1 x - c) + c, which
    // is R12 (x - p) + p for the p with (I - R12) p = (I - R2) c; and I - R(a) is 2 sin(a/2) R(a/2 - 90 degrees).
    const up = new THREE.Vector3(0, 1, 0), c = memory.centre.clone().addScaledVector(memory.axis, -memory.centre.y / memory.axis.y).setY(0), to = new THREE.Vector3();
    if (c.length() > slack) {
      const half = Math.sin(whole / 2);
      if (!(Math.abs(half) > 1e-9)) return null;
      to.copy(c).sub(c.clone().applyAxisAngle(up, nudge)).applyAxisAngle(up, Math.PI / 2 - whole / 2).divideScalar(2 * half);
    }
    return stood(to, { rotation: [0, whole * 180 / Math.PI, 0] });
  }
  const e = linear.elements;
  // (A plain move is no scale, though with the Field's own it is its scale about another point.)
  if ([1, 2, 3, 5, 6, 7].some(i => Math.abs(e[i]) > 1e-9) || same(linear, IDENTITY)) return null;
  // A point of what is chosen goes S2 S1 x + travel, which is S12 (x - p) + p for the p with (1 - s12) p = travel,
  // axis by axis; along an axis whose scales have come back to 1 there is no such p unless nothing is left over.
  const scale: Point = [data.scale[0] * e[0], data.scale[1] * e[4], data.scale[2] * e[8]], to = new THREE.Vector3();
  for (let k = 0; k < 3; k++) {
    const rest = travel.getComponent(k);
    if (!(Math.abs(rest) > slack)) continue;
    if (!(Math.abs(1 - scale[k]) > 1e-9)) return null;
    to.setComponent(k, rest / (1 - scale[k]));
  }
  return stood(to, { scale });
}
