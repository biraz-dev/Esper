import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { page, sphere, group, withDescendants, deformers } from './slice-kit.mjs';
import { drawTool } from './draw-kit.mjs';
import { ABOUT, BENT, CUTS, NEAR, carried, cutterOf, each, form, judge, mayJoin, pull, spread } from './pulled-kit.mjs';

// A cut drawn across a form that Fields or a Lattice bend (main-tools.ts, the cut tools' onCommit; sdf-deformation.ts
// bentBy). It lies where it is drawn: what bent the form by then does not bend the cutter with it. What bends the form
// later bends the form as cut, its cuts too. Until 31 December every cutter was bent with its form: a Line across a
// horn that a soft pull had drawn out of a ball took nothing off, since its cutter was bent out of the horn's way, and
// the footer said that a cutter had been added. A shape drawn on the surface (On surface) follows the same rule: on a
// form in a group that was pulled, it goes into the group, and was bent off its place there.
//
// (Wrong versions seen to fail here: the cutter bent as it was; every cutter left out of all that bends its form, so
// that a later pull went through the cut; the cutter alone let be, and what stands beneath it bent; a Slice's other
// cutter, or a copy's, still naming the first form's Fields; the box a cut goes by taken from the mesh a shape has, or
// from the shape at rest; the mark left out of what the display or the mesher tells a change of scene by.)
const { sdfDisplayBends, sdfSeed } = await load('sdf');
const { bentBy } = await load('sdf-deformation');
const { captureSceneObjects, restoreSceneObject, sceneHistoryKey } = await load('scene-state');
const { encodeProject, decodeProject } = await load('project');
const { createPreviewMemo } = await load('preview-memo');
const { createProgressiveSDF } = await load('progressive-sdf');

for (const [bent, make] of Object.entries(BENT)) for (const [tool, { draw, within }] of Object.entries(CUTS)) {
  test(`a ${tool} cut across a ball bent by ${bent}, takes off what was drawn round, and nothing else`, () => {
    const { ball, objects, drawn } = make(), tools = page(objects, { slice: false }), before = drawn ? each(ABOUT, drawn) : form(objects, ABOUT);
    tools.selection.select([ball]);
    draw(tools);
    assert.match(tools.reports.at(-1), /Cutter added/);
    judge(before, form(objects, ABOUT), ABOUT, (x, y) => -within(x, y), `${tool}, ${bent}`);
    assert.deepEqual(deformers(ball, objects).map(bend => bend.name), objects.filter(object => ['field', 'lattice'].includes(object.userData.kind)).map(bend => bend.name), 'the ball is bent as it was');
  });
  test(`a ${tool} Slice across a ball bent by ${bent}, parts it where it was drawn: each piece has its side, and nothing is lost`, () => {
    const { ball, objects, drawn } = make(), tools = page(objects), before = drawn ? each(ABOUT, drawn) : form(objects, ABOUT);
    tools.selection.select([ball]);
    draw(tools);
    const piece = objects.find(object => object.userData.sourceId === ball.uuid);
    assert.ok(piece, tools.reports.at(-1));
    judge(before, form(objects, ABOUT, withDescendants([ball], objects)), ABOUT, (x, y) => -within(x, y), `${tool}, ${bent}: the piece that was there`);
    judge(before, form(objects, ABOUT, withDescendants([piece], objects)), ABOUT, (x, y) => within(x, y), `${tool}, ${bent}: its other side`);
  });
}

test('what bends the form after a cut bends the form as cut: a pull at the cut face carries the face with it', () => {
  const ball = sphere(0, 'Ball'), objects = [ball, pull(ball, null)], tools = page(objects, { slice: false });
  tools.selection.select([ball]);
  CUTS.Line.draw(tools);
  const cutter = cutterOf(objects), cut = form(objects, ABOUT);
  const second = pull(ball, null, { at: [0, 1.7, 0], move: [.5, .3, 0], radius: .9, name: 'Soft move 2' });
  objects.push(second);
  assert.deepEqual(deformers(ball, objects).map(bend => bend.name), ['Soft move 1', 'Soft move 2']);
  assert.deepEqual(deformers(cutter, objects).map(bend => bend.name), ['Soft move 2']);
  // Each sample carried as the second pull carries what is there: in the form now where it was in the form as cut.
  const there = carried(ABOUT, second), now = form(objects, there);
  let moved = 0, inside = 0, wrong = 0;
  for (let k = 0; k < cut.length; k++) {
    if (Math.abs(cut[k]) < 2 * NEAR) continue;
    if (Math.hypot(...[0, 1, 2].map(axis => there[k * 3 + axis] - ABOUT[k * 3 + axis])) > .05) { moved++; if (cut[k] < 0) inside++; }
    if (cut[k] < 0 !== now[k] < 0) wrong++;
  }
  assert.ok(moved > 200 && inside > 30, `the pull moves what the samples tell of: ${moved}, ${inside} of them in the clay`);
  assert.equal(wrong, 0, 'samples that the pull did not carry with the clay');
});

