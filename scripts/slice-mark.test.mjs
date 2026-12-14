import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { page, sphere, group, withDescendants } from './slice-kit.mjs';

// Sliced pieces stay apart (docs/slice-pieces-apart.md, "Where the mark is stored"): a Slice marks its two pieces
// as belonging together (`sliceId` on each piece's top object, the shape or group the cutter is put beneath). Nothing
// shows the mark. It is kept through Undo, saving and opening, handed on when a piece is sliced again, and dealt
// afresh to copies.
const { captureSceneObjects, restoreSceneObject, sceneHistoryKey } = await load('scene-state');
const { encodeProject, decodeProject } = await load('project');
const { relinkCopies } = await load('object-copies');
const { createPreviewMemo } = await load('preview-memo');
const { createProgressiveSDF } = await load('progressive-sdf');
const { sdfSeed } = await load('sdf');

const marks = objects => objects.filter(object => 'sliceId' in object.userData).map(object => `${object.name}: ${object.userData.sliceId}`);
const named = (objects, name) => objects.find(object => object.name === name);
/** A ball sliced down the middle by a line: the scene, its page, the piece cut and its other side. */
function sliced() {
  const ball = sphere(0, 'Ball'), objects = [ball], tools = page(objects);
  tools.selection.select([ball]);
  tools.cut(tools.pixel(0, 2), tools.pixel(0, -2));
  return { objects, tools, ball, other: named(objects, 'Ball · other side') };
}

test('a Slice marks its two pieces as belonging together, and nothing else', () => {
  const { objects, ball, other } = sliced();
  assert.equal(typeof ball.userData.sliceId, 'string');
  assert.equal(other.userData.sliceId, ball.userData.sliceId, 'the other side carries the same mark');
  assert.deepEqual(marks(objects).length, 2, 'neither cutter carries one');
  // A second form sliced gets a mark of its own.
  const again = sliced();
  assert.notEqual(again.ball.userData.sliceId, ball.userData.sliceId);
});

test('a Circle Slice and a Poly Slice mark their two pieces alike', () => {
  for (const draw of [tools => tools.circle(tools.pixel(0, 0), 40), tools => tools.polygon([tools.pixel(-.4, -.4), tools.pixel(.4, -.4), tools.pixel(0, .5)])]) {
    const ball = sphere(0, 'Ball'), objects = [ball], tools = page(objects);
    tools.selection.select([ball]);
    draw(tools);
    const inside = named(objects, 'Ball · inside');
    assert.ok(inside, tools.reports.at(-1));
    assert.equal(typeof ball.userData.sliceId, 'string');
    assert.equal(inside.userData.sliceId, ball.userData.sliceId);
    assert.equal(marks(objects).length, 2);
  }
});

test('a Slice through several shapes marks the group that holds them and its other side, not the shapes', () => {
  // (Two balls with no group of their own: the Slice makes one, and copies it.)
  const left = sphere(-.6, 'Left'), right = sphere(.6, 'Right'), objects = [left, right], tools = page(objects);
  tools.cut(tools.pixel(-4, 0), tools.pixel(4, 0));
  const marked = objects.filter(object => 'sliceId' in object.userData);
  assert.equal(marked.length, 2, marks(objects).join(', '));
  assert.ok(marked.every(object => object.userData.kind === 'null'), 'the two groups');
  assert.equal(marked[0].userData.sliceId, marked[1].userData.sliceId);
  // Two balls of a group they share alone: the cutter goes into that group, which is the piece.
  const a = sphere(-.6, 'A'), b = sphere(.6, 'B'), shared = group('Pair', [a, b]), scene = [shared, a, b], shop = page(scene);
  shop.cut(shop.pixel(-4, 0), shop.pixel(4, 0));
  assert.equal(typeof shared.userData.sliceId, 'string');
  assert.equal(named(scene, 'Pair · other side').userData.sliceId, shared.userData.sliceId);
  assert.equal(marks(scene).length, 2);
});

test('a cut that only removes marks nothing', () => {
  const ball = sphere(0, 'Ball'), objects = [ball], tools = page(objects, { slice: false });
  tools.selection.select([ball]);
  tools.cut(tools.pixel(0, 2), tools.pixel(0, -2));
  assert.equal(objects.length, 2, 'the ball and its cutter');
  assert.deepEqual(marks(objects), []);
});

test('a piece sliced again hands its mark to its new other side: all the pieces of the original carry the one mark', () => {
  const { objects, tools, ball, other } = sliced();
  const mark = ball.userData.sliceId;
  // The other side (the right half) alone, cut across.
  tools.selection.select([other]);
  tools.cut(tools.pixel(4, 0), tools.pixel(.2, 0));
  const third = named(objects, 'Ball · other side · other side');
  assert.ok(third, tools.reports.at(-1));
  assert.deepEqual([ball, other, third].map(piece => piece.userData.sliceId), [mark, mark, mark]);
  assert.equal(marks(objects).length, 3);
});

