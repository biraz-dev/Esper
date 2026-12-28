import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';

// A soft selection's move kept as a Field that moves a Cage's points (src/cage-fields.ts, docs/soft-selection.md).
// The sums alone; the page's flow (the switch, a drag that leaves a Field, nudges joining, Collapse, Undo) is in
// scripts/cage-handles.test.mjs.

const { cageUnderFields, cageBaseUnder, cageForm, cageFieldsOf, cageCollapsed, previewCageField, setCageFieldScene, softFieldMade, softFieldJoined, softFieldKind,
  isSoftField, cageFieldsActing, softFieldAlong, softFieldFrame, softFieldsHold, softFieldPoints } = await load('cage-fields');
const { movedCage } = await load('cage-edit');
const { softCore, softPoints, SOFT_LEAST_WEIGHT } = await load('cage-soft');
const { normalizeField, patchField, FIELD_SOFT_STRETCHES } = await load('field');
const { turnShareAbout, turnMemory } = await load('turn-share');
const { CAGE_MM_PER_UNIT } = await load('grid-shape');
const { captureSceneObjects, restoreSceneObject } = await load('scene-state');
const { encodeProject, decodeProject } = await load('project');
const { SOFT_CURVES } = await load('cage-soft');
const { createLocatorGeometry } = await load('locator');
const { deformers, deformationDescriptor } = await load('sdf-deformation');

// A cage of four cells in a row, twenty points, and a Cage of it that stands turned and moved in the world.
function record(pins) {
  const verts = [];
  for (let i = 0; i < 5; i++) for (const [y, z] of [[0, 0], [1, 0], [1, 1], [0, 1]]) verts.push([i * .8, y * .7 + .05 * i * i, z * .9]);
  const cells = [0, 1, 2, 3].map(i => [0, 1, 2, 3, 4, 5, 6, 7].map(k => i * 4 + k));
  return { verts, cells, creases: {}, blend: .2, ...(pins ? { pins } : {}) };
}
function cage(pins) {
  const mesh = new THREE.Mesh();
  mesh.position.set(12, -7, 3); mesh.rotation.set(.3, -.6, .2); mesh.updateMatrixWorld(true);
  mesh.userData = { kind: 'a cage', cage: record(pins) };
  return mesh;
}
const world = (mesh, at) => new THREE.Vector3(...at).multiplyScalar(CAGE_MM_PER_UNIT).applyMatrix4(mesh.matrixWorld);
const places = (mesh, rec = mesh.userData.cage) => rec.verts.map(at => world(mesh, at));
const off = (one, other) => Math.max(...one.verts.map((at, id) => Math.hypot(...at.map((value, k) => value - other.verts[id][k])))) * CAGE_MM_PER_UNIT;

// A gesture as the page makes it: the chosen points' handles moved whole by `delta`, the carried ones by their
// share (transform-math.ts applyWeightedTransform), every handle given the gizmo's turn and scale.
function gestureOn(mesh, chosen, reach, curve, parts = chosen.map(id => [id])) {
  const at = places(mesh), core = softCore(parts), pins = new Set(mesh.userData.cage.pins ?? []);
  const carried = softPoints(at.map(p => p.toArray()), core, new Set(chosen), { on: true, reach, curve }, pins);
  const handles = [...chosen.map(id => ({ id, weight: 1 })), ...carried.ids.map((id, i) => ({ id, weight: carried.weights[i], soft: true }))]
    .map(entry => ({ ...entry, handle: at[entry.id].clone(), point: at[entry.id].clone() }));
  const stretches = core.flatMap(({ a, b, weight }) => [...at[a].toArray(), ...at[b].toArray(), weight]);
  const centre = chosen.reduce((sum, id) => sum.add(at[id]), new THREE.Vector3()).divideScalar(chosen.length);
  const memories = handles.map(() => ({}));
  const moved = delta => {
    const linear = new THREE.Matrix3().setFromMatrix4(delta);
    return movedCage(mesh, { record: mesh.userData.cage, handles }, handles.map((entry, i) => {
      const share = entry.soft ? turnShareAbout(delta, entry.weight, turnMemory(memories[i])) : null;
      const whole = entry.handle.clone().applyMatrix4(delta);
      return { at: entry.weight === 1 ? whole : share ? entry.handle.clone().applyMatrix4(share) : entry.handle.clone().lerp(whole, entry.weight), linear };
    }));
  };
  return { handles, stretches, centre, moved, carried };
}
const changeOf = delta => ({ linear: new THREE.Matrix3().setFromMatrix4(delta), travel: new THREE.Vector3().setFromMatrixPosition(delta) });
const about = (pivot, matrix) => new THREE.Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z).multiply(matrix).multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
const fieldOf = (mesh, made) => ({ frame: made.matrix.clone().invert().multiply(mesh.matrixWorld).multiply(new THREE.Matrix4().makeScale(CAGE_MM_PER_UNIT, CAGE_MM_PER_UNIT, CAGE_MM_PER_UNIT)), data: made.data });
function fieldObject(mesh, made, name = 'Soft move 1') {
  const field = new THREE.Mesh();
  made.matrix.decompose(field.position, field.quaternion, field.scale); field.updateMatrixWorld(true);
  field.name = name; field.userData = { kind: 'field', field: made.data, parentId: mesh.uuid };
  return field;
}

test('a Field made from a move, a turn or a scale puts every point where the soft drag itself put it', () => {
  for (const curve of ['smooth', 'linear', 'sharp', 'dome']) {
   for (const parts of [undefined, [[9, 10]], [[8, 9, 10, 11]]]) {
    // (Two points chosen; then an edge, measured from along its whole length; then a face, from its sides and
    // diagonals.)
    const mesh = cage(), reach = 1.25 * CAGE_MM_PER_UNIT, chosen = parts ? parts[0] : [9, 10], drag = gestureOn(mesh, chosen, reach, curve, parts);
    assert.equal(drag.stretches.length, 7 * (parts ? parts[0].length * (parts[0].length - 1) / 2 : 2));
    assert.ok(drag.carried.ids.length >= 4 && drag.carried.ids.length < 18, `${curve}: some carried, not all (${drag.carried.ids.length})`);
    const axis = new THREE.Vector3(.3, 1, -.4).normalize(), tilt = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(.4, .2, -.7));
    const changes = {
      move: new THREE.Matrix4().makeTranslation(7, -3, 11),
      turn: about(drag.centre, new THREE.Matrix4().makeRotationAxis(axis, 1.1)),
      'scale, even': about(drag.centre, new THREE.Matrix4().makeScale(1.8, 1.8, 1.8)),
      'scale, along tilted axes': about(drag.centre, tilt.clone().multiply(new THREE.Matrix4().makeScale(.4, 1, 2.5)).multiply(tilt.clone().invert())),
    };
    for (const [name, delta] of Object.entries(changes)) {
      const dragged = drag.moved(delta), made = softFieldMade(changeOf(delta), drag.stretches, drag.centre, reach, curve, {});
      assert.ok(made, name); assert.equal(made.kind, name.split(',')[0]); assert.equal(softFieldKind(made.data), made.kind);
      const kept = cageUnderFields(mesh.userData.cage, [fieldOf(mesh, made)]);
      assert.ok(off(dragged, mesh.userData.cage) > 1, `${name}: the drag moved something`);
      assert.ok(off(kept, dragged) < 1e-6, `${curve}, ${name}: ${off(kept, dragged)} mm from the drag`);
      assert.equal(kept.freeform, true); assert.equal(kept.cells, mesh.userData.cage.cells);
      // What a point far outside the reach is: untouched, the very list.
      const far = kept.verts.findIndex((at, id) => at === mesh.userData.cage.verts[id]);
      assert.ok(far >= 0, 'a point outside the reach is not written anew');
    }
   }
  }
});

