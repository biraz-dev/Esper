import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { page, sphere } from './slice-kit.mjs';
import { makeScene, rng, seeded } from './slice-search-kit.mjs';
import { exportedSTL, stlTriangles, enlarged, printCheck, shellsOf } from './slice-export-kit.mjs';
import { load } from './load-typescript.mjs';

// Both pieces of a Slice exported together are written as two solids, each later one set back 0.01 mm where it meets
// an earlier one (scripts/slice-two-solids.test.mjs). Counted over 400 random scenes, that move cost 13 solids in 12
// scenes Mesh Master's print check where the piece exported alone passes it: a few triangles beside the cut come to
// cross, or one becomes a sliver. The owner's word (14 December): spend the extra seconds to mend them. So the writer
// asks Mesh Master's own verdict (cleaned as its panel cleans, then its print check) of each solid it set back; where
// one is worse than the piece alone, it tries the solids in another order and keeps the order that loses fewest. A
// solid still lost is named on the export line, so that it can be exported alone.
//
// The scenes are the random search's own (scripts/slice-search-kit.mjs makeScene), made 40 times larger with every
// length they carry, as they were counted: forms of some 60 to 160 mm.
//
// Wrong guards these tests were run against (each in a scratch copy): judging by the raw print check (no cleaning) in
// place of Mesh Master's verdict, which leaves scene 30 failing (its counts do not rise: 695 slivers and 42 crossings
// alone, 692 and 42 set back): tests 1 and 3 fail; trying another order whatever the verdict, which changes files
// that needed nothing: tests 3, 5 and 6 fail; and taking the other order on a tie, which on scene 219 as it was meshed before 14 December (each order lost
// one) swaps back and forth without end: the run never finishes.
const SIZE = 40;
// Files as the writer makes them with the guard's verdict always passing (each its sha-256): what needs no guard must
// not change. (Taken first from b2d8cb8, the build before the guard; taken again, the same way, once each piece was
// meshed as drawn, which changes every sliced file: the ball alone, with no Slice, is the file b2d8cb8 wrote. The three
// sliced balls taken again on 15 December, once a form whose only shapes are one Slice's pieces was sampled in its own
// box (scripts/slice-lattice.test.mjs): the ball's Blend of 0.25 mm no longer grows it, so each sliced ball as drawn is
// 45,076 triangles and 267,924.29 mm³, the ball alone's count and volume (46,420 and 267,934.40 before). 770 and the
// ball alone did not move.)
const PINS = {
  770: 'ce8ca7b758958e8799d974807883f61ed2fdfa9345b21e5c5f1d7ebb47ff8f37',
  'Line ball': '79537166d037976834353a5ee5ed328ee975b830fb2d06a8935d25751d77dc99',
  'Circle ball': '8209e92da1e4f949cbd543256e0bda2bfd2d6a397cdf8427afa8858f317d00f4',
  'Poly ball': '4a5aae3e3d5d0eaa7bb7c03ec4f507faef731db0157ef91e52a1b64cb3eee7ed',
  'ball alone': '3da0b800769b9cc09211d77d6a3bbe9452f4f80e88caa220c5b98f810c2aa56a',
};
const { meshMasterPasses } = await load('master-verdict');
const { slicedExportNote } = await load('export-selection');
const hash = view => createHash('sha256').update(new Uint8Array(view.buffer, view.byteOffset, view.byteLength)).digest('hex');

/** Scene `seed` of the random search, made SIZE times larger: places and sizes, and every length a shape carries. (A
 * converted mesh's voxel sizes are in its own frame, which its scale enlarges already.) */
function scene(seed) {
  const made = makeScene(seed);
  for (const object of made.objects) {
    object.position.multiplyScalar(SIZE); object.scale.multiplyScalar(SIZE);
    const { sdf, field } = object.userData;
    if (sdf) for (const key of ['blend', 'wall']) if (typeof sdf[key] === 'number') sdf[key] *= SIZE;
    if (field) { field.radius *= SIZE; field.translation = field.translation.map(value => value * SIZE); }
  }
  for (const object of made.objects) object.updateMatrixWorld(true);
  return made;
}

/** Scene `seed` exported as the Export STL button writes it, and each of its solids: its triangles as the file holds
 * them (the solids come last, in the order the writer tells, or in the order of their numbers), the solid as the
 * writer makes it by itself (before any set-back), and Mesh Master's verdict on both. */