test('a Slice across both pieces holds them in a group: the group and its other side are marked anew, and the pieces inside both keep their own mark', () => {
  const { objects, tools, ball, other } = sliced();
  const mark = ball.userData.sliceId;
  tools.selection.select([]);
  tools.cut(tools.pixel(-4, 0), tools.pixel(4, 0));
  const holder = objects.find(object => object.uuid === ball.userData.parentId), twin = objects.find(object => object.userData.sourceId === holder?.uuid);
  assert.ok(holder && twin, tools.reports.at(-1));
  assert.equal(typeof holder.userData.sliceId, 'string');
  assert.notEqual(holder.userData.sliceId, mark);
  assert.equal(twin.userData.sliceId, holder.userData.sliceId);
  // The first Slice's pieces, and their copies in the new other side: the first Slice's mark, as they had it.
  const inside = withDescendants([holder, twin], objects).filter(object => object !== holder && object !== twin && 'sliceId' in object.userData);
  assert.equal(inside.length, 4, marks(objects).join(', '));
  assert.ok(inside.every(object => object.userData.sliceId === mark));
  assert.deepEqual([ball.userData.sliceId, other.userData.sliceId], [mark, mark]);
});

test('both pieces copied together: the copies share a mark of their own, so they stay apart from each other and blend with their originals', () => {
  for (const inPlace of [false, true]) {
    const { objects, tools, ball, other } = sliced();
    const mark = ball.userData.sliceId, copies = tools.copy([ball, other], inPlace).filter(copy => 'sliceId' in copy.userData);
    assert.equal(copies.length, 2);
    assert.equal(typeof copies[0].userData.sliceId, 'string');
    assert.equal(copies[0].userData.sliceId, copies[1].userData.sliceId, 'the two copies belong together');
    assert.notEqual(copies[0].userData.sliceId, mark, 'and not with their originals');
    assert.deepEqual([ball.userData.sliceId, other.userData.sliceId], [mark, mark], 'the originals keep theirs');
    // Copied again: another mark again.
    const more = tools.copy([ball, other], inPlace).filter(copy => 'sliceId' in copy.userData);
    assert.equal(new Set([mark, copies[0].userData.sliceId, more[0].userData.sliceId, more[1].userData.sliceId]).size, 3);
  }
});

test('one piece copied alone carries a mark no other object has: it is an ordinary shape', () => {
  const { objects, tools, ball, other } = sliced();
  const [copy] = tools.copy([other]).filter(candidate => 'sliceId' in candidate.userData);
  assert.ok(copy);
  assert.equal(objects.filter(object => object.userData.sliceId === copy.userData.sliceId).length, 1);
  assert.equal(other.userData.sliceId, ball.userData.sliceId);
});

test('the pieces of two Slices copied together are dealt two marks, one for each: copies of one Slice together, the two Slices apart', () => {
  const object = (kind, mark) => { const mesh = new THREE.Mesh(); mesh.userData = { kind, parentId: null, ...(mark ? { sliceId: mark } : {}) }; return mesh; };
  const originals = [object('sdf-sphere', 'one'), object('sdf-sphere', 'two'), object('sdf-cube'), object('sdf-sphere', 'one'), object('null', 'two')];
  const copies = originals.map(mesh => { const copy = mesh.clone(false); copy.userData.sourceId = mesh.uuid; return copy; });
  relinkCopies(copies);
  const dealt = copies.map(copy => copy.userData.sliceId);
  assert.equal(dealt[0], dealt[3]); assert.equal(dealt[1], dealt[4]);
  assert.notEqual(dealt[0], dealt[1]);
  assert.ok(typeof dealt[0] === 'string' && typeof dealt[1] === 'string');
  assert.ok(!['one', 'two'].includes(dealt[0]) && !['one', 'two'].includes(dealt[1]), 'neither is an original\'s');
  assert.ok(!('sliceId' in copies[2].userData), 'what had none is given none');
  assert.deepEqual(originals.map(mesh => mesh.userData.sliceId), ['one', 'two', undefined, 'one', 'two']);
});

