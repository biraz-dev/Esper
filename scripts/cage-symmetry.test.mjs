import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';
import { apart } from './cage-apart.mjs';

// Symmetry on a Cage (src/cage-symmetry.ts, docs/cage-in-esper.md "Symmetry"; the owner, 30 December: "Selecting a polygon
// on side and doing a transform as well as extrusion command should let you do two extrudes."): each point's twin across
// a middle plane of the cage, and its edges' and faces'; a move of one side carried out on the other; and what the cage
// helper makes of a tool, a slide and a merge on both sides. The gestures, what is lit and what is said are in
// scripts/cage-handles.test.mjs, the Inspector's row at the end of this file.

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageTwins, cageMirror, cageOpenedTwins, cageTwinned, cageTwinParts, cageAxisOf, cageSide, cageLedParts, cageAhead, cageOneSided, cageMirrored, CAGE_AXES } = await load('cage-symmetry');
const { cageOuterEdges, cageOuterFaces, cagePartKey } = await load('cage-parts');
const { cageForm } = await load('cage-forms');
const { cageEditOf, cageSlid, cageSlideMeets, CAGE_SLIDE_ACROSS } = await load('cage-tools');
const { CAGE_MERGE_PART } = await load('cage-merge');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
const FORMS = ['curl', 'box', 'handle', 'horns'], refusal = run => { try { run(); return null; } catch (error) { return error.message; } };
const far = (a, b) => Math.hypot(...a.map((value, k) => value - b[k]));
/** Where `at` is mirrored. */
const over = (at, { axis, at: plane }) => at.map((value, k) => k === CAGE_AXES.indexOf(axis) ? 2 * plane - value : value);
/** The largest coordinate of a cage less its smallest: its size, near enough. */
const size = record => Math.max(...record.verts.flat()) - Math.min(...record.verts.flat());
/** How far the points of `record` that have a twin are from where it is mirrored, the farthest, as a share of the size. */
const uneven = (record, mirror) => Math.max(0, ...record.verts.map((at, id) => mirror.twins[id] >= 0 ? far(at, over(record.verts[mirror.twins[id]], mirror)) : 0)) / size(record);
/** Each has its twin, and is that one's: or none. */
const mutual = twins => Array.from(twins).every((twin, id) => twin < 0 || twins[twin] === id);
const noise = seed => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 * 2 - 1; };

// Seen failing on: a twin with no whole face to prove it; nearness of half an edge or a whole one, or none; the plane at the
// middle of the box whenever that gives one twin more; the axis chosen by the points alone; the first axis, and not the last used.
test('each point of the starting forms has its twin across the planes they are alike on, and each edge and face: each the other\'s, at the mirrored place; what lies on the plane is its own', () => {
  const found = FORMS.map(name => CAGE_AXES.map(axis => {
    const record = cageForm(name), mirror = cageMirror(record, axis), faces = cageTwinParts(record, 'face', mirror.twins), edges = cageTwinParts(record, 'edge', mirror.twins);
    // (Across Z the horned form is alike only in part: its shoulders lie a little askew.)
    assert.ok(mutual(mirror.twins) && mutual(faces) && mutual(edges) && uneven(record, mirror) < (name === 'horns' && axis === 'z' ? .04 : 1e-9) && mirror.at === 0, `${name} ${axis}`);
    assert.equal(cageTwinParts(record, 'point', mirror.twins), mirror.twins);
    record.verts.forEach((at, id) => { if (mirror.twins[id] === id) assert.ok(Math.abs(at[CAGE_AXES.indexOf(axis)]) < 1e-9 * size(record)); });
    for (const [part, of, all] of [['face', faces, cageOuterFaces(record)], ['edge', edges, cageOuterEdges(record)]]) all.forEach((ids, item) => {
      if (of[item] >= 0) assert.equal(cagePartKey(all[of[item]]), cagePartKey(ids.map(id => mirror.twins[id])), `${name} ${axis}: ${part} ${item}`);
    });
    return [cageTwinned(mirror), cageTwinned({ twins: faces })];
  }));
  assert.deepEqual(FORMS.map(name => [cageForm(name).verts.length, cageOuterFaces(cageForm(name)).length]), [[40, 38], [8, 6], [56, 54], [52, 50]]);
  // (The handle is joined across below and open above: every point has its twin there, and six faces have none.)
  assert.deepEqual(found, [[[0, 0], [0, 0], [40, 38]], [[8, 6], [8, 6], [8, 6]], [[56, 54], [56, 48], [56, 54]], [[52, 50], [0, 0], [16, 10]]]);
  // The plane it starts with: the one last used, unless another gives more a twin.
  assert.deepEqual(FORMS.map(name => cageAxisOf(cageForm(name))), ['z', 'x', 'x', 'x']);
  assert.deepEqual(['x', 'y', 'z'].map(now => cageAxisOf(cageForm('box'), now)), ['x', 'y', 'z']);
  assert.deepEqual(['y', 'z'].map(now => cageAxisOf(cageForm('handle'), now)), ['x', 'z']);
});

/** The horned form, whose two sides across X are built as two, with a Loop cut on one side alone (`edge`). */
const horns = cageForm('horns'), sideX = cageMirror(horns, 'x');
const edgesX = cageTwinParts(horns, 'edge', sideX.twins), facesX = cageTwinParts(horns, 'face', sideX.twins);
/** The points that have no twin. */
const lone = twins => Array.from(twins).flatMap((twin, id) => twin < 0 ? [id] : []);

// Seen failing on: the very place asked for; nearness told by the one point's edges and not by both's.
test('a side nudged a little is still the other\'s twin, and one point pulled well out is not, nor a loop that the other side lacks: they alone', () => {
  // Every point of one side, by up to a tenth of the shortest edge each way.
  const shortest = Math.min(...cageOuterEdges(horns).map(([a, b]) => far(horns.verts[a], horns.verts[b]))), draw = noise(7);
  const nudged = { ...horns, verts: horns.verts.map(at => at[0] > .01 ? at.map(value => value + .1 * shortest * draw()) : at) };
  const moved = nudged.verts.filter((at, id) => at !== horns.verts[id]).length, about = cageMirror(nudged, 'x');
  assert.equal(moved, 26); assert.deepEqual(Array.from(about.twins), Array.from(sideX.twins)); assert.ok(uneven(nudged, about) > .005, 'and they do lie unevenly');
  // One corner of a horn's end pulled out by twice its edge: it and its twin are no longer one another's, and every other
  // point still has its own; the faces with that corner have none.
  const tip = horns.verts.reduce((best, at, id) => at[0] > .01 && at[1] > horns.verts[best][1] ? id : best, horns.verts.findIndex(at => at[0] > .01));
  const out = { ...horns, verts: horns.verts.map((at, id) => id === tip ? [at[0] + 2 * shortest, at[1] + shortest, at[2]] : at) }, { twins } = cageMirror(out, 'x');
  assert.deepEqual(lone(twins), [tip, sideX.twins[tip]].sort((a, b) => a - b));
  assert.deepEqual(lone(cageTwinParts(out, 'face', twins)), cageOuterFaces(horns).flatMap((ids, item) => ids.includes(tip) || ids.includes(sideX.twins[tip]) ? [item] : []));
  // A loop on one side alone: its own points have no twin, wherever along the limb it lies; every other has.
  let cuts = 0;
  cageOuterEdges(horns).forEach((_, edge) => {
    if (edgesX[edge] < 0 || edgesX[edge] === edge) return;
    let one; try { one = builder.edit(horns, cageEditOf(horns, 'loop', [edge])).model; } catch { return; }
    const count = horns.verts.length, fresh = one.verts.map((_, id) => id).slice(count);
    if (fresh.some(id => one.verts[id][0] > .01) && fresh.some(id => one.verts[id][0] < -.01)) return;
    cuts++;
    for (const share of [.05, .3, .5, .8, .97]) {
      const ends = cageOuterEdges(horns).filter(ids => ids.length), slid = { ...one, verts: one.verts.map((at, id) => { if (id < count) return at; const between = ends.find(([a, b]) => far(at, horns.verts[a].map((value, k) => (value + horns.verts[b][k]) / 2)) < 1e-9); return between ? horns.verts[between[0]].map((value, k) => value + share * (horns.verts[between[1]][k] - value)) : at; }) };
      const { twins: left } = cageMirror(slid, 'x');
      assert.ok(mutual(left)); assert.deepEqual(lone(left), fresh, `edge ${edge} at ${share}`);
    }
  });
  assert.ok(cuts > 20, `${cuts} loops on one side`);
});

