import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Soft selection of whole shapes (docs/soft-selection.md, Object): what goes along with a gizmo's move and by how much
// (src/soft-objects.ts), and the Field that holds it, under every later change (src/whole-fields.ts). The page's part
// is walked in scripts/browser/soft-objects.spec.mjs.
globalThis.document ??= { createElement: () => ({ style: {}, dataset: {}, append() {}, setAttribute() {} }), querySelector: () => null };
const { createWholeFields, isWholeField, wholeShown } = await load('whole-fields');
const { createSoftObjects } = await load('soft-objects');
const { normalizeField } = await load('field');
const { softWeight, SOFT_CURVES } = await load('cage-soft');
const { applyTransform, captureTransform } = await load('group-transform');
const { withDescendants, parentOf } = await load('hierarchy');
const { scopedModifiers, bendsOf, changedBends } = await load('sdf-deformation');
const { page: slicePage, sphere } = await import('./slice-kit.mjs');
const { relinkCopies } = await load('object-copies');
const { captureSceneObjects } = await load('scene-state');
const { encodeProject, decodeProject } = await load('project');
const { createLocatorGeometry } = await load('locator');

const place = mesh => { mesh.updateWorldMatrix(true, false); return mesh.matrixWorld.clone(); };
const at = mesh => new THREE.Vector3().setFromMatrixPosition(place(mesh)).toArray();
const near = (one, other, by = 1e-9, what = '') => one.forEach((value, i) => assert.ok(Math.abs(value - other[i]) <= by, `${what}: ${one} is not ${other}`));
const same = (mesh, matrix, by = 1e-9, what = mesh.name) => near(place(mesh).elements, matrix.elements, by, what);

function scene() {
  const objects = [], fields = createWholeFields(objects), log = { said: '', copying: false };
  let selected = [], number = 0;
  const add = (kind, position, parent = null, data = {}) => {
    const mesh = new THREE.Mesh(new THREE.BufferGeometry());
    mesh.name = `${kind} ${++number}`; mesh.userData = { kind, parentId: parent?.uuid ?? null, ...data }; mesh.position.fromArray(position); mesh.updateMatrixWorld(true);
    objects.push(mesh); return mesh;
  };
  const set = (field, data, matrix) => { field.userData.field = data; matrix.decompose(field.position, field.quaternion, field.scale); field.updateMatrixWorld(true); };
  const tool = createSoftObjects({ objects, getChosen: () => selected.length ? selected : null, isCopying: () => log.copying, say: words => { log.said = words; },
    fields: { make: (parent, made) => { const field = add('field', [0, 0, 0], parent, { fieldTargets: null }); set(field, made.data, made.matrix); return field; }, set, kept() {}, settled: fields.adopt } });
  /** The gizmo's gesture: the chosen shapes, and all they hold, by `change`, in as many steps as are given. */
  const drag = (...changes) => {
    tool.begin();
    const starts = withDescendants(selected, objects).map(captureTransform);
    for (const change of changes) { for (const start of starts) applyTransform(start, change); tool.apply(); fields.update(); }
    tool.end(); fields.update();
  };
  const remove = mesh => { objects.splice(objects.indexOf(mesh), 1); fields.update(); };
  const wholes = () => objects.filter(isWholeField);
  tool.set({ on: true, reach: 40, curve: 'smooth', field: true });
  return { objects, fields, tool, log, add, drag, remove, set, wholes, select: (...shapes) => { selected = shapes; } };
}
const move = (x, y, z) => new THREE.Matrix4().makeTranslation(x, y, z);
const about = (matrix, x, y, z) => move(x, y, z).multiply(matrix).multiply(move(-x, -y, -z));
const row = page => [0, 10, 20, 30, 40, 50].map(x => page.add('sdf-sphere', [x, 0, 0]));

