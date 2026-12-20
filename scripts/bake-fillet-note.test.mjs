import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';
import { group, page, sphere } from './slice-kit.mjs';
import { enlarged } from './slice-export-kit.mjs';
import { bakery, formAt } from './bake-kit.mjs';

// A baked form has one Blend, the largest of what it bakes (main-bake.ts bakeSubject), so that what stays live around
// it meets it as it met the form. Where the baked shapes' Blends differ, a fillet with a neighbour left out can grow
// (the review of 19 December): a ball of Blend 0 with a knob of Blend 10 mm beneath it, beside a neighbour of Blend 0
// that touches the ball, had no fillet there in some fold orders (shapes fold in the order of their ids, each fillet
// taking the largest Blend folded so far), and has one of 10 mm after the bake (2,810 samples of 103,761 added). The rule
// stays; the bake's line says so, first: "Its fillet with N may grow: the baked form has one Blend, 10 mm". Only where
// it may: a neighbour left out, of a smaller Blend than the baked form's, whose box grown by that Blend meets the box
// of a baked shape of a smaller Blend; and not a piece of a Slice the baked form stays apart from. A neighbour hidden
// by its owner, or isolated out of view, counts, and is said to be so (the fourth round's check: shown again after the
// bake, it met the grown fillet, unsaid, as the bake's refusal counts such a shape); one in a bake's hidden originals,
// a copy put by, takes no part.
//
// Wrong cures tried, each failing a test: no words (as before); the words wherever the Blends differ, near or not; any
// neighbour near the baked form, whatever the Blend of what it meets; a piece the baked form stays apart from named;
// the neighbour's box not grown by the Blend (one 5 mm clear, whose fillet grows, not named); a hidden neighbour left
// out (as before), or named without saying it is hidden; one isolated out of view left out; one in a bake's hidden
// originals named.
const { applyObjectVisibility, setObjectsHidden } = await load('object-visibility');

const id = n => `${n}0000000-0000-4000-8000-000000000000`;
/** Ball, 100 mm across, Blend 0; Knob, 32 mm across, Blend 10 mm, beneath it; N, 72 mm across, Blend 0, touching Ball's
 * side (the review's scene). `order`: their fold order (their ids, in that order); `more`: changes before the bake. */
function scene({ order = ['Ball', 'N', 'Knob'], knob = 10, n = 0, nAt = [2.1, 0] } = {}) {
  const ball = sphere(0, 'Ball', 1.25), bump = sphere(.1, 'Knob', .4), neighbour = sphere(nAt[0], 'N', .9);
  for (const [mesh, name] of [[ball, 'Ball'], [bump, 'Knob'], [neighbour, 'N']]) mesh.uuid = id(2 + order.indexOf(name));
  bump.position.y = -1.3; neighbour.position.y = nAt[1]; bump.userData.parentId = ball.uuid;
  const objects = [ball, bump, neighbour];
  enlarged(objects, 40);
  ball.userData.sdf.blend = 0; bump.userData.sdf.blend = knob; neighbour.userData.sdf.blend = n;
  applyObjectVisibility(objects);
  return { objects, ball, knob: bump, n: neighbour };
}
const NOTE = 'Its fillet with N may grow: the baked form has one Blend, 10 mm · Bake SDF · ';
/** Samples about where N meets Ball (x 30 to 60 mm), off the grid's own steps. */
const RING = (() => {
  const points = [];
  for (let x = 30; x <= 60; x += 1) for (let y = -20; y <= 20; y += 1) for (let z = -20; z <= 20; z += 2) points.push(x + .013, y + .021, z + .017);
  return Float32Array.from(points);
})();

test('a bake whose shapes\' Blends differ says first that its fillet with a neighbour may grow; in one fold order it does', async () => {
  const { objects, ball } = scene(), before = formAt(objects, RING);
  const done = await bakery(objects).bake([ball]);
  assert.ok(done.line.startsWith(`${NOTE}Ball and Knob · baked`), done.line);
  assert.equal(done.mesh.userData.sdf.blend, 10, 'the rule stays');
  // (The baked object's id sorts last: the fold Ball < N < Knob had no fillet where N meets Ball.)
  done.mesh.uuid = id(9);
  const after = formAt(objects, RING);
  let lost = 0, added = 0;
  for (let i = 0; i < before.length; i++) if (Math.abs(before[i]) > .5) {
    if (before[i] < 0 && !(after[i] < 0)) lost++;
    if (before[i] > 0 && after[i] < 0) added++;
  }
  assert.ok(added > 100 && lost === 0, `the fillet grows: ${added} samples added, ${lost} lost`);
  // Both selected: the same.
  const again = scene();
  assert.ok((await bakery(again.objects).bake([again.ball, again.knob])).line.startsWith(`${NOTE}Ball and Knob · baked`));
});