// Seen failing on: the pairs begun from the first point, whichever it is (a box with a lower corner brought to its twin in the
// middle: that corner was taken for its own, and its right side pulled with Shift went alone; the second review of 30 December);
// a point in the plane paired with itself before the other that lies there (a side brought to its twin could not be pulled away
// again). Of the cells just opened: a new point's twin told by where it lies; the new points of a face that has no twin given
// one; two faces side by side told apart where they share a point.
test('points brought to their twins in the middle are still each other\'s, and so are those of cells just opened beside them: each cell has a cell for its twin', () => {
  let met = 0, opened = 0;
  for (const [form, axis, step] of [['box', 'x', 1], ['box', 'y', 1], ['handle', 'x', 7], ['horns', 'x', 7], ['curl', 'z', 7]]) {
    const record = cageForm(form), k = CAGE_AXES.indexOf(axis), { twins } = cageMirror(record, axis), faces = cageOuterFaces(record), across = cageTwinParts(record, 'face', twins);
    for (const parts of [record.verts.map((_, id) => [id]), cageOuterEdges(record), faces]) for (let item = 0; item < parts.length; item += step) {
      const ids = parts[item]; if (!ids.every(id => twins[id] >= 0) || ids.every(id => twins[id] === id)) continue;
      const brought = new Set(ids.flatMap(id => [id, twins[id]])), now = { ...record, verts: record.verts.map((at, id) => brought.has(id) ? at.map((value, a) => a === k ? 0 : value) : at), freeform: true };
      assert.deepEqual(Array.from(cageTwins(now, axis)), Array.from(twins), `${form} ${axis}: ${ids} in the middle`); met++;
      // A face that holds one of them, and its twin, just opened; and with it the next face beside it that has a twin.
      const one = faces.findIndex((face, f) => across[f] >= 0 && across[f] !== f && face.some(id => ids.includes(id))); if (one < 0) continue;
      const two = faces.findIndex((face, f) => f !== one && f !== across[one] && across[f] >= 0 && across[f] !== f && face.filter(id => faces[one].includes(id)).length === 2);
      for (const list of [[one], ...(two < 0 ? [] : [[two, one]])]) {
        const asked = [...new Set(list.flatMap(f => [f, across[f]]))].sort((a, b) => a - b); let edited; try { edited = builder.edit(now, { kind: 'open', faces: asked.map(f => [...faces[f]]) }); } catch { continue; }
        const { model } = edited, found = cageOpenedTwins(now, twins, asked, edited), known = new Set(model.cells.map(cagePartKey));
        assert.ok(mutual(found) && Array.from(found).every(twin => twin >= 0) && model.cells.every(cell => known.has(cagePartKey(cell.map(id => found[id])))) && uneven(model, { axis, at: 0, twins: found }) < 1e-9, `${form} ${axis}: ${ids} in the middle, ${asked} opened`);
        assert.deepEqual(Array.from(found).slice(0, twins.length), Array.from(twins));
        // (Their places and the cage's edges alone tell the same.)
        assert.deepEqual(Array.from(cageTwins(model, axis)), Array.from(found), `${form} ${axis}: ${ids} in the middle, ${asked} opened, by their places`); opened++;
      }
    }
  }
  assert.ok(met > 60 && opened > 60, `${met} brought in, ${opened} opened`);
  // A face across the plane scaled to nothing, as a tip is made: four points, two pairs of them, in one place.
  let tips = 0;
  for (const [form, axis] of [['box', 'x'], ['box', 'y'], ['box', 'z'], ['handle', 'x'], ['horns', 'x'], ['curl', 'z']]) {
    const record = cageForm(form), { twins } = cageMirror(record, axis), across = cageTwinParts(record, 'face', twins);
    cageOuterFaces(record).forEach((ids, item) => {
      if (across[item] !== item || ids.some(id => twins[id] === id)) return;
      const middle = [0, 1, 2].map(k => ids.reduce((sum, id) => sum + record.verts[id][k], 0) / 4), tip = { ...record, verts: record.verts.map((at, id) => ids.includes(id) ? [...middle] : at), freeform: true };
      assert.deepEqual(Array.from(cageTwins(tip, axis)), Array.from(twins), `${form} ${axis}: face ${item} a tip`); tips++;
    });
  }
  assert.ok(tips > 12, `${tips} tips`);
  // Points in one place beside the plane too, and a tip in it between them: it is from those beside it that the edges tell whose is whose.
  const own = Array.from(cageTwins(cageForm('box'), 'z')), gathered = groups => { const box = cageForm('box'); for (const [ids, at] of groups) for (const id of ids) box.verts[id] = [...at]; return { ...box, freeform: true }; };
  for (const groups of [[[[0, 2], [-.72, 0, -.72]], [[4, 6], [-.72, 0, .72]], [[1, 3, 7, 5], [.72, 0, 0]]], [[[2, 3], [0, .72, -.72]], [[6, 7], [0, .72, .72]], [[0, 1, 5, 4], [0, -.72, 0]]]]) assert.deepEqual(Array.from(cageTwins(gathered(groups), 'z')), own, JSON.stringify(groups));
  // One corner of a horn's end pulled aside: the faces with it have no twin. Opened beside one that has, only their shared new points have one.
  const tip = horns.verts.reduce((best, at, id) => at[0] > .01 && at[1] > horns.verts[best][1] ? id : best, horns.verts.findIndex(at => at[0] > .01)), out = { ...horns, verts: horns.verts.map((at, id) => id === tip ? at.map(value => value + .2) : at) };
  const { twins } = cageMirror(out, 'x'), faces = cageOuterFaces(out), across = cageTwinParts(out, 'face', twins); let shared = 0;
  assert.equal(twins[tip], -1);
  faces.forEach((bare, f) => { if (!bare.includes(tip)) return; faces.forEach((face, g) => {
    if (across[g] < 0 || across[g] === g || face.filter(id => bare.includes(id)).length !== 2) return;
    const asked = [f, g, across[g]].sort((a, b) => a - b); let edited; try { edited = builder.edit(out, { kind: 'open', faces: asked.map(item => [...faces[item]]) }); } catch { return; }
    const found = cageOpenedTwins(out, twins, asked, edited), source = new Map(edited.opened.map(({ cap, source: from }) => [cap, from]));
    assert.ok(mutual(found)); for (const { cap, source: from } of edited.opened) { const has = face.includes(from) || faces[across[g]].includes(from); assert.equal(found[cap] >= 0, has, `${from}`); if (has) assert.equal(source.get(found[cap]), twins[from]); }
    shared++;
  }); });
  assert.ok(shared > 1, `${shared} beside one without`);
  // One side cut round and the other not: a face there, and what was its twin, have corners that are each other's still. Opened both, their new
  // points are nobody's: each goes with its own face.
  let halved = 0;
  for (const [form, axis] of [['horns', 'x'], ['handle', 'x'], ['curl', 'z']]) {
    const plain = cageForm(form), of = cageTwinParts(plain, 'face', cageTwins(plain, axis)), k = CAGE_AXES.indexOf(axis), all = cageOuterFaces(plain);
    all.forEach((ids, item) => {
      if (of[item] < 0 || of[item] === item || !ids.every(id => plain.verts[id][k] > 1e-6)) return;
      const cut = builder.edit(plain, { kind: 'loop', edge: [Math.min(ids[0], ids[1]), Math.max(ids[0], ids[1])], at: .3 }).model, { twins } = cageMirror(cut, axis), faces = cageOuterFaces(cut), across = cageTwinParts(cut, 'face', twins), whole = faces.findIndex(face => cagePartKey(face) === cagePartKey(all[of[item]]));
      const half = faces.findIndex((face, f) => across[f] < 0 && face.some(id => faces[whole]?.includes(twins[id]))); if (whole < 0 || half < 0 || across[whole] >= 0) return;
      const asked = [half, whole].sort((a, b) => a - b); let edited; try { edited = builder.edit(cut, { kind: 'open', faces: asked.map(f => [...faces[f]]) }); } catch { return; }
      const found = cageOpenedTwins(cut, twins, asked, edited); assert.ok(edited.opened.every(({ cap }) => found[cap] === -1), `${form}: ${half} and ${whole}`); halved++;
    });
  }
  assert.ok(halved > 4, `${halved} halved`);
});

