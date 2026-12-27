import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The Cage's Slide (src/cage-tools.ts and src/cage-merge.ts, docs/cage-in-esper.md "Slide"): the loop through the
// chosen edges slides along the cage on the lab's own rails, each pose made on the page; let go at either end, the
// loop is merged into the one it reached, which takes it out of the cage and keeps the form. Here: the loop through
// an edge; a pose, held against the lab's own; the cage with a layer taken out; the helper's rails on every edge of
// the four starting forms; the merge, with the form before and after it measured on every loop they have; what is
// refused; the page's two calls; and the Inspector's slider. The slider's flow on the page (one Undo step, a merge
// asked for at the end, a refusal put back) is in scripts/cage-handles.test.mjs.
//
// Wrong versions each seen failing here (27 December): a loop that stops at its first edge; a pose that goes the whole
// way, takes the wrong end below zero, keeps the frozen guide or changes the record handed over; a collapse that
// keeps the cell between, leaves the numbers as they were, keeps the loop's own crease or forgets the pins; a wedge
// let through; a merge that lets the form go (no offsets stored), that stores offsets where the cage's own surface is
// the form already, or that takes a reaching face's surface from its old face alone; a merge not marked as one; a plan
// for the chosen edges only, where their loop slides; the page's own record handed over for the rails, or a cage
// taken for rails; a slider not put back when let go, told as a move when let go, or put back while it is held.
// (How a reaching face's surface is shared out between the two faces it replaces only moves places along the same
// surface, which no measure here sees: it is not held.)

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder, cageAnswer } = await load('cage-build');
const { loadCageModule } = await load('cage-module');
const { CAGE_SLIDE_MOST, cageSlid, cageSlideMerges, cageSlideWords, cageRefusalWords, cageEditOf, cageChosenAfter } = await load('cage-tools');
const { CAGE_MERGE_PART, cageLoopThrough, cageCollapsed, cageSlidePlan } = await load('cage-merge');
const { cageOuterEdges, cagePartKey } = await load('cage-parts');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cageEdited, cageSlide } = await load('cage-volumes');
const { encodeProject, decodeProject } = await load('project');
const { captureSceneObjects } = await load('scene-state');
const builds = { simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') };
const builder = await createCageBuilder(builds, generated('sphere.wasm'), cageLab());
const scripts = cageLab(), cage = await loadCageModule(builds, scripts);
const refusal = run => { try { run(); return null; } catch (error) { return error.message; } };
const hash = built => createHash('sha256').update(built.grid).digest('hex').slice(0, 16);
const keys = edges => edges.map(cagePartKey).sort();
/** A Rounded box with one Loop cut across its first edge, and with a second across the first again. */
const box = cageForm('box'), cut = builder.edit(box, cageEditOf(box, 'loop', [0])), twice = builder.edit(cut.model, cageEditOf(cut.model, 'loop', [0]));

// How far a point lies from a triangle (nine numbers from `o`).
function toTriangle(p, t, o) {
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const A = [t[o], t[o + 1], t[o + 2]], B = [t[o + 3], t[o + 4], t[o + 5]], C = [t[o + 6], t[o + 7], t[o + 8]];
  const ab = sub(B, A), ac = sub(C, A), ap = sub(p, A), d1 = dot(ab, ap), d2 = dot(ac, ap);
  const at = (v, w) => [A[0] + ab[0] * v + ac[0] * w, A[1] + ab[1] * v + ac[1] * w, A[2] + ab[2] * v + ac[2] * w];
  const bp = sub(p, B), d3 = dot(ab, bp), d4 = dot(ac, bp), cp = sub(p, C), d5 = dot(ab, cp), d6 = dot(ac, cp);
  const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
  let q;
  if (d1 <= 0 && d2 <= 0) q = A;
  else if (d3 >= 0 && d4 <= d3) q = B;
  else if (vc <= 0 && d1 >= 0 && d3 <= 0) q = at(d1 / (d1 - d3), 0);
  else if (d6 >= 0 && d5 <= d6) q = C;
  else if (vb <= 0 && d2 >= 0 && d6 <= 0) q = at(0, d2 / (d2 - d6));
  else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + d5 - d6); q = at(1 - w, w); }
  else { const den = 1 / (va + vb + vc); q = at(vb * den, vc * den); }
  return Math.hypot(...sub(p, q));
}
/** How far the surface of one build lies from another's, in grid steps: from some 150 corners of its triangles to the
 * other's nearest triangle, and the same the other way; the farthest and the mean. */
