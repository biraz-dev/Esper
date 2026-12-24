import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { sphere } from './slice-kit.mjs';
import { bakery } from './bake-kit.mjs';
import { madeAnew } from './export-page-kit.mjs';

// Bake SDF and the Hollower beside a Cage whose newest grid is still to come: its points just moved (a drag let go, an
// Undo, a Detail just chosen). They judged it by the grid it still showed (the final review of 22 December): Cut,
// baked away with Ball, cut Cage 1's newest pose, which reached into it, and the bake went ahead, so that once the grid
// came Cage 1 had lost the cut, unsaid; the Hollower opened; the fillet note was not said. Now such a Cage is judged by
// the box its newest surface may reach (its guess box, cage-volumes.ts cageGuessBounds) with the one it shows, each
// grown by the cut's whole reach as sdf.ts sdfCutReach measures it; where the bake's rules meet it, Bake SDF and the
// Hollower wait for its newest grid ("Bake SDF · Waiting for Cage 1's form · Escape cancels") and judge again by it.
// One the cage helper could not make just now is judged so too, and the bake refuses in the words it has. A Cage with
// no grid at all is judged by scope alone, as before (scripts/cage-release-rules.test.mjs).
//
// Seen failing before the change: Bake SDF of Ball and Cut baked, in all three of its scenes; the Hollower opened. Wrong
// cures, each failing here: the box alone mended, nothing waited for (judged by its guess box the bake is refused as if
// the Cage were still being made, and never judged by the grid that comes); the wait alone (a Cage judged by the grid it
// shows is never waited for); its guess box alone, not the one it shows (a Cage moving away from a cut it is drawn
// through: in trouble, the bake went ahead and the Cage as drawn lost the cut). Wider: every such Cage "may" by scope
// alone (a Cage far from the cut, in the helper's trouble, refuses the bake: the second test); a Cage with no grid at
// all judged by its guess box too, not "may" by scope (scripts/cage-release-rules.test.mjs fails).
//
// And what is baked is the selection made at the press (the last two tests). The Scene list takes clicks while the scene
// is held, and Bake SDF, the Hollower and Mesh Master read the selection afresh after each wait: a row clicked while
// they waited for a Cage's form was baked, or opened, in place of what was selected at the press, its own Cages never
// waited for (the fifth round's check, 22 December, by reading). Now each looks again after each of its waits, and stops
// if the selection changed, as the Slice and Make Panels do. Seen failing before the change: Ball baked where Cage 1 had
// been selected, and Ball, Cut and Cage 1 where Ball and Cut had been; the Hollower and Mesh Master opened on the row
// clicked. Wrong cures, each run and failing here: Bake SDF looking after its first wait alone, or after its second
// alone; the two selections compared by their length alone (one row clicked in place of another); any click counted as
// a change, the same rows too; a panel not looking after its first wait, or after its second; a panel stopped as Escape
// stops it, which says nothing (it went on saying that it was meshing the selection); Mesh Master left as it was.
// The rows are compared by their ids, not as the objects they are: a Detail that the engine refused was put back from
// the undo history while a command waited, which made every object of the scene anew under its own id, the same rows
// selected; the bake and the panels stopped then with "The selection changed", though nobody had clicked (the review of
// 23 December, in the test browser; seen failing before the change, the cases `anew`). Since 24 December the levels
// alone go back (main.ts putCageDetailBack); a scene made anew under its own ids is still no change of the selection.
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown, cageHelperTrouble } = await load('cage-volumes');
const { applyObjectVisibility } = await load('object-visibility');
const { panelRefused } = await load('panel-refusal');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };

/** A Cage named `name` at `at` (millimetres), Blend 0: the Rounded box, 30 mm across. */
function cage(name, at) {
  const mesh = newCageMesh(structuredClone(cageForm('box')), new THREE.MeshMatcapMaterial(), 'white');
  mesh.userData.parentId = null; mesh.userData.sdf.blend = 0; mesh.name = name; mesh.position.fromArray(at); mesh.updateMatrixWorld();
  return mesh;
}
/** `mesh`'s points on its -x side (`side` -1) or its +x side moved `by` along x, 25 mm a unit, as a drag leaves its
 * record. */
const moved = (mesh, by, side = -1) => {
  const record = mesh.userData.cage;
  mesh.userData.cage = { ...record, verts: record.verts.map(point => point[0] * side > 0 ? [point[0] + by, point[1], point[2]] : point), freeform: true };
};
/** The cage helper making grids, its settled ones held until `open()`; in `trouble`, failing every grid as the helper's
 * trouble. */