test('a shape drawn on the surface of a pulled group stands where it was drawn, as it grows and after; the next pull takes it along', () => {
  // (Wrong versions seen to fail here: no word of what bends it by now, as it was; the word put only once it has its size.)
  const ball = sphere(0, 'Ball'), set = group('Set', [ball]), objects = [set, ball, pull(set, null)];
  // (Hard against each other, to be told apart.)
  ball.userData.sdf.blend = 0;
  // On the horn's side, where the pull would carry it on up.
  const out = form(objects, Float32Array.from({ length: 450 }, (_, i) => i % 3 === 1 ? 1.7 : i % 3 ? .1 : i / 300)).findIndex(value => value > 0) / 100, at = new THREE.Vector3(out, 1.7, .1);
  assert.ok(out > .2 && out < 1, `the horn's side is found (${out})`);
  const near = spread(2500, [out - .6, 1.1, -.5], [out + .6, 2.3, .7]), before = form(objects, near), tool = drawTool('centre', objects); tool.chooseDrawShape('sphere');
  const tells = (radius, message) => {
    const now = form(objects, near); let within = 0, wrong = 0;
    for (let k = 0; k < now.length; k++) {
      const into = radius - Math.hypot(...[0, 1, 2].map(axis => near[k * 3 + axis] - at.getComponent(axis)));
      if (Math.abs(before[k]) < NEAR || Math.abs(into) < NEAR) continue;
      if (into > 0 && before[k] > 0) within++;
      if (now[k] < 0 !== (into > 0 || before[k] < 0)) wrong++;
    }
    assert.ok(within >= 15, `${message}: the samples tell of the new ball (${within})`); assert.equal(wrong, 0, `${message}: samples that are not as it was drawn`);
  };
  const drawing = tool.place({ position: at, orientation: new THREE.Quaternion() }, .3, ball), [drawn] = tool.registered; drawn.userData.sdf.blend = 0;
  assert.equal(drawn.userData.parentId, set.uuid); tells(.3, 'as it is begun');
  drawing.resize(.45); tells(.45, 'as it grows');
  drawing.commit(.4); drawn.userData.sdf.blend = 0; tells(.4, 'drawn');
  assert.deepEqual(deformers(ball, objects).map(bend => bend.name), ['Soft move 1']); assert.deepEqual(deformers(drawn, objects), []);
  const second = pull(set, null, { name: 'Soft move 2' }); objects.push(second); assert.deepEqual(deformers(drawn, objects), [second]);
  // On a ball pulled by itself, or one that nothing bends, it goes beside the ball, and there is nothing to say.
  for (const alone of [[ball, pull(ball, null)], [ball]]) {
    ball.userData.parentId = null; const beside = drawTool('centre', alone); beside.chooseDrawShape('cube'); beside.place({ position: at, orientation: new THREE.Quaternion() }, .3, ball).commit(.3);
    const [cube] = beside.registered; assert.equal(cube.userData.parentId, null); assert.ok(!('unbentBy' in cube.userData)); assert.deepEqual(deformers(cube, alone), []);
  }
});

test('a cut across shapes in different groups goes into a new group with what bends them, and lies where it was drawn', () => {
  // (Its cutter stands beside the Field there, which bends one shape by its name: it was never bent, and is not now. Cuts in a
  // group that a pull bends whole: cut-bent-groups.test.mjs.)
  const left = sphere(-.6, 'Left'), right = sphere(.6, 'Right'), one = group('One', [left]), bend = pull(one, [left], { at: [-.6, 1, 0] }), objects = [one, left, right, bend], tools = page(objects, { slice: false });
  const before = form(objects, ABOUT);
  tools.cut(tools.pixel(-3, .8), tools.pixel(3, .8));
  assert.match(tools.reports.at(-1), /Cutter added to .*, a new group holding the cut solids/);
  const cutter = cutterOf(objects); assert.equal(cutter.userData.parentId, one.userData.parentId); assert.equal(cutter.userData.parentId, right.userData.parentId); assert.deepEqual(deformers(left, objects), [bend]);
  assert.ok(!('unbentBy' in cutter.userData)); judge(before, form(objects, ABOUT), ABOUT, (x, y) => .8 - y, 'two shapes');
});