// Seen failing on: nearness by the shortest edge alone (a face nudged by 2 mm and pulled by 6 lost its twin, and so did the
// corners it left: the review of 30 December); nearness before the cage's edges, or from pairs that not every face at them
// agrees on (nudged by 2 and pulled by 2, its old corners took the other side's new ones for theirs); a farther twin taken
// with no neighbour that has one, or with a face at it that has none (a loop of one side's, for the other side's end); one
// of a pair let go of and the other not (the foot of what one side alone has pulled out).
test('a face nudged on one side and then pulled with its twin keeps every twin, however short the pull; what one side alone has is nobody\'s, and at its foot each point has its own still', () => {
  const count = { pulled: 0, alone: 0, looped: 0, taken: 0 };
  for (const [form, axis] of [['horns', 'x'], ['handle', 'x'], ['curl', 'z']]) {
    const record = cageForm(form), k = CAGE_AXES.indexOf(axis), twins = cageTwins(record, axis), faces = cageOuterFaces(record), across = cageTwinParts(record, 'face', twins);
    // (A pulled face's new corners have its own sides alone, and the pull's depth, to be judged by.)
    const longest = (ids, i) => Math.max(far(record.verts[ids[i]], record.verts[ids[(i + 1) % 4]]), far(record.verts[ids[i]], record.verts[ids[(i + 3) % 4]])), one = faces.map((_, f) => f).filter(f => across[f] >= 0 && across[f] !== f && faces[f].every(id => record.verts[id][k] > 1e-6));
    /** The faces `list` pulled by `depth` (mm), each end point along its own first step, a twin's in the mirror of it; and the points of the first, both ends, nudged by `nudge`, or straight out by as much. */
    const pulled = (list, depth, nudge) => {
      const { model, opened } = builder.edit(record, { kind: 'open', faces: list.map(f => [...faces[f]]) }), truth = cageTwins(model, axis), way = new Map(opened.map(({ source, cap, step }) => [source, { cap, unit: step.map(value => value / Math.hypot(...step)) }])), verts = model.verts.map(place => [...place]);
      const go = (id, by) => { verts[id] = verts[id].map((value, a) => value + by[a]); };
      for (const id of faces[list[0]]) {
        const { cap, unit } = way.get(id), by = unit.map(value => value * depth / 25), off = Array.isArray(nudge) ? nudge.map(value => value / 25) : unit.map(value => value * nudge / 25);
        go(cap, by); if (list.length > 1) go(way.get(twins[id]).cap, by.map((value, a) => a === k ? -value : value));
        go(id, off); go(cap, off);
      }
      return { model: { ...model, verts }, truth };
    };
    for (const f of one) {
      if ([f, across[f]].some(item => faces[item].some((_, i) => 2.1 / 25 > .25 * longest(faces[item], i)))) continue;
      for (const [depth, nudge] of [[6, [0, 2, 0]], [3, [1.2, 0, 1.6]], [2, 2], [2.2, 2]]) {
        const { model, truth } = pulled([f, across[f]], depth, nudge); assert.ok(Array.from(truth).every(twin => twin >= 0));
        assert.deepEqual(Array.from(cageTwins(model, axis)), Array.from(truth), `${form}, face ${f}: nudged by ${nudge}, pulled by ${depth}`); count.pulled++;
      }
      // One side alone pulled out, or cut round near its end: the points there were keep their twins, and the new have none.
      for (const depth of [.3, 2, 8]) { assert.deepEqual(Array.from(cageTwins(pulled([f], depth, 0).model, axis)), [...twins, -1, -1, -1, -1], `${form}, face ${f} alone by ${depth}`); count.alone++; }
      const [a, b] = faces[f], cut = builder.edit(record, { kind: 'loop', edge: a < b ? [a, b] : [b, a], at: .1 }).model;
      for (const nudge of [0, 1.5]) {
        const verts = cut.verts.map((place, id) => nudge && faces[f].includes(id) ? place.map((value, axis) => value + (axis === 1 ? nudge / 25 : 0)) : place), found = cageTwins({ ...cut, verts }, axis), ring = cageTwins(cut, axis);
        for (let id = 0; id < verts.length; id++) { const truth = id < twins.length ? twins[id] : ring[id] >= twins.length ? ring[id] : -1; assert.ok(found[id] === truth || found[id] < 0, `${form}, face ${f}: point ${id} has ${found[id]} and not ${truth}`); if (found[id] >= 0) count.taken++; }
        count.looped++;
      }
    }
  }
  assert.ok(count.pulled > 60 && count.alone > 45 && count.looped > 30 && count.taken > 1200, JSON.stringify(count));
  // Borders within borders, the innermost no wider than the nudge of all of them: never one corner for the next one's, also
  // with one border more above. (That one goes through to the middle, where its inner corners are their own twins.)
  let rings = cageForm('box'), ends = [1, -1].map(side => cageOuterFaces(rings).find(ids => ids.every(id => side * rings.verts[id][1] > 0))), judged = 0;
  for (const amount of [.35, .5, .5, .4]) { const { model, chosen } = builder.edit(rings, { kind: 'inset', faces: ends, amount }); rings = model; ends = chosen; }
  const truth = cageTwins(rings, 'y'), top = rings.verts.map((_, id) => id).filter(id => id >= 8 && rings.verts[id][1] > 0), pull = builder.edit(rings, { kind: 'inset', faces: [ends[0]], amount: .5 }).model;
  assert.ok(Array.from(truth).every(twin => twin >= 0));
  for (const cage of [rings, pull]) for (const way of [[1, 0, 0], [0, 0, 1], [.7, 0, .7], [-.6, .5, .6]]) for (const nudge of [.8, 1.5, 3]) {
    const plain = cageTwins(cage, 'y'), found = cageTwins({ ...cage, verts: cage.verts.map((at, id) => top.includes(id) ? at.map((value, k) => value + way[k] * nudge / 25) : at) }, 'y');
    Array.from(found).forEach((twin, id) => { if (twin >= 0) { assert.equal(twin, truth[id] ?? (plain[id] >= truth.length ? plain[id] : -1), `point ${id} nudged by ${nudge} along ${way}`); judged++; } });
    if (cage === rings) assert.ok(found.every(twin => twin >= 0), `nudged by ${nudge} along ${way}`);
  }
  assert.ok(judged > 400, `${judged} judged`);
  // And borders in the corners of borders, one of them on one side alone: a cage that a random search of 1,800 came to, where
  // a ring that no neighbour holds to its own goes to the next one's, all its faces agreeing.
  let corners = cageForm('box'); const border = (faces, amount) => { corners = builder.edit(corners, { kind: 'inset', faces, amount }).model; };
  border([[0, 1, 5, 4], [2, 6, 7, 3]], .6); border([[12, 13, 5, 4], [14, 6, 7, 15]], .22); border([[17, 13, 5, 21], [19, 23, 7, 15]], .46);
  const alike = cageTwins(corners, 'y'); border([[2, 10, 11, 3]], .23); const all = cageTwins(corners, 'y'), above = [2, 3, 6, 7, 10, 11, 14, 15, 18, 19, 22, 23, 26, 27, 30, 31];
  const askew = cageTwins({ ...corners, verts: corners.verts.map((at, id) => above.includes(id) ? at.map((value, k) => value + [-.0368, -.0092, -.0488][k]) : at) }, 'y');
  askew.forEach((twin, id) => assert.ok(twin < 0 || twin === (id < alike.length ? alike[id] : all[id]), `point ${id} has ${twin}`)); assert.ok(cageTwinned({ twins: askew }) >= 4, `${cageTwinned({ twins: askew })} have one`);
});

// Seen failing on: the nearest or the first taken, whatever the cage's edges say.
test('cells just opened for a pull lie on the faces they left: each new point still has the new one across as its twin', () => {
  const face = facesX.findIndex((twin, item) => twin > item), faces = [face, facesX[face]].map(item => [...cageOuterFaces(horns)[item]]);
  const { model, opened, chosen } = builder.edit(horns, { kind: 'open', faces }), { twins } = cageMirror(model, 'x');
  assert.equal(opened.length, 8); assert.equal(cageTwinned({ twins }), 60);
  for (const { source, cap } of opened) { assert.ok(twins[cap] >= horns.verts.length, `${cap} has ${twins[cap]}`); assert.equal(opened.find(each => each.cap === twins[cap]).source, twins[source]); }
  // (And the end faces come back in the order asked, which is how the page knows whose is whose.)
  assert.deepEqual(chosen.map(ids => cagePartKey(ids.map(id => opened.find(each => each.cap === id).source))), faces.map(cagePartKey));
  assert.equal(cagePartKey(chosen[0].map(id => twins[id])), cagePartKey(chosen[1]));
  // Whatever the points' numbers: here each new one of the left side has that of the point it left, and that one its.
  const swap = new Map(opened.filter(({ source }) => horns.verts[source][0] < 0).flatMap(({ source, cap }) => [[source, cap], [cap, source]])), now = id => swap.get(id) ?? id;
  assert.equal(swap.size, 8);
  const { twins: anew } = cageMirror({ ...model, cells: model.cells.map(cell => cell.map(now)), verts: model.verts.map((_, id) => model.verts[now(id)]) }, 'x');
  assert.deepEqual(model.verts.map((_, id) => anew[now(id)]), Array.from(twins).map(now));
});