function gated() {
  let open; const gate = new Promise(resolve => { open = resolve; });
  const helper = { trouble: false, open: () => open() };
  helper.maker = { build: (model, pixel = 0, ask) => helper.trouble ? Promise.reject(cageHelperTrouble('The cage helper stopped.'))
    : pixel > 0 ? builder.build(model, pixel, ask) : gate.then(() => builder.build(model, pixel, ask)) };
  return helper;
}
/** Ball, 60 mm across at the middle, Blend 0; Cut, a ball 40 mm across set to Subtract at x 45, Blend 0, reaching from
 * x 25 to 65; and Cage 1 at `at`, its grid made and shown. The cage helper `helper`'s from now on. */
async function cutScene(helper, at = [95, 0, 0]) {
  clearCageGrids(); setCageGridMaker(builder);
  const ball = sphere(0, 'Ball', 30); ball.userData.sdf.blend = 0;
  const knife = sphere(45, 'Cut', 20); knife.userData.sdf = { ...knife.userData.sdf, operation: 'subtract', blend: 0 };
  const one = cage('Cage 1', at), objects = [ball, knife, one];
  await cagesSettled([one]); applyObjectVisibility(objects); cageShown(one);
  setCageGridMaker(helper.maker);
  return { objects, ball, knife, one };
}
const kept = 'Bake SDF · Nothing changed: Cut may also cut Cage 1, which is not in the bake · Select Cage 1 too, and bake again';
const troubled = 'Bake SDF · Nothing changed: Cut may also cut Cage 1, whose form the cage helper could not make just now · Bake again later, or leave Cut out of the bake: it goes on cutting';

test('Bake SDF of Ball and Cut, Cage 1 just moved into Cut\'s reach, waits for its newest grid, and is refused as it is once that has come', async () => {
  // Cage 1 at x 95 (its surface from x 79.9), its -x side moved 40 mm towards Cut (from x 43.1).
  const helper = gated(), { objects, ball, knife, one } = await cutScene(helper), count = objects.length;
  moved(one, -1.6);
  const bakes = bakery(objects), done = bakes.command([ball, knife]);
  try {
    await flush();
    assert.equal(bakes.reports.at(-1), 'Bake SDF · Waiting for Cage 1\'s form · Escape cancels');
  } finally { helper.open(); }
  assert.equal(await done, kept);
  assert.equal(objects.length, count, 'nothing baked');
});

test('Bake SDF of Ball and Cut, Cage 1 moved into Cut\'s reach while the cage helper cannot make its newest form, is refused in the words for that', async () => {
  const helper = gated(), { objects, ball, knife, one } = await cutScene(helper), count = objects.length;
  helper.open(); helper.trouble = true;
  moved(one, -1.6);
  // (Still drawn from its grid before.)
  assert.deepEqual((await cagesSettled([one])).map(left => left.drawn), [true]);
  assert.equal(await bakery(objects).command([ball, knife]), troubled);
  assert.equal(objects.length, count, 'nothing baked');
  // Moved away from Cut instead, its newest form out of Cut's reach but drawn still through it: refused too, for the
  // Cage as drawn would lose its cut. (Cage 1 at x 70, drawn from x 54.9; its -x side moved 25 mm away, to x 79.9.)
  const again = gated(), scene = await cutScene(again, [70, 0, 0]);
  again.open(); again.trouble = true;
  moved(scene.one, 1);
  await cagesSettled([scene.one]);
  assert.equal(await bakery(scene.objects).command([scene.ball, scene.knife]), troubled);
  // Far from Cut (Cage 1 at x 400, drawn from x 384.9, its newest form from x 344.9), the bake goes ahead: judged by
  // where its forms may reach, not "may" wherever Cut's scope reaches it (a bake refused for a Cage 250 mm away, the
  // final review of 20 December).
  const far = gated(), apart = await cutScene(far, [400, 0, 0]);
  far.open(); far.trouble = true;
  moved(apart.one, -1.6);
  await cagesSettled([apart.one]);
  const line = await bakery(apart.objects).command([apart.ball, apart.knife]);
  assert.ok(line.startsWith('Bake SDF · Ball and Cut · baked · '), line);
});

test('the Hollower opened on Ball and Cut, Cage 1 just moved into Cut\'s reach, waits for its newest grid, and is refused', async () => {
  const helper = gated(), { objects, ball, knife, one } = await cutScene(helper);
  moved(one, -1.6);
  const opened = bakery(objects).collect([ball, knife], true).then(() => 'opened', error => panelRefused(error)?.message ?? error.message);
  await flush();
  helper.open();
  assert.equal(await opened, 'Cut may also cut Cage 1, which is not in this form: the Hollower\'s bakes would hide Cut, and any cut there would close.');
});