function apart(a, b) {
  let most = 0, sum = 0, count = 0;
  for (const [from, to] of [[a, b], [b, a]]) {
    const corners = from.triangles.length / 3, stride = Math.max(1, Math.floor(corners / 150));
    for (let i = 0; i < corners; i += stride) {
      const p = [from.triangles[3 * i], from.triangles[3 * i + 1], from.triangles[3 * i + 2]];
      let best = Infinity;
      for (let o = 0; o < to.triangles.length; o += 9) {
        // (A triangle far off along x cannot be the nearest: triangles here are a few millimetres across.)
        if (Math.abs(to.triangles[o] - p[0]) > best + 40) continue;
        best = Math.min(best, toTriangle(p, to.triangles, o));
      }
      most = Math.max(most, best); sum += best; count++;
    }
  }
  return { most: most / a.voxel, mean: sum / count / a.voxel, count };
}

test('the loop through an edge goes on across every point where four faces meet, both ways, and stops at any other: a cut\'s ring whole, a box\'s edge alone', () => {
  const surface = model => scripts.Cage.topology(model).surface.map(face => face.ids);
  // The ring a Loop cut made, from any of its edges: its four edges, each once.
  for (const edge of cut.chosen) assert.deepEqual(keys(cageLoopThrough(surface(cut.model), edge)), keys(cut.chosen));
  assert.deepEqual(keys(cageLoopThrough(surface(cut.model), [...cut.chosen[0]].reverse())), keys(cut.chosen), 'whichever end is named first');
  // A plain box: three faces meet at every corner, so an edge is alone.
  for (const edge of cageOuterEdges(box)) assert.deepEqual(cageLoopThrough(surface(box), edge), [[...edge]]);
  // No edge of the outside: nothing.
  assert.deepEqual(cageLoopThrough(surface(box), [0, 99]), []);
  assert.deepEqual(cageLoopThrough(surface(box), [0, 7]), [], 'two points of the cage that share no edge');
  // The Curled tentacle: a ring round it is four edges; an edge along it runs on to the tip and the root, and no further.
  const curl = cageForm('curl'), sizes = cageOuterEdges(curl).map(edge => cageLoopThrough(surface(curl), edge).length);
  assert.deepEqual([...new Set(sizes)].sort((a, b) => a - b), [1, 4, 9]);
  for (const edge of cageOuterEdges(curl)) {
    const loop = cageLoopThrough(surface(curl), edge);
    assert.equal(new Set(keys(loop)).size, loop.length, 'no edge twice');
    assert.ok(keys(loop).includes(cagePartKey(edge)));
  }
});

test('a pose of a slide: each rail\'s point a share of the way to the next, at most 95%, below zero to the one before; the record itself at 0', () => {
  const record = { verts: [[0, 0, 0], [1, 0, 0], [3, 0, 0], [0, 1, 0], [1, 1, 0], [3, 2, 0]], cells: [], creases: { '1/4': 1 }, blend: 0, frozen: { kept: true }, detail: { kept: true } };
  const rails = [[0, 1, 2], [3, 4, 5]], before = JSON.stringify(record);
  assert.equal(cageSlid(record, rails, 0), record);
  assert.equal(cageSlid(record, rails, NaN), record);
  assert.equal(cageSlid(record, [], 40), record);
  const slid = cageSlid(record, rails, 50);
  assert.deepEqual(slid.verts, [[0, 0, 0], [2, 0, 0], [3, 0, 0], [0, 1, 0], [2, 1.5, 0], [3, 2, 0]]);
  assert.deepEqual([slid.freeform, 'frozen' in slid, slid.detail, slid.creases], [true, false, record.detail, record.creases], 'as a drag writes a record: free, its frozen guide gone, the rest kept');
  assert.deepEqual(cageSlid(record, rails, -50).verts[1], [.5, 0, 0], 'below zero, towards the one before');
  assert.deepEqual(cageSlid(record, rails, -50).verts[4], [.5, 1, 0]);
  // Never the whole way: the cells between would be squeezed flat.
  assert.equal(CAGE_SLIDE_MOST, 95);
  for (const percent of [95, 100, 250]) assert.deepEqual(cageSlid(record, rails, percent).verts[1].map(x => +x.toFixed(9)), [2.9, 0, 0]);
  assert.deepEqual(cageSlid(record, rails, -100).verts[1].map(x => +x.toFixed(9)), [.05, 0, 0]);
  assert.deepEqual([94, 95, 100, -94.9, -95, 0].map(cageSlideMerges), [false, true, true, false, true, false]);
  assert.equal(JSON.stringify(record), before, 'the record handed over is not changed');
});

