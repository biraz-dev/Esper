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
const { cageTwins, cageMirror, cageTwinned, cageTwinParts, cageAxisOf, cageSide, cageMirrored, CAGE_AXES } = await load('cage-symmetry');
const { cageOuterEdges, cageOuterFaces, cagePartKey } = await load('cage-parts');
const { cageForm } = await load('cage-forms');
const { cageEditOf, cageSlid, CAGE_SLIDE_ACROSS, CAGE_MERGE_TWINS } = await load('cage-tools');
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

// Seen failing on: the plane always at the middle of the space, or always at that of the box.
test('the plane is the middle of the Cage\'s own space; a cage whose points were all moved aside has it at the middle of its box, and one side pulled out does not shift it', () => {
  const aside = { ...horns, verts: horns.verts.map(([x, y, z]) => [x + 1.7, y, z]) }, mirror = cageMirror(aside, 'x');
  assert.ok(Math.abs(mirror.at - 1.7) < 1e-12); assert.equal(cageTwinned(mirror), 52); assert.ok(uneven(aside, mirror) < 1e-9);
  const longest = horns.verts.reduce((best, at, id) => at[0] > horns.verts[best][0] ? id : best, 0), pulled = { ...horns, verts: horns.verts.map((at, id) => id === longest ? [at[0] + 3, at[1], at[2]] : at) };
  assert.equal(cageMirror(pulled, 'x').at, 0); assert.equal(cageTwinned(cageMirror(pulled, 'x')), 50);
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

// Seen failing on: the side of the first; the side told by the middle of the space; a side for a face across the plane.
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

// Seen failing on: the hand's side ignored; the shares ignored; no allowance for two that are nearly alike.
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
// the second went; two loops merged into each other.
test('a loop and its twin are merged each into the next there: the cage alike on both sides, the form as it was, and one that meets its twin in the middle is refused', () => {
  const taken = {};
  // (Run over all, 30 December: every loop of the four forms, plain and cut once more, came out as the two merged by hand
  // one after the other do, to a fiftieth of a grid step.)
  for (const [form, axis] of [['handle', 'y'], ['horns', 'x']]) {
    const record = cageForm(form), mirror = cageMirror(record, axis), before = builder.build(record), rows = [], refused = {};
    for (const { alone, both } of loopsOf(record, mirror)) if (both?.both) for (const side of [1, -1]) {
      let merged; try { merged = builder.edit(record, { kind: 'merge', edges: both.edges, side, twins: Array.from(mirror.twins) }); }
      catch (error) { const said = error.message.split(' · ')[0]; refused[said] = (refused[said] ?? 0) + 1; continue; }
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
  const part = CAGE_MERGE_PART.split(' · ')[0], meet = CAGE_MERGE_TWINS.split(' · ')[0];
  assert.deepEqual(taken, { 'handle y': [4, 0, { [part]: 12 }], 'horns x': [9, 8, { [part]: 16, [meet]: 3 }] });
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