// Seen failing on: the plane always at the middle of the space, or always at that of the box; the plane that most points
// share looked for without the others each alone on it counted, or taken for a half of the cage; one that lies on it counted
// for more than two mirrored in it; the middle of the box asked to give three quarters a twin as well.
test('the plane is the middle of the Cage\'s own space; a cage whose points were all moved aside has it at the middle of its box, and one side pulled out does not shift it', () => {
  const aside = { ...horns, verts: horns.verts.map(([x, y, z]) => [x + 1.7, y, z]) }, mirror = cageMirror(aside, 'x');
  assert.ok(Math.abs(mirror.at - 1.7) < 1e-12); assert.equal(cageTwinned(mirror), 52); assert.ok(uneven(aside, mirror) < 1e-9);
  const longest = horns.verts.reduce((best, at, id) => at[0] > horns.verts[best][0] ? id : best, 0), pulled = { ...horns, verts: horns.verts.map((at, id) => id === longest ? [at[0] + 3, at[1], at[2]] : at) };
  assert.equal(cageMirror(pulled, 'x').at, 0); assert.equal(cageTwinned(cageMirror(pulled, 'x')), 50);
  // Moved aside, and one point pulled out as well, by anything from a little to a lot: the point and its twin alone.
  for (const far of [.2, .5, 3]) for (const by of [1.7, -.4]) {
    const both = { ...pulled, verts: horns.verts.map((at, id) => [at[0] + by + (id === longest ? far : 0), at[1], at[2]]) }, about = cageMirror(both, 'x');
    assert.ok(Math.abs(about.at - by) < 1e-6, `${far} out, moved ${by}: the plane at ${about.at}`); assert.equal(cageTwinned(about), 50);
  }
  // A box has eight points: one corner out, six of them have a twin, and that is three quarters.
  const eight = cageForm('box');
  for (const by of [.4, -.7]) for (let corner = 0; corner < 8; corner++) for (const way of [[.7, 0, 0], [.5, .6, 0]]) {
    const six = { ...eight, verts: eight.verts.map((at, id) => at.map((value, k) => value + (k ? 0 : by) + (id === corner ? way[k] * Math.sign(eight.verts[corner][k]) : 0))) }, about = cageMirror(six, 'x');
    assert.ok(Math.abs(about.at - by) < 1e-6 && cageTwinned(about) === 6, `moved ${by}, corner ${corner} by ${way}: ${cageTwinned(about)} about ${about.at}`);
  }
  // One half pulled about, every point by itself: the other half is alike about its own middle, and that is no plane of the Cage.
  const box = cageForm('box'), cut = builder.edit(box, { kind: 'loop', edge: [...cageOuterEdges(box).find(([a, b]) => Math.abs(box.verts[a][0] - box.verts[b][0]) > .1)], at: .5 }).model;
  const half = { ...cut, verts: cut.verts.map((at, id) => at[0] > .1 ? at.map((value, k) => value + (k === id % 3 ? .6 * Math.sign(value) : 0)) : at) };
  assert.deepEqual([cageMirror(half, 'x').at, cageTwinned(cageMirror(half, 'x'))], [0, 4]);
  // Three layers of points, moved aside and one corner out: more of them are mirrored in the plane half way to the next layer,
  // unless those that lie in the middle layer count for it too.
  for (const by of [.8, -.8]) for (const side of [1, -1]) {
    const corner = cut.verts.findIndex(at => side * at[0] > .1), one = { ...cut, verts: cut.verts.map((at, id) => [at[0] + by + (id === corner ? .5 * side : 0), at[1], at[2]]) }, about = cageMirror(one, 'x');
    assert.ok(Math.abs(about.at - by) < 1e-6, `moved ${by}, the corner ${side}: the plane at ${about.at}`); assert.equal(cageTwinned(about), 10);
  }
  // A box with an Inset and a Loop cut (24 points), moved aside: whichever one is out, the others keep theirs; and with three
  // of them out, 17 do, about the middle of the box they fill.
  const inset = builder.edit(box, { kind: 'inset', faces: [[...cageOuterFaces(box)[0]]], amount: .25 }).model, more = builder.edit(inset, { kind: 'loop', edge: [...cageOuterEdges(inset)[0]], at: .5 }).model, apartBy = (ids, over, by, push) => ({ ...more, freeform: true, verts: more.verts.map((at, id) => at.map((value, k) => value + (k === over ? by : 0) + (ids.includes(id) ? push[(k - over + 3) % 3] : 0))) });
  assert.equal(more.verts.length, 24); let one = 0;
  for (const by of [.4, -.6]) {
    for (const axis of CAGE_AXES) if (cageTwinned(cageMirror(more, axis)) === 24) for (let id = 0; id < 24; id++) { const about = cageMirror(apartBy([id], CAGE_AXES.indexOf(axis), by, [.3, .2, .1]), axis); assert.ok(Math.abs(about.at - by) < .1 && cageTwinned(about) >= 22, `${axis}, ${id} out, moved ${by}: ${cageTwinned(about)} about ${about.at}`); one++; }
    const three = cageMirror(apartBy([19, 2, 14], 2, by, [.1, .6, .3]), 'z'); assert.ok(Math.abs(three.at - by) < 1e-6, `${three.at}`); assert.equal(cageTwinned(three), 17);
  }
  assert.ok(one >= 96, `${one} tried`);
  // Nothing alike anywhere: no twins, and the plane where it was. A cage of no points is one too.
  const draw = noise(11), bent = { ...horns, verts: horns.verts.map(at => at.map(value => value + .3 * draw())) };
  assert.deepEqual(CAGE_AXES.map(axis => { const { at, twins } = cageMirror(bent, axis); return [at, cageTwinned({ twins })]; }), [[0, 0], [0, 0], [0, 0]]);
  assert.deepEqual([cageMirror({ cells: [], verts: [] }, 'y').at, cageAxisOf({ cells: [], verts: [] }, 'y')], [0, 'y']);
});

/** The record with `ids` moved, each by what `by` gives for it. */
const pushed = (record, ids, by) => { const verts = record.verts.slice(); for (const id of ids) verts[id] = verts[id].map((value, k) => value + by(id)[k]); return { ...record, verts, freeform: true }; };
/** How far each point has gone, those that have not left out. */
const gone = (before, after) => Object.fromEntries(after.verts.flatMap((at, id) => { const way = at.map((value, k) => Math.round(1e9 * (value - before.verts[id][k])) / 1e9 || 0); return way.some(Boolean) ? [[id, way]] : []; }));
const shares = of => id => of[id] ?? 0;
// A face of the right side, and its twin. (The four points it stands on are pinned, as the form comes.)
const free = ids => !ids.some(id => horns.pins.includes(id));
const right = facesX.findIndex((twin, item) => twin >= 0 && free(cageOuterFaces(horns)[item]) && cageOuterFaces(horns)[item].every(id => horns.verts[id][0] > .01)), left = facesX[right];
const [mine, theirs] = [right, left].map(item => cageOuterFaces(horns)[item]);

// Seen failing on: the side of the first; the side told by the middle of the space; a side for a face across the plane; none
// for one of two twins that both lie in the plane.
test('the hand\'s side is that of the part chosen or grabbed last that lies on a side; parts across the plane have none', () => {
  assert.deepEqual([[right], [left], [right, left], [left, right], [right, right]].map(items => cageSide(horns, 'face', items, sideX)), [1, -1, -1, 1, 1]);
  const across = facesX.findIndex((twin, item) => twin === item), edge = cageOuterEdges(horns).findIndex(ids => cagePartKey(ids) === cagePartKey(mine.slice(0, 2)));
  assert.ok(across >= 0);
  assert.deepEqual([[], [across], [across, across], [left, across], [right, across]].map(items => cageSide(horns, 'face', items, sideX)), [0, 0, 0, -1, 1]);
  assert.deepEqual([cageSide(horns, 'point', [mine[0]], sideX), cageSide(horns, 'point', [theirs[0]], sideX), cageSide(horns, 'edge', [edge], sideX), cageSide(horns, 'edge', [edgesX[edge]], sideX)], [1, -1, 1, -1]);
  // By the plane, wherever that is: a cage whose points all lie to one side of its own middle has two sides still. And a
  // face across it has none, though its middle be nudged a little off.
  const aside = { ...horns, verts: horns.verts.map(([x, y, z]) => [x + 9, y, z]) }, plane = cageMirror(aside, 'x');
  assert.deepEqual([[right], [left], [across]].map(items => cageSide(aside, 'face', items, plane)), [1, -1, 0]);
  const nose = cageOuterFaces(horns)[across], nudged = { ...horns, verts: horns.verts.map((at, id) => nose.includes(id) ? [at[0] + .01, at[1], at[2]] : at) }, about = cageMirror(nudged, 'x');
  assert.equal(cageTwinParts(nudged, 'face', about.twins)[across], across); assert.equal(cageSide(nudged, 'face', [across], about), 0);
  // Of twins both chosen the hand has the one on its own side; and one alone, or across the plane, whatever its side.
  assert.deepEqual([[right, left], [left, right], [right], [left, across], [across, left, right]].map(items => cageLedParts(horns, 'face', items, sideX)), [[left], [right], [right], [left, across], [across, right]]);
  assert.deepEqual(cageLedParts(horns, 'face', [right, left], sideX, 1), [right]);
});

// Seen failing on: the mean of the two, as before (half as far as the hand); both the hand's way; one chosen left on its own side,
// the other going with what is chosen beside it; the hand always on the right one's side, so that the left could not be chosen.
test('two twins brought together in the plane are two still: the one the hand has goes with it all the way, and the other mirrors it', () => {
  const a = mine[0], b = sideX.twins[a], met = { ...horns, verts: horns.verts.map((at, id) => id === a || id === b ? [0, at[1], at[2]] : at) }, mirror = cageMirror(met, 'x'), way = [.32, .24, .16];
  assert.deepEqual([mirror.twins[a], mirror.twins[b], met.verts[a].join()], [b, a, met.verts[b].join()], 'in one place, and each the other\'s twin');
  for (const id of [a, b]) {
    const side = cageSide(met, 'point', [id], mirror); assert.equal(side, id === a ? 1 : -1); assert.deepEqual(cageOneSided(met, 'point', [id], mirror), [id], 'chosen by itself it stays the one');
    assert.deepEqual(gone(met, cageMirrored(met, pushed(met, [id], () => way), mirror, shares({ [id]: 1 }), side)), { [id]: way, [mirror.twins[id]]: [-.32, .24, .16] });
  }
  // Both chosen: they part, one this way and one that, and not stay together.
  const side = cageSide(met, 'point', [a, b], mirror), both = gone(met, cageMirrored(met, pushed(met, [a, b], () => way), mirror, shares({ [a]: 1, [b]: 1 }), side));
  assert.deepEqual([both[a], both[b]].map(at => at[0]).sort((x, y) => x - y), [-.32, .32]); assert.deepEqual(cageLedParts(met, 'point', [a, b], mirror).length, 1);
  // One of them chosen with something else, last, on the other side: it comes over to that side, as any part does.
  const [c, d] = [mine[1], sideX.twins[mine[1]]];
  assert.deepEqual([[b, c], [a, c], [a, d], [b, d], [a, b, c]].map(items => cageOneSided(met, 'point', items, mirror)), [[a, c], [a, c], [b, d], [b, d], [a, b, c]]);
});