test('a turn followed past half a turn, and to a whole one, is kept by its angle: the carried points do not come back the short way', () => {
  const mesh = cage(), reach = 2 * CAGE_MM_PER_UNIT, drag = gestureOn(mesh, [8, 9, 10, 11], reach, 'smooth'), gesture = {};
  const axis = new THREE.Vector3(1, .1, 0).normalize();
  let made, dragged;
  for (let degrees = 30; degrees <= 360; degrees += 30) {
    const delta = about(drag.centre, new THREE.Matrix4().makeRotationAxis(axis, degrees * Math.PI / 180));
    dragged = drag.moved(delta); made = softFieldMade(changeOf(delta), drag.stretches, drag.centre, reach, 'smooth', gesture);
    assert.ok(made && made.kind === 'turn', `at ${degrees}`);
    assert.ok(Math.abs(Math.abs(made.data.rotation[1]) - degrees) < 1e-6, `at ${degrees}: ${made.data.rotation[1]}`);
    assert.deepEqual([made.data.rotation[0], made.data.rotation[2]], [0, 0]);
    assert.ok(off(cageUnderFields(mesh.userData.cage, [fieldOf(mesh, made)]), dragged) < 1e-6, `at ${degrees}: ${off(cageUnderFields(mesh.userData.cage, [fieldOf(mesh, made)]), dragged)}`);
  }
  // At the whole turn what was chosen is home again, and a half-weight point is half a turn round.
  assert.ok(off(dragged, mesh.userData.cage) > 1);
  // The Field stands on the turn's line, as near what was chosen as the line comes.
  const at = new THREE.Vector3().setFromMatrixPosition(made.matrix);
  assert.ok(at.distanceTo(drag.centre) < 1e-6, `${at.distanceTo(drag.centre)}`);
});