test('Bake SDF of Ball and its Knob says its fillet with Cage 1 may grow, Cage 1 just moved within the Blend\'s reach, once its newest grid has come', async () => {
  // Ball, 100 mm across, Blend 0, with Knob beneath it (Blend 10 mm): the baked form has one Blend, 10 mm. Cage 1 at x
  // 110 (its surface from x 94.9), its -x side moved 40 mm towards Ball (from x 58.1, within 10 mm of Ball's box).
  clearCageGrids(); setCageGridMaker(builder);
  const ball = sphere(0, 'Ball', 50); ball.userData.sdf.blend = 0;
  const knob = sphere(4, 'Knob', 16); knob.position.y = -52; knob.userData.sdf.blend = 10; knob.userData.parentId = ball.uuid; knob.updateMatrixWorld();
  const one = cage('Cage 1', [110, 0, 0]), objects = [ball, knob, one];
  await cagesSettled([one]); applyObjectVisibility(objects); cageShown(one);
  const helper = gated(); setCageGridMaker(helper.maker);
  moved(one, -1.6);
  const bakes = bakery(objects), done = bakes.command([ball]);
  try {
    await flush();
    assert.equal(bakes.reports.at(-1), 'Bake SDF · Waiting for Cage 1\'s form · Escape cancels');
  } finally { helper.open(); }
  const line = await done;
  assert.ok(line.startsWith('Its fillet with Cage 1 may grow: the baked form has one Blend, 10 mm · Bake SDF · Ball and Knob · baked · '), line);
});

// The fifth round's builder left a note, by reading: in the helper's trouble the Hollower might judge a Cage that stays
// by the box it shows alone, and hide with the originals a cutter that reaches only the Cage's newest pose. It does not:
// it keeps such a cutter, judged by where the Cage's newest form may reach (main-bake.ts collectForm's `keeps`, through
// cutJudge). No test could be seen failing, so nothing was changed, and this holds it. Wrong cures, each run and failing
// here: the Hollower keeping a cutter by the boxes shown alone; an awaited Cage judged by the box it shows alone.
test('the Hollower opened on Ball keeps Cut for Cage 1, moved into Cut\'s reach while the cage helper cannot make its newest form', async () => {
  // Cage 1 stays, on show, still drawn from its grid before, which Cut does not reach; its newest form, once it comes,
  // Cut bites. Hidden with the originals, Cut would cut that form no more.
  const helper = gated(), { objects, ball, one } = await cutScene(helper);
  helper.open(); helper.trouble = true;
  moved(one, -1.6);
  assert.deepEqual((await cagesSettled([one])).map(left => left.drawn), [true]);
  assert.equal((await bakery(objects).collect([ball], true)).note, 'Cut cuts this form and other shapes: a bake keeps the cut as shown, walled, and it stays, still reaching what is baked');
  // Not moved, Cage 1 is out of Cut's reach: Cut is the form's own, and is hidden with the originals.
  const again = gated(), scene = await cutScene(again);
  again.open(); again.trouble = true;
  assert.equal((await bakery(scene.objects).collect([scene.ball], true)).note,
    'Cut cuts this form: a bake keeps the cut as shown, walled, and hides it with the originals (to open the wall there instead, cut the baked form)');
});

const changed = 'Bake SDF cancelled · The selection changed while it waited · nothing changed';