// Seen failing on: which of two in one place leads told by their own numbers (an edge of the horns parts, one end with the
// hand and the other against it); its side told through a point of the middle, which leads to both sides alike (the Open
// handle, bottom to top: the lower one led for the upper); told part by part, as the numbers of the parts have it.
test('an edge or a face brought to its twin in the middle goes whole from there, on the side that the Cage\'s edges lead to, whichever way round the points are numbered', () => {
  const count = { edge: 0, face: 0, own: 0, odd: 0, back: 0 };
  for (const [form, axis] of [['horns', 'x'], ['handle', 'x'], ['handle', 'y'], ['handle', 'z'], ['curl', 'z']]) for (const turned of [false, true]) {
    // (`turned`: the points numbered from the last to the first.)
    const first = cageForm(form), n = first.verts.length, plain = turned ? { ...first, verts: [...first.verts].reverse(), cells: first.cells.map(cell => cell.map(id => n - 1 - id)), pins: (first.pins ?? []).map(id => n - 1 - id) } : first, k = CAGE_AXES.indexOf(axis), { twins } = cageMirror(plain, axis);
    for (const part of ['edge', 'face']) (part === 'edge' ? cageOuterEdges(plain) : cageOuterFaces(plain)).forEach((ids, item) => {
      // (The Open handle has a bar across at the bottom and none at the top.)
      if (cageTwinParts(plain, part, twins)[item] < 0 || !ids.every(id => twins[id] >= 0 && twins[id] !== id && plain.verts[id][k] > 1e-6 && !plain.pins?.includes(id) && !plain.pins?.includes(twins[id]))) return;
      const both = [...ids, ...ids.map(id => twins[id])], met = { ...plain, freeform: true, verts: plain.verts.map((at, id) => both.includes(id) ? at.map((value, axis) => axis === k ? 0 : value) : at) }, mirror = cageMirror(met, axis); delete met.frozen;
      if (both.some(id => mirror.twins[id] !== twins[id])) return;
      const ahead = cageAhead(met, mirror); assert.ok(ids.every(id => ahead(id) > 0 && ahead(twins[id]) < 0), `${form}, ${axis}, ${part} ${item}${turned ? ', numbered backwards' : ''}: ${both.map(id => Math.sign(ahead(id)))}`);
      for (const side of [1, -1]) {
        const way = [.2, .3, .1], now = gone(met, cageMirrored(met, pushed(met, both, () => way), mirror, shares(Object.fromEntries(both.map(id => [id, 1]))), side)), over = way.map((value, axis) => axis === k ? -value : value);
        assert.deepEqual(now, Object.fromEntries(both.map((id, i) => [id, i < ids.length === side > 0 ? way : over])), `${form}, ${axis}, ${part} ${item}, side ${side}`);
      }
      const of = cageTwinParts(met, part, mirror.twins); for (const list of [[item, of[item]], [of[item], item]]) assert.deepEqual([1, -1].map(side => cageLedParts(met, part, list, mirror, side)), [[item], [of[item]]]);
      count[part]++; if (Array.from(twins).some((twin, id) => twin === id)) count.own++; if (new Set(ids.map(id => Math.sign(twins[id] - id))).size > 1) count.odd++; if (ids.every(id => twins[id] < id)) count.back++;
    });
  }
  assert.ok(count.edge > 150 && count.face > 60 && count.own > 20 && count.odd > 8 && count.back > 40, JSON.stringify(count));
});

// Seen failing on: no flip across the plane; the place mirrored, and not the move; new places, or a new record, where nothing
// has moved.
test('a move of one side is done on the other in the mirror, each twin from where it stands; nothing else moves', () => {
  // (On a cage whose left side lies a little askew: the twin goes as far as its other, and not to the mirrored place.)
  const askew = pushed(horns, theirs.slice(0, 2), () => [.01, -.02, .015]), mirror = cageMirror(askew, 'x'), way = [.4, .3, -.2];
  assert.equal(cageTwinned(mirror), 52);
  const after = pushed(askew, mine, () => way), kept = JSON.stringify(after), both = cageMirrored(askew, after, mirror, shares(Object.fromEntries(mine.map(id => [id, 1]))), 1);
  assert.deepEqual(gone(askew, both), Object.fromEntries([...mine.map(id => [id, way]), ...theirs.map(id => [id, [-.4, .3, -.2]])]));
  assert.equal(JSON.stringify(after), kept, 'the record handed over is left as it was');
  both.verts.forEach((at, id) => { if (![...mine, ...theirs].includes(id)) assert.equal(at, askew.verts[id]); });
  assert.deepEqual([both.freeform, both.cells], [true, askew.cells]);
  assert.equal(cageMirrored(askew, askew, mirror, shares({}), 1), askew, 'nothing moved: the record itself');
});

// Seen failing on: the hand's side ignored; the shares ignored; no allowance for two that are nearly alike, or too much.
test('of a pair the one with the larger share of the move leads, and of two with as much the one on the hand\'s side, for each pair alike', () => {
  const whole = of => shares(Object.fromEntries([...mine, ...theirs].map(id => [id, of(id)]))), way = [.4, .3, -.2], over = [-.4, .3, -.2];
  // Both faces chosen, and the gizmo takes both the same way: the side the hand is on goes with it, the other mirrors it.
  const after = pushed(horns, [...mine, ...theirs], () => way), told = side => gone(horns, cageMirrored(horns, after, sideX, whole(() => 1), side));
  assert.deepEqual(told(1), Object.fromEntries([...mine.map(id => [id, way]), ...theirs.map(id => [id, over])]));
  assert.deepEqual(told(-1), Object.fromEntries([...mine.map(id => [id, over]), ...theirs.map(id => [id, way])]));
  // Nearly as much, by how finely a surface is measured: still by the side.
  assert.deepEqual(gone(horns, cageMirrored(horns, after, sideX, whole(id => mine.includes(id) ? .97 : 1), 1)), told(1));
  // A soft selection that reaches across the plane: whatever the hand's side, a point goes as the one of the two that
  // was nearer to what is chosen. Here the left side has more of the move at two of the four, the right at the others.
  const strong = [...mine.slice(0, 2), ...mine.slice(2).map(id => sideX.twins[id])], share = id => strong.includes(id) ? .8 : .3;
  const soft = pushed(horns, [...mine, ...theirs], id => way.map(value => share(id) * value)), out = [1, -1].map(side => gone(horns, cageMirrored(horns, soft, sideX, whole(share), side)));
  assert.deepEqual(out[0], out[1]);
  for (const id of strong) { assert.deepEqual(out[0][id], [.32, .24, -.16]); assert.deepEqual(out[0][sideX.twins[id]], [-.32, .24, -.16]); }
  // (A tenth more is more: the side the hand is on does not decide it.)
  const tenth = id => strong.includes(id) ? .5 : .45, close = [1, -1].map(side => gone(horns, cageMirrored(horns, pushed(horns, [...mine, ...theirs], id => way.map(value => tenth(id) * value)), sideX, whole(tenth), side)));
  assert.deepEqual(close[0], close[1]); for (const id of strong) assert.deepEqual(close[0][id], way.map(value => .5 * value));
});

// Seen failing on: a point on the plane let go; one side leading where there is none.
test('a point on the plane stays on it, and where all that is chosen lies across it each pair does the mean of its two moves', () => {
  const handle = cageForm('handle'), mirror = cageMirror(handle, 'y'), own = Array.from(mirror.twins).flatMap((twin, id) => twin === id ? [id] : []);
  assert.ok(own.length > 6);
  const one = shares(Object.fromEntries(own.map(id => [id, 1])));
  for (const side of [1, -1, 0]) assert.deepEqual(gone(handle, cageMirrored(handle, pushed(handle, own, () => [.1, .2, .3]), mirror, one, side)), Object.fromEntries(own.map(id => [id, [.1, 0, .3]])));
  // A face across the plane: up and away together; sideways not at all; and drawn apart, still drawn apart.
  const across = cageOuterFaces(horns)[facesX.findIndex((twin, item) => twin === item && free(cageOuterFaces(horns)[item]))], all = shares(Object.fromEntries(across.map(id => [id, 1])));
  const told = by => gone(horns, cageMirrored(horns, pushed(horns, across, by), sideX, all, 0));
  assert.deepEqual(told(() => [.3, .1, .2]), Object.fromEntries(across.map(id => [id, [0, .1, .2]])));
  assert.deepEqual(told(id => [.2 * Math.sign(horns.verts[id][0]), 0, 0]), Object.fromEntries(across.map(id => [id, [.2 * Math.sign(horns.verts[id][0]), 0, 0]])));
});