test('a pose made on the page is the lab\'s own Slide, number for number, on every loop of the starting forms that slides', () => {
  let judged = 0;
  for (const form of ['box', 'curl', 'handle', 'horns']) {
    const record = cageForm(form), seen = new Set();
    for (const edge of cageOuterEdges(record)) {
      let plan;
      try { plan = cageSlidePlan(scripts, cage, record, [edge]); } catch { continue; }
      const key = keys(plan.edges).join();
      if (seen.has(key)) continue;
      seen.add(key);
      const lab = cage.slide(record, plan.edges);
      for (const percent of [40, -70]) {
        const mine = cageSlid(record, plan.rails, percent);
        let theirs;
        // (The lab refuses a pose that folds a cell; the page's drags, and so its slides, do not.)
        try { theirs = lab.at(percent); } catch { continue; }
        let off = 0;
        mine.verts.forEach((point, id) => point.forEach((x, axis) => { off = Math.max(off, Math.abs(x - theirs.verts[id][axis])); }));
        assert.ok(off < 1e-12, `${form} ${key} at ${percent}: ${off}`);
        assert.deepEqual([mine.freeform, 'frozen' in mine], [theirs.freeform, 'frozen' in theirs]);
        judged++;
      }
    }
  }
  assert.ok(judged >= 60, `${judged} poses judged`);
});

// A bar of three cells along z, four points a layer: layer k is points 4k to 4k + 3.
const bar = () => ({ verts: Array.from({ length: 16 }, (_, id) => [id % 2, Math.floor(id % 4 / 2), Math.floor(id / 4)]),
  cells: [0, 1, 2].map(k => [0, 1, 2, 3, 4, 5, 6, 7].map(id => id + 4 * k)), creases: {}, blend: .2 });
const layer = k => [0, 1, 2, 3].map(i => [4 * (k - 1) + i, 4 * k + i, 4 * (k + 1) + i]);