test('what stands beneath such a cutter is not bent either, and what stands beside it is', () => {
  const ball = sphere(0, 'Ball'), bend = pull(ball, null), objects = [ball, bend], tools = page(objects, { slice: false });
  tools.selection.select([ball]);
  CUTS.Line.draw(tools);
  const cutter = cutterOf(objects), under = sphere(0, 'Under', .3), under2 = sphere(0, 'Under that', .3), beside = sphere(0, 'Beside', .3);
  under.userData.parentId = cutter.uuid; under2.userData.parentId = under.uuid; beside.userData.parentId = ball.uuid;
  beside.userData.sdf.operation = 'subtract';
  objects.push(under, under2, beside);
  assert.deepEqual([...bentBy(bend, objects)].map(object => object.name).sort(), ['Ball', 'Beside', 'Soft move 1'], 'a cutter put there by hand is bent with the form, as ever');
  // Moved out from under the ball and back, it lies where it stands still; under a form that nothing it names bends, it is as any.
  cutter.userData.parentId = null; assert.ok(!bentBy(bend, objects).has(cutter));
  cutter.userData.parentId = ball.uuid; assert.ok(!bentBy(bend, objects).has(cutter));
});

test('a cut across a form that nothing bends says nothing of it, and one across a form bent by several names them all', () => {
  const plain = sphere(0, 'Ball'), alone = [plain], tools = page(alone, { slice: false });
  tools.selection.select([plain]); tools.cut(tools.pixel(-3, 0), tools.pixel(3, 0));
  assert.ok(cutterOf(alone) && !('unbentBy' in cutterOf(alone).userData));
  const ball = sphere(0, 'Ball'), set = group('Set', [ball]), objects = [set, ball, pull(ball, null), pull(set, null, { name: 'Soft move 2', move: [.2, 0, 0] })], more = page(objects, { slice: false });
  more.selection.select([ball]); CUTS.Line.draw(more);
  assert.deepEqual(cutterOf(objects).userData.unbentBy, objects.filter(object => object.userData.kind === 'field').map(bend => bend.uuid));
  assert.deepEqual(deformers(cutterOf(objects), objects), []);
});

test('the display draws a pulled ball that was cut, and pulled again, and one that was sliced: two sets of bends at most', () => {
  const ball = sphere(0, 'Ball'), objects = [ball, pull(ball, null)], tools = page(objects, { slice: false });
  const sets = () => { for (const mesh of objects) mesh.updateMatrixWorld(true); return sdfDisplayBends(objects, new Set([ball])).map(({ warps }) => warps.map(warp => warp.length)); };
  tools.selection.select([ball]); CUTS.Line.draw(tools);
  assert.deepEqual(sets(), [[1]], 'pulled and cut');
  objects.push(pull(ball, null, { at: [0, 1.7, 0], move: [.5, .3, 0], name: 'Soft move 2' }));
  assert.deepEqual(sets(), [[2, 1]], 'and pulled again');
  tools.selection.select([ball]); tools.cut(tools.pixel(-3, 0), tools.pixel(3, 0));
  assert.deepEqual(sets(), [[2, 1]], 'and cut again');
  const other = sphere(0, 'Ball'), scene = [other, pull(other, null)], slicing = page(scene);
  slicing.selection.select([other]); CUTS.Line.draw(slicing);
  for (const mesh of scene) mesh.updateMatrixWorld(true);
  assert.deepEqual(sdfDisplayBends(scene, new Set([other])).map(({ warps }) => warps.length), [2], 'sliced: each piece with its own copy of the pull');
});