test('shapes near the chosen one go along by the falloff at their own pivots, whole, and a Field beside them holds it', () => {
  for (const curve of SOFT_CURVES) {
    const page = scene(), balls = row(page); page.tool.set({ on: true, reach: 40, curve, field: true }); page.select(balls[0]);
    assert.deepEqual(page.tool.marks().map(mark => mark.share), [0, 10, 20, 30].map(x => softWeight(x, 40, curve)));
    page.drag(move(0, 5, 0), move(0, 20, 0));
    balls.forEach((ball, i) => near(at(ball), [i * 10, 20 * softWeight(i * 10, 40, curve), 0], 1e-9, `${curve} ${i}`));
    const [field, ...rest] = page.wholes(); assert.equal(rest.length, 0); assert.equal(field.userData.parentId, null);
    assert.deepEqual(field.userData.field.whole.map(member => member.id), balls.slice(0, 4).map(ball => ball.uuid)); assert.equal(field.userData.field.whole[0].share, 1);
    assert.equal(scopedModifiers(balls[1], page.objects).length, 0, 'it bends none');
    assert.match(page.log.said, /holds this move of sdf-sphere 1 and 3 more shapes/);
    // Hidden, shown, at half strength, deleted.
    field.userData.hidden = true; assert.equal(page.fields.update(), true); balls.forEach((ball, i) => near(at(ball), [i * 10, 0, 0]));
    field.userData.hidden = false; page.fields.update(); near(at(balls[1]), [10, 20 * softWeight(10, 40, curve), 0]);
    field.userData.field = normalizeField({ ...field.userData.field, strength: .5 }); page.fields.update(); near(at(balls[1]), [10, 10 * softWeight(10, 40, curve), 0]);
    assert.equal(page.fields.update(), false, 'at rest nothing moves');
    page.remove(field); balls.forEach((ball, i) => near(at(ball), [i * 10, 0, 0]));
  }
});

test('a turn and a scale: each shape by its share of the angle and of the size, about the same place', () => {
  const page = scene(), balls = row(page); page.select(balls[0]);
  const w = softWeight(10, 40), turn = angle => about(new THREE.Matrix4().makeRotationZ(angle), -10, 0, 0);
  // (Past a half turn, as the hand has gone.)
  page.drag(turn(1), turn(2.5), turn(4));
  same(balls[0], turn(4).multiply(move(0, 0, 0))); same(balls[1], turn(4 * w).multiply(move(10, 0, 0)), 1e-7);
  page.remove(page.wholes()[0]); same(balls[1], move(10, 0, 0), 1e-7);
  page.drag(about(new THREE.Matrix4().makeScale(3, 1, 1), 0, 0, 0));
  same(balls[1], new THREE.Matrix4().makeScale(1 + 2 * w, 1, 1).multiply(move(10, 0, 0)));
  page.remove(page.wholes()[0]); same(balls[1], move(10, 0, 0));
});

test('nudges of one kind join, by the shares the first had; another kind, another shape or a change between leaves another', () => {
  const page = scene(), balls = row(page), w = softWeight(10, 40); page.select(balls[0]);
  for (let i = 1; i <= 3; i++) { page.drag(move(0, 10, 0)); assert.equal(page.wholes().length, 1); near(at(balls[1]), [10, 10 * i * w, 0]); }
  page.drag(new THREE.Matrix4().copy(about(new THREE.Matrix4().makeRotationY(.5), 0, 30, 0))); assert.equal(page.wholes().length, 2);
  page.drag(move(0, 10, 0)); assert.equal(page.wholes().length, 3);
  for (const field of page.wholes().reverse()) page.remove(field);
  balls.forEach((ball, i) => same(ball, move(i * 10, 0, 0), 1e-7));
  page.drag(move(0, 10, 0)); balls[1].position.x += 1; balls[1].updateMatrixWorld(true); page.fields.update(); page.drag(move(0, 10, 0)); assert.equal(page.wholes().length, 2, 'a shape was moved by hand between');
  page.select(balls[2]); page.drag(move(0, 0, 10)); assert.equal(page.wholes().length, 3);
});