test('a layer taken out of a cage: the cell between it and the next is gone, the cell beyond reaches there, and points, creases and pins are numbered anew', () => {
  const model = { ...bar(), creases: { '4/5': 1, '0/4': .5, '4/8': .25, '8/9': .75, '12/13': 1 }, pins: [1, 9, 15], detail: { old: true }, frozen: { old: true }, junctions: { old: true }, freeform: true };
  const before = JSON.stringify(model);
  const { model: next, from, onto } = cageCollapsed(model, layer(1), 1);
  assert.deepEqual(from, [0, 1, 2, 3, 8, 9, 10, 11, 12, 13, 14, 15]);
  assert.deepEqual(onto.slice(0, 9), [0, 1, 2, 3, 8, 9, 10, 11, 8]);
  assert.deepEqual(next.cells, [[0, 1, 2, 3, 4, 5, 6, 7], [4, 5, 6, 7, 8, 9, 10, 11]]);
  assert.deepEqual(next.verts, model.verts.filter((_, id) => id < 4 || id > 7));
  // The loop's own crease goes with it, and the edge that fell to a point; the edge beyond reaches the next loop; the rest renumbered.
  assert.deepEqual(next.creases, { '0/4': .5, '4/5': .75, '8/9': 1 });
  assert.deepEqual(next.pins, [1, 5, 11]);
  assert.deepEqual(['detail' in next, 'frozen' in next, 'junctions' in next, next.freeform, next.blend], [false, false, false, true, .2], 'the stored surface is laid anew by the caller');
  assert.equal(JSON.stringify(model), before, 'the cage handed over is not changed');
  // The other way: onto the layer before.
  const back = cageCollapsed(model, layer(1), -1).model;
  assert.deepEqual(back.cells, [[0, 1, 2, 3, 4, 5, 6, 7], [4, 5, 6, 7, 8, 9, 10, 11]]);
  assert.deepEqual(back.creases, { '0/4': .25, '4/5': .75, '8/9': 1 }, 'now the edge towards the next loop is the one that stays');
  // No whole layer: a wedge would be left. And a point cannot slide onto one that slides too.
  assert.equal(refusal(() => cageCollapsed(model, layer(1).slice(0, 2), 1)), CAGE_MERGE_PART);
  assert.equal(refusal(() => cageCollapsed(model, layer(1).slice(0, 3), -1)), CAGE_MERGE_PART);
  assert.equal(refusal(() => cageCollapsed(model, [...layer(1), ...layer(2)], 1)), CAGE_MERGE_PART);
  // An end layer merged inward: one cell fewer.
  assert.deepEqual(cageCollapsed(bar(), [0, 1, 2, 3].map(i => [i, i, 4 + i]), 1).model.cells.length, 2);
});

test('the helper plans a slide for the loop through the chosen edges, the cage untouched: its rails on every edge of the four starting forms', () => {
  const plan = builder.edit(cut.model, { kind: 'slide', edges: [cut.chosen[0]] });
  assert.deepEqual([Object.keys(plan).sort(), plan.rails.length, keys(plan.edges)], [['edges', 'rails'], 4, keys(cut.chosen)]);
  assert.deepEqual(plan.rails.map(rail => rail[1]).sort((a, b) => a - b), [8, 9, 10, 11], 'the cut\'s four new points slide');
  for (const [minus, id, plus] of plan.rails) assert.ok(minus < 8 && plus < 8 && minus !== plus, `point ${id} slides between two of the box's own`);
  // Each starting form: how many of its edges slide, and what the rest are told. (Twin horns' base is pinned: an edge
  // with both ends pinned is refused, and one with one end pinned slides by the other.)
  const counts = {};
  for (const form of ['box', 'curl', 'handle', 'horns']) {
    const record = cageForm(form), said = {};
    let slides = 0;
    for (const edge of cageOuterEdges(record)) {
      const told = refusal(() => { const planned = builder.edit(record, { kind: 'slide', edges: [[...edge]] }); assert.ok(planned.rails.length >= 1 && planned.edges.length >= 1); });
      if (told) said[told] = (said[told] ?? 0) + 1; else slides++;
    }
    counts[form] = [slides, said];
  }
  assert.deepEqual(counts, { box: [12, {}], curl: [76, {}], handle: [108, {}], horns: [96, { 'Unpin a selected control to slide it.': 4 }] });
  assert.equal(refusal(() => builder.edit(box, { kind: 'slide', edges: [[0, 7]] })), 'Choose edges of the cage\'s outside to slide.');
});

test('a loop that a Loop cut made, merged into either neighbour, leaves the very cage from before the cut: its points, its form to the byte, nothing stored', () => {
  for (const side of [1, -1]) {
    const merged = builder.edit(cut.model, { kind: 'merge', edges: [cut.chosen[2]], side });
    assert.deepEqual([merged.part, merged.merged, merged.chosen.length], ['edge', true, 4]);
    assert.deepEqual([merged.model.verts, merged.model.cells.length, 'detail' in merged.model, 'frozen' in merged.model], [box.verts, 1, false, false]);
    assert.equal(hash(builder.build(merged.model)), hash(builder.build(box)));
    // The loop it was merged into is chosen: four edges of the new cage's outside, on one side of the box.
    const chosen = cageChosenAfter(merged.model, merged);
    assert.equal(chosen.length, 4);
    const ring = new Set(chosen.flatMap(item => cageOuterEdges(merged.model)[item]));
    assert.equal(ring.size, 4);
  }
  const sides = [1, -1].map(side => keys(builder.edit(cut.model, { kind: 'merge', edges: [cut.chosen[0]], side }).chosen).join());
  assert.notEqual(sides[0], sides[1], 'either end of the slider, another neighbour');
  assert.equal(Object.keys(cut.model).includes('frozen'), true, 'the cage handed over still has its guide');
});