async function solidsOf(seed) {
  const { objects } = scene(seed), both = await exportedSTL(objects, [], { alone: true }), triangles = stlTriangles(both.stl);
  const numbers = [...new Set(both.told.parts.values())].sort((a, b) => a - b);
  const alone = both.alone;
  const order = both.told.order ?? numbers, solids = [];
  let end = triangles.length;
  for (const number of [...order].reverse()) {
    const length = alone.get(number).length;
    solids.unshift({ number, written: triangles.subarray(end - length, end), alone: alone.get(number) }); end -= length;
  }
  for (const solid of solids) { solid.passesAlone = meshMasterPasses(solid.alone); solid.passes = meshMasterPasses(solid.written); }
  return { both, solids, objects };
}
const lostIn = solids => solids.filter(solid => solid.passesAlone && !solid.passes).map(solid => solid.number);

test('a later solid that the set-back costs Mesh Master\'s print check is written first instead, and passes as it does alone', async () => {
  // 30: four shapes in a Shell group, sliced by a Circle; 56: two shapes, a hard cutter beneath one, sliced by a Poly.
  // Both solids pass as the writer makes them; set back from the other, the second fails (30: one sliver, with no rise
  // in the raw counts). (Until the pieces were meshed as drawn, the second was 164: four shapes, sliced by a Line, two
  // crossings set back; meshed as drawn, its second solid passes set back.)
  for (const seed of [30, 56]) {
    const { both, solids } = await solidsOf(seed);
    assert.equal(solids.length, 2, `${seed}: two solids`);
    assert.ok(solids.every(solid => solid.passesAlone), `${seed}: both pieces pass alone`);
    assert.deepEqual(lostIn(solids), [], `${seed}: no solid that passes alone fails as written`);
    assert.deepEqual(both.told.order, [2, 1], `${seed}: the second piece is written first`);
    assert.deepEqual(both.told.lost, [], `${seed}: none is lost`);
    assert.equal(slicedExportNote(both.told), ' · 2 sliced pieces written as 2 separate solids, set 0.01 mm apart at the cut', `${seed}: the line as ever`);
  }
});

test('Mesh Master\'s verdict is come to as its panel comes to it: the raw check does not tell scene 30\'s lost solid', async () => {
  const { objects } = scene(30), both = await exportedSTL(objects, [], { apart: true });
  const piece = objects.filter(object => both.told.parts.get(object.uuid) === 2);
  const alone = stlTriangles((await exportedSTL(objects, piece, { apart: false })).stl);
  const { setSolidApart } = await load('solids-apart');
  const first = stlTriangles((await exportedSTL(objects, objects.filter(object => both.told.parts.get(object.uuid) === 1), { apart: false })).stl);
  const set = alone.slice();
  assert.ok(setSolidApart([first], set).moved > 0);
  const raw = triangles => printCheck(triangles, null, 1, 0).counts;
  assert.ok(raw(set).sliver <= raw(alone).sliver && raw(set).intersecting <= raw(alone).intersecting, 'no rise in the raw counts');
  assert.equal(meshMasterPasses(alone), true, 'Mesh Master passes the piece alone');
  assert.equal(meshMasterPasses(set), false, 'and fails it set back from the other');
});

test('where no order keeps every piece that passes alone passing, the order given is kept and the export line names the piece to export alone', async () => {
  // 770: two shapes in a group sliced by a Circle, and copied: four solids. Whatever the order, one solid that passes
  // by itself fails set back from another; the order given loses only the second. (Until the pieces were meshed as
  // drawn this was 219, two shapes sliced by a Line; meshed as drawn, its pieces pass set back either way. Of 400 scenes
  // none is lost now; 770 is the first of three in the next thousand.)
  const { both, solids, objects } = await solidsOf(770);
  assert.deepEqual(lostIn(solids), [2], 'the second solid is lost, and only it');
  assert.deepEqual(both.told.order, [1, 2, 3, 4], 'written in the order given');
  assert.deepEqual(both.told.lost, [2]);
  const name = both.told.names.get(2);
  assert.ok(objects.some(object => object.name === name && typeof object.userData.sliceId === 'string'), `the piece is named as the Scene list names it (${name})`);
  // (What the owner must act on first: scripts/export-line-order.test.mjs.)
  assert.equal(slicedExportNote(both.told), ` · ${name} fails Mesh Master's print check in this file, though it passes before being set apart at the cut; for a file of it alone, select it and export it: it is meshed without the other pieces, so where it blends with another shape it can come out a little different; check it in Mesh Master · 4 sliced pieces written as 4 separate solids, set 0.01 mm apart at the cut`);
  // The file is the one written with no guard: the order given is kept on a tie.
  assert.equal(hash(both.stl), PINS[770]);
});