test('where no fillet can grow, nothing is said: Blends alike, a neighbour too far, of the baked Blend, or meeting only the knob', async () => {
  for (const [label, options] of [
    ['Blends alike', { knob: 0 }],
    ['N 30 mm clear of Ball', { nAt: [2.85, 0] }],
    ['N of Blend 10 mm', { n: 10 }],
    // N below the knob, 2 mm clear of it, far from Ball (its box grown by 10 mm misses Ball's).
    ['N meeting only the knob', { nAt: [.1, -2.6] }],
  ]) {
    const { objects, ball } = scene(options), done = await bakery(objects).bake([ball]);
    assert.ok(done.line.startsWith('Bake SDF · Ball and Knob · baked'), `${label}: ${done.line}`);
  }
});

test('a piece of a Slice the baked form stays apart from is not named: it has no fillet with it', async () => {
  // Ball and Knob, sliced upright 4 mm right of the ball's middle, nothing selected; Ball's own piece baked. It keeps
  // the Slice's mark, apart from the other side; nothing else is near.
  const ball = sphere(0, 'Ball', 1.25), knob = sphere(-.6, 'Knob', .4);
  knob.position.y = -1.1; knob.userData.parentId = ball.uuid;
  const objects = [ball, knob];
  for (const object of objects) object.updateMatrixWorld();
  const tools = page(objects);
  tools.selection.select([]);
  tools.cut(tools.pixel(.1, 2.5), tools.pixel(.1, -2.5));
  assert.ok(objects.some(object => object.name === 'Ball · other side'), tools.reports.at(-1));
  enlarged(objects, 40);
  for (const object of objects) if (object.userData.sdf?.operation === 'union') object.userData.sdf.blend = object.name.startsWith('Knob') ? 10 : 0;
  applyObjectVisibility(objects);
  const done = await bakery(objects).bake([ball]);
  assert.equal(typeof done.mesh.userData.sliceId, 'string', 'it keeps the mark');
  assert.ok(done.line.startsWith('Bake SDF · Ball and Knob · baked'), done.line);
});

test('a neighbour within the baked Blend is named though its box is apart from the ball\'s', async () => {
  // N 5 mm clear of Ball: their boxes do not meet, but the baked Blend of 10 mm reaches across, and the fillet grows.
  const near = scene({ nAt: [(50 + 5 + 36) / 40, 0] }), before = formAt(near.objects, RING);
  const done = await bakery(near.objects).bake([near.ball]);
  assert.ok(done.line.startsWith(`${NOTE}Ball and Knob · baked`), done.line);
  done.mesh.uuid = id(9);
  const after = formAt(near.objects, RING);
  let added = 0;
  for (let i = 0; i < before.length; i++) if (before[i] > .5 && after[i] < 0) added++;
  assert.ok(added > 0, `the fillet grows: ${added} samples added`);
});

test('a neighbour hidden at the bake, or isolated out of view, is named and said to be so: shown again, it meets the grown fillet', async () => {
  // The fourth round's check: N hidden by its owner at the bake and shown afterwards gained 710 of 26,691 samples near
  // it, as many as when it stays shown and is named; the bake said nothing of it.
  const hidden = scene(), before = formAt(hidden.objects, RING);
  setObjectsHidden([hidden.n], true); applyObjectVisibility(hidden.objects);
  const done = await bakery(hidden.objects).bake([hidden.ball]);
  assert.ok(done.line.startsWith('Its fillet with N, which is hidden, may grow: the baked form has one Blend, 10 mm · Bake SDF · Ball and Knob · baked'), done.line);
  done.mesh.uuid = id(9);
  setObjectsHidden([hidden.n], false); applyObjectVisibility(hidden.objects);
  const after = formAt(hidden.objects, RING);
  let added = 0;
  for (let i = 0; i < before.length; i++) if (before[i] > .5 && after[i] < 0) added++;
  assert.ok(added > 100, `shown again, its fillet has grown: ${added} samples added`);
  // Isolated out of view: the same, said so.
  const isolated = scene();
  isolated.n.userData.isolatedOut = true; applyObjectVisibility(isolated.objects);
  const line = (await bakery(isolated.objects).bake([isolated.ball])).line;
  assert.ok(line.startsWith('Its fillet with N, which is isolated out of view, may grow: the baked form has one Blend, 10 mm · Bake SDF · '), line);
  // One shown and one hidden, each as it stands: M, as N but on Ball's other side, hidden.
  const two = scene(), m = sphere(-2.1, 'M', .9);
  enlarged([m], 40); m.userData.sdf.blend = 0; two.objects.push(m);
  setObjectsHidden([m], true); applyObjectVisibility(two.objects);
  const both = (await bakery(two.objects).bake([two.ball])).line;
  assert.ok(both.startsWith('Its fillets with N, and with M, which is hidden, may grow: the baked form has one Blend, 10 mm · Bake SDF · '), both);
  // In a bake's hidden originals N is a copy put by, which takes no part: not named.
  const putBy = scene(), originals = group('N · originals', [putBy.n]);
  originals.userData.bakeOriginals = true; putBy.objects.push(originals);
  setObjectsHidden([originals], true); applyObjectVisibility(putBy.objects);
  const kept = (await bakery(putBy.objects).bake([putBy.ball])).line;
  assert.ok(kept.startsWith('Bake SDF · Ball and Knob · baked'), kept);
});