test('Moved shapes leaves none; nothing in reach leaves none; copies made by the drag carry nothing', () => {
  const page = scene(), balls = row(page); page.select(balls[0]);
  page.tool.set({ on: true, reach: 40, curve: 'linear', field: false }); page.drag(move(0, 10, 0));
  assert.equal(page.wholes().length, 0); near(at(balls[1]), [10, 7.5, 0]);
  page.tool.set({ on: true, reach: 5, curve: 'linear', field: true }); page.drag(move(0, 10, 0)); assert.equal(page.wholes().length, 0); near(at(balls[1]), [10, 7.5, 0]);
  page.tool.set({ on: true, reach: 40, curve: 'linear', field: true }); page.log.copying = true; assert.equal(page.tool.softens, false); page.drag(move(0, 10, 0)); near(at(balls[1]), [10, 7.5, 0]);
  page.log.copying = false;
  // (A drag is a soft one with Soft on, also with nothing in reach to go along: soft-strength.ts.)
  page.tool.set({ on: true, reach: .001, curve: 'linear', field: true }); assert.equal(page.tool.softens, true);
  page.tool.set({ on: false, reach: .001, curve: 'linear', field: true }); assert.equal(page.tool.softens, false);
  page.tool.set({ on: false, reach: 40, curve: 'linear', field: true }); page.drag(move(0, 10, 0)); near(at(balls[1]), [10, 7.5, 0]);
});

test('a group goes whole with all it holds; hidden rows, Fields, Lattices and curves are not carried, nor what stands in another group', () => {
  const page = scene(), ball = page.add('sdf-sphere', [0, 0, 0]), group = page.add('null', [10, 0, 0]), inner = page.add('sdf-cube', [12, 3, 0], group), deep = page.add('sdf-cube', [13, 3, 0], inner);
  const others = [page.add('field', [5, 0, 0], null, { field: normalizeField({}) }), page.add('lattice', [5, 0, 0]), page.add('curve', [5, 0, 0]), page.add('sdf-cube', [5, 0, 0], null, { hidden: true })];
  const elsewhere = page.add('null', [500, 0, 0]), far = page.add('sdf-sphere', [6, 0, 0], elsewhere), w = softWeight(10, 40);
  page.select(ball); page.drag(move(0, 0, 10));
  for (const [mesh, x, y] of [[group, 10, 0], [inner, 12, 3], [deep, 13, 3]]) near(at(mesh), [x, y, 10 * w]);
  for (const mesh of [...others, far]) assert.equal(at(mesh)[2], 0, mesh.name);
  // Inside a group: its own rows only, and the Field stands there.
  page.select(inner); const [first] = page.wholes(); assert.equal(first.userData.parentId, null);
  const beside = page.add('sdf-cube', [20, 3, 0], group); page.fields.update(); page.drag(move(0, 0, 10));
  assert.equal(page.wholes().at(-1).userData.parentId, group.uuid); assert.ok(at(beside)[2] > 1); near(at(ball), [0, 0, 10]);
  // Both chosen, in one group and beside it: the group holds a chosen shape and is not carried besides.
  page.select(ball, inner); assert.ok(!page.tool.marks().some(mark => mark.shape === group));
});

test('a group chosen and scaled takes its neighbours by the same scale; a mirrored size leaves them; a gesture given up puts them back', () => {
  const page = scene(), group = page.add('null', [0, 0, 0]), inner = page.add('sdf-cube', [2, 0, 0], group), beside = page.add('sdf-sphere', [10, 0, 0]), w = softWeight(10, 40);
  page.select(group); page.drag(new THREE.Matrix4().makeScale(2, 2, 2));
  const s = 1 + w; same(beside, new THREE.Matrix4().makeScale(s, s, s).multiply(move(10, 0, 0))); near(at(inner), [4, 0, 0]);
  page.remove(page.wholes()[0]); same(beside, move(10, 0, 0));
  page.drag(new THREE.Matrix4().makeScale(-1, 1, 1)); assert.equal(page.wholes().length, 0); same(beside, move(10, 0, 0));
  page.tool.begin(); const starts = withDescendants([group], page.objects).map(captureTransform); for (const start of starts) applyTransform(start, move(0, 9, 0));
  page.tool.apply(); assert.ok(at(beside)[1] > 1); page.tool.cancel(); near(at(beside), [10, 0, 0]); page.tool.end(); assert.equal(page.wholes().length, 0);
});