test('nothing done is no Field; a change that is no move, turn or scale is none either', () => {
  const mesh = cage(), drag = gestureOn(mesh, [9], 60, 'smooth');
  assert.equal(softFieldMade(changeOf(new THREE.Matrix4()), drag.stretches, drag.centre, 60, 'smooth', {}), null);
  const shear = new THREE.Matrix4().set(1, .5, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  assert.equal(softFieldMade(changeOf(shear), drag.stretches, drag.centre, 60, 'smooth', {}), null);
  const both = new THREE.Matrix4().makeRotationY(.4).multiply(new THREE.Matrix4().makeScale(2, 1, 1));
  assert.equal(softFieldMade(changeOf(both), drag.stretches, drag.centre, 60, 'smooth', {}), null);
  assert.equal(softFieldMade(changeOf(new THREE.Matrix4().makeTranslation(1, 0, 0)), [], drag.centre, 60, 'smooth', {}), null, 'nothing chosen');
  assert.equal(softFieldMade(changeOf(new THREE.Matrix4().makeTranslation(1, 0, 0)), new Array(7 * (FIELD_SOFT_STRETCHES + 1)).fill(0), drag.centre, 60, 'smooth', {}), null, 'more than it holds');
});

test('a pinned point stays under a Field; a Field with no strength, no change or no stretches moves nothing, and the record is the same object', () => {
  const mesh = cage([13]), drag = gestureOn(mesh, [9, 10], 80, 'dome');
  const made = softFieldMade(changeOf(new THREE.Matrix4().makeTranslation(0, 20, 0)), drag.stretches, drag.centre, 80, 'dome', {});
  const base = mesh.userData.cage, kept = cageUnderFields(base, [fieldOf(mesh, made)]);
  assert.equal(kept.verts[13], base.verts[13]); assert.notEqual(kept.verts[12], base.verts[12]); assert.deepEqual(kept.pins, [13]);
  const still = data => cageUnderFields(base, [{ ...fieldOf(mesh, made), data }]);
  assert.equal(still(patchField(made.data, { strength: 0 })), base);
  assert.equal(still(patchField(made.data, { ty: 0 })), base);
  assert.equal(still(normalizeField({ ...made.data, soft: undefined })), base, 'a Field that is not soft is not the Cage\'s');
  assert.equal(cageUnderFields(base, []), base);
  // A stretch that weighs half (Paint's weight on what was chosen) carries its own points half the way.
  const light = softFieldMade(changeOf(new THREE.Matrix4().makeTranslation(0, 20, 0)), drag.stretches.map((value, i) => i % 7 === 6 ? .5 : value), drag.centre, 80, 'dome', {});
  const lit = cageUnderFields(base, [fieldOf(mesh, light)]);
  assert.ok(Math.abs(world(mesh, lit.verts[9]).distanceTo(world(mesh, base.verts[9])) - 10) < 1e-9);
  // A point at the very edge of the reach, its weight under the least a soft selection carries, stays (the very
  // list): a drag would not have carried it either. One a little nearer moves.
  const flat = new THREE.Mesh(); flat.updateMatrixWorld(true);
  const row = { verts: [[0, 0, 0], [99.9 / CAGE_MM_PER_UNIT, 0, 0], [99 / CAGE_MM_PER_UNIT, 0, 0]], cells: [], creases: {}, blend: 0 };
  const edge = softFieldMade(changeOf(new THREE.Matrix4().makeTranslation(0, 5, 0)), [0, 0, 0, 0, 0, 0, 1], new THREE.Vector3(), 100, 'linear', {});
  const edged = cageUnderFields(row, [fieldOf(flat, edge)]);
  assert.equal(edged.verts[1], row.verts[1], 'a thousandth of the move: left where it is');
  assert.ok(Math.abs(edged.verts[2][1] * CAGE_MM_PER_UNIT - .05) < 1e-9 && Math.abs(edged.verts[0][1] * CAGE_MM_PER_UNIT - 5) < 1e-9);
  // Half the strength: half the way.
  const half = still(patchField(made.data, { strength: .5 }));
  assert.ok(Math.abs(world(mesh, half.verts[9]).distanceTo(world(mesh, base.verts[9])) - 10) < 1e-9);
});

test('a Field\'s soft part is kept through its checks and patches, and dropped where it is not sound', () => {
  const core = [0, 0, 0, 1, 0, 0, 1, 2, 2, 2, 2, 2, 2, .5];
  const data = normalizeField({ radius: 30, soft: { core, curve: 'sharp' } });
  assert.equal(data.soft.core, core, 'the same list'); assert.equal(data.soft.curve, 'sharp');
  assert.equal(patchField(data, { radius: 12 }).soft.core, core); assert.equal(patchField(data, { tx: 3 }).translation[0], 3);
  assert.equal(normalizeField({ soft: { core, curve: 'wobbly' } }).soft.curve, 'smooth');
  for (const bad of [[], [1, 2, 3], [...core, 1], core.map((value, i) => i === 3 ? NaN : value), new Array(7 * (FIELD_SOFT_STRETCHES + 1)).fill(0), 'core', null]) {
    assert.equal('soft' in normalizeField({ soft: { core: bad, curve: 'smooth' } }), false, JSON.stringify(bad)?.slice(0, 40));
  }
  assert.equal('soft' in normalizeField({ radius: 2 }), false, 'a plain Field has none');
  assert.equal(isSoftField({ userData: { kind: 'field', field: data } }), true);
  assert.equal(isSoftField({ userData: { kind: 'field', field: normalizeField({}) } }), false);
  assert.equal(isSoftField({ userData: { kind: 'lattice', field: data } }), false);
});

test('a point dragged under its Fields goes where the hand put it: the record is changed by what shows there, less the Fields\' moves', () => {
  const mesh = cage(), base = mesh.userData.cage, drag = gestureOn(mesh, [9, 10], 90, 'smooth');
  const lift = softFieldMade(changeOf(new THREE.Matrix4().makeTranslation(0, 25, 5)), drag.stretches, drag.centre, 90, 'smooth', {});
  const twist = softFieldMade(changeOf(about(drag.centre, new THREE.Matrix4().makeRotationX(.8))), drag.stretches, drag.centre, 70, 'linear', {});
  const fields = [fieldOf(mesh, lift), fieldOf(mesh, twist)], shown = cageUnderFields(base, fields);
  const wanted = new Map([[9, [shown.verts[9][0] + .3, shown.verts[9][1] - .2, shown.verts[9][2]]], [14, [shown.verts[14][0], shown.verts[14][1] + .25, shown.verts[14][2] + .1]]]);
  const next = cageBaseUnder(base, fields, wanted), after = cageUnderFields(next, fields);
  for (const [id, place] of wanted) assert.ok(Math.hypot(...place.map((value, k) => value - after.verts[id][k])) * CAGE_MM_PER_UNIT < 1e-6, `point ${id}`);
  // Only those points' own places changed, and not by the hand's whole move: the Fields' part is not written in.
  assert.deepEqual(next.verts.map((at, id) => at !== base.verts[id]).flatMap((changed, id) => changed ? [id] : []), [9, 14]);
  assert.ok(Math.hypot(...next.verts[9].map((value, k) => value - wanted.get(9)[k])) * CAGE_MM_PER_UNIT > 5);
  // A Field that moves as far as it reaches (a step of the place is then a step as long of the move, and going
  // back by the Field's move alone, time after time, never settles): still where the hand put it. (Seen failing
  // with the plain step in place of the measured one: points 0.9 to 1.5 mm off.)
  const far = softFieldMade(changeOf(new THREE.Matrix4().makeTranslation(0, 60, 20)), drag.stretches, drag.centre, 60, 'linear', {});
  const steep = [fieldOf(mesh, far), fieldOf(mesh, twist)], steepShown = cageUnderFields(base, steep);
  let judged = 0;
  for (const id of [8, 9, 12, 13, 14]) {
    if (steepShown.verts[id] === base.verts[id]) continue;
    const goal = [steepShown.verts[id][0] + .12, steepShown.verts[id][1] - .2, steepShown.verts[id][2] + .07];
    const put = cageUnderFields(cageBaseUnder(base, steep, new Map([[id, goal]])), steep);
    assert.ok(Math.hypot(...goal.map((value, k) => value - put.verts[id][k])) * CAGE_MM_PER_UNIT < 1e-6, `point ${id} under a strong Field: ${Math.hypot(...goal.map((value, k) => value - put.verts[id][k])) * CAGE_MM_PER_UNIT} mm off`);
    judged++;
  }
  assert.ok(judged >= 3, `${judged} judged`);
  // The other way round: a row of rings under a Field that lifts as far as it reaches, straight falloff. Every
  // point comes where it was put by the measured step; plain steps alone leave four of them 0.9 to 1.5 mm off
  // (seen so), and the measured step alone leaves point 9 above 0.7 mm off (seen so too).
  const rings = []; for (let i = 0; i < 5; i++) for (const [y, z] of [[0, 0], [1, 0], [1, 1], [0, 1]]) rings.push([i * .8, y * .7 + .05 * i * i, z * .9]);
  const row = { verts: rings, cells: [], creases: {}, blend: 0 };
  const rowCore = [9, 10].flatMap(id => [...world(mesh, rings[id]).toArray(), ...world(mesh, rings[id]).toArray(), 1]);
  const lifted = softFieldMade({ linear: new THREE.Matrix3(), travel: new THREE.Vector3(0, 60, 20) }, rowCore, world(mesh, rings[9]).add(world(mesh, rings[10])).multiplyScalar(.5), 60, 'linear', {});
  const rowFields = [fieldOf(mesh, lifted)], rowShown = cageUnderFields(row, rowFields);
  let rowJudged = 0;
  for (let id = 0; id < rings.length; id++) {
    if (rowShown.verts[id] === row.verts[id]) continue;
    const goal = [rowShown.verts[id][0] + .12, rowShown.verts[id][1] - .2, rowShown.verts[id][2] + .07];
    const put = cageUnderFields(cageBaseUnder(row, rowFields, new Map([[id, goal]])), rowFields);
    const off = Math.hypot(...goal.map((value, k) => value - put.verts[id][k])) * CAGE_MM_PER_UNIT;
    assert.ok(off < 1e-6, `ring point ${id}: ${off} mm off`);
    rowJudged++;
  }
  assert.ok(rowJudged >= 16, `${rowJudged} judged`);
  // With no Field the record takes the places as they are; a pinned point and one already there stay.
  assert.deepEqual(cageBaseUnder(base, [], wanted).verts[9], wanted.get(9));
  assert.equal(cageBaseUnder(base, fields, new Map([[9, shown.verts[9]]])).verts[9].every((value, k) => Math.abs(value - base.verts[9][k]) < 1e-9), true);
  const pinned = { ...base, pins: [9] };
  assert.equal(cageBaseUnder(pinned, fields, new Map([[9, wanted.get(9)]])), pinned);
});

test('one more nudge of the same kind joins the Field: a move adds, a turn adds its angle, a scale multiplies; about another line or point the Field goes to stand where the two are one; another kind does not', () => {
  const mesh = cage(), drag = gestureOn(mesh, [9, 10], 90, 'smooth');
  const first = new THREE.Matrix4().makeTranslation(4, 0, -2), second = new THREE.Matrix4().makeTranslation(-1, 6, 3);
  const move = softFieldMade(changeOf(first), drag.stretches, drag.centre, 90, 'smooth', {});
  const moved = softFieldJoined(move.matrix, move.data, changeOf(second), {});
  assert.deepEqual(moved.data.translation.map(value => +value.toFixed(9)), [3, 6, 1]);
  assert.equal(moved.data.soft.core, move.data.soft.core); assert.equal(moved.matrix, move.matrix, 'a move leaves the Field where it stands');
  assert.equal(softFieldJoined(move.matrix, move.data, changeOf(about(drag.centre, new THREE.Matrix4().makeRotationY(.3))), {}), null, 'a turn after a move');
  assert.equal(softFieldJoined(move.matrix, move.data, changeOf(about(drag.centre, new THREE.Matrix4().makeScale(2, 2, 2))), {}), null, 'a scale after a move');
  // A move and its opposite: the Field holds nothing, which is no kind to read; told what it was made as, the next
  // nudge still joins it.
  const emptied = softFieldJoined(move.matrix, move.data, changeOf(first.clone().invert()), {});
  assert.deepEqual(emptied.data.translation.map(value => +value.toFixed(9)), [0, 0, 0]); assert.equal(softFieldKind(emptied.data), null);
  assert.equal(softFieldJoined(move.matrix, emptied.data, changeOf(second), {}), null);
  assert.deepEqual(softFieldJoined(move.matrix, emptied.data, changeOf(second), {}, 'move').data.translation.map(value => +value.toFixed(9)), [-1, 6, 3]);

  // What a point of what was chosen does under a Field, and where the Field's stretches lie in the world.
  const whole = (field, id = 9) => world(mesh, cageUnderFields(mesh.userData.cage, [fieldOf(mesh, field)]).verts[id]);
  const stretchesOf = field => { const out = [], point = new THREE.Vector3(), core = field.data.soft.core; for (let k = 0; k < core.length; k += 7) out.push(point.set(core[k], core[k + 1], core[k + 2]).applyMatrix4(field.matrix).toArray()); return out.flat(); };
  const close = (one, other, within = 1e-6) => one.length === other.length && one.every((value, i) => Math.abs(value - other[i]) < within);
  const axis = new THREE.Vector3(0, .6, .8), turnOf = (angle, off = new THREE.Vector3()) => about(drag.centre.clone().add(off), new THREE.Matrix4().makeRotationAxis(axis, angle));
  const turn = softFieldMade(changeOf(turnOf(.7)), drag.stretches, drag.centre, 90, 'smooth', {});
  for (const [more, total] of [[.5, 1.2], [-.3, .4], [-1.1, -.4]]) {
    const joined = softFieldJoined(turn.matrix, turn.data, changeOf(turnOf(more)), {});
    assert.ok(joined && Math.abs(joined.data.rotation[1] - total * 180 / Math.PI) < 1e-6, `${more}: ${joined?.data.rotation}`);
    assert.equal(joined.matrix, turn.matrix, 'about the same line: the Field stays');
    // The joined Field is the two turns one after the other, for what was chosen.
    const both = world(mesh, mesh.userData.cage.verts[9]).applyMatrix4(turnOf(.7)).applyMatrix4(turnOf(more));
    assert.ok(whole(joined).distanceTo(both) < 1e-6);
  }
  // A long turn joined in one gesture: past half a turn the angle goes on, it does not come back.
  const gesture = {}; let long;
  for (let degrees = 45; degrees <= 270; degrees += 45) long = softFieldJoined(turn.matrix, turn.data, changeOf(turnOf(degrees * Math.PI / 180)), gesture);
  assert.ok(Math.abs(long.data.rotation[1] - (270 + .7 * 180 / Math.PI)) < 1e-6, `${long.data.rotation[1]}`);
  // About a line beside the Field's, the same way: one turn of both angles about a third line. The Field goes to
  // stand on it; what was chosen is still where it was in the world, and goes where the two turns take it.
  // (The gizmo stands on the surface, which shifts with every nudge: the second turn is seldom about the same line.)
  const beside = new THREE.Vector3(3, 0, 0).cross(axis).add(new THREE.Vector3(2, 0, 0).projectOnPlane(axis));
  for (const more of [.5, -.3, 2.4]) {
    const joined = softFieldJoined(turn.matrix, turn.data, changeOf(turnOf(more, beside)), {});
    assert.ok(joined && joined.matrix !== turn.matrix && softFieldKind(joined.data) === 'turn', `${more}: joined, moved, still a turn`);
    assert.ok(Math.abs(joined.data.rotation[1] - (.7 + more) * 180 / Math.PI) < 1e-6);
    assert.ok(new THREE.Vector3().setFromMatrixPosition(joined.matrix).distanceTo(new THREE.Vector3().setFromMatrixPosition(turn.matrix)) > .5);
    assert.ok(close(stretchesOf(joined), stretchesOf(turn)), 'what was chosen has not moved in the world');
    for (const id of [9, 10]) {
      const both = world(mesh, mesh.userData.cage.verts[id]).applyMatrix4(turnOf(.7)).applyMatrix4(turnOf(more, beside));
      assert.ok(whole(joined, id).distanceTo(both) < 1e-6, `${more}, point ${id}: ${whole(joined, id).distanceTo(both)} mm from the two turns`);
    }
  }
  // About a line that leans by a fifth of a degree (the ring that faces the eye, after the gizmo has shifted a
  // little): it joins as a turn about the Field's own direction, and what was chosen comes within a tenth of a
  // millimetre of the two turns. By two degrees: another turn, a Field of its own.
  const leaning = degrees => about(drag.centre.clone().add(beside), new THREE.Matrix4().makeRotationAxis(axis.clone().applyAxisAngle(new THREE.Vector3(1, 0, 0), degrees * Math.PI / 180), .5));
  const leant = softFieldJoined(turn.matrix, turn.data, changeOf(leaning(.2)), {});
  assert.ok(leant && Math.abs(leant.data.rotation[1] - 1.2 * 180 / Math.PI) < 1e-6 && softFieldKind(leant.data) === 'turn');
  for (const id of [9, 10]) {
    const miss = whole(leant, id).distanceTo(world(mesh, mesh.userData.cage.verts[id]).applyMatrix4(turnOf(.7)).applyMatrix4(leaning(.2)));
    assert.ok(miss < .1, `point ${id}: ${miss} mm from the two turns`);
  }
  assert.equal(softFieldJoined(turn.matrix, turn.data, changeOf(leaning(2)), {}), null, 'leaning by two degrees');
  // Not: a turn back to nothing about the other line (no line does both), a line so far off that the Field would
  // stand outside its own reach, another way round, a turn that slides along its line, a move, nothing at all.
  assert.equal(softFieldJoined(turn.matrix, turn.data, changeOf(turnOf(-.7, beside)), {}), null, 'back to nothing about another line');
  assert.equal(softFieldJoined(turn.matrix, turn.data, changeOf(turnOf(.5, beside.clone().multiplyScalar(200))), {}), null, 'about a line far off');
  assert.equal(softFieldJoined(turn.matrix, turn.data, changeOf(about(drag.centre, new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(1, 0, 0), .5))), {}), null, 'about another axis');
  const screw = turnOf(.5).premultiply(new THREE.Matrix4().makeTranslation(...axis.clone().multiplyScalar(4).toArray()));
  assert.equal(softFieldJoined(turn.matrix, turn.data, changeOf(screw), {}), null, 'a turn that slides along its line');
  assert.equal(softFieldMade(changeOf(screw), drag.stretches, drag.centre, 90, 'smooth', {}), null, 'and none is made of one');
  assert.equal(softFieldJoined(turn.matrix, turn.data, changeOf(first), {}), null, 'a move after a turn');
  assert.equal(softFieldJoined(turn.matrix, turn.data, changeOf(new THREE.Matrix4()), {}), null, 'nothing (the handles keep the Field as it is then)');

  const scaleOf = (by, off = new THREE.Vector3()) => about(drag.centre.clone().add(off), new THREE.Matrix4().makeScale(...by));
  const scale = softFieldMade(changeOf(scaleOf([2, 2, 2])), drag.stretches, drag.centre, 90, 'smooth', {});
  const scaled = softFieldJoined(scale.matrix, scale.data, changeOf(scaleOf([1.5, 1.5, 1.5])), {});
  assert.deepEqual(scaled.data.scale.map(value => +value.toFixed(9)), [3, 3, 3]); assert.equal(scaled.matrix, scale.matrix);
  // About a point beside the Field's: one scale about a third point, where the Field goes to stand.
  const aside = new THREE.Vector3(4, 9, -2);
  for (const by of [[1.5, 1.5, 1.5], [.25, 1, 3]]) {
    const joined = softFieldJoined(scale.matrix, scale.data, changeOf(scaleOf(by, aside)), {});
    assert.ok(joined && joined.matrix !== scale.matrix && softFieldKind(joined.data) === 'scale', `${by}: joined, moved, still a scale`);
    assert.ok(close(joined.data.scale, by.map(value => 2 * value)));
    assert.ok(close(stretchesOf(joined), stretchesOf(scale)));
    for (const id of [9, 10]) {
      const both = world(mesh, mesh.userData.cage.verts[id]).applyMatrix4(scaleOf([2, 2, 2])).applyMatrix4(scaleOf(by, aside));
      assert.ok(whole(joined, id).distanceTo(both) < 1e-6, `${by}, point ${id}: ${whole(joined, id).distanceTo(both)} mm from the two scales`);
    }
  }
  // Not: back to its own size about the other point, a point far off, along other axes, a move.
  assert.equal(softFieldJoined(scale.matrix, scale.data, changeOf(scaleOf([.5, .5, .5], aside)), {}), null, 'back to nothing about another point');
  assert.equal(softFieldJoined(scale.matrix, scale.data, changeOf(scaleOf([1.5, 1.5, 1.5], aside.clone().multiplyScalar(60))), {}), null, 'about a point far off');
  const tilt = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(.4, .2, -.7));
  const lone = softFieldMade(changeOf(scaleOf([2, 1, 1])), drag.stretches, drag.centre, 90, 'smooth', {});
  assert.equal(softFieldJoined(lone.matrix, lone.data, changeOf(about(drag.centre, tilt.clone().multiply(new THREE.Matrix4().makeScale(.4, 1, 2.5)).multiply(tilt.clone().invert()))), {}), null, 'along other axes');
  assert.ok(softFieldJoined(lone.matrix, lone.data, changeOf(scaleOf([1, 3, 1])), {}), 'along its own');
  assert.equal(softFieldJoined(scale.matrix, scale.data, changeOf(first), {}), null);
  // What a Field's boxes hold: a move alone, a turn about its own Y alone, a scale alone; a mix is nobody's kind,
  // and a nudge then leaves a new one.
  const bare = patchField(move.data, { tx: 0, ty: 0, tz: 0 });
  assert.deepEqual([{ ry: 10 }, { rx: 10 }, { rz: 10 }, { rx: 10, ry: 10 }, { sx: 2 }, { tx: 1 }, { tx: 1, sx: 2 }, { ry: 10, sy: 2 }, {}].map(patch => softFieldKind(patchField(bare, patch))),
    ['turn', null, null, null, 'scale', 'move', null, null, null]);
  assert.equal(softFieldKind(patchField(move.data, { ry: 10 })), null);
  assert.equal(softFieldJoined(move.matrix, patchField(move.data, { ry: 10 }), changeOf(second), {}), null);
});

