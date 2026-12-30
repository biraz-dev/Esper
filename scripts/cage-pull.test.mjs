import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The sums of a pull with Shift held (src/cage-pull.ts): where the new cells' ends go, how a turned one grows out, and
// the lines an Inset is drawn by while the hand scales it. The gesture itself is held in cage-handles.test.mjs.

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { CAGE_FORMS, cageForm } = await load('cage-forms');
const { cageOuterEdges, cageOuterFaces, cageFaceEdges } = await load('cage-parts');
const { cagePointWorld } = await load('cage-edit');
const { INSET_LEAST, INSET_MOST, PULL_GROWN, insetLines, insetPulled, pullGrown, pulledCage, pulledOut, stepAt, stepsOf } = await load('cage-pull');
const { turnMemory } = await load('turn-share');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());

/** How far the place `p` is from the nearest of `runs` (lists of places), along their straight stretches. */
const wayTo = (runs, p) => Math.min(...runs.flatMap(run => run.slice(1).map((to, i) => {
  const from = run[i], d = to.map((value, k) => value - from[k]), long = d.reduce((sum, value) => sum + value * value, 0);
  const share = long > 0 ? Math.max(0, Math.min(1, d.reduce((sum, value, k) => sum + value * (p[k] - from[k]), 0) / long)) : 0;
  return Math.hypot(...p.map((value, k) => value - from[k] - share * d[k]));
})));
/** The faces beside `face` of `record`, over each of its sides. */
const beside = (record, face) => { const sides = cageFaceEdges(record); return sides[face].map(({ edge }) => sides.findIndex((others, f) => f !== face && others.some(side => side.edge === edge))); };

// Seen failing on: the border `amount` wide and not half of it; a border round every face of several; no line round an
// inner corner of the faces; a chart's rows and columns taken for each other.
test('the lines an Inset is drawn by are where it cuts: one face, two side by side, and three about an inner corner, on every form', () => {
  let judged = 0, corners = 0, worst = 0, turn = 0;
  for (const { name } of CAGE_FORMS) {
    // (Cut once across first, so that three faces about a point, the fourth left out, are to be had on every form.)
    const start = builder.edit(cageForm(name), { kind: 'loop', edge: [...cageOuterEdges(cageForm(name))[0]], at: .5 }).model;
    for (const record of [cageForm(name), start]) {
      const built = builder.build(record), faces = cageOuterFaces(record), size = Math.max(...[0, 1, 2].map(axis => built.bounds[3 + axis] - built.bounds[axis]));
      const choices = [], corner = [], inset = (chosen, amount) => builder.edit(record, { kind: 'inset', faces: chosen.map(f => [...faces[f]]), amount });
      for (let f = turn % 3; f < faces.length; f += 17) choices.push([f], [f, beside(record, f)[0]]);
      // (About an inner corner: the faces over two sides of `f` that meet in a point, and touch each other nowhere else. Most
      // such threes the engine refuses, whose cells leave its border no way round: the first few that it takes.)
      for (let f = 0; f < faces.length; f++) for (let k = 0, next = beside(record, f); k < 4 && corner.length < 4; k++) {
        if (faces[next[k]].filter(id => faces[next[(k + 1) % 4]].includes(id)).length !== 1) continue;
        try { inset([f, next[k], next[(k + 1) % 4]], .4); corner.push([f, next[k], next[(k + 1) % 4]]); } catch { /* refused */ }
      }
      choices.push(...corner);
      // (Each at one border of the three, in turn: a grid is built for every one judged.)
      for (const chosen of choices) {
        const amount = [.12, .4, .8][turn++ % 3];
        const edited = inset(chosen, amount);
        // The new faces' own outline, on the surface of the cage that comes back.
        const after = builder.build(edited.model), kept = new Set(edited.chosen.map(ids => [...ids].sort((a, b) => a - b).join())), { along } = after.parts;
        const inner = cageOuterFaces(edited.model).flatMap((ids, f) => kept.has([...ids].sort((a, b) => a - b).join()) ? [f] : []), count = new Map();
        for (const f of inner) for (const { edge } of cageFaceEdges(edited.model)[f]) count.set(edge, (count.get(edge) ?? 0) + 1);
        assert.equal(inner.length, chosen.length);
        const cut = [...count].filter(([, times]) => times === 1).map(([edge]) => Array.from({ length: along }, (_, i) => [...after.parts.edges.subarray(3 * (along * edge + i), 3 * (along * edge + i) + 3)]).filter(place => place.every(Number.isFinite)));
        const lines = insetLines(built.skin, chosen, amount), drawn = lines.map(({ places }) => places);
        assert.ok(drawn.length >= 4 && lines.every(({ face }) => chosen.includes(face)), `${name} ${chosen} ${amount}: ${drawn.length} lines`);
        // Each way: nothing cut that was not drawn, nothing drawn that was not cut.
        const off = Math.max(...cut.flat().map(place => wayTo(drawn, place)), ...drawn.flat().map(place => wayTo(cut.filter(run => run.length > 1), place)));
        worst = Math.max(worst, off / size); judged++; if (chosen.length === 3) corners++;
        assert.ok(off < .006 * size, `${name}: faces ${chosen} at ${amount}: ${off.toFixed(3)} mm of ${size.toFixed(0)}`);
      }
    }
  }
  assert.ok(judged > 40 && corners > 10, `${judged} judged, ${corners} about a corner, ${(100 * worst).toFixed(2)}% at worst`);
});