// Seen failing on: the point left where it was, as before; let past the plane; let go farther from it; the plane taken for the
// middle of the space.
test('a point a little beside the plane, its own twin all the same, can be brought onto it, and goes no farther to either side', () => {
  const handle = cageForm('handle'), id = Array.from(cageMirror(handle, 'y').twins).findIndex((twin, each) => twin === each);
  for (const aside of [0, 2.5]) for (const off of [.01, -.01]) {
    const beside = { ...handle, verts: handle.verts.map((at, each) => [at[0], at[1] + aside + (each === id ? off : 0), at[2]]) }, mirror = cageMirror(beside, 'y');
    assert.equal(mirror.twins[id], id); assert.ok(Math.abs(mirror.at - aside) < 1e-9);
    // Brought on: just so (a number typed), past it, half the way; and away from it.
    const to = by => cageMirrored(beside, pushed(beside, [id], () => [.1, by, .3]), mirror, shares({ [id]: 1 }), 0).verts[id][1] - mirror.at;
    assert.deepEqual([-off, -8 * off, -.5 * off, 5 * off, 0].map(by => Math.round(1e9 * to(by)) / 1e9), [0, 0, off / 2, off, off]);
  }
});

// Seen failing on: both halves led, as before; the points that the two faces share held as well.
test('a face across the plane chosen beside an ear stays there while the ear and its twin go their two ways; but for the points it shares with them', () => {
  const across = cageOuterFaces(horns)[facesX.findIndex((twin, item) => twin === item && free(cageOuterFaces(horns)[item]))], way = [.3, .1, .2], every = [...new Set([...across, ...mine])];
  const told = level => gone(horns, cageMirrored(horns, pushed(horns, every, () => way), sideX, shares(Object.fromEntries(every.map(id => [id, 1]))), 1, level));
  const out = told(new Set(across.filter(id => !mine.includes(id))));
  for (const id of mine) assert.deepEqual([out[id], out[sideX.twins[id]]], [way, [-.3, .1, .2]]);
  const own = across.filter(id => !mine.includes(id) && !theirs.includes(id)); assert.ok(own.length >= 2);
  for (const id of own) assert.deepEqual(out[id], [0, .1, .2]);
  assert.ok(own.some(id => told(undefined)[id][0] !== 0), 'without being told, it is drawn wide');
});

// Seen failing on: pins ignored; the pinned one's twin going the hand's way, or held where neither side leads; a share below
// zero taken for a share.
test('a pinned point is moved by no twin, and its twin stays with it where the pinned one leads; one that moves alone (a share below zero) is moved by none and moves none', () => {
  const after = pushed(horns, mine, () => [.4, .3, -.2]), one = Object.fromEntries(mine.map(id => [id, 1])), [a, b, c, d] = mine;
  const pinned = { ...horns, pins: [...horns.pins, sideX.twins[a], b] };
  // (The pinned one of the hand's own stands where it did already: cage-edit.ts moves none.)
  const held = { ...pushed(horns, [a, c, d], () => [.4, .3, -.2]), pins: pinned.pins };
  assert.deepEqual(gone(pinned, cageMirrored(pinned, held, sideX, shares(one), 1)), { ...Object.fromEntries([a, c, d].map(id => [id, [.4, .3, -.2]])), ...Object.fromEntries([c, d].map(id => [sideX.twins[id], [-.4, .3, -.2]])) });
  // Both sides chosen, one corner on the right pinned. The hand on the right: on the left that corner's twin stays too, and
  // does not go the hand's way, against the rest of its face. The hand on the left: it goes with the hand.
  const others = mine.map(id => sideX.twins[id]), way = [.4, .3, -.2], over = [-.4, .3, -.2], half = { ...horns, pins: [...horns.pins, b] }, all = { ...pushed(horns, [a, c, d, ...others], () => way), pins: half.pins }, both = shares(Object.fromEntries([...mine, ...others].map(id => [id, 1])));
  assert.deepEqual(gone(half, cageMirrored(half, all, sideX, both, 1)), Object.fromEntries([a, c, d].flatMap(id => [[id, way], [sideX.twins[id], over]])));
  assert.deepEqual(gone(half, cageMirrored(half, all, sideX, both, -1)), Object.fromEntries([...[a, c, d].map(id => [id, over]), ...others.map(id => [id, way])]));
  // No side leading: each pair does its mean, and the pinned one's twin goes as the hand has it.
  assert.deepEqual(gone(half, cageMirrored(half, all, sideX, both, 0))[sideX.twins[b]], way);
  assert.deepEqual(gone(horns, cageMirrored(horns, after, sideX, shares({ ...one, [a]: -1, [sideX.twins[b]]: -1 }), 1)), { ...Object.fromEntries(mine.map(id => [id, [.4, .3, -.2]])), ...Object.fromEntries([c, d].map(id => [sideX.twins[id], [-.4, .3, -.2]])) });
});

/** An edit's new faces or edges by their own points, and whether the first half are the second half's twins, one by one. */
const twinsChosen = (edited, mirror) => { const half = edited.chosen.length / 2; return edited.chosen.slice(0, half).every((ids, i) => cagePartKey(ids.map(id => mirror.twins[id])) === cagePartKey(edited.chosen[half + i])); };

test('Extrude and Inset on a face and its twin give a cage alike on both sides, the new faces in the order asked, on every face of the starting forms that has a twin', () => {
  const taken = {};
  for (const [form, axis] of [['curl', 'z'], ['handle', 'x'], ['horns', 'x']]) for (const tool of ['extrude', 'inset']) {
    const record = cageForm(form), faces = cageTwinParts(record, 'face', cageMirror(record, axis).twins);
    const count = { made: 0, joined: 0, refused: 0 };
    faces.forEach((twin, item) => {
      if (twin <= item) return;
      const words = [[item, twin], [twin, item]].map(items => {
        let edited; try { edited = builder.edit(record, cageEditOf(record, tool, items)); } catch (error) { return error.message; }
        const mirror = cageMirror(edited.model, axis);
        assert.equal(cageTwinned(mirror), edited.model.verts.length, `${form} ${tool} ${items}: every point has a twin`);
        assert.ok(uneven(edited.model, mirror) < 1e-6, `${form} ${tool} ${items}: alike`);
        // (Where a new cell meets a facing part, the lab joins them and gives back the walls of the join.)
        if (edited.joined) return 'joined';
        assert.equal(edited.chosen.length, 2); assert.ok(twinsChosen(edited, mirror), `${form} ${tool} ${items}: the second face is the first's twin`);
        const at = edited.chosen.map(ids => Math.sign(ids.reduce((sum, id) => sum + edited.model.verts[id][CAGE_AXES.indexOf(axis)], 0))), was = items.map(each => Math.sign(cageOuterFaces(record)[each].reduce((sum, id) => sum + record.verts[id][CAGE_AXES.indexOf(axis)], 0)));
        assert.deepEqual(at, was, `${form} ${tool} ${items}: each on its own side`);
        return '';
      });
      assert.equal(words[0], words[1], 'taken or refused, whichever is asked first');
      count[words[0] === 'joined' ? 'joined' : words[0] ? 'refused' : 'made']++;
    });
    taken[`${form} ${tool}`] = count;
  }
  assert.deepEqual(taken, { 'curl extrude': { made: 9, joined: 0, refused: 0 }, 'curl inset': { made: 9, joined: 0, refused: 0 }, 'handle extrude': { made: 24, joined: 1, refused: 0 },
    'handle inset': { made: 25, joined: 0, refused: 0 }, 'horns extrude': { made: 22, joined: 0, refused: 0 }, 'horns inset': { made: 22, joined: 0, refused: 0 } });
});

// Seen failing on: a second ring always cut, also where the first went round through the twin; none; both given back.
test('a Loop cut with a twin cuts a ring on both sides and gives back the one asked for; a ring that goes round through the twin is cut once', () => {
  const taken = {};
  // (Every edge of two forms, and every fourth of the others: about 25 ms a cut.)
  for (const [form, axis, every] of [['box', 'x', 1], ['curl', 'z', 4], ['handle', 'x', 4], ['horns', 'x', 1]]) {
    const record = cageForm(form), edges = cageTwinParts(record, 'edge', cageMirror(record, axis).twins), count = { both: 0, once: 0, refused: 0 };
    edges.forEach((twin, item) => {
      if (twin <= item || item % every) return;
      let one, both; try { one = builder.edit(record, cageEditOf(record, 'loop', [item])); } catch { one = null; }
      try { both = builder.edit(record, cageEditOf(record, 'loop', [item, twin])); } catch { both = null; }
      if (!one || !both) { count.refused++; return; }
      const mirror = cageMirror(both.model, axis), through = cageMirror(one.model, axis);
      assert.equal(cageTwinned(mirror), both.model.verts.length, `${form} ${item}`); assert.ok(uneven(both.model, mirror) < 1e-6, `${form} ${item}`);
      // (The ring asked for: as many edges as it has by itself, and more where the other crosses it.)
      const own = one.chosen.map(ids => ids.map(id => one.model.verts[id]));
      assert.ok(both.chosen.length >= own.length && both.chosen.every(ids => ids.every(id => id >= record.verts.length)));
      if (cageTwinned(through) === one.model.verts.length) { count.once++; assert.deepEqual(both.model.verts, one.model.verts); assert.deepEqual(both.chosen, one.chosen); return; }
      count.both++;
      assert.ok(both.model.verts.length > one.model.verts.length);
      // The ring across the edge asked for, and not its twin's: a point of it stands at the middle of that edge, and none at
      // the middle of the other.
      const at = [item, twin].map(edge => { const [a, b] = cageOuterEdges(record)[edge].map(id => record.verts[id]), middle = a.map((value, k) => (value + b[k]) / 2); return both.chosen.some(ids => ids.some(id => far(both.model.verts[id], middle) < 1e-6)); });
      assert.deepEqual(at, [true, false], `${form} ${item}: its own ring`);
    });
    taken[form] = count;
  }
  assert.deepEqual(taken, { box: { both: 0, once: 4, refused: 0 }, curl: { both: 0, once: 10, refused: 0 }, handle: { both: 6, once: 7, refused: 0 }, horns: { both: 20, once: 27, refused: 0 } });
});