test('the export line names every piece still lost', () => {
  assert.equal(slicedExportNote({ solids: 4, joined: 0, parts: new Map(), names: new Map([[2, 'Pot · other side'], [4, 'Lid']]), lost: [2, 4] }),
    ' · Pot · other side and Lid fail Mesh Master\'s print check in this file, though each passes before being set apart at the cut; for a file of each alone, select each and export it: it is meshed without the other pieces, so where it blends with another shape it can come out a little different; check it in Mesh Master · 4 sliced pieces written as 4 separate solids, set 0.01 mm apart at the cut');
});

const TOOLS = {
  Line: tools => tools.cut(tools.pixel(.2, 2), tools.pixel(.35, -2)),
  Circle: tools => tools.circle(tools.pixel(.1, .05), 40),
  Poly: tools => tools.polygon([tools.pixel(-.4, -.4), tools.pixel(.45, -.35), tools.pixel(.05, .5)]),
};
test('an export whose pieces need no guard, or with no Slice, is the file it was, to the byte', async () => {
  for (const tool of ['Line', 'Circle', 'Poly']) {
    // (Made with ids dealt from a seed: shapes fold in the order of their ids, so the file follows them.)
    const objects = seeded(rng(7), () => {
      const shape = sphere(.21, 'Ball');
      shape.position.set(.21, .13, -.07); shape.updateMatrixWorld();
      const made = [shape], tools = page(made);
      tools.selection.select([shape]); TOOLS[tool](tools);
      return made;
    });
    enlarged(objects, SIZE);
    const both = await exportedSTL(objects);
    assert.equal(both.told.solids, 2, tool);
    assert.equal(hash(both.stl), PINS[`${tool} ball`], `${tool}: the file as before`);
  }
  const ball = seeded(rng(7), () => sphere(.21, 'Ball')); ball.position.set(.21, .13, -.07); ball.updateMatrixWorld();
  const objects = enlarged([ball], SIZE), alone = await exportedSTL(objects);
  assert.equal(alone.told.solids, 0);
  assert.equal(hash(alone.stl), PINS['ball alone'], 'no Slice: the file as before');
});

test('the order: each solid lost is tried first, the earlier order is kept on a tie, and only solids that moved are judged', async () => {
  const { solidsInOrder } = await load('solids-apart');
  // Three boxes in a row, each touching the next: 0 to 10, 10 to 20, 20 to 30 along x.
  const box = (x0, x1) => {
    const out = [], faces = [
      [[x0, 0, 0], [x0, 0, 10], [x0, 10, 10], [x0, 10, 0]], [[x1, 0, 0], [x1, 10, 0], [x1, 10, 10], [x1, 0, 10]],
      [[x0, 0, 0], [x1, 0, 0], [x1, 0, 10], [x0, 0, 10]], [[x0, 10, 0], [x0, 10, 10], [x1, 10, 10], [x1, 10, 0]],
      [[x0, 0, 0], [x0, 10, 0], [x1, 10, 0], [x1, 0, 0]], [[x0, 0, 10], [x1, 0, 10], [x1, 10, 10], [x0, 10, 10]]];
    for (const [a, ...rest] of faces) for (let k = 0; k + 1 < rest.length; k++) out.push(...a, ...rest[k], ...rest[k + 1]);
    return new Float32Array(out);
  };
  const boxes = [box(0, 10), box(10, 20), box(20, 30)], given = boxes.map(b => b.slice());
  // A stand-in verdict: the middle box fails wherever it was moved; every other passes. Each question is noted.
  const asked = [];
  const passes = triangles => {
    const k = boxes.indexOf(triangles);
    if (k >= 0) { asked.push(`${k} alone`); return true; }
    let low = Infinity;
    for (let at = 0; at < triangles.length; at += 3) low = Math.min(low, triangles[at]);
    asked.push('moved');
    return !(low > 9 && low < 11);
  };
  const kept = solidsInOrder(boxes, passes);
  assert.deepEqual(kept.order, [1, 0, 2], 'the middle box, lost in the order given, is written first');
  assert.deepEqual(kept.lost, []);
  assert.deepEqual(kept.moved, [true, false, true]);
  assert.deepEqual(asked.filter(question => question.endsWith('alone')), ['1 alone'], 'only the solid lost is judged alone');
  assert.ok(boxes.every((b, k) => b.every((value, i) => Object.is(value, given[k][i]))), 'the solids given are left as they are');
  // Two boxes that lose one in either order (every solid moved fails): the order given is kept.
  const two = [box(0, 10), box(10, 20)], tie = solidsInOrder(two, triangles => two.includes(triangles));
  assert.deepEqual(tie.order, [0, 1]);
  assert.deepEqual(tie.lost, [1]);
  // Nothing touches: nothing moves, nothing is judged.
  asked.length = 0;
  const apart = solidsInOrder([box(0, 10), box(20, 30)], passes);
  assert.deepEqual(apart.order, [0, 1]);
  assert.deepEqual(asked, []);
});