test('a Cage\'s form is its record with the moves of the Fields that stand under it, in the list\'s order; the same object until something changes', () => {
  const mesh = cage(), base = mesh.userData.cage, drag = gestureOn(mesh, [9, 10], 90, 'smooth');
  const objects = [mesh];
  setCageFieldScene(() => objects);
  try {
    assert.equal(cageForm(mesh), base, 'no Field: its own record');
    const lift = fieldObject(mesh, softFieldMade(changeOf(new THREE.Matrix4().makeTranslation(0, 25, 0)), drag.stretches, drag.centre, 90, 'smooth', {}));
    const twist = fieldObject(mesh, softFieldMade(changeOf(about(drag.centre, new THREE.Matrix4().makeRotationX(1))), drag.stretches, drag.centre, 90, 'smooth', {}), 'Soft turn 1');
    objects.push(lift, twist);
    const both = cageForm(mesh);
    assert.notEqual(both, base); assert.equal(cageForm(mesh), both, 'asked again: the same object');
    assert.equal(mesh.userData.cage, base, 'the Cage\'s own record is untouched');
    const by = list => cageUnderFields(base, list.map(field => fieldOf(mesh, { matrix: field.matrixWorld, data: field.userData.field })));
    assert.ok(off(both, by([lift, twist])) < 1e-6);
    // The order is the list's: the other way round is another form.
    objects.splice(1, 2, twist, lift);
    assert.ok(off(cageForm(mesh), by([twist, lift])) < 1e-6 && off(cageForm(mesh), both) > .5);
    objects.splice(1, 2, lift, twist);
    // A hidden Field takes no part; one under another object, or one that is not soft, is not this Cage's.
    twist.userData.hidden = true;
    assert.deepEqual(cageFieldsOf(mesh).map(field => field.name), ['Soft move 1']); assert.ok(off(cageForm(mesh), by([lift])) < 1e-6);
    twist.userData.hidden = false; twist.userData.parentId = 'another';
    assert.ok(off(cageForm(mesh), by([lift])) < 1e-6);
    twist.userData.parentId = mesh.uuid;
    const plain = new THREE.Mesh(); plain.userData = { kind: 'field', field: normalizeField({ translation: [0, 50, 0] }), parentId: mesh.uuid };
    objects.push(plain);
    assert.ok(off(cageForm(mesh), both) < 1e-9, 'a plain Field under the Cage bends the clay, not the cage');
    objects.pop();
    // The Cage moved with its Fields, as the page moves a parent with what stands under it: the very same form.
    const held = cageForm(mesh), delta = new THREE.Matrix4().makeRotationZ(.37).setPosition(40, 3, -8);
    for (const object of objects) { object.matrix.premultiply(delta); object.matrix.decompose(object.position, object.quaternion, object.scale); object.updateMatrixWorld(true); }
    assert.equal(cageForm(mesh), held, 'moved together: not made anew');
    // The Field moved alone, its data changed, or the Cage's record: a new form.
    lift.position.x += 3; lift.updateMatrixWorld(true);
    const shifted = cageForm(mesh); assert.notEqual(shifted, held);
    lift.userData.field = patchField(lift.userData.field, { radius: 40 });
    const tighter = cageForm(mesh); assert.notEqual(tighter, shifted);
    mesh.userData.cage = { ...base, blend: .1 };
    assert.equal(cageForm(mesh).blend, .1); assert.notEqual(cageForm(mesh), tighter);
    mesh.userData.cage = base;

    // A gesture's preview: one more Field after the others, or one standing in for a kept Field.
    const nudge = softFieldMade(changeOf(new THREE.Matrix4().makeTranslation(9, 0, 0)), drag.stretches, drag.centre, 90, 'smooth', {});
    const before = cageForm(mesh);
    previewCageField(mesh, { field: null, ...nudge });
    assert.ok(off(cageForm(mesh), before) > 5, 'one more');
    previewCageField(mesh, { field: lift, matrix: lift.matrixWorld, data: patchField(lift.userData.field, { ty: 0, tx: 1 }) });
    assert.ok(off(cageForm(mesh), by([{ matrixWorld: lift.matrixWorld, userData: { field: patchField(lift.userData.field, { ty: 0, tx: 1 }) } }, twist])) < 1e-6, 'in a kept Field\'s place');
    previewCageField(mesh, null);
    assert.equal(cageForm(mesh), before, 'the preview gone: the form before it, the same object');

    // Collapse: the moves down to a Field written into the record, and those Fields named for removal.
    const collapsed = cageCollapsed(mesh, lift);
    assert.deepEqual(collapsed.fields, [lift]); assert.ok(off(collapsed.record, by([lift])) < 1e-5);
    const whole = cageCollapsed(mesh, twist);
    assert.deepEqual(whole.fields, [lift, twist]); assert.ok(off(whole.record, cageForm(mesh)) < 1e-9, 'all of them: the form as it shows');
    assert.equal(cageCollapsed(mesh, plain), null);
  } finally { setCageFieldScene(() => []); }
});