/** Every loop of `record` that slides, once each: an edge of it, and what the helper answers with Symmetry on. */
function loopsOf(record, mirror) {
  const seen = new Set(), found = [];
  for (const edge of cageOuterEdges(record)) {
    let alone; try { alone = builder.edit(record, { kind: 'slide', edges: [edge] }); } catch { continue; }
    const key = alone.edges.map(cagePartKey).sort().join(); if (seen.has(key)) continue;
    seen.add(key);
    let both, said = ''; try { both = builder.edit(record, { kind: 'slide', edges: [edge], twins: Array.from(mirror.twins) }); } catch (error) { said = error.message; }
    // (Its twin's loop is this pair again.)
    if (both?.both) seen.add(alone.edges.map(ids => cagePartKey(ids.map(id => mirror.twins[id]))).sort().join());
    found.push({ alone, both, said });
  }
  return found;
}

// Seen failing on: the twin's rails left out; its rails without asking the engine for its own plan of them; a loop that is its
// own twin slid twice; one whose sides go opposite ways taken.
test('a slide with Symmetry takes the loop\'s twin along in the mirror, on every loop of the starting forms that slides: a loop that is its own twin alone, one that crosses the middle not at all, and one whose twin points are no loop alone', () => {
  const taken = {};
  for (const [form, axis] of [['box', 'x'], ['curl', 'z'], ['handle', 'x'], ['handle', 'y'], ['horns', 'x']]) {
    const record = cageForm(form), mirror = cageMirror(record, axis), count = { both: 0, own: 0, alone: 0, across: 0 };
    for (const { alone, both, said } of loopsOf(record, mirror)) {
      if (said) { assert.equal(said, CAGE_SLIDE_ACROSS); count.across++; continue; }
      assert.deepEqual([both.edges, both.rails.slice(0, alone.rails.length)], [alone.edges, alone.rails], 'the loop itself slides as it does alone');
      const own = alone.rails.every(([, id]) => alone.rails.some(rail => rail[1] === mirror.twins[id]));
      if (!both.both) { count[own ? 'own' : 'alone']++; assert.equal(both.rails.length, alone.rails.length); if (!own) continue; }
      else { count.both++; assert.deepEqual(both.rails.slice(alone.rails.length), alone.rails.map(rail => rail.map(id => mirror.twins[id]))); }
      for (const percent of [40, -90]) {
        const slid = cageSlid(record, both.rails, percent);
        assert.equal(slid.verts.filter((at, id) => at !== record.verts[id]).length, both.rails.length);
        assert.ok(uneven(slid, mirror) < 1e-6, `${form} ${axis}, ${alone.edges.length} edges at ${percent}`);
      }
    }
    taken[`${form} ${axis}`] = count;
  }
  assert.deepEqual(taken, { 'box x': { both: 4, own: 4, alone: 0, across: 0 }, 'curl z': { both: 4, own: 12, alone: 0, across: 0 }, 'handle x': { both: 22, own: 4, alone: 0, across: 0 },
    'handle y': { both: 8, own: 8, alone: 22, across: 2 }, 'horns x': { both: 14, own: 4, alone: 0, across: 0 } });
});

// Seen failing on: both taken out at once; the twin's left out; the first one's edges given back by their numbers from before
// the second went; and, of what is told beforehand: nothing told, the loop's own end alone looked at, the two ends taken for
// one another.
test('a loop and its twin are merged each into the next there: the cage alike on both sides, the form as it was; and the ends at which a loop cannot be merged are told with its rails', () => {
  const taken = {};
  // (Run over all, 30 December: every loop of the four forms, plain and cut once more, came out as the two merged by hand
  // one after the other do, to a fiftieth of a grid step.)
  for (const [form, axis] of [['handle', 'y'], ['horns', 'x']]) {
    const record = cageForm(form), mirror = cageMirror(record, axis), before = builder.build(record), rows = [], refused = {};
    for (const { alone, both } of loopsOf(record, mirror)) if (both?.both) for (const side of [1, -1]) {
      const stops = !!both.stops?.includes(side);
      let merged; try { merged = builder.edit(record, { kind: 'merge', edges: both.edges, side, twins: Array.from(mirror.twins) }); }
      catch (error) { const said = error.message.split(' · ')[0]; refused[said] = (refused[said] ?? 0) + 1; assert.ok(stops, `${form}: refused, and not told so`); continue; }
      assert.ok(!stops, `${form}: told that it cannot be, and it was`);
      const now = cageMirror(merged.model, axis);
      assert.equal(merged.model.verts.length, record.verts.length - 2 * alone.rails.length); assert.equal(cageTwinned(now), merged.model.verts.length);
      assert.ok(uneven(merged.model, now) < 1e-6);
      // What is given back is the loop that this one went into, not its twin's.
      const single = builder.edit(record, { kind: 'merge', edges: both.edges, side }), told = ({ chosen, model }) => chosen.map(ids => ids.map(id => model.verts[id].map(value => value.toFixed(6)).join()).join(' to '));
      assert.deepEqual(told(merged), told(single), `${form} ${axis}`); assert.ok(merged.chosen.length && merged.merged);
      rows.push(apart(before, builder.build(merged.model)));
    }
    assert.ok(rows.every(row => row.count >= 100), 'every form was measured');
    for (const row of rows) assert.ok(row.most < 3 && row.mean < .1, `${form}: ${row.most.toFixed(2)} at most, ${row.mean.toFixed(3)} on average`);
    taken[`${form} ${axis}`] = [rows.length, rows.filter(row => row.most < .25).length, refused];
  }
  const part = CAGE_MERGE_PART.split(' · ')[0];
  assert.deepEqual(taken, { 'handle y': [4, 0, { [part]: 12 }], 'horns x': [9, 8, { [part]: 19 }] });
  // With a cell more on one side alone, a loop that could be merged by itself has a twin that could not: told with its rails too.
  // (Of 190,000 loops of random cages, 30 December, 45 were so; and in none did a part of a loop alone meet its twin, which
  // the helper refuses all the same: CAGE_MERGE_TWINS.)
  const plain = cageForm('handle'), one = builder.edit(plain, cageEditOf(plain, 'extrude', [5])).model, mirror = cageMirror(one, 'y'), twins = Array.from(mirror.twins);
  const slid = (edge, more = {}) => { try { return builder.edit(one, { kind: 'slide', edges: [edge], ...more }); } catch { return null; } };
  const held = cageOuterEdges(one).flatMap(edge => { const both = slid(edge, { twins }), alone = slid(edge); return both?.both ? [1, -1].filter(side => both.stops?.includes(side) && !alone.stops?.includes(side)).map(side => ({ edges: both.edges, side })) : []; }); assert.ok(held.length > 0);
  for (const { edges, side } of held) { assert.ok(refusal(() => builder.edit(one, { kind: 'merge', edges, side, twins }))); assert.equal(refusal(() => builder.edit(one, { kind: 'merge', edges, side })), null); }
});

// Seen failing on: the merge asked once, of a cage held to sound cells because no hand has moved it (the second review of 30
// December: refused in the words for a fold, on a cage made by the tools alone).
test('a merge refused on a cage that no hand has moved is tried again with its folds let be, the form as it was', () => {
  let record = horns;
  for (const [kind, item] of [['loop', 38], ['extrude', 51]]) {
    const { twins } = cageMirror(record, 'x'), part = kind === 'loop' ? 'edge' : 'face', list = kind === 'loop' ? cageOuterEdges(record) : cageOuterFaces(record), twin = cageTwinParts(record, part, twins)[item]; assert.ok(twin >= 0 && twin !== item);
    record = builder.edit(record, kind === 'loop' ? { kind, edge: [...list[item]], at: .5, twin: [...list[twin]] } : { kind, faces: [[...list[item]], [...list[twin]]] }).model;
  }
  assert.ok(!record.freeform); const { twins } = cageMirror(record, 'x'), edges = cageOuterEdges(record), before = builder.build(record);
  for (const [edge, side] of [[58, -1], [102, 1]]) for (const both of [{}, { twins: Array.from(twins) }]) {
    const asked = { kind: 'merge', edges: [[...edges[edge]]], side, ...both }, { model, merged } = builder.edit(record, asked); assert.ok(merged && model.verts.length < record.verts.length);
    const { most } = apart(before, builder.build(model)); assert.ok(most < 2, `edge ${edge}: ${most} steps`);
  }
  // Where nothing lies on that side at all it is refused all the same, as on one that a hand has moved.
  const box = cageForm('box'); assert.equal(refusal(() => builder.edit(box, { kind: 'merge', edges: [[...cageOuterEdges(box)[0]]], side: 1 })), refusal(() => builder.edit({ ...box, freeform: true }, { kind: 'merge', edges: [[...cageOuterEdges(box)[0]]], side: 1 })));
});