test('a merge keeps the form: after two cuts, one merged away, the surface lies where it lay; let go of, it would move by grid steps', () => {
  const before = builder.build(twice.model);
  let judged = 0;
  for (const side of [1, -1]) {
    const merged = builder.edit(twice.model, { kind: 'merge', edges: [twice.chosen[0]], side });
    assert.deepEqual([merged.model.cells.length, merged.model.verts.length, !!merged.model.detail, 'frozen' in merged.model], [2, 12, true, false]);
    const held = apart(before, builder.build(merged.model));
    assert.ok(held.most < .6 && held.mean < .2, `held: ${held.most.toFixed(2)} at most, ${held.mean.toFixed(3)} on average`);
    // (What the measure sees where nothing is stored: the first cut's form, which its offsets had held, is gone.)
    const bare = { ...merged.model };
    delete bare.detail;
    const gone = apart(before, builder.build(bare));
    assert.ok(gone.most > 3 && gone.mean > 1, `let go: ${gone.most.toFixed(2)} at most`);
    assert.ok(held.count >= 250);
    judged++;
  }
  assert.equal(judged, 2);
});

test('a merged cage that stores its form takes the tools and a drag as any cage does, each making a form; cut again, the form is still held', () => {
  const merged = builder.edit(twice.model, { kind: 'merge', edges: [twice.chosen[0]], side: 1 }).model, before = builder.build(merged);
  assert.ok(merged.detail && !('tangents' in merged.detail), 'offsets alone are stored, as the lab reads them');
  const made = {};
  for (const tool of ['loop', 'inset', 'extrude']) {
    let done = 0;
    const count = tool === 'loop' ? cageOuterEdges(merged).length : 10;
    for (let item = 0; item < count; item++) {
      const edited = builder.edit(merged, cageEditOf(merged, tool, [item]));
      const built = builder.build(edited.model);
      assert.ok(built.triangles.length > 0);
      // (Inset and Loop cut keep the form, as on any cage: the lab carries the stored offsets across.)
      if (tool !== 'extrude' && item < 3) { const held = apart(before, built); assert.ok(held.most < .6, `${tool} ${item}: ${held.most.toFixed(2)}`); }
      done++;
    }
    made[tool] = done;
  }
  assert.deepEqual(made, { loop: 20, inset: 10, extrude: 10 });
  // A point moved, and the merged loop slid again: forms as any.
  const moved = { ...merged, verts: merged.verts.map((point, id) => id === 0 ? point.map(x => x * 1.3) : point), freeform: true };
  assert.ok(builder.build(moved).triangles.length > 0);
  const plan = builder.edit(merged, { kind: 'slide', edges: [[...cageOuterEdges(merged).find(([a, b]) => a >= 8 && b >= 8)]] });
  assert.equal(plan.rails.length, 4);
  assert.ok(builder.build(cageSlid(merged, plan.rails, 70)).triangles.length > 0);
});