// The project's reader (rust/src/project.rs) checks every file whole and writes only what it knows: a soft part it
// did not know would be dropped without a word, and the Field would bend the clay when opened.
test('along the cage (Surface): the Field moves one finger as the drag did, the other stays; a dragged point goes to the hand; its points are what is tinted', async () => {
  const { hand } = await import('./cage-hand.mjs'), { cageLinks } = await load('cage-parts'), { softAlong } = await load('cage-soft');
  const { record: rec, at } = hand(5), mesh = cage(); mesh.userData.cage = rec; const objects = [mesh]; setCageFieldScene(() => objects);
  const reach = 3 * CAGE_MM_PER_UNIT, tip = at.left.at(-1), shown = places(mesh), core = softCore(tip.map(id => [id])), stretches = core.flatMap(({ a, weight }) => [...shown[a].toArray(), ...shown[a].toArray(), weight]);
  const shares = softAlong(shown.map(p => p.toArray()), cageLinks(rec), core.map(({ a, weight }) => ({ a: shown[a].toArray(), b: shown[a].toArray(), weight })), reach, 'smooth');
  const centre = tip.reduce((sum, id) => sum.add(shown[id]), new THREE.Vector3()).divideScalar(4), field = (made, data = {}) => {
    const each = new THREE.Mesh(); each.userData = { kind: 'field', parentId: mesh.uuid, field: normalizeField({ ...made.data, ...data }) };
    made.matrix.decompose(each.position, each.quaternion, each.scale); each.updateMatrixWorld(true); each.userData.field = normalizeField({ ...each.userData.field, soft: { ...each.userData.field.soft, along: softFieldAlong(mesh, each, [...objects, each]) } }); return each;
  };
  const delta = new THREE.Vector3(9, 4, -14), made = softFieldMade({ linear: new THREE.Matrix3(), travel: delta }, stretches, centre, reach, 'smooth', {}), first = field(made);
  const { along } = first.userData.field.soft; assert.deepEqual(along.ends, tip.flatMap(id => [id, id])); assert.deepEqual(along.frame, softFieldFrame(mesh, first.matrixWorld)); objects.push(first);
  const near = (one, other, by = 1e-6) => assert.ok(one.distanceTo(other) < by, `${one.toArray()} is not ${other.toArray()}`);
  places(mesh, cageForm(mesh)).forEach((p, id) => near(p, shown[id].clone().addScaledVector(delta, shares[id] < SOFT_LEAST_WEIGHT ? 0 : shares[id])));
  assert.equal(at.right.flat().filter(id => cageForm(mesh).verts[id].some((v, k) => v !== rec.verts[id][k])).length, 0, 'the other finger, to the last bit');
  first.userData.field = normalizeField({ ...first.userData.field, soft: { core: first.userData.field.soft.core, curve: 'smooth' } });
  assert.ok(at.right.flat().some(id => cageForm(mesh).verts[id].some((v, k) => v !== rec.verts[id][k])), 'straight through space it goes along');
  first.userData.field = normalizeField({ ...first.userData.field, soft: { ...first.userData.field.soft, along } });
  // What is tinted: each point where it shows, by its weight.
  const tinted = softFieldPoints(mesh, first); assert.equal(tinted.length, rec.verts.length); tinted.forEach(({ at: p, weight }, id) => { near(new THREE.Vector3(...p), places(mesh, cageForm(mesh))[id]); assert.ok(Math.abs(weight - shares[id]) < 1e-6); });
  // A second over it: measured on the cage as the first has left it.
  const now = places(mesh, cageForm(mesh)), other = field(softFieldMade({ linear: new THREE.Matrix3(), travel: new THREE.Vector3(0, 12, 0) }, tip.slice(0, 1).flatMap(id => [...now[id].toArray(), ...now[id].toArray(), 1]), now[tip[0]].clone(), reach, 'linear', {}));
  const links = cageLinks(rec), again = softAlong(now.map(p => p.toArray()), links, [{ a: now[tip[0]].toArray(), b: now[tip[0]].toArray(), weight: 1 }], reach, 'linear'); objects.push(other);
  places(mesh, cageForm(mesh)).forEach((p, id) => near(p, now[id].clone().add(new THREE.Vector3(0, again[id] < SOFT_LEAST_WEIGHT ? 0 : 12 * again[id], 0)), 1e-5));
  // A point (one that goes by a share, and one that goes whole) put elsewhere by hand under both.
  const { fields } = cageFieldsActing(mesh);
  for (const ids of [[at.left[3][0]], tip, [tip[0], at.left[2][1], at.right[1][0]]]) {
    const wanted = new Map(ids.map(id => [id, cageForm(mesh).verts[id].map((v, k) => v + [.12, -.07, .09][k])])), base = cageBaseUnder(rec, fields, wanted), form = cageUnderFields(base, fields);
    for (const [id, goal] of wanted) assert.ok(Math.hypot(...form.verts[id].map((v, k) => v - goal[k])) < 1e-6, `point ${id}: ${form.verts[id]} is not ${goal}`);
  }
  setCageFieldScene(() => []);
});