test('the cut tools go by a shape as it is drawn now, not by a mesh it had, nor by the shape at rest', () => {
  // A mesh that a command made while the shape was small (Drop to Floor, say), and that the usual display leaves on it.
  const ball = sphere(0, 'Ball'), size = objects => page(objects, { slice: false }).handed().getBounds();
  const asDrawn = size([ball]);
  assert.ok(asDrawn.min.distanceTo(new THREE.Vector3(-1, -1, -1)) < .02 && asDrawn.max.distanceTo(new THREE.Vector3(1, 1, 1)) < .02, 'the ball, with no mesh yet');
  ball.geometry = new THREE.SphereGeometry(.12, 16, 8);
  assert.deepEqual(size([ball]), asDrawn, 'with a mesh from when it was small');
  ball.geometry = new THREE.SphereGeometry(12, 16, 8);
  assert.deepEqual(size([ball]), asDrawn, 'with a mesh from when it was large');
  // A horn drawn out of it: the box holds all of it, and not much more.
  const horn = size([ball, pull(ball, null)]);
  assert.ok(horn.max.y >= 2.4 && horn.max.y < 2.85, `the horn's top: ${horn.max.y}`);
  assert.ok(horn.min.y > -1.05 && Math.max(horn.max.x, horn.max.z, -horn.min.x, -horn.min.z) < 1.05, 'and as it was elsewhere');
  // Turned, moved and made larger: its box in the world.
  ball.scale.setScalar(2); ball.position.set(.5, 0, 0); ball.rotation.z = .4;
  const large = size([ball]);
  assert.ok(large.min.x <= -1.5 && large.max.x >= 2.5 && large.max.x < 3.3, `twice as large, moved: ${large.min.x} to ${large.max.x}`);
});

test('a line over a horn alone, far out of the box of the ball it was drawn from, finds it', () => {
  const ball = sphere(0, 'Ball'), objects = [ball, pull(ball, null)], tools = page(objects, { slice: false }), before = form(objects, ABOUT);
  // (Two shapes, so that what is not reached is told from what is: the other lies far to the side.)
  const far = sphere(3, 'Far', .4); objects.push(far);
  tools.cut(tools.pixel(-.5, 1.9), tools.pixel(.5, 1.9));
  assert.match(tools.reports.at(-1), /Cutter added beneath Ball/);
  assert.ok(before.some((value, k) => value < -NEAR && ABOUT[k * 3 + 1] > 1.9 + NEAR), 'there is clay above the line');
  assert.ok(!form(objects, ABOUT, objects.filter(object => object !== far)).some((value, k) => value < 0 && ABOUT[k * 3 + 1] > 1.9 + NEAR), 'and none once it is cut');
});

/** A pulled ball cut across by a Line, or sliced: the scene and its page. */
function cutBall(slice = false) {
  const ball = sphere(0, 'Ball'), bend = pull(ball, null), objects = [ball, bend], tools = page(objects, { slice });
  tools.selection.select([ball]); CUTS.Line.draw(tools);
  return { ball, bend, objects, tools, cutter: cutterOf(objects) };
}

test('copies are cut as their originals are, with the Field copied or not, in place or pasted', () => {
  for (const inPlace of [false, true]) {
    // The ball with all beneath it: the copy's cutter is not bent by the copy's Field.
    const { ball, objects, tools } = cutBall(), copies = tools.copy([ball], inPlace);
    const [copy, bend, cutter] = [copies.find(mesh => mesh.userData.sourceId === ball.uuid), copies.find(mesh => mesh.userData.kind === 'field'), cutterOf(copies)];
    assert.deepEqual(deformers(copy, objects), [bend]); assert.deepEqual(deformers(cutter, objects), []);
    assert.deepEqual(cutter.userData.unbentBy, [bend.uuid], 'it names the copy\'s own Field alone');
    // (The copy pulled again: its cut goes with it, and the first ball's does not.)
    const again = pull(copy, null, { name: 'Soft move 2' }); objects.push(again);
    assert.deepEqual([deformers(cutter, objects), deformers(cutterOf(objects), objects)], [[again], []]);
  }
  // The cutter alone, beside itself in the ball: it cuts there as it lies.
  const { ball, bend, objects, tools, cutter } = cutBall(), [twin] = tools.copy([cutter], true);
  assert.equal(twin.userData.parentId, ball.uuid); assert.deepEqual(deformers(twin, objects), []);
  // The cutter and the Field together, beside themselves: neither Field bends the new cutter.
  const both = tools.copy([cutter, bend], true), other = cutterOf(both), second = both.find(mesh => mesh.userData.kind === 'field');
  assert.deepEqual([other, second].map(mesh => mesh.userData.parentId), [ball.uuid, ball.uuid]);
  assert.deepEqual(deformers(other, objects), []); assert.deepEqual(deformers(cutter, objects), [second], 'the first is bent by the new one, as by any that comes later');
});

test('the first pull after a cut leaves a Field of its own, and the next ones join that: the cut goes with them', () => {
  const { ball, bend, objects, cutter } = cutBall(), before = objects.filter(object => object !== cutter);
  assert.equal(mayJoin(before, bend, ball), true, 'before the cut a nudge joins the pull');
  assert.equal(mayJoin(objects, bend, ball), false, 'after it none does, or it would leave the cut behind');
  const next = pull(ball, null, { name: 'Soft move 2' }); objects.push(next);
  assert.equal(mayJoin(objects, next, ball), true); assert.equal(mayJoin(objects, bend, ball), false);
  assert.deepEqual(deformers(cutter, objects), [next]);
});