test('every loop of the starting forms that can be merged keeps the form to a fraction of a grid step, and within three steps where the loop passes a branch', () => {
  const found = {};
  for (const form of ['curl', 'handle', 'horns']) {
    const record = cageForm(form), before = builder.build(record), seen = new Set(), rows = [];
    for (const edge of cageOuterEdges(record)) for (const side of [1, -1]) {
      let merged;
      try { merged = builder.edit(record, { kind: 'merge', edges: [[...edge]], side }); } catch (error) { assert.ok([CAGE_MERGE_PART, 'Unpin a selected control to slide it.'].includes(error.message), error.message); continue; }
      const key = JSON.stringify(merged.model.cells) + JSON.stringify(merged.model.verts);
      if (seen.has(key)) continue;
      seen.add(key);
      assert.equal(merged.model.cells.length, record.cells.length - 1);
      rows.push(apart(before, builder.build(merged.model)));
    }
    // (A loop of four edges round a limb: under a fifth of a step. One that passes a branch: under three, on average under a tenth.)
    for (const row of rows) assert.ok(row.most < 3 && row.mean < .1, `${form}: ${row.most.toFixed(2)} at most, ${row.mean.toFixed(3)} on average`);
    found[form] = [rows.length, rows.filter(row => row.most < .25).length];
  }
  assert.deepEqual(found, { curl: [8, 8], handle: [14, 6], horns: [10, 8] }, 'how many merges were judged, and how many of them lie within a quarter of a step');
});

test('merged twice, or slid part of the way and let go before it is merged, a loop round the Curled tentacle still leaves the form within a step or two', () => {
  const curl = cageForm('curl'), rings = [[4, 6], [12, 14], [20, 22], [28, 30]];
  let twiceJudged = 0, slidJudged = 0;
  for (const ring of rings) {
    // A second merge on the merged cage, the next loop along, either way.
    const first = builder.edit(curl, { kind: 'merge', edges: [ring], side: 1 }), before = builder.build(first.model);
    for (const side of [1, -1]) {
      let second;
      try { second = builder.edit(first.model, { kind: 'merge', edges: [first.chosen[0]], side }); } catch (error) { assert.equal(error.message, CAGE_MERGE_PART); continue; }
      const held = apart(before, builder.build(second.model));
      assert.ok(held.most < .8 && held.mean < .12, `second merge of ${ring}: ${held.most.toFixed(2)} at most, ${held.mean.toFixed(3)} on average`);
      twiceJudged++;
    }
    // Slid 60% and let go, then merged from there: the two loops stood close, so the form is tight there, and a
    // merged face keeps it at half the fineness.
    const plan = builder.edit(curl, { kind: 'slide', edges: [ring] }), slid = cageSlid(curl, plan.rails, 60), slidForm = builder.build(slid);
    for (const side of [1, -1]) {
      const merged = builder.edit(slid, { kind: 'merge', edges: [ring], side });
      const held = apart(slidForm, builder.build(merged.model));
      assert.ok(held.most < 1.8 && held.mean < .12, `${ring} slid then merged ${side}: ${held.most.toFixed(2)} at most, ${held.mean.toFixed(3)} on average`);
      slidJudged++;
    }
  }
  assert.deepEqual([twiceJudged >= 6, slidJudged], [true, 8], `${twiceJudged} second merges and ${slidJudged} slid ones judged`);
});