// What a review found (28 December): what no Field carried stays, however the shapes are grouped since.
test('a shape grouped since with another goes alone; one chosen inside a group leaves the rest of it, cutters too', () => {
  const page = scene(), balls = row(page); page.select(balls[0]); page.drag(move(0, 20, 0));
  const group = page.add('null', [200, 0, 0]), other = page.add('sdf-cube', [300, 0, 0], group); balls[1].userData.parentId = group.uuid;
  page.drag(move(0, 20, 0)); assert.equal(page.wholes().length, 2, 'the ball went elsewhere since: no join');
  for (const field of page.wholes()) page.remove(field);
  near(at(other), [300, 0, 0]); near(at(balls[1]), [10, 0, 0]);
  const deep = scene(), ball = deep.add('sdf-sphere', [0, 0, 0]), inside = deep.add('null', [0, 0, 50]), chosen = deep.add('sdf-cube', [0, 0, 50], inside), cutter = deep.add('sdf-cube', [0, 0, 52], inside, { sdf: { operation: 'subtract' } }), near_ = deep.add('sdf-cube', [10, 0, 0]);
  deep.tool.set({ on: true, reach: 1.5, curve: 'smooth', field: true }); near_.position.x = 1; near_.updateMatrixWorld(true); deep.select(ball, chosen); deep.drag(move(0, 20, 0));
  const [field] = deep.wholes(); assert.deepEqual(field.userData.field.whole.map(member => member.deep), [undefined, true, undefined]);
  near(at(cutter), [0, 0, 52]); deep.remove(field); near(at(cutter), [0, 0, 52]); near(at(chosen), [0, 0, 50]); near(at(ball), [0, 0, 0]); near(at(near_), [1, 0, 0]);
});

test('one shape put beneath another, or both in a group: each goes once, by its own share', () => {
  const page = scene(), balls = row(page); page.select(balls[0]); page.drag(move(0, 20, 0)); const [field] = page.wholes(), y = i => 20 * softWeight(i * 10, 40);
  balls[1].userData.parentId = balls[2].uuid; field.userData.hidden = true; page.fields.update(); balls.forEach((ball, i) => near(at(ball), [i * 10, 0, 0])); field.userData.hidden = false; page.fields.update(); near(at(balls[1]), [10, y(1), 0]);
  const group = page.add('null', [15, 18, 0]); balls[1].userData.parentId = balls[2].userData.parentId = group.uuid;
  field.userData.field = normalizeField({ ...field.userData.field, radius: 40.01 }); page.fields.update();
  for (const i of [1, 2]) near(at(balls[i]), [i * 10, y(i), 0], .01); near(at(group), [15, 18, 0]); assert.ok(!field.userData.field.whole.some(member => member.id === group.uuid));
});

test('a Slice through the page of a carried ball: both sides and their cutters go with the Field', () => {
  const chosen = sphere(-2.5, 'Chosen', .5), ball = sphere(0, 'Ball'), objects = [chosen, ball], fields = createWholeFields(objects), tools = slicePage(objects);
  const field = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial()); field.name = 'Soft move 1';
  field.userData = { kind: 'field', parentId: null, fieldTargets: null, field: normalizeField({ radius: 9, translation: [0, 1, 0], soft: { core: [0, 0, 0, 0, 0, 0, 1], curve: 'linear' }, whole: [{ id: chosen.uuid, share: 1 }, { id: ball.uuid, share: .5 }] }) };
  chosen.position.y = 1; ball.position.y = .5; for (const mesh of [chosen, ball]) mesh.updateMatrixWorld(true);
  objects.push(field); fields.adopt();
  tools.selection.select([ball]); tools.cut(tools.pixel(0, 2.5), tools.pixel(0, -2.5));
  assert.equal(field.userData.field.whole.length, 3); fields.adopt();
  const cut = objects.filter(object => ![chosen, field].includes(object) && object.userData.kind !== 'null'), stood = cut.map(at); assert.equal(cut.length, 4, 'two balls and two cutters');
  field.userData.hidden = true; fields.update(); cut.forEach((mesh, i) => near(at(mesh), [stood[i][0], stood[i][1] - .5, stood[i][2]], 1e-9, mesh.name)); near(at(chosen), [-2.5, 0, 0]);
});