const state = objects => ({ objects: captureSceneObjects(objects), selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
  defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
const dressed = objects => { for (const mesh of objects) mesh.material = new THREE.MeshMatcapMaterial(); return objects; };

test('it is kept through Undo, and saved with the project; a scene with no such cut says nothing of it', () => {
  const { objects, bend, cutter } = cutBall(), captured = captureSceneObjects(dressed(objects));
  const back = captured.map(row => restoreSceneObject(row, new THREE.MeshMatcapMaterial()));
  assert.deepEqual(back.map(object => object.userData.unbentBy), objects.map(object => object.userData.unbentBy));
  assert.deepEqual(back.find(object => object.uuid === cutter.uuid).userData.unbentBy, [bend.uuid]);
  assert.deepEqual(deformers(cutterOf(back), back), [], 'and lies where it was drawn');
  // (A list of its own: what is changed later in the scene does not reach what Undo holds.)
  cutter.userData.unbentBy.push('another'); assert.deepEqual(captured.find(row => row.id === cutter.uuid).unbentBy, [bend.uuid]); cutter.userData.unbentBy.pop();
  const key = rows => sceneHistoryKey({ objects: rows, defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
  delete cutter.userData.unbentBy; assert.notEqual(key(captureSceneObjects(objects)), key(captured), 'a scene that differs only by it is another step');
  cutter.userData.unbentBy = [bend.uuid];
  const text = encodeProject(state(objects)), opened = decodeProject(text).scene.objects;
  assert.deepEqual(opened.map(row => row.unbentBy), objects.map(object => object.userData.unbentBy));
  assert.equal(encodeProject(state(opened.map(row => restoreSceneObject(row, new THREE.MeshMatcapMaterial())))), text, 'saved again from what was opened: the same text');
  assert.ok(!encodeProject(state(dressed([sphere(0, 'Ball')]))).includes('unbentBy'));
  // The pull deleted since: the scene is saved with what the cut still names, and opened again.
  const without = objects.filter(object => object !== bend), left = decodeProject(encodeProject(state(without))).scene.objects;
  assert.deepEqual(left.map(row => row.unbentBy), without.map(object => object.userData.unbentBy));
  assert.throws(() => decodeProject(text.replace(`"unbentBy":["${bend.uuid}"]`, '"unbentBy":[7]')), 'what is not an id is refused, as anywhere');
  assert.throws(() => decodeProject(text.replace(`"unbentBy":["${bend.uuid}"]`, `"unbentBy":"${bend.uuid}"`)), 'and what is no list');
});

test('given or taken, it is a change of scene to the display and to the mesher', async () => {
  const make = () => { const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() })); mesh.userData = { kind: 'sdf-sphere', sdf: { blend: .25, operation: 'union' } }; return mesh; };
  const a = make(), b = make(), memo = createPreviewMemo(); let made = 0;
  assert.equal(memo.get([a, b], [], () => ++made), 1); assert.equal(memo.get([a, b], [], () => ++made), 1);
  a.userData.unbentBy = ['one']; assert.equal(memo.get([a, b], [], () => ++made), 2, 'given: grouped again');
  delete a.userData.unbentBy; assert.equal(memo.get([a, b], [], () => ++made), 3, 'taken: grouped again');
  const tick = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
  const buffers = job => job.objects.map(object => ({ id: object.id, limited: false, index: new Uint16Array([0, 1, 2]), vertices: new Float32Array([0, 0, 0, 0, 0, 1, .1, 0, 0, 0, 0, 1, 0, .1, 0, 0, 0, 1]) }));
  const requests = [], runner = { run(job, key) { return new Promise((resolve, reject) => requests.push({ job, key, resolve, reject })); }, cancel() {} };
  const objects = [a, b], scene = new THREE.Scene(); b.position.x = .5; scene.add(a, b);
  const sdf = createProgressiveSDF({}, objects, () => {}, runner, () => {});
  const update = async () => { sdf.update(false); await tick(); for (const request of requests.splice(0)) request.resolve(buffers(request.job)); await tick(); return sdf.publishedRevision; };
  const first = await update(); assert.equal(await update(), first, 'nothing changed: nothing worked out');
  a.userData.unbentBy = ['one']; const given = await update(); assert.ok(given > first, 'given: worked out again');
  delete a.userData.unbentBy; assert.ok(await update() > given, 'taken: worked out again');
});