test('a merged cage is written into a project and read again as it was; edges that are no whole loop are refused, and the plain box has none', () => {
  const merged = builder.edit(twice.model, { kind: 'merge', edges: [twice.chosen[0]], side: 1 }).model;
  const material = new THREE.MeshMatcapMaterial(), meshes = [newCageMesh(merged, material, 'white')], objects = captureSceneObjects(meshes);
  const saved = encodeProject({ objects, selected: [objects[0].id], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
    defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
  const a = JSON.stringify(decodeProject(saved).scene.objects[0].cage), b = JSON.stringify(merged);
  let at = a === b ? -1 : 0;
  while (at >= 0 && at < a.length && a[at] === b[at]) at++;
  assert.deepEqual([a.length, at], [b.length, -1]);
  for (const edge of cageOuterEdges(box)) for (const side of [1, -1]) {
    assert.equal(refusal(() => builder.edit(box, { kind: 'merge', edges: [[...edge]], side })), CAGE_MERGE_PART);
  }
  assert.equal(refusal(() => builder.edit(cageForm('horns'), { kind: 'merge', edges: [[0, 1]], side: 1 })), 'Unpin a selected control to slide it.');
});

test('the helper answers a slide with its rails and a merge with the cage; the page asks each with a copy of the record', async () => {
  const planned = await cageAnswer(builder, { id: 4, model: cut.model, edit: { kind: 'slide', edges: [cut.chosen[0]] } });
  assert.deepEqual([planned.id, planned.type, planned.edited.rails.length, 'model' in planned.edited], [4, 'edited', 4, false]);
  const refused = await cageAnswer(builder, { id: 5, model: box, edit: { kind: 'merge', edges: [[...cageOuterEdges(box)[0]]], side: 1 } });
  assert.deepEqual(refused, { id: 5, type: 'error', error: CAGE_MERGE_PART });
  clearCageGrids();
  const asked = [], record = structuredClone(cut.model);
  setCageGridMaker({ build: async () => { throw new Error('not asked'); }, edit: async (model, wanted) => { asked.push([model, wanted]); model.verts[0][0] = 99; return builder.edit(cut.model, wanted); } }, () => {});
  const plan = await cageSlide(record, [cut.chosen[0]]);
  assert.deepEqual([plan.rails.length, asked.length, asked[0][0] !== record, asked[0][1]], [4, 1, true, { kind: 'slide', edges: [cut.chosen[0]] }]);
  assert.equal(record.verts[0][0], cut.model.verts[0][0], 'the record on the page is not the one handed over');
  const merged = await cageEdited(record, { kind: 'merge', edges: [cut.chosen[0]], side: 1 });
  assert.deepEqual([merged.merged, merged.model.verts.length], [true, 8]);
  // A maker that answers the one with the other is not believed.
  setCageGridMaker({ build: async () => { throw new Error('not asked'); }, edit: async () => plan }, () => {});
  await assert.rejects(cageEdited(record, { kind: 'merge', edges: [cut.chosen[0]], side: 1 }), /gave no cage back/);
  setCageGridMaker({ build: async () => { throw new Error('not asked'); }, edit: async () => merged }, () => {});
  await assert.rejects(cageSlide(record, [cut.chosen[0]]), /gave no rails back/);
  setCageGridMaker({ build: async () => { throw new Error('not asked'); } }, () => {});
  await assert.rejects(cageSlide(record, [cut.chosen[0]]), /The Cage's tools are not here\./);
  clearCageGrids();
});

// The Inspector's slider (cage-tools-view.ts), on stand-ins for its elements and for the window's pointer events.
test('the Inspector\'s Slide slider shows while edges are picked, tells each move and the letting go, and rests at its middle', async () => {
  const element = id => ({ id, hidden: false, disabled: false, title: '', value: id === 'cage-slide' ? '0' : '', placeholder: '', textContent: '', blurred: 0, blur() { this.blurred++; this.onblur?.(); } });
  const parts = Object.fromEntries(['cage-tools', 'cage-crease-field', 'cage-crease', 'cage-tool-loop', 'cage-tool-extrude', 'cage-tool-inset', 'cage-slide-field', 'cage-slide'].map(id => [`#${id}`, element(id)]));
  const heard = {};
  globalThis.document = { activeElement: null };
  globalThis.window = { addEventListener(type, listener) { (heard[type] ??= []).push(listener); } };
  const { createCageToolsView } = await load('cage-tools-view');
  const slides = [];
  const show = createCageToolsView({ querySelector: selector => parts[selector] }, () => {}, () => {}, (percent, done) => slides.push([percent, done]));
  const field = parts['#cage-slide-field'], slider = parts['#cage-slide'];
  const edges = slide => ({ part: 'edge', chosen: 1, crease: 0, working: false, tools: [{ tool: 'crease' }, { tool: 'loop' }], ...(slide ? { slide } : {}) });
  // Faces picked: no slider. Edges picked, none chosen: off, saying why.
  show({ part: 'face', chosen: 1, working: false, tools: [{ tool: 'extrude' }, { tool: 'inset' }] });
  assert.equal(field.hidden, true);
  show({ ...edges({ refusal: 'Slide: choose an edge first', sliding: false }), chosen: 0 });
  assert.deepEqual([field.hidden, slider.disabled, field.title], [false, true, 'Slide: choose an edge first']);
  show(edges({ sliding: false }));
  assert.deepEqual([field.hidden, slider.disabled], [false, false]);
  assert.match(field.title, /merged into the one it reached/);
  // Moved: each stand told, not done; the slider is left where the hand has it while the slide is under way.
  slider.value = '30'; slider.oninput();
  show(edges({ sliding: true }));
  slider.value = '62'; slider.oninput();
  show(edges({ sliding: true }));
  assert.deepEqual([slides, slider.value], [[[30, false], [62, false]], '62']);
  // Let go: told, done, once; the slider back at its middle before the handles hear of it, and the focus given up.
  slider.value = '100'; slider.onchange();
  assert.deepEqual([slides.at(-1), slides.length, slider.value, slider.blurred], [[100, true], 3, '0', 1]);
  // Dragged out and back to the middle, the browser tells of no change: the pointer let go anywhere ends the slide,
  // and a change told after it is not a second letting go. A pointer let go while no slide is held is nothing.
  for (const listener of heard.pointerup) listener();
  assert.equal(slides.length, 3);
  slider.value = '40'; slider.oninput(); show(edges({ sliding: true }));
  slider.value = '0'; slider.oninput(); show(edges({ sliding: true }));
  for (const listener of heard.pointerup) listener();
  assert.deepEqual([slides.slice(3), slider.value], [[[40, false], [0, false], [0, true]], '0']);
  slider.onchange();
  assert.equal(slides.length, 6);
  // A pointer taken away by the system, or the focus lost, ends it likewise.
  slider.value = '20'; slider.oninput(); show(edges({ sliding: true }));
  for (const listener of heard.pointercancel) listener();
  slider.value = '25'; slider.oninput(); show(edges({ sliding: true }));
  slider.onblur();
  assert.deepEqual(slides.slice(6), [[20, false], [20, true], [25, false], [25, true]]);
  // A slide that ended under the hand (refused as it began, or put back by Escape): the rest of that hold moves
  // nothing and tells nothing, the slider back at its middle; the next hold slides again.
  slider.value = '-40'; slider.oninput();
  show(edges({ sliding: false }));
  assert.equal(slider.value, '0');
  slider.value = '-55'; slider.oninput();
  for (const listener of heard.pointerup) listener();
  assert.deepEqual([slides.slice(10), slider.value], [[[-40, false]], '0']);
  slider.value = '15'; slider.oninput();
  assert.deepEqual(slides.at(-1), [15, false]);
  show(edges({ sliding: true })); slider.onchange();
  // Home, End and the page keys, which would send it to an end at one press, are not taken; the arrows are.
  const pressed = key => { let prevented = false; slider.onkeydown({ key, preventDefault() { prevented = true; } }); return prevented; };
  assert.deepEqual(['Home', 'End', 'PageUp', 'PageDown', 'ArrowLeft', 'ArrowRight'].map(pressed), [true, true, true, true, false, false]);
  // While its merge is made the slider is off.
  show(edges({ sliding: true, refusal: 'A tool is at work' }));
  assert.deepEqual([slider.disabled, field.title], [true, 'A tool is at work']);
  // Where the page has no Slide (no call given), no slider.
  const bare = createCageToolsView({ querySelector: selector => parts[selector] }, () => {}, () => {});
  bare(edges({ sliding: false }));
  assert.equal(field.hidden, true);
  delete globalThis.window;
});

test('a slide\'s refusals in Esper\'s words: pinned points, and a loop whose rails part at a corner; the rest as any tool\'s', () => {
  assert.equal(cageSlideWords('Unpin a selected control to slide it.'), 'These points are pinned, and stay where they are');
  assert.match(cageSlideWords('The side rails change at a corner or pole. End the selection there or choose a regular loop.'), /^This loop cannot slide: at one of its corners the cage's edges part ways/);
  for (const said of ['This cell would collapse.', 'The selection branches. Select one continuous edge chain or loop.', CAGE_MERGE_PART]) assert.equal(cageSlideWords(said), cageRefusalWords(said));
});