test('the mark is kept through Undo: a scene captured and restored has it, and a scene that differs only by a mark is another step', () => {
  const { objects, ball } = sliced();
  for (const mesh of objects) mesh.material = new THREE.MeshMatcapMaterial();
  const captured = captureSceneObjects(objects), mark = ball.userData.sliceId;
  assert.deepEqual(captured.map(row => row.sliceId), objects.map(object => object.userData.sliceId));
  const restored = captured.map(row => restoreSceneObject(row, new THREE.MeshMatcapMaterial()));
  assert.deepEqual(restored.map(object => object.userData.sliceId), objects.map(object => object.userData.sliceId));
  assert.equal(restored.filter(object => object.userData.sliceId === mark).length, 2);
  assert.ok(restored.every(object => 'sliceId' in object.userData === (object.userData.sliceId === mark)), 'an object with no mark is restored with none');
  const key = rows => sceneHistoryKey({ objects: rows, defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
  delete ball.userData.sliceId;
  assert.notEqual(key(captureSceneObjects(objects)), key(captured));
});

test('the mark is saved with the project and read back on opening; a project with no Slice says nothing of it', () => {
  const state = objects => ({ objects: captureSceneObjects(objects), selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
    defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
  const { objects, ball } = sliced();
  for (const mesh of objects) mesh.material = new THREE.MeshMatcapMaterial();
  const text = encodeProject(state(objects)), opened = decodeProject(text).scene.objects;
  assert.deepEqual(opened.map(row => row.sliceId), objects.map(object => object.userData.sliceId));
  assert.equal(opened.filter(row => row.sliceId === ball.userData.sliceId).length, 2);
  // Saved again from what was opened: the same text.
  const again = opened.map(row => restoreSceneObject(row, new THREE.MeshMatcapMaterial()));
  assert.equal(encodeProject(state(again)), text);
  const plain = sphere(0, 'Ball'); plain.material = new THREE.MeshMatcapMaterial();
  assert.ok(!encodeProject(state([plain])).includes('sliceId'));
});

test('a project whose mark is not an id is refused, as any other id is', () => {
  const state = objects => ({ objects: captureSceneObjects(objects), selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
    defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
  const { objects, ball } = sliced();
  for (const mesh of objects) mesh.material = new THREE.MeshMatcapMaterial();
  const text = encodeProject(state(objects));
  assert.ok(text.includes(`"sliceId":"${ball.userData.sliceId}"`));
  assert.throws(() => decodeProject(text.replaceAll(`"sliceId":"${ball.userData.sliceId}"`, '"sliceId":7')));
});

test('a mark given or taken makes the display group its shapes again', () => {
  const a = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() })), b = a.clone();
  for (const mesh of [a, b]) mesh.userData = { kind: 'sdf-sphere', sdf: { blend: .25, operation: 'union' } };
  const memo = createPreviewMemo(), objects = [a, b];
  let made = 0;
  const make = () => ++made;
  assert.equal(memo.get(objects, [], make), 1); assert.equal(memo.get(objects, [], make), 1);
  a.userData.sliceId = b.userData.sliceId = 'one';
  assert.equal(memo.get(objects, [], make), 2, 'marked: grouped again');
  assert.equal(memo.get(objects, [], make), 2);
  b.userData.sliceId = 'two';
  assert.equal(memo.get(objects, [], make), 3, 'another mark: grouped again');
  delete a.userData.sliceId;
  assert.equal(memo.get(objects, [], make), 4, 'a mark taken: grouped again');
});

test('a mark given or taken is a change of scene to the mesher: it works the form out again from the scene as it now is', async () => {
  const tick = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
  const model = () => { const mesh = new THREE.Mesh(sdfSeed()); mesh.userData = { kind: 'sdf-sphere', sdf: { blend: .25, operation: 'union' } }; return mesh; };
  const buffers = job => job.objects.map(object => ({ id: object.id, limited: false, index: new Uint16Array([0, 1, 2]), vertices: new Float32Array([0, 0, 0, 0, 0, 1, .1, 0, 0, 0, 0, 1, 0, .1, 0, 0, 0, 1]) }));
  const requests = [], runner = { run(job, key) { return new Promise((resolve, reject) => requests.push({ job, key, resolve, reject })); }, cancel() {} };
  const a = model(), b = model(), objects = [a, b], scene = new THREE.Scene();
  b.position.x = .5; scene.add(a, b);
  const sdf = createProgressiveSDF({}, objects, () => {}, runner, () => {});
  // (Each revision it publishes is one working-out of the scene as it was captured then.)
  const update = async () => { sdf.update(false); await tick(); for (const request of requests.splice(0)) request.resolve(buffers(request.job)); await tick(); return sdf.publishedRevision; };
  const first = await update();
  assert.equal(await update(), first, 'nothing changed: nothing worked out');
  a.userData.sliceId = b.userData.sliceId = 'one';
  const marked = await update();
  assert.ok(marked > first, 'marked: worked out again');
  assert.equal(await update(), marked);
  delete b.userData.sliceId;
  assert.ok(await update() > marked, 'a mark taken: worked out again');
});