// Wrong versions each seen failing here: the weights walked again round by round with no look at whether it came nearer
// (28 December: a point dragged 10 mm up went 25 mm down); a reach that begins at the point nearest through space.
test('along the cage, a Field that has moved far: a point dragged under it still goes to the hand, and the finger beside it stays, whatever is dragged, merged or moved beneath', async () => {
  const { hand } = await import('./cage-hand.mjs'), { cagePointsAfter } = await load('cage-parts');
  const { record: rec, at } = hand(5), tip = at.left.at(-1), miss = (form, wanted) => Math.max(...[...wanted].map(([id, goal]) => Math.hypot(...form.verts[id].map((v, k) => v - goal[k])))) * CAGE_MM_PER_UNIT;
  const beside = at.right.slice(1).flat(), leap = (one, other) => Math.max(...beside.map(id => Math.hypot(...one.verts[id].map((v, k) => v - other.verts[id][k])))) * CAGE_MM_PER_UNIT;
  // A Cage that stands plainly, and a Field on some of its points, `reach` and `travel` in the record's own units.
  const scene = (chosen, reach, travel) => {
    const mesh = new THREE.Mesh(); mesh.userData = { kind: 'a cage', cage: rec }; const objects = [mesh]; setCageFieldScene(() => objects);
    const shown = places(mesh), core = chosen.flatMap(id => [...shown[id].toArray(), ...shown[id].toArray(), 1]);
    const made = softFieldMade({ linear: new THREE.Matrix3(), travel: new THREE.Vector3(...travel).multiplyScalar(CAGE_MM_PER_UNIT) }, core, chosen.reduce((sum, id) => sum.add(shown[id]), new THREE.Vector3()).divideScalar(chosen.length), reach * CAGE_MM_PER_UNIT, 'smooth', {});
    const field = new THREE.Mesh(); made.matrix.decompose(field.position, field.quaternion, field.scale); field.updateMatrixWorld(true);
    field.userData = { kind: 'field', parentId: mesh.uuid, field: made.data }; objects.push(field);
    field.userData.field = normalizeField({ ...made.data, soft: { ...made.data.soft, along: softFieldAlong(mesh, field) } });
    return { mesh, field };
  };
  let judged = 0, far = 0;
  for (const travel of [[0, 1, 0], [1, 0, 0], [0, -1, 0], [0, 0, 1]]) for (const share of [.5, .7, 1]) {
    const { mesh } = scene(tip, 3, travel.map(v => v * share * 3)), { fields } = cageFieldsActing(mesh), form = cageForm(mesh);
    for (const id of [at.left[3][0], at.left[2][1], at.left[4][2]]) for (const by of [[0, .05, 0], [0, .4, 0], [.2, 0, .2]]) {
      const wanted = new Map([[id, form.verts[id].map((v, k) => v + by[k])]]), off = miss(cageUnderFields(cageBaseUnder(rec, fields, wanted), fields), wanted);
      judged++; if (off > .01) far++;
      assert.ok(off <= Math.hypot(...by) * CAGE_MM_PER_UNIT + 1e-9, `never farther off than it was: ${off} mm`);
    }
  }
  assert.ok(judged === 108 && far <= 5, `${far} of ${judged} drags did not reach the hand`);
  // The chosen tip itself dragged on, past where the other finger is nearer to where it was.
  { const { mesh } = scene(tip, 3, [0, 1, 0]), { fields } = cageFieldsActing(mesh), form = cageForm(mesh);
    for (const by of [.4, .8, 1, 1.3]) { const wanted = new Map(tip.map(id => [id, form.verts[id].map((v, k) => v + (k === 1 ? by : 0))])), next = cageUnderFields(cageBaseUnder(rec, fields, wanted), fields);
      assert.ok(miss(next, wanted) < .01, `the tip, ${by}: ${miss(next, wanted)}`); assert.ok(leap(next, form) < 1e-6, `the finger beside it, ${by}: ${leap(next, form)} mm`); } }
  // The ring it was left on merged into the next one up: the points have other numbers, and one ring is gone.
  { const ring = at.left[3], onto = at.left[4], { mesh, field } = scene(ring, 1.5, [0, 0, 1]), before = cageForm(mesh);
    const kept = rec.verts.map((_, id) => id).filter(id => !ring.includes(id)).sort((a, b) => beside.includes(b) - beside.includes(a)), now = id => kept.indexOf(ring.includes(id) ? onto[ring.indexOf(id)] : id);
    const merged = { ...rec, verts: kept.map(id => rec.verts[id]), cells: rec.cells.map(cell => cell.map(now)).filter(cell => new Set(cell).size === 8) };
    assert.equal(merged.cells.length, rec.cells.length - 1);
    assert.deepEqual(cagePointsAfter(rec, merged, [at.left[2][0], at.right[5][3]]), [now(at.left[2][0]), now(at.right[5][3])]);
    mesh.userData.cage = merged; softFieldsHold(mesh, rec);
    const { ends } = field.userData.field.soft.along; assert.ok(ends.every(end => [...at.left[2], ...onto].map(now).includes(end)), 'it stands on the same finger');
    const after = cageForm(mesh); assert.ok(beside.every(id => after.verts[now(id)].every((v, k) => v === before.verts[id][k])), 'the finger beside it stays');
    assert.ok(after.verts[now(onto[0])][2] > rec.verts[onto[0]][2] + .1, 'and the finger still moves'); }
  // The Field itself moved to the other finger: it takes hold there, and keeps that when its Undo step is closed.
  { const { mesh, field } = scene(tip, 2, [0, 0, 1]); field.position.x += 1.5 * CAGE_MM_PER_UNIT; field.updateMatrixWorld(true);
    const form = cageForm(mesh), other = at.right.at(-1); assert.ok(other.every(id => form.verts[id][2] > rec.verts[id][2] + .99) && tip.every(id => form.verts[id][2] === rec.verts[id][2]));
    softFieldsHold(mesh); assert.deepEqual(field.userData.field.soft.along.ends, other.flatMap(id => [id, id])); assert.deepEqual(cageForm(mesh).verts, form.verts);
    const held = field.userData.field; softFieldsHold(mesh); assert.equal(field.userData.field, held, 'nothing new to tell'); }
  // A pinned point is not said to go along; the list is the same one while nothing changes.
  { const { mesh, field } = scene(tip, 3, [0, 1, 0]); mesh.userData.cage = { ...rec, pins: [at.left[4][0]] };
    const points = softFieldPoints(mesh, field); assert.equal(points[at.left[4][0]].weight, 0); assert.ok(points[at.left[4][1]].weight > .5); assert.equal(softFieldPoints(mesh, field), points);
    field.userData.field = normalizeField({ ...field.userData.field, radius: 40 }); assert.notEqual(softFieldPoints(mesh, field), points); }
  setCageFieldScene(() => []);
});