/** `record` with a ring cut across its longest edge along `axis`, `at` of the way along it. */
const ringed = (record, axis, at) => {
  const k = CAGE_AXES.indexOf(axis), long = ([a, b]) => Math.abs(record.verts[a][k] - record.verts[b][k]), edge = cageOuterEdges(record).reduce((best, each) => long(each) > long(best) + 1e-9 ? each : best);
  return builder.edit(record, { kind: 'loop', edge: [...edge], at }).model;
};
// Seen failing on: the pose of before (each goes all the way to where the other was); half the way for every loop; the one
// merged into where the other stands; the surface laid as for that; half of the layer taken by the one side alone. (Cutting
// a ring between the two and merging both into that comes out the same, but for a cage that has no room for the ring.)
test('a loop with nothing between it and its twin goes to the middle and no farther; let go there the two are one loop in the middle, the form as near what it was as after a merge by hand', () => {
  const box = cageForm('box'), rows = [];
  for (const [name, record, axis, loop] of [['handle', cageForm('handle'), 'x', 4], ...CAGE_AXES.map(axis => [`box in three along ${axis}`, ringed(ringed(box, axis, 1 / 3), axis, .5), axis, 4])]) {
    const mirror = cageMirror(record, axis), twins = Array.from(mirror.twins), k = CAGE_AXES.indexOf(axis), before = builder.build(record);
    const meeting = loopsOf(record, mirror).flatMap(({ both }) => both?.both ? [1, -1].filter(side => cageSlideMeets(both.rails, side) && !both.stops?.includes(side)).map(side => ({ both, side })) : []);
    assert.equal(meeting.length, 1, name);
    const [{ both, side }] = meeting; assert.equal(both.edges.length, loop); assert.equal(cageSlideMeets(both.rails, -side), false, 'the other way it goes to another loop');
    for (const percent of [30, 50, 60, 95, 100]) {
      const slid = cageSlid(record, both.rails, side * percent), share = Math.min(95, percent) / 100;
      for (const [, id] of both.rails) assert.ok(Math.abs(slid.verts[id][k] - (1 - share) * record.verts[id][k]) < 1e-9, `${name} at ${percent}: ${slid.verts[id][k]} from ${record.verts[id][k]}`);
      const [, id] = both.rails[0], back = cageSlid(record, both.rails, -side * percent), next = record.verts[both.rails[0][side > 0 ? 0 : 2]];
      assert.ok(far(back.verts[id], record.verts[id].map((value, i) => value + share * (next[i] - value))) < 1e-9, 'the other way all of the way');
    }
    const merged = builder.edit(record, { kind: 'merge', edges: both.edges, side, twins }), now = cageMirror(merged.model, axis);
    assert.deepEqual([merged.model.verts.length, merged.chosen.length, cageTwinned(now)], [record.verts.length - loop, loop, merged.model.verts.length], name);
    assert.ok(merged.chosen.flat().every(id => now.twins[id] === id && Math.abs(merged.model.verts[id][k]) < 1e-9), 'the one chosen lies in the middle');
    const byHand = builder.edit(record, { kind: 'merge', edges: both.edges, side }), [way, hand] = [merged, byHand].map(({ model }) => apart(before, builder.build(model)));
    assert.ok(way.count >= 100 && way.most < hand.most + .02 && way.mean < hand.mean + .02, `${name}: ${way.most.toFixed(3)} and ${way.mean.toFixed(4)}, by hand ${hand.most.toFixed(3)} and ${hand.mean.toFixed(4)}`);
    rows.push(name);
  }
  assert.equal(rows.length, 4);
  // A cage so full that one more ring would take it past the most it holds: it has none too many before nor after.
  const full = [['x', 1 / 3], ['x', .5], ['y', .5], ['y', .5], ['y', .5], ['z', .2], ['z', .25], ['z', 1 / 3], ['z', .5]].reduce((record, [axis, at]) => ringed(record, axis, at), box), mirror = cageMirror(full, 'x');
  assert.equal(full.cells.length, 60);
  const { both } = loopsOf(full, mirror).find(({ both }) => both?.both && [1, -1].some(side => cageSlideMeets(both.rails, side) && !both.stops?.includes(side))), side = cageSlideMeets(both.rails, 1) ? 1 : -1;
  assert.equal(refusal(() => builder.edit(full, { kind: 'loop', edge: [both.rails[0][1], both.rails[0][side > 0 ? 2 : 0]], at: .5 })), 'This loop exceeds the 64-cell limit.');
  assert.equal(builder.edit(full, { kind: 'merge', edges: both.edges, side, twins: Array.from(mirror.twins) }).model.cells.length, 40);
});

// Seen failing on: the loop with a lone corner beside it slid off the plane by itself, as before; so where every corner beside it is
// alone; and a ring round a limb refused for a neighbour that has no twin.
test('a loop that lies in the middle does not leave it, whatever lies beside it; a ring that only crosses the middle slides also where a point beside it has no twin', () => {
  const box = cageForm('box'), cut = ringed(box, 'x', .5), middle = cageOuterEdges(cut).find(ids => ids.every(id => Math.abs(cut.verts[id][0]) < 1e-9));
  const slide = (record, edge, axis) => refusal(() => builder.edit(record, { kind: 'slide', edges: [[...edge]], twins: Array.from(cageMirror(record, axis).twins) }));
  assert.equal(slide(cut, middle, 'x'), CAGE_SLIDE_ACROSS);
  // One corner of the box pulled well out, and all of those on the right each by itself.
  const right = cut.verts.flatMap((at, id) => at[0] > .1 ? [id] : []), out = list => ({ ...cut, verts: cut.verts.map((at, id) => list.includes(id) ? at.map((value, k) => value + (k === id % 3 ? .6 : 0) * (value > 0 ? 1 : -1)) : at) });
  for (const [list, lost] of [[right.slice(0, 1), 2], [right, 8]]) {
    const record = out(list), { twins, at } = cageMirror(record, 'x');
    assert.deepEqual([lone(twins).length, middle.every(id => twins[id] === id), at], [lost, true, 0]); assert.equal(slide(record, middle, 'x'), CAGE_SLIDE_ACROSS);
  }
  // The box cut in four along Y and once in the middle across X: each ring round it has two points in the plane.
  const limb = [['y', .5], ['y', .5], ['y', .5], ['x', .5]].reduce((record, [axis, at]) => ringed(record, axis, at), box), high = [...new Set(limb.verts.map(at => at[1].toFixed(6)))].map(Number).sort((a, b) => a - b);
  const level = y => limb.verts.flatMap((at, id) => Math.abs(at[1] - y) < 1e-6 ? [id] : []), ring = cageOuterEdges(limb).find(ids => ids.every(id => level(high[2]).includes(id)));
  const beside = level(high[1]).find(id => Math.abs(limb.verts[id][0]) < 1e-9), askew = { ...limb, verts: limb.verts.map((at, id) => id === beside ? [at[0] + .3, at[1], at[2]] : at) };
  assert.deepEqual(lone(cageMirror(askew, 'x').twins), [beside]); assert.equal(slide(askew, ring, 'x'), null);
});

test('the Inspector\'s Symmetry row shows the tick, the plane and how many of the parts picked have a twin, and passes each change on', async () => {
  const { createCageSymmetryView } = await load('cage-symmetry-view');
  const parts = Object.fromEntries(['cage-symmetry', 'cage-symmetry-on', 'cage-symmetry-axis', 'cage-symmetry-count'].map(id => [`#${id}`, { id, hidden: false, value: '', checked: false, textContent: '' }]));
  const set = [], show = createCageSymmetryView({ querySelector: selector => parts[selector] }, patch => set.push(patch), () => set.push('done'));
  const [row, on, axis, count] = Object.values(parts), said = state => { show(state); return [row.hidden, on.checked, axis.value, count.textContent]; };
  show(null); assert.equal(row.hidden, true);
  assert.deepEqual(said({ on: false, axis: 'y', part: 'point', twins: 0, of: 52 }), [false, false, 'y', '']);
  assert.deepEqual(said({ on: true, axis: 'x', part: 'face', twins: 50, of: 50 }), [false, true, 'x', 'every face has a twin']);
  assert.deepEqual(said({ on: true, axis: 'z', part: 'point', twins: 16, of: 52 }), [false, true, 'z', '16 of 52 points have a twin']);
  assert.deepEqual(said({ on: true, axis: 'y', part: 'edge', twins: 0, of: 90, better: 'x' }), [false, true, 'y', 'the two sides are not alike · across X they are']);
  assert.deepEqual(said({ on: true, axis: 'y', part: 'edge', twins: 0, of: 90 }), [false, true, 'y', 'the two sides are not alike']);
  // The tick alone keeps the plane to the handles; a plane chosen switches Symmetry on; one that is none does nothing.
  on.checked = true; on.onchange(); on.checked = false; on.onchange();
  axis.value = 'z'; axis.onchange(); axis.value = 'w'; axis.onchange();
  assert.deepEqual(set, [{ on: true }, 'done', { on: false }, 'done', { axis: 'z', on: true }, 'done', 'done']);
  createCageSymmetryView({ querySelector: () => null }, () => {})({ on: true, axis: 'x', part: 'point', twins: 1, of: 1 });
});