test('a parent scaled with its shapes, a group and their Field: nothing answers; what moves as Undo is kept is told at the next frame', () => {
  const page = scene(), parent = page.add('sdf-cube', [0, 0, 0]), ball = page.add('sdf-sphere', [0, 0, 0], parent), group = page.add('null', [10, 0, 0], parent), inner = page.add('sdf-cube', [10, 3, 0], group);
  page.select(ball); page.drag(move(0, 20, 0)); const [field] = page.wholes();
  for (const start of withDescendants([parent], page.objects).map(captureTransform)) applyTransform(start, new THREE.Matrix4().makeScale(2, 2, 2));
  const stood = [ball, group, inner].map(at); assert.equal(page.fields.update(), false); [ball, group, inner].forEach((mesh, i) => near(at(mesh), stood[i]));
  field.userData.hidden = true; page.fields.keep(); near(at(inner), [20, 6, 0]); assert.equal(page.fields.update(), true); assert.equal(page.fields.update(), false);
});

test('what is isolated out of view is not carried; more than 256 chosen carry none', () => {
  const page = scene(), balls = row(page); page.select(balls[0]); balls[1].userData.isolatedOut = true; assert.ok(!page.tool.marks().some(mark => mark.shape === balls[1]));
  const many = Array.from({ length: 257 }, (_, i) => page.add('sdf-sphere', [0, i, 0])); page.select(...many); assert.equal(page.tool.marks().length, 257); page.select(...many.slice(1)); assert.ok(page.tool.marks().length > 256);
});

test('a shape moved by hand stays where it is put; one moved with its Field is moved by it there', () => {
  const page = scene(), group = page.add('null', [0, 0, 0]), balls = [0, 10, 20].map(x => page.add('sdf-sphere', [x, 0, 0], group)), w = softWeight(10, 40);
  page.select(balls[0]); page.drag(move(0, 20, 0)); const [field] = page.wholes();
  balls[1].position.x += 7; balls[1].updateMatrixWorld(true); assert.equal(page.fields.update(), false); near(at(balls[1]), [17, 20 * w, 0]);
  // The whole group, Field and all, turned and carried off: nothing answers.
  const change = move(100, 5, 0).multiply(new THREE.Matrix4().makeRotationZ(1));
  for (const start of withDescendants([group], page.objects).map(captureTransform)) applyTransform(start, change);
  const stood = balls.map(place), shares = JSON.stringify(field.userData.field.whole);
  assert.equal(page.fields.update(), false); balls.forEach((ball, i) => same(ball, stood[i])); assert.equal(JSON.stringify(field.userData.field.whole), shares);
  // And the move goes back the way it now lies.
  page.remove(field); near(at(balls[1]), new THREE.Vector3(17, 0, 0).applyMatrix4(change).toArray(), 1e-7); near(at(balls[0]), new THREE.Vector3().applyMatrix4(change).toArray(), 1e-7);
});

test('a greater reach takes in more, a smaller lets go, a Field dragged elsewhere measures again', () => {
  const page = scene(), balls = row(page); page.select(balls[0]); page.drag(move(0, 20, 0)); const [field] = page.wholes();
  const set = patch => { field.userData.field = normalizeField({ ...field.userData.field, ...patch }); page.fields.update(); };
  for (const radius of [60, 15, 35, 200]) { set({ radius }); balls.forEach((ball, i) => near(at(ball), [i * 10, 20 * softWeight(i * 10, radius), 0], 1e-8, `reach ${radius}, ball ${i}`)); }
  set({ radius: 25 }); field.position.x = 50; field.updateMatrixWorld(true); page.fields.update();
  balls.forEach((ball, i) => near(at(ball), [i * 10, 20 * softWeight(50 - i * 10, 25), 0], 1e-8));
  set({ scale: [0, 1, 1] }); set({ scale: [1, 1, 1] }); balls.forEach((ball, i) => near(at(ball), [i * 10, 20 * softWeight(50 - i * 10, 25), 0], 1e-6, 'a scale of nothing, and back'));
});