// A set-back can also leave a corner within 0.005 mm of the solid before it (a slicer may join the two there), or turn
// triangles over, where Mesh Master's verdict on the cleaned mesh still passes: both count as lost (a reviewer's finding,
// 14 December). Scene 503 of a reviewer's random scenes (built here as it built them): one shape with a Blend, sliced by
// a Poly outline seen from a random eye; set back from the first, the second keeps one corner within 0.005 mm.
const { THREE } = await import('./slice-export-kit.mjs');
const { isSDF, sdfSeed } = await import('./slice-kit.mjs');
function reviewerScene(seed) {
  const random = rng(seed * 7919 + 13);
  return seeded(random, () => {
    const pick = l => l[Math.floor(random() * l.length)], between = (a, b) => a + random() * (b - a);
    const objects = [];
    const shape = (name, kind, blend, reach = .5) => {
      const m = new THREE.Mesh(sdfSeed(), new THREE.MeshBasicMaterial());
      m.userData = { kind: `sdf-${kind}`, shading: 'white', parentId: null, sdf: { blend, operation: 'union' } };
      m.name = name; m.position.set(between(-reach, reach), between(-reach, reach), between(-reach, reach));
      m.rotation.set(between(0, 6), between(0, 6), between(0, 6)); m.scale.setScalar(between(.6, 1)); m.updateMatrixWorld(); return m;
    };
    pick([0, .05, .15, .3]);
    const n = 1 + Math.floor(random() * 3);
    for (let i = 0; i < n; i++) objects.push(shape(`Shape ${i + 1}`, pick(['sphere', 'sphere', 'cube', 'cylinder', 'torus']), pick([0, .05, .15, .3]), .35));
    // (Copies the reviewer kept: each deals an id from the seed, so they are dealt here too.)
    for (const o of objects) o.clone(false);
    const kind = pick(['line', 'circle', 'polygon']);
    let ok = false;
    for (let attempt = 0; attempt < 6 && !ok; attempt++) {
      const eye = [between(-1, 1), between(-1, 1), between(-1, 1)], length = Math.hypot(...eye);
      if (length < .3) continue;
      const tools = page(objects, { eye: eye.map(v => v * 12 / length) });
      tools.selection.select([]);
      const count = objects.length, c = tools.screen(new THREE.Vector3(between(-.3, .3), between(-.3, .3), between(-.3, .3))), angle = between(0, 6.28);
      try {
        if (kind === 'line') tools.cut([c[0] - 250 * Math.cos(angle), c[1] - 250 * Math.sin(angle)], [c[0] + 250 * Math.cos(angle), c[1] + 250 * Math.sin(angle)]);
        else if (kind === 'circle') tools.circle(c, between(15, 45));
        else tools.polygon([0, 1, 2, 3].map(i => [c[0] + between(25, 55) * Math.cos(angle + i * 1.57), c[1] + between(25, 55) * Math.sin(angle + i * 1.57)]));
      } catch { continue; }
      ok = objects.length > count && /is two pieces now/.test(tools.reports.at(-1) ?? '');
    }
    assert.ok(ok, `scene ${seed} is sliced`);
    random();
    if (random() < .2) throw new Error('a scene with a piece moved a hair is not one of these');
    enlarged(objects, SIZE);
    for (const o of objects) if (isSDF(o) && o.userData.sdf.operation === 'union') o.userData.sdf.blend *= SIZE;
    return objects;
  });
}

test('a later solid left with a corner within 0.005 mm of the one before it is written first instead, and no corner of one lies near another', async () => {
  const objects = reviewerScene(503), both = await exportedSTL(objects), triangles = stlTriangles(both.stl);
  assert.equal(both.told.solids, 2);
  // Read as a slicer that joins corners within 0.005 mm reads it: as many objects as read exactly (the file comes apart).
  assert.equal(shellsOf(triangles, .005).length, shellsOf(triangles).length, 'no corner of one solid within 0.005 mm of the other\'s');
  assert.deepEqual(both.told.near ?? [], [], 'none is left near');
  assert.deepEqual(both.told.lost ?? [], []);
});