test('an Inset\'s border is what the hand has scaled away: none while it scales up or hardly at all, and never the whole face', () => {
  assert.deepEqual([insetPulled(1), insetPulled(1.6), insetPulled(1 - INSET_LEAST / 2), insetPulled(NaN)], [0, 0, 0, 0]);
  assert.deepEqual([insetPulled(.75), insetPulled(.5), insetPulled(.01)].map(value => Number(value.toFixed(9))), [.25, .5, INSET_MOST]);
});

test('a turned cell grows out with the angle, all of its first step from ten degrees on, either way round and past a whole turn', () => {
  const turn = degrees => new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(1, 2, 3).normalize(), degrees * Math.PI / 180));
  assert.ok(Math.abs(PULL_GROWN - Math.PI / 18) < 1e-12);
  for (const way of [1, -1]) {
    const memory = turnMemory({}), grown = degrees => pullGrown(turn(way * degrees), memory);
    assert.equal(grown(0), 0);
    const rising = [1, 2, 4, 6, 8, 9.9].map(grown);
    assert.ok(rising.every((value, i) => value > (rising[i - 1] ?? 0) && value < 1), rising.join(' '));
    assert.deepEqual([10, 60, 120, 179, 181, 300, 359.999].map(grown).map(value => Number(value.toFixed(9))), [1, 1, 1, 1, 1, 1, 1], 'a whole turn is no small one');
    assert.deepEqual([300, 181, 120, 60, 5].map(grown).map(value => Number(value.toFixed(9))), [1, 1, 1, 1, .5], 'and back again');
  }
});