test('a soft Field saves and opens as itself, by every falloff the reader knows; a soft part that is not sound does not open', () => {
  const defaults = { activeShading: 'white', defaultWireframe: false, spawnScale: 1 };
  const sceneOf = meshes => ({ objects: captureSceneObjects(meshes), selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null, defaults });
  const fieldWith = (curve, core = [1, 2, 3, 4, 5, 6, 1, -7.5, 0, 0, -7.5, 0, 0, .25]) => {
    const field = new THREE.Mesh(createLocatorGeometry()); field.name = `Soft move ${curve}`;
    field.userData = { kind: 'field', shading: 'white', parentId: null, field: normalizeField({ radius: 30, translation: [0, 12, 0], soft: { core, curve } }), fieldTargets: null };
    return field;
  };
  const material = new THREE.MeshMatcapMaterial();
  const opened = decodeProject(encodeProject(sceneOf(SOFT_CURVES.map(curve => fieldWith(curve))))).scene.objects.map(row => restoreSceneObject(row, material));
  assert.deepEqual(opened.map(mesh => mesh.userData.field.soft), SOFT_CURVES.map(curve => ({ core: [1, 2, 3, 4, 5, 6, 1, -7.5, 0, 0, -7.5, 0, 0, .25], curve })));
  assert.deepEqual(opened.map(mesh => [mesh.userData.field.radius, mesh.userData.field.translation]), SOFT_CURVES.map(() => [30, [0, 12, 0]]));
  // (Surface: the reach along the cage.)
  const along = fieldWith('dome'); along.userData.field = normalizeField({ ...along.userData.field, soft: { ...along.userData.field.soft, along: { ends: [3, 4, 0, 0], frame: [25, 0, 0, 0, 0, 25, 0, 0, 0, 0, 25, 0, -1.5, 2, 1e-7, 1] } } });
  const surface = encodeProject(sceneOf([along])); assert.deepEqual(decodeProject(surface).scene.objects[0].field.soft, along.userData.field.soft); assert.equal(along.userData.field.soft.along.ends.length, 4);
  for (const [from, to] of [['"ends":[3,4,0,0]', '"ends":[3,4]'], ['"ends":[3,4,0,0]', '"ends":[3,4,0,-1]'], ['"ends":[3,4,0,0]', '"ends":[3,4,0,.5]'], ['"frame":[25', '"frame":[1,25'], [/"along":\{[^}]*\}/, '"along":true']]) {
    const changed = surface.replace(from, to); assert.notEqual(changed, surface, String(from)); assert.throws(() => decodeProject(changed), String(to));
  }
  // A plain Field has no soft part, before or after.
  const plain = new THREE.Mesh(createLocatorGeometry()); plain.userData = { kind: 'field', shading: 'white', parentId: null, field: normalizeField({ radius: 3 }), fieldTargets: null };
  assert.equal('soft' in decodeProject(encodeProject(sceneOf([plain]))).scene.objects[0].field, false);
  // The reader's list of falloffs is Esper's.
  const rust = readFileSync(new URL('../rust/src/project.rs', import.meta.url), 'utf8');
  const listed = /const SOFT_CURVES: \[&str; \d+\] = \[([^\]]*)\];/.exec(rust)?.[1];
  assert.deepEqual(listed?.split(',').map(id => id.trim().replace(/^"|"$/g, '')).filter(Boolean), [...SOFT_CURVES]);
  // Unsound soft parts: the text is refused whole, in words that name the part.
  const text = encodeProject(sceneOf([fieldWith('smooth')]));
  const broken = [[/"core":\[[^\]]*\]/, '"core":[1,2,3]'], [/"core":\[[^\]]*\]/, '"core":[]'], [/"curve":"smooth"/, '"curve":"wobbly"'], [/"core":\[1,/, '"core":["a",']];
  for (const [from, to] of broken) {
    const changed = text.replace(from, to);
    assert.notEqual(changed, text, String(from));
    assert.throws(() => decodeProject(changed), /field soft/, to);
  }
});