test('a placement that leaves corners near or turns triangles counts as lost however Mesh Master judges it, and the line says which', async () => {
  const { solidsInOrder } = await load('solids-apart');
  // Three solids told apart by their first number (the guard hands the set-back copies).
  const [a, b, c] = [1, 2, 3].map(n => new Float32Array([n, 0, 0, 0, 1, 0, 0, 0, 1]));
  const is = (triangles, solid) => triangles[0] === solid[0];
  const apart = { corners: 3, coincided: 1, moved: 1, farthest: .01, near: 0, turned: 0 };
  // A stand-in set-back that leaves `b` near `a` when it follows it; Mesh Master passes everything.
  const near = solidsInOrder([a, b], () => true, (earlier, triangles) => ({ ...apart, near: is(triangles, b) && earlier.some(e => is(e, a)) ? 1 : 0 }));
  assert.deepEqual([near.order, near.lost, near.near], [[1, 0], [], []], 'the solid left near is written first');
  // One that turns triangles of `c` when it follows `a`.
  const turned = solidsInOrder([a, c], () => true, (earlier, triangles) => ({ ...apart, turned: is(triangles, c) && earlier.some(e => is(e, a)) ? 1 : 0 }));
  assert.deepEqual([turned.order, turned.lost, turned.near], [[1, 0], [], []], 'the solid whose triangles turned is written first');
  const stuck = solidsInOrder([a, b], () => true, (earlier, triangles) => ({ corners: 3, coincided: 1, moved: 1, farthest: .01, near: 1, turned: 0 }));
  assert.deepEqual([stuck.order, stuck.near, stuck.lost], [[0, 1], [1], []], 'where every order leaves one near, the order given is kept and the solid named as near');
  assert.equal(slicedExportNote({ solids: 2, joined: 0, parts: new Map(), names: new Map([[2, 'Ball · other side']]), near: [2], lost: [] }),
    ' · Ball · other side still lies within 0.005 mm of the piece written before it, so a slicer may join them there; for a file of it alone, select it and export it: it is meshed without the other pieces, so where it blends with another shape it can come out a little different; check it in Mesh Master · 2 sliced pieces written as 2 separate solids, set 0.01 mm apart at the cut');
});

// Mesh Master's verdict is asked of the cleaned mesh alone: the decimation it goes on to make changes nothing before
// the step it offers first, and took most of the time (on the owner's sliced form, 15 seconds of an export's 31).
test('the verdict cleans and stops there: the same cleaned mesh as Mesh Master\'s first offer, and the same verdict', async () => {
  const { prepareDecimation, stepFor } = await load('mesh-master');
  const { prepareAsMeshMaster } = await load('master-verdict');
  const { objects } = scene(30), both = await exportedSTL(objects), file = stlTriangles(both.stl);
  const meshes = [];
  for (const number of [1, 2]) meshes.push(stlTriangles((await exportedSTL(objects, objects.filter(o => both.told.parts.get(o.uuid) === number), { apart: false })).stl));
  meshes.push(file.slice(file.length - meshes[0].length), file.slice(0, file.length - meshes[0].length));
  const same = (a, b) => a.length === b.length && a.every((v, i) => Object.is(v, b[i]));
  for (const [k, triangles] of meshes.entries()) {
    const full = prepareDecimation(triangles, null), offered = full.mesh(stepFor(full.counts, full.base, full.counts[full.base]));
    const fullCounts = [...full.counts.slice(0, full.base + 1)], tolerance = full.tolerance;
    full.release();
    const clean = prepareDecimation(triangles, null, 10, false);
    assert.equal(clean.counts.length, clean.base + 1, `mesh ${k}: nothing after cleaning`);
    assert.ok([...clean.counts].every((count, i) => count === fullCounts[i]) && clean.counts.length === fullCounts.length, `mesh ${k}: the same steps to the cleaned mesh`);
    assert.equal(clean.tolerance, tolerance);
    const cleaned = clean.mesh(clean.base);
    clean.release();
    assert.ok(same(cleaned.positions, offered.positions) && same(cleaned.index, offered.index), `mesh ${k}: the cleaned mesh is Mesh Master's first offer, bit for bit`);
    const panel = prepareAsMeshMaster(triangles);
    const verdict = !('refused' in panel) && (() => { const d = panel.decimation, m = d.mesh(stepFor(d.counts, d.base, d.counts[d.base])); try { return printCheck(m.positions, m.index, 1, d.tolerance).passes; } finally { d.release(); } })();
    assert.equal(meshMasterPasses(triangles), verdict, `mesh ${k}: the same verdict`);
  }
});