// Seen failing on: the steps read in the record's units and not in millimetres, or without the Cage's own turn and scale;
// each face going out by its own step's length and not the pressed one's; the weights left out; a point that two faces
// share moved twice; and, of two that only touch at a corner, its two steps added up and not the mean of them; as far as the
// first of them would go, and not the one that is held.
test('a face pulled straight out goes as far as the hand along its own first step, the others chosen with it as far; a move takes each end point by its handle\'s', () => {
  const record = cageForm('horns'), faces = cageOuterFaces(record), mesh = new THREE.Object3D();
  mesh.position.set(12, -4, 7); mesh.scale.setScalar(1.5); mesh.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), .4); mesh.updateMatrixWorld();
  const chosen = [2, beside(record, 2)[0]], { model, opened } = builder.edit(record, { kind: 'open', faces: chosen.map(f => [...faces[f]]) });
  const ids = [...new Set(chosen.flatMap(f => faces[f]))], weights = ids.map((_, i) => i === 3 ? .5 : 1);
  assert.equal(opened.length, ids.length, 'the side the two share has one end, not two');
  const handles = ids.map((id, i) => ({ id, handle: cagePointWorld(mesh, record, id).add(new THREE.Vector3(1, 2, 3)), point: cagePointWorld(mesh, record, id), weight: weights[i], soft: false }));
  const world = (model, id) => cagePointWorld(mesh, model, id), cap = new Map(opened.map(each => [each.source, each.cap]));
  // Straight out, and in: the face pressed goes that many millimetres along the mean of its corners' steps.
  const steps = stepsOf(mesh, opened), mean = stepAt(steps, faces[2]);
  for (const out of [7, .001, -5]) {
    const now = pulledOut(mesh, opened, handles, faces[2], out), next = pulledCage(mesh, model, opened, handles, now);
    ids.forEach((id, i) => {
      const due = world(record, id).addScaledVector(steps.get(id), out / mean.length() * weights[i]);
      assert.ok(world(next, cap.get(id)).distanceTo(due) < 1e-9, `${out}: the end of ${id}`);
      assert.ok(now[i].at.clone().sub(handles[i].handle).distanceTo(due.clone().sub(world(record, id))) < 1e-9, `${out}: the handle of ${id}`);
    });
    const middle = faces[2].filter(id => weights[ids.indexOf(id)] === 1);
    assert.ok(middle.length >= 3);
    const gone = faces[2].reduce((sum, id) => sum.addScaledVector(world(next, cap.get(id)).sub(world(record, id)), 1 / weights[ids.indexOf(id)]), new THREE.Vector3()).divideScalar(4);
    assert.ok(gone.distanceTo(mean.clone().setLength(1).multiplyScalar(out)) < 1e-9, `${out}: ${gone.toArray()}`);
    // The cage's own points, those the faces left among them, stay.
    assert.deepEqual(next.verts.slice(0, record.verts.length), model.verts.slice(0, record.verts.length));
    assert.deepEqual([next.cells, next.freeform, 'frozen' in next], [model.cells, true, false]);
  }
  // Two faces that only touch at a corner, now one of them held and now the other: that corner has an end for each, and its
  // handle goes by the mean of their steps; the held one goes as far as the hand, and by its own steps, not the other's. (On a
  // Cage drawn out along one axis, where the same step is longer one way than another.)
  const long3 = new THREE.Object3D(); long3.scale.set(2.2, 1, .6); long3.rotation.set(.3, 1.1, -.4); long3.updateMatrixWorld();
  const linear3 = new THREE.Matrix3().setFromMatrix4(long3.matrixWorld), inWorld = step => new THREE.Vector3(...step).multiplyScalar(25).applyMatrix3(linear3); let judged = 0, unlike = 0;
  faces.forEach((one, a) => faces.forEach((two, b) => {
    const shared = one.filter(id => two.includes(id)); if (b <= a || shared.length !== 1 || (a + b) % 3) return;
    const pair = builder.edit(record, { kind: 'open', faces: [[...one], [...two]] }), every = [...new Set([...one, ...two])], holds = every.map(id => ({ id, handle: cagePointWorld(long3, record, id), point: cagePointWorld(long3, record, id), weight: 1, soft: false }));
    const ends = id => pair.opened.filter(({ source }) => source === id).map(({ step }) => inWorld(step)); assert.deepEqual([ends(shared[0]).length, pair.opened.length], [2, 8]);
    const mean = id => ends(id).reduce((sum, step) => sum.add(step), new THREE.Vector3()).divideScalar(ends(id).length), long = ids => ids.reduce((sum, id) => sum.add(mean(id)), new THREE.Vector3()).divideScalar(4).length();
    for (const held of [one, two]) {
      const went = pulledOut(long3, pair.opened, holds, held, 6); every.forEach((id, i) => { const off = went[i].at.distanceTo(holds[i].handle.clone().addScaledVector(mean(id), 6 / long(held))); assert.ok(off < 1e-9, `faces ${a} and ${b}: point ${id} ${off} mm off`); });
      judged++;
    }
    if (Math.abs(long(one) / long(two) - 1) > .1) unlike++;
  }));
  assert.ok(judged > 20 && unlike > 3, `${judged} judged, ${unlike} pairs with steps of unlike length`);
  // A move: each end point goes with the handle of the point it left; nothing moved is the opened cage itself.
  const still = handles.map(({ handle }) => ({ at: handle }));
  assert.equal(pulledCage(mesh, model, opened, handles, still), model);
  const move = new THREE.Vector3(3, -8, 2), moved = pulledCage(mesh, model, opened, handles, handles.map(({ handle, weight }) => ({ at: handle.clone().addScaledVector(move, weight) })));
  ids.forEach((id, i) => assert.ok(world(moved, cap.get(id)).distanceTo(world(record, id).addScaledVector(move, weights[i])) < 1e-9));
  // A turn, half grown: about the handles' middle as a drag turns them, and half of each one's first step besides.
  const about = handles.reduce((sum, { handle }) => sum.add(handle), new THREE.Vector3()).divideScalar(handles.length);
  const linear = new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationAxis(new THREE.Vector3(0, 0, 1), .3)), whole = at => at.clone().sub(about).applyMatrix3(linear).add(about);
  const turned = pulledCage(mesh, model, opened, handles, handles.map(({ handle, weight }) => ({ at: handle.clone().lerp(whole(handle), weight), linear })), .5);
  ids.forEach((id, i) => {
    const from = world(record, id), due = from.clone().lerp(whole(from), weights[i]).addScaledVector(steps.get(id), .5 * weights[i]);
    assert.ok(world(turned, cap.get(id)).distanceTo(due) < 1e-9, `the end of ${id}`);
  });
});