test('a cut made in a group of its own goes with its shape; Undo takes the scene as it stands; Collapse keeps the places', () => {
  const page = scene(), balls = row(page); page.select(balls[0]); page.drag(move(0, 20, 0)); const [field] = page.wholes();
  const group = page.add('null', at(balls[1])), cutter = page.add('sdf-cube', at(balls[1]), group, { sdf: { operation: 'subtract' } }); balls[1].userData.parentId = group.uuid; page.fields.update();
  field.userData.hidden = true; page.fields.update(); near(at(balls[1]), [10, 0, 0]); near(at(cutter), [10, 0, 0], 1e-9, 'the cutter'); near(at(group), [10, 0, 0], 1e-9, 'its group');
  field.userData.hidden = false; page.fields.update(); near(at(cutter), at(balls[1]));
  // Undo puts the rows back itself, and says so.
  field.userData.hidden = true; for (const object of page.objects) if (object !== field) object.position.set(1, 2, 3), object.updateMatrixWorld(true);
  page.fields.adopt(); assert.equal(page.fields.update(), false); near(at(balls[2]), [1, 2, 3]);
  const other = scene(), marbles = row(other); other.select(marbles[0]); other.drag(move(0, 20, 0)); const stood = marbles.map(place);
  other.fields.release(other.wholes()[0]); other.remove(other.wholes()[0]); marbles.forEach((ball, i) => same(ball, stood[i], 0));
});

test('a plain Field told to move shapes whole, and back; no bend is reported changed by its shapes', () => {
  const page = scene(), group = page.add('null', [0, 0, 0]), balls = [0, 10].map(x => page.add('sdf-sphere', [x, 0, 0], group)), field = page.add('field', [0, 0, 0], group, { fieldTargets: null, field: normalizeField({ radius: 40, translation: [0, 10, 0] }) });
  page.fields.update(); assert.equal(scopedModifiers(balls[0], page.objects).length, 1);
  const plain = field.userData.field;
  field.userData.field = normalizeField({ ...plain, soft: { core: [0, 0, 0, 0, 0, 0, 1], curve: 'smooth' }, whole: [] }); page.fields.update();
  near(at(balls[0]), [0, 10, 0]); near(at(balls[1]), [10, 10 * softWeight(10, 40), 0]); assert.equal(field.userData.field.whole.length, 2); assert.equal(scopedModifiers(balls[0], page.objects).length, 0);
  assert.equal(wholeShown(field, page.objects).get(balls[1]), softWeight(10, 40));
  const before = bendsOf(page.objects); balls[0].userData.parentId = null; assert.equal(changedBends(before, page.objects).count, 0); balls[0].userData.parentId = group.uuid;
  field.userData.field = plain; page.fields.update(); near(at(balls[0]), [0, 0, 0]); near(at(balls[1]), [10, 0, 0]); assert.equal(scopedModifiers(balls[0], page.objects).length, 1);
});

test('copies made with their Field are moved by the copy, and a Field copied alone moves none', () => {
  const page = scene(), balls = row(page); page.select(balls[0]); page.drag(move(0, 20, 0)); const [field] = page.wholes();
  const copyOf = object => { const copy = object.clone(false); copy.userData = { ...structuredClone(object.userData), sourceId: object.uuid }; return copy; };
  const copies = [balls[1], field].map(copyOf); relinkCopies(copies); page.objects.push(...copies); page.fields.update();
  near(at(copies[0]), at(balls[1])); assert.deepEqual(copies[1].userData.field.whole.map(member => member.id), [copies[0].uuid]);
  page.remove(copies[1]); near(at(copies[0]), [10, 0, 0]); near(at(balls[1]), [10, 20 * softWeight(10, 40), 0]);
  const alone = [copyOf(field)]; relinkCopies(alone); page.objects.push(...alone); page.fields.update(); near(at(balls[1]), [10, 20 * softWeight(10, 40), 0]);
});