test('a soft Field is none of a shape\'s deformers: it bends no clay, in the display, a bake or an export', () => {
  const mesh = cage(), drag = gestureOn(mesh, [9, 10], 90, 'smooth');
  const soft = fieldObject(mesh, softFieldMade(changeOf(new THREE.Matrix4().makeTranslation(0, 25, 0)), drag.stretches, drag.centre, 90, 'smooth', {}));
  const plain = new THREE.Mesh(); plain.userData = { kind: 'field', field: normalizeField({ translation: [0, 5, 0] }), parentId: mesh.uuid, fieldTargets: null }; plain.updateMatrixWorld(true);
  const objects = [mesh, soft, plain];
  assert.deepEqual(deformers(mesh, objects), [plain]);
  assert.deepEqual(deformationDescriptor(mesh, objects).map(entry => entry.id), [plain.uuid]);
  assert.equal(deformationDescriptor(mesh, [mesh, soft]), undefined);
});

test('a Field that holds a scale and a turn scales first; the form follows a Field\'s falloff, strength and stretches; a Cage moved, turned and scaled with its Field keeps the very form; Collapse stops for a hidden Field that acts before', () => {
  // Scale, then turn, then travel (the order the Inspector's boxes are read in): a point on what was chosen.
  const flat = new THREE.Mesh(); flat.updateMatrixWorld(true);
  const one = { verts: [[10 / CAGE_MM_PER_UNIT, 0, 0]], cells: [], creases: {}, blend: 0 };
  const both = normalizeField({ radius: 500, strength: 1, rotation: [0, 90, 0], scale: [2, 1, 1], translation: [0, 3, 0], soft: { core: [-50, 0, 0, 50, 0, 0, 1], curve: 'smooth' } });
  const turned = world(flat, cageUnderFields(one, [fieldOf(flat, { matrix: new THREE.Matrix4(), data: both })]).verts[0]);
  assert.ok(turned.distanceTo(new THREE.Vector3(0, 3, -20)) < 1e-9, `${turned.toArray()}`);

  const mesh = cage(), drag = gestureOn(mesh, [9, 10], 90, 'smooth');
  const made = softFieldMade(changeOf(new THREE.Matrix4().makeTranslation(0, 20, 0)), drag.stretches, drag.centre, 90, 'smooth', {});
  const field = fieldObject(mesh, made);
  let objects = [mesh, field];
  setCageFieldScene(() => objects);
  const form = cageForm(mesh);
  assert.equal(cageForm(mesh), form);
  // Changed in the Inspector: each is another form.
  field.userData.field = normalizeField({ ...made.data, soft: { ...made.data.soft, curve: 'sharp' } });
  const sharp = cageForm(mesh); assert.ok(sharp !== form && off(sharp, form) > .1, 'the falloff');
  field.userData.field = patchField(field.userData.field, { strength: .5 });
  const half = cageForm(mesh); assert.ok(half !== sharp && off(half, sharp) > .1, 'the strength');
  field.userData.field = normalizeField({ ...field.userData.field, soft: { curve: 'sharp', core: field.userData.field.soft.core.map((value, i) => i % 7 === 0 ? value + 25 : value) } });
  const other = cageForm(mesh); assert.ok(other !== half && off(other, half) > .01, 'the stretches');

  // The Cage and its Field carried together through many poses, as a group moved, turned and scaled takes them:
  // the form is the very same object at every one (a new one is a new grid of the Cage), and so it is back home.
  const kept = cageForm(mesh), homes = [mesh, field].map(object => object.matrix.clone());
  let anew = 0;
  for (let pose = 1; pose <= 240; pose++) {
    const carry = new THREE.Matrix4().compose(new THREE.Vector3(Math.sin(pose * 1.7) * 310, Math.cos(pose * .9) * 95, pose * 3.3),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(pose * .37, pose * -.21, pose * .53)), new THREE.Vector3().setScalar(.3 + (pose % 7) * .45));
    [mesh, field].forEach((object, i) => { carry.clone().multiply(homes[i]).decompose(object.position, object.quaternion, object.scale); object.updateMatrixWorld(true); });
    if (cageForm(mesh) !== kept) anew++;
  }
  assert.equal(anew, 0, `${anew} of 240 poses made the form anew`);
  [mesh, field].forEach((object, i) => { homes[i].decompose(object.position, object.quaternion, object.scale); object.updateMatrixWorld(true); });
  assert.equal(cageForm(mesh), kept, 'home again');

  // Collapse: a hidden Field above the one collapsed would be left to act after the moves it acted before, so it
  // stops and names it; so for the Field itself hidden. A hidden one below is nobody's concern.
  const axis = new THREE.Vector3(0, 1, 0), turn = softFieldMade(changeOf(about(drag.centre, new THREE.Matrix4().makeRotationAxis(axis, .6))), drag.stretches, drag.centre, 90, 'smooth', {});
  const above = fieldObject(mesh, turn, 'Soft turn 1'), below = fieldObject(mesh, made, 'Soft move 1');
  objects = [mesh, above, below];
  above.userData.hidden = true;
  assert.equal(cageCollapsed(mesh, below, objects).hidden, above);
  assert.equal(cageCollapsed(mesh, above, objects).hidden, above);
  above.userData.hidden = false; below.userData.hidden = true;
  const done = cageCollapsed(mesh, above, objects);
  assert.ok(done.record && done.fields.length === 1 && done.fields[0] === above);
  assert.equal(cageCollapsed(mesh, below, objects).hidden, below);
  setCageFieldScene(() => []);
});