test('Bake SDF bakes the selection made at the press or nothing: a row clicked in the Scene list while it waits for a Cage\'s form stops it, after either wait', async () => {
  // (What each press said last, and how many objects it added: gathered, and looked at together.)
  const said = {};
  // Its first wait, for the Cages that go into the bake: Cage 1 alone selected, its points just moved. Ball is clicked
  // in its place meanwhile (one row for another: the selection is as long as it was).
  {
    const helper = gated(), { objects, ball, one } = await cutScene(helper), count = objects.length;
    moved(one, -1.6);
    const bakes = bakery(objects), done = bakes.command([one]);
    try {
      await flush();
      assert.equal(bakes.reports.at(-1), 'Bake SDF · Waiting for Cage 1\'s form · Escape cancels');
      bakes.choose([ball]);
    } finally { helper.open(); }
    said.first = { line: await done, added: objects.length - count, waiting: !!bakes.work.baking, held: bakes.busy.at(-1) };
  }
  // Its second wait, for a Cage that its rules meet: Ball and Cut selected, Cage 1 just moved into Cut's reach. Cage 1 is
  // clicked as well meanwhile (what the refusal would have advised, a moment early).
  {
    const helper = gated(), { objects, ball, knife, one } = await cutScene(helper), count = objects.length;
    moved(one, -1.6);
    const bakes = bakery(objects), done = bakes.command([ball, knife]);
    try {
      await flush();
      assert.equal(bakes.reports.at(-1), 'Bake SDF · Waiting for Cage 1\'s form · Escape cancels');
      bakes.choose([ball, knife, one]);
    } finally { helper.open(); }
    said.second = { line: await done, added: objects.length - count };
  }
  // The same two rows chosen in the other order are a change, as they are to Export STL. (That a bake which compared them
  // in any order passed every test here, the review of the joined branch found, 24 December: run, and failing now.)
  {
    const helper = gated(), { objects, ball, knife, one } = await cutScene(helper), count = objects.length;
    moved(one, -1.6);
    const bakes = bakery(objects), done = bakes.command([ball, knife]);
    try {
      await flush();
      bakes.choose([knife, ball]);
    } finally { helper.open(); }
    said.reordered = { line: await done, added: objects.length - count };
  }
  // The same rows clicked again in the same order are no change: the bake is judged as it would have been.
  {
    const helper = gated(), { objects, ball, knife, one } = await cutScene(helper), count = objects.length;
    moved(one, -1.6);
    const bakes = bakery(objects), done = bakes.command([ball, knife]);
    try {
      await flush();
      bakes.choose([ball, knife]);
    } finally { helper.open(); }
    said.same = { line: await done, added: objects.length - count };
  }
  // So are the same rows of a scene made anew under its own ids meanwhile, nothing clicked.
  {
    const helper = gated(), { objects, ball, knife, one } = await cutScene(helper), count = objects.length;
    moved(one, -1.6);
    const bakes = bakery(objects), done = bakes.command([ball, knife]);
    try {
      await flush();
      bakes.choose(madeAnew(objects, [ball, knife]));
    } finally { helper.open(); }
    said.anew = { line: await done, added: objects.length - count };
  }
  assert.deepEqual(said, { first: { line: changed, added: 0, waiting: false, held: false }, second: { line: changed, added: 0 }, reordered: { line: changed, added: 0 },
    same: { line: kept, added: 0 }, anew: { line: kept, added: 0 } });
});

test('the Hollower and Mesh Master take the selection they were opened on, or stop and say so: a row clicked while they wait for a Cage\'s form', async () => {
  /** What the panel was given: 'opened', or the stop it shows, its sentence and then what to do. */
  const given = collecting => collecting.then(() => 'opened', error => { const refused = panelRefused(error); return refused ? `${refused.message} | ${refused.detail}` : `${error.name}: ${error.message}`; });
  const said = {};
  // The Hollower's first wait, for the Cages that go into its form: opened on Cage 1, just moved; Ball clicked meanwhile.
  {
    const helper = gated(), { objects, ball, one } = await cutScene(helper);
    moved(one, -1.6);
    const bakes = bakery(objects), opened = given(bakes.collect([one], true));
    try { await flush(); bakes.choose([ball]); } finally { helper.open(); }
    said.first = await opened;
    assert.equal(bakes.work.baking, null, 'no wait left under way');
  }
  // Its second wait, for a Cage that its rules meet: opened on Ball and Cut, Cage 1 just moved into Cut's reach.
  {
    const helper = gated(), { objects, ball, knife, one } = await cutScene(helper);
    moved(one, -1.6);
    const bakes = bakery(objects), opened = given(bakes.collect([ball, knife], true));
    try { await flush(); bakes.choose([ball]); } finally { helper.open(); }
    said.second = await opened;
  }
  // Mesh Master waits only for the Cages that go into what it meshes: opened on Cage 1, just moved.
  {
    const helper = gated(), { objects, ball, one } = await cutScene(helper);
    moved(one, -1.6);
    const bakes = bakery(objects), opened = given(bakes.collect([one], false));
    try { await flush(); bakes.choose([ball]); } finally { helper.open(); }
    said.meshMaster = await opened;
  }
  // The same rows of a scene made anew under its own ids meanwhile, nothing clicked: both panels open, as they do on a
  // scene left alone.
  for (const [name, hollowing] of [['hollowerAnew', true], ['meshMasterAnew', false]]) {
    const helper = gated(), { objects, one } = await cutScene(helper, [160, 0, 0]);
    moved(one, -.4);
    const bakes = bakery(objects), opened = given(bakes.collect([one], hollowing));
    try { await flush(); bakes.choose(madeAnew(objects, [one])); } finally { helper.open(); }
    said[name] = await opened;
  }
  assert.deepEqual(said, {
    first: 'The selection changed while the Hollower waited for Cage 1\'s form. | Open the Hollower again.',
    second: 'The selection changed while the Hollower waited for Cage 1\'s form. | Open the Hollower again.',
    meshMaster: 'The selection changed while Mesh Master waited for Cage 1\'s form. | Open Mesh Master again.',
    hollowerAnew: 'opened', meshMasterAnew: 'opened',
  });
});