test('any run of changes to several Fields: each shape stands where they put it in turn, and comes back when they go', () => {
  let seed = 7; const random = () => (seed = seed * 16807 % 2147483647) / 2147483647, from = (a, b) => a + (b - a) * random();
  let judged = 0;
  for (let round = 0; round < 60; round++) {
    const page = scene(), shapes = Array.from({ length: 6 }, () => page.add('sdf-cube', [from(-30, 30), from(-30, 30), from(-30, 30)])), home = shapes.map(place);
    for (let nudge = 0; nudge < 4; nudge++) {
      const chosen = shapes[Math.floor(from(0, 6))], [x, y, z] = at(chosen), kind = Math.floor(from(0, 3)); page.select(chosen); page.tool.set({ on: true, reach: from(20, 80), curve: SOFT_CURVES[Math.floor(from(0, 4))], field: true });
      // (With nothing in reach it is a plain move, which no Field takes back.)
      if (page.tool.marks().length < 2) continue;
      page.drag(kind === 0 ? move(from(-9, 9), from(-9, 9), from(-9, 9)) : about(kind === 1 ? new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(from(-1, 1), from(-1, 1), 1).normalize(), from(-3, 3)) : new THREE.Matrix4().makeScale(from(.4, 2), from(.4, 2), from(.4, 2)), x, y, z));
    }
    const stood = shapes.map(place);
    // Hidden and shown again in any order: as they stood (each Field's shares are its own).
    const all = page.wholes(); if (!all.length) continue;
    // And however the shapes are put in groups, with others or beneath each other, since.
    for (let i = 0; i < 3; i++) {
      const shape = shapes[Math.floor(from(0, 6))], under = shapes[Math.floor(from(0, 6))], moves = (field, mesh) => field.userData.field.whole.some(member => member.id === mesh.uuid);
      // (Beneath one that a Field moves and it does not, a shape goes with that one from then on, as with any parent.)
      if (random() < .5) { const group = page.add('null', at(shape)); page.add('sdf-cube', [from(-30, 30), 0, 0], group); shape.userData.parentId = group.uuid; }
      else if (shape !== under && !withDescendants([shape], page.objects).includes(under) && all.every(field => !moves(field, under) || moves(field, shape))) shape.userData.parentId = under.uuid;
      page.fields.update();
    }
    const others = page.objects.filter(object => !shapes.includes(object) && !isWholeField(object)), stay = others.map(place);
    for (let i = 0; i < 6; i++) { const field = all[Math.floor(from(0, all.length))]; field.userData.hidden = !field.userData.hidden; page.fields.update(); }
    for (const field of all) field.userData.hidden = false; page.fields.update();
    shapes.forEach((shape, i) => same(shape, stood[i], 1e-5, `round ${round}, shape ${i}, shown again`));
    for (const field of [...all].sort(() => random() - .5)) page.remove(field);
    shapes.forEach((shape, i) => same(shape, home[i], 1e-5, `round ${round}, shape ${i}, back home`)); others.forEach((other, i) => same(other, stay[i], 0, `round ${round}, never carried`)); judged += shapes.length;
  }
  assert.ok(judged > 300, `${judged} judged`);
});

test('the project keeps which shapes it moves and their shares, and refuses unsound ones', () => {
  const page = scene(), balls = row(page); for (const ball of balls) Object.assign(ball.userData, { kind: 'stl', shading: 'white' }), ball.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3)), ball.geometry.computeVertexNormals();
  page.select(balls[0]); page.drag(move(0, 20, 0)); const [field] = page.wholes(); field.geometry = createLocatorGeometry(); field.userData.shading = 'white';
  field.userData.field = { ...field.userData.field, whole: field.userData.field.whole.map((member, i) => i === 1 ? { ...member, deep: true } : member) };
  const text = encodeProject({ objects: captureSceneObjects(page.objects), selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null, defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
  assert.deepEqual(decodeProject(text).scene.objects.at(-1).field.whole, field.userData.field.whole);
  for (const [was, to] of [['"deep":true', '"deep":1'], ['"share":1', '"share":2'], ['"share":1', '"share":"1"'], ['"whole":[', '"whole":[3,'], [`"whole":[{"id":"${balls[0].uuid}"`, '"whole":[{"id":7']]) { assert.ok(text.includes(was), was); assert.throws(() => decodeProject(text.replace(was, to)), /field/, to); }
});
