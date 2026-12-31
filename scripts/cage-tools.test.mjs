import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The Cage's tools (src/cage-tools.ts, docs/cage-in-esper.md "The tools"): Crease on its edges, and Extrude, Inset
// and Loop cut, which the cage helper makes with the lab's own functions (cage-build.ts editedCage). Here: what each
// tool is asked of and asks; the cages the helper gives back on the four starting forms, each of which makes a form,
// saves and opens again; what it refuses, in the lab's words; the helper's queue (cage-requests.ts); and the
// Inspector's row (cage-tools-view.ts). The keys and the Undo steps are in scripts/cage-handles.test.mjs.
//
// Wrong versions each seen failing here (27 December): a crease that keeps the guide, is not held to 0..1, writes a 0,
// or changes the record handed over; Loop cut taken with several edges; an Inset of another share; a key that finds a
// tool of another part; the helper changing the cage handed to it, taking a face between two cells, refusing at 64
// cells where 64 is allowed, or with no limit on points; a Loop cut giving back every edge its ring touches; an edit
// queued behind the settles; the page's own record handed to the maker; a 0 typed in the box read as nothing; a box
// being typed in overwritten; Loop cut shown among a face's tools. For the review's mends (27 December): a join not
// said (never marked, or marked only where nothing came back); a TypeError said as the lab's refusal; a key that leaves
// the stored surface out, or hashes it again at every pose.

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder, cageAnswer, editedCage } = await load('cage-build');
const { loadCageModule } = await load('cage-module');
const { CAGE_TOOLS, CAGE_INSET, CAGE_MOST, cageToolsOf, cageToolFor, cageToolRefusal, cageRefusalWords, cageCreaseOf, cageCreased, cageEditOf, cageChosenAfter } = await load('cage-tools');
const { cageOuterEdges, cageOuterFaces, cagePartKey } = await load('cage-parts');
const { cageForm, CAGE_FORMS } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { createCageRequests } = await load('cage-requests');
const { setCageGridMaker, clearCageGrids, cageEdited, cageKey } = await load('cage-volumes');
const { encodeProject, decodeProject } = await load('project');
const { captureSceneObjects } = await load('scene-state');
const lab = cageLab();
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), lab);
const refusal = run => { try { run(); return null; } catch (error) { return error.message; } };
const text = value => JSON.stringify(value);
const FORMS = CAGE_FORMS.map(form => form.name);

test('each tool has its part and the lab\'s key: Shift+E creases edges and extrudes faces, L cuts a loop, I insets; points have none', () => {
  assert.deepEqual(FORMS, ['curl', 'box', 'handle', 'horns']);
  assert.deepEqual([cageToolsOf('point'), cageToolsOf('edge'), cageToolsOf('face')], [[], ['crease', 'loop'], ['extrude', 'inset']]);
  const keys = ['Shift+E', 'E', 'L', 'Shift+L', 'I', 'Shift+I', null];
  assert.deepEqual(keys.map(key => cageToolFor('edge', key) ?? '-'), ['crease', '-', 'loop', '-', '-', '-', '-']);
  assert.deepEqual(keys.map(key => cageToolFor('face', key) ?? '-'), ['extrude', '-', '-', '-', 'inset', '-', '-']);
  assert.deepEqual(keys.map(key => cageToolFor('point', key) ?? '-'), keys.map(() => '-'));
  assert.deepEqual(Object.values(CAGE_TOOLS).map(tool => tool.name), ['Crease', 'Loop cut', 'Extrude', 'Inset']);
});

test('a tool says what it lacks: its part, something chosen, and for Loop cut one edge alone', () => {
  assert.equal(cageToolRefusal('extrude', 'face', 1), undefined);
  assert.equal(cageToolRefusal('inset', 'face', 3), undefined);
  assert.equal(cageToolRefusal('crease', 'edge', 5), undefined);
  assert.equal(cageToolRefusal('loop', 'edge', 1), undefined);
  assert.equal(cageToolRefusal('loop', 'edge', 2), 'Loop cut cuts across one edge · Choose one edge');
  assert.equal(cageToolRefusal('loop', 'edge', 0), 'Loop cut cuts across one edge · Choose one edge');
  assert.equal(cageToolRefusal('extrude', 'face', 0), 'Extrude: choose one or more faces first');
  assert.equal(cageToolRefusal('crease', 'edge', 0), 'Crease: choose one or more edges first');
  assert.equal(cageToolRefusal('inset', 'edge', 2), 'Inset works on a Cage\'s faces · Press 3 and choose one or more');
  assert.equal(cageToolRefusal('loop', 'point', 1), 'Loop cut works on a Cage\'s edges · Press 2 and choose one');
});

test('a folded cell is said plainly, whatever the lab called it; its other refusals in its own words', () => {
  const plain = 'The cage is folded or squeezed flat here, and the tool cannot follow it · Pull its points apart a little, or choose elsewhere';
  for (const said of ['This cell would fold over.', 'This move would invert a cage corner.', 'This cell would flatten.', 'This cell would collapse.',
    'This move would fold the interior of a cage cell.', 'The new layer would fold. Try a smaller or flatter face region.']) assert.equal(cageRefusalWords(said), plain, said);
  for (const said of ['A cage can have at most 64 cells.', 'Choose faces of the cage\'s outside to extrude.', '']) assert.equal(cageRefusalWords(said), said);
  // (The lab's own list of a cell's faults, which the first four above are: none of them added to or renamed.)
  const source = readFileSync(new URL('../cage/cage.js', import.meta.url), 'utf8');
  for (const said of ['This cell would fold over.', 'This move would invert a cage corner.', 'This cell would flatten.', 'This cell would collapse.',
    'The new layer would fold. Try a smaller or flatter face region.']) assert.ok(source.includes(said) || readFileSync(new URL('../cage/volume.rs', import.meta.url), 'utf8').includes(said), `the lab still says: ${said}`);
});

test('Crease: the chosen edges take a weight from 0 to 1 in a new record, 0 written as none, a frozen guide dropped; nothing changed, the record itself', () => {
  const record = { ...cageForm('box'), frozen: { verts: [[0, 0, 0]] }, detail: { kept: true } }, edges = cageOuterEdges(record);
  const before = text(record), key = e => cagePartKey(edges[e]);
  assert.equal(cageCreaseOf(record, [0, 1]), 0);
  assert.equal(cageCreaseOf(record, []), undefined, 'none chosen');
  const creased = cageCreased(record, [0, 3], 1);
  assert.notEqual(creased, record);
  assert.equal(text(record), before, 'the record handed over is not changed');
  assert.deepEqual(creased.creases, { ...record.creases, [key(0)]: 1, [key(3)]: 1 });
  assert.deepEqual(['frozen' in creased, creased.detail, creased.verts === record.verts], [false, { kept: true }, true], 'the guide dropped, the rest as it was');
  assert.deepEqual([cageCreaseOf(creased, [0, 3]), cageCreaseOf(creased, [0, 1]), cageCreaseOf(creased, [1])], [1, undefined, 0]);
  // Between, and past the ends.
  assert.equal(cageCreased(creased, [0], .5).creases[key(0)], .5);
  assert.equal(cageCreased(record, [0], 7).creases[key(0)], 1);
  assert.equal(cageCreased(record, [0], -3), record, 'below 0 is 0, which it has');
  // 0 takes the crease away, written as none.
  const smooth = cageCreased(creased, [0], 0);
  assert.deepEqual([key(0) in smooth.creases, smooth.creases[key(3)]], [false, 1]);
  // Nothing changed: the record itself, its guide kept.
  assert.equal(cageCreased(creased, [0, 3], 1), creased);
  assert.equal(cageCreased(record, [], 1), record);
  assert.equal(cageCreased(record, [99], 1), record, 'an edge it has not');
  assert.equal(cageCreased(record, [0], NaN), record);
});

test('what a tool asks of the helper: its faces or its edge by their points, an Inset a quarter of the face, a Loop cut half way', () => {
  const record = cageForm('box'), faces = cageOuterFaces(record), edges = cageOuterEdges(record);
  assert.deepEqual(cageEditOf(record, 'extrude', [2, 4]), { kind: 'extrude', faces: [faces[2], faces[4]] });
  assert.deepEqual(cageEditOf(record, 'inset', [1]), { kind: 'inset', faces: [faces[1]], amount: .25 });
  assert.deepEqual(cageEditOf(record, 'loop', [5]), { kind: 'loop', edge: edges[5], at: .5 });
  assert.equal(CAGE_INSET, .25);
  assert.notEqual(cageEditOf(record, 'extrude', [2]).faces[0], faces[2], 'a copy, not the numbering\'s own list');
});

test('Extrude grows a cell out of each chosen face on every starting form, and gives back the new faces; the cage handed over is not touched', () => {
  let judged = 0;
  for (const form of FORMS) {
    const record = cageForm(form), before = text(record), faces = cageOuterFaces(record);
    for (const chosen of [[0], [faces.length - 1], [0, faces.length - 1]]) {
      let edited;
      try { edited = builder.edit(record, cageEditOf(record, 'extrude', chosen)); } catch (error) { assert.fail(`${form} ${chosen}: ${error.message}`); }
      const { model } = edited;
      assert.equal(text(record), before, `${form}: the cage handed over`);
      // (A cell for each; four new points for one face, and for two as few as six, where they share an edge and rise as one.)
      const added = model.verts.length - record.verts.length;
      assert.equal(model.cells.length, record.cells.length + chosen.length, `${form} ${chosen}`);
      assert.ok(chosen.length === 1 ? added === 4 : added >= 6 && added <= 8, `${form} ${chosen}: ${added} new points`);
      assert.deepEqual(['detail' in model, 'frozen' in model], [false, false], 'a plain cage after it');
      // The new faces: as many as were chosen, each of four new points, each of the new cage's outside; the old points where they were.
      assert.equal(edited.part, 'face');
      const after = cageChosenAfter(model, edited), outer = cageOuterFaces(model);
      assert.equal(after.length, chosen.length, `${form} ${chosen}: every new face is of the outside`);
      for (const face of after) assert.ok(outer[face].every(id => id >= record.verts.length), `${form}: a cap of new points`);
      assert.equal(text(model.verts.slice(0, record.verts.length)), text(record.verts));
      // The faces chosen are no longer of the outside: a cell stands on each.
      const keys = new Set(outer.map(cagePartKey));
      for (const face of chosen) assert.equal(keys.has(cagePartKey(faces[face])), false, `${form}: face ${face} is covered`);
      // And it makes a form, with places for its parts.
      const built = builder.build(model);
      assert.ok(built.grid.length > 1000 && built.parts.faces.length > 0, `${form}: a form`);
      judged++;
    }
  }
  assert.equal(judged, 12);
});

test('Inset puts a border inside each chosen face and Loop cut a ring across the chosen edge; the form is held as it was by the pose kept', () => {
  let judged = 0;
  for (const form of FORMS) {
    const record = cageForm(form), before = text(record);
    // Inset: five cells where one face was; the faces within given back.
    const faces = cageOuterFaces(record), inset = builder.edit(record, cageEditOf(record, 'inset', [0, faces.length - 1]));
    assert.equal(text(record), before, form);
    assert.equal(inset.part, 'face');
    assert.ok(inset.model.cells.length > record.cells.length && inset.model.verts.length > record.verts.length, `${form}: cells and points added`);
    const within = cageChosenAfter(inset.model, inset);
    assert.equal(within.length, 2, `${form}: one face within each`);
    for (const face of within) assert.ok(cageOuterFaces(inset.model)[face].every(id => id >= record.verts.length), `${form}: of new points`);
    assert.deepEqual([typeof inset.model.detail, typeof inset.model.frozen], ['object', 'object'], `${form}: the pose before is kept, to hold the form`);
    // Loop cut: a ring of new edges, each between two new points; one more cell at least.
    const edges = cageOuterEdges(record), loop = builder.edit(record, cageEditOf(record, 'loop', [0]));
    assert.equal(text(record), before, form);
    assert.equal(loop.part, 'edge');
    assert.ok(loop.model.cells.length > record.cells.length, `${form}: cells added`);
    const ring = cageChosenAfter(loop.model, loop), after = cageOuterEdges(loop.model);
    assert.ok(ring.length >= 4, `${form}: a ring of ${ring.length}`);
    for (const edge of ring) assert.ok(after[edge].every(id => id >= record.verts.length), `${form}: between new points`);
    // The edge cut is two now: neither end pair is an edge any more.
    assert.equal(after.some(edge => cagePartKey(edge) === cagePartKey(edges[0])), false, `${form}: the edge is cut`);
    const grid = builder.build(record).grid;
    for (const [tool, { model }] of [['Inset', inset], ['Loop cut', loop]]) {
      assert.ok(model.cells.length <= CAGE_MOST.cells && model.verts.length <= CAGE_MOST.verts);
      // The form is held: the grid of the cage after is the grid of the cage before, sample for sample.
      const after = builder.build(model).grid;
      let differ = after.length === grid.length ? 0 : -1;
      if (!differ) for (let i = 0; i < grid.length; i++) if (grid[i] !== after[i]) differ++;
      assert.deepEqual([after.length > 1000, differ], [true, 0], `${form}: ${tool} leaves the form as it was`);
      // A crease after it drops the pose kept, as the lab's does.
      assert.equal('frozen' in cageCreased(model, [0], 1), false);
    }
    judged++;
  }
  assert.equal(judged, 4);
});

test('every face and edge of every starting form takes its tools: none is refused on a cage as it was made', () => {
  const taken = {}, joins = {};
  for (const form of FORMS) {
    const record = cageForm(form), faces = cageOuterFaces(record), edges = cageOuterEdges(record), refused = [], had = record.verts.length;
    const tries = (tool, count) => {
      for (let i = 0; i < count; i++) {
        let edited;
        try { edited = builder.edit(record, cageEditOf(record, tool, [i])); } catch (error) { refused.push(`${tool} ${i}: ${error.message}`); continue; }
        // What is given back is new, every point of it, but for an Extrude that met the cage and was joined to it,
        // which says so.
        const fresh = edited.chosen.length > 0 && edited.chosen.every(ids => ids.every(id => id >= had));
        assert.equal(!!edited.joined, !fresh, `${form} ${tool} ${i}: ${edited.joined ? 'joined' : 'new'}, of ${JSON.stringify(edited.chosen)}`);
        if (edited.joined) { assert.equal(tool, 'extrude'); (joins[form] ??= []).push([i, edited.model.verts.length - had, edited.model.cells.length - record.cells.length]); }
      }
    };
    tries('extrude', faces.length); tries('inset', faces.length); tries('loop', edges.length);
    assert.deepEqual(refused, [], form);
    taken[form] = [faces.length, edges.length];
  }
  assert.deepEqual(taken, { curl: [38, 76], box: [6, 12], handle: [54, 108], horns: [50, 100] });
  // One face of the 148 meets the cage: the Open handle's open end reaches the part it faces, and the lab joins them
  // (a cell more, no new point).
  assert.deepEqual(joins, { handle: [[45, 0, 1]] });
});

test('a fault of the lab\'s code itself is no refusal: it is said as a fault, where the lab\'s own refusals keep their words', () => {
  const lab = cageLab().Cage, model = cageForm('box'), face = cageOuterFaces(model)[0];
  const thrown = error => refusal(() => editedCage({ Cage: { ...lab, extrudeRegion() { throw error; } } }, model, { kind: 'extrude', faces: [face] }));
  assert.equal(thrown(new TypeError('points is not iterable')), 'The tool failed inside the cage\'s own code, and nothing was changed (points is not iterable).');
  assert.equal(thrown(new RangeError('Invalid array length')), 'The tool failed inside the cage\'s own code, and nothing was changed (Invalid array length).');
  assert.equal(thrown(new Error('This cell would collapse.')), 'This cell would collapse.');
  // (The lab's stored surface read from a record that has a broken one: its checkpoint, before any tool.)
  assert.match(refusal(() => editedCage({ Cage: { ...lab, checkpoint() { throw new TypeError('x is undefined'); } } }, model, { kind: 'extrude', faces: [face] })), /^The tool failed inside the cage's own code/);
});

test('a Cage\'s key is by its content, its stored surface hashed once: a pose of a drag hashes only the rest', () => {
  const record = cageForm('box'), made = builder.edit(record, cageEditOf(record, 'inset', [0])).model;
  // A plain record's key is the one it always had: two hashes of its text and the text's length.
  const text = JSON.stringify(record);
  let a = 0x811c9dc5, b = 0x9747b28c;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 16777619); b = Math.imul(b ^ c, 2246822507) ^ (b >>> 15); }
  assert.equal(cageKey(record), `cage:${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}:${text.length}`);
  // The same content, in objects of its own (as Undo makes them): the same key.
  const key = cageKey(made);
  assert.equal(cageKey(structuredClone(made)), key);
  // A point moved, the stored surface shared (as a drag's pose shares it): another key. Likewise each stored part changed, or gone.
  const moved = { ...made, verts: made.verts.map((point, i) => i ? point : [point[0] + .001, point[1], point[2]]) };
  const others = [moved, { ...made, detail: { ...made.detail, extra: 1 } }, { ...made, frozen: { ...made.frozen, extra: 1 } },
    (({ detail, ...rest }) => rest)(made), (({ frozen, ...rest }) => rest)(made), (({ detail, frozen, ...rest }) => rest)(made),
    { ...made, detail: made.frozen, frozen: made.detail }];
  const all = [key, ...others.map(cageKey)];
  assert.equal(new Set(all).size, all.length, 'each differs');
  // Hashed once: a pose that shares the stored surface never reads it again (a getter in it would be read by a second hashing).
  let reads = 0;
  const watched = { ...made, detail: Object.defineProperty({ ...made.detail }, 'watch', { enumerable: true, get() { reads++; return 1; } }) };
  cageKey(watched);
  assert.equal(reads, 1);
  cageKey({ ...watched, verts: moved.verts }); cageKey({ ...watched, blend: .25 });
  assert.equal(reads, 1, 'the stored surface is not read again for another pose');
});

test('an edited cage is written into a project and read again as it was, checked in Rust as every Cage is', () => {
  const material = new THREE.MeshMatcapMaterial(), record = cageForm('handle');
  const models = [builder.edit(record, cageEditOf(record, 'extrude', [0])).model, builder.edit(record, cageEditOf(record, 'inset', [0])).model,
    builder.edit(record, cageEditOf(record, 'loop', [0])).model];
  // (And one creased after its Loop cut.)
  models.push(cageCreased(models[2], [0, 1], .5));
  const meshes = models.map(model => newCageMesh(model, material, 'white')), objects = captureSceneObjects(meshes);
  const saved = encodeProject({ objects, selected: [objects[0].id], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
    defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
  const rows = decodeProject(saved).scene.objects;
  assert.equal(rows.length, 4);
  // (Compared by their text's length and first difference: the records run to hundreds of kilobytes.)
  for (const [i, model] of models.entries()) {
    const a = text(rows[i].cage), b = text(model);
    let at = a === b ? -1 : 0;
    while (at >= 0 && at < a.length && a[at] === b[at]) at++;
    assert.deepEqual([a.length, at], [b.length, -1], `cage ${i}`);
  }
});

test('the helper refuses in the lab\'s words: a face that is not of the outside, a folded cell, and a cage past 64 cells or 512 points', () => {
  // The Open handle's cells share faces, which are inside it.
  const record = cageForm('handle'), outer = new Set(cageOuterFaces(record).map(cagePartKey));
  const slots = [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]];
  const inner = record.cells.flatMap(cell => slots.map(slot => slot.map(i => cell[i]))).find(ids => !outer.has(cagePartKey(ids)));
  assert.ok(inner, 'the handle has a face between two cells');
  assert.equal(refusal(() => builder.edit(record, { kind: 'extrude', faces: [inner] })), 'Choose faces of the cage\'s outside to extrude.');
  assert.equal(refusal(() => builder.edit(record, { kind: 'inset', faces: [inner], amount: .25 })), 'Choose faces of the cage\'s outside to inset.');
  assert.equal(refusal(() => builder.edit(record, { kind: 'extrude', faces: [[0, 1, 2, 999]] })), 'Choose faces of the cage\'s outside to extrude.');
  // A cell squeezed flat: the lab's word for it, which the footer says plainly (cageRefusalWords).
  const flat = structuredClone(cageForm('box'));
  for (const point of flat.verts) point[1] = 0;
  const said = refusal(() => builder.edit(flat, cageEditOf(flat, 'extrude', [0])));
  assert.notEqual(cageRefusalWords(said), said, `"${said}" is one of the lab's words for a folded cell`);
  // Loop cuts until the cage is full: the last is refused, and the cage before it is as it was.
  let cage = cageForm('box'), stopped = null, cuts = 0;
  while (!stopped && cuts < 40) {
    // (Along the box's length each time: the newest ring's first edge, else the box's first.)
    try { cage = builder.edit(cage, cageEditOf(cage, 'loop', [cuts % cageOuterEdges(cage).length])).model; cuts++; } catch (error) { stopped = error.message; }
  }
  assert.ok(stopped, `stopped after ${cuts} cuts`);
  assert.equal(stopped, 'This loop exceeds the 64-cell limit.');
  assert.ok(cage.cells.length <= CAGE_MOST.cells && cage.verts.length <= CAGE_MOST.verts, `${cage.cells.length} cells, ${cage.verts.length} points`);
});

// The lab's edits ask for sound cells, and Esper's drags fold cells freely: on a cage pulled about by hand its tools were
// often refused. A refused edit is tried again with folds let be (cage-build.ts editedCage).
/** `edit` as the lab alone takes it: the cage, or nothing where it refuses. */
const byTheLab = (record, edit) => {
  const { Cage } = lab, next = Cage.checkpoint(record), top = Cage.topology(next);
  try {
    if (edit.kind === 'loop') Cage.split(next, { ids: [...edit.edge] }, edit.at);
    else { const faces = edit.faces.map(ids => { const { ci, fi, ids: named } = top.all.get(Cage.key(ids)); return { ci, fi, ids: named }; }); if (edit.kind === 'inset') Cage.insetRegion(next, faces, edit.amount); else Cage.extrudeRegion(next, faces); }
    return JSON.parse(text(next));
  } catch (error) { return error.message; }
};
/** A starting form as a hand leaves it: every point moved by up to `size` of the lab's units each way. */
const pulledAbout = (form, size, seed) => {
  let state = seed; const random = () => (state = state * 16807 % 2147483647) / 2147483647;
  const record = typeof form === 'string' ? cageForm(form) : form, next = { ...record, verts: record.verts.map(at => at.map(value => value + (random() - .5) * 2 * size)), freeform: true };
  delete next.frozen; return next;
};
// Seen failing on: no second try; no third, with folds in the charts let be; the engine left letting folds be afterwards;
// every edit made with folds let be from the first, which gives other bytes where an Extrude meets the cage; an Extrude
// tried again changing the points the cage had.
test('on a cage pulled about by hand every face and edge takes its tools, the form held; what the lab takes itself comes out as it always has', () => {
  const count = { extrude: [0, 0], inset: [0, 0], loop: [0, 0] }; let held = 0, met = 0;
  for (const form of FORMS) for (const [size, seed, cut] of [[.4, 11, false], [.17, 7, true]]) {
    // (Cut and inset before it is pulled about, too: its surface then has charts of its own, which fold as well.)
    let record = pulledAbout(form, size, seed);
    if (cut) {
      const plain = cageForm(form), inset = builder.edit(plain, cageEditOf(plain, 'inset', [1])).model, once = builder.edit(inset, cageEditOf(inset, 'loop', [2])).model, moved = pulledAbout(form, size, seed);
      record = { ...once, verts: once.verts.map((at, id) => id < moved.verts.length ? moved.verts[id] : at), freeform: true }; delete record.frozen;
    }
    const before = text(record), faces = cageOuterFaces(record), edges = cageOuterEdges(record), had = record.verts.length; let grid;
    for (const [tool, all, step] of [['extrude', faces, cut ? 31 : 7], ['inset', faces, cut ? 31 : 11], ['loop', edges, cut ? 61 : 19]]) for (let i = seed % step; i < all.length; i += step) {
      const ask = cageEditOf(record, tool, [i]), alone = byTheLab(record, ask);
      let edited; try { edited = builder.edit(record, ask); } catch (error) { if (/64-cell/.test(error.message)) continue; assert.fail(`${form} ${size} ${cut} ${tool} ${i}: ${error.message}`); }
      count[tool][0]++; if (typeof alone === 'string') count[tool][1]++; else { assert.equal(text(edited.model), text(alone), `${form} ${size} ${tool} ${i}: as the lab makes it`); if (edited.joined) met++; continue; }
      assert.equal(text(record), before); assert.equal(text(edited.model.verts.slice(0, had)), text(record.verts), 'the points it had stay');
      assert.ok(cageChosenAfter(edited.model, edited).length > 0 && edited.chosen.every(ids => ids.every(id => id >= had)), `${form} ${tool} ${i}: its new parts, of the outside`);
      if (tool === 'extrude') {
        assert.deepEqual([edited.model.verts.length - had, edited.model.cells.length - record.cells.length, !!edited.joined], [4, 1, false]);
        // (By the lab's own first step, which the cells opened for a pull are told: they are held to the lab's Extrude below.)
        const { model: cells, opened } = builder.edit(record, { kind: 'open', faces: ask.faces });
        assert.deepEqual(opened.map(({ source, cap, step }) => cells.verts[cap].every((value, axis) => value === record.verts[source][axis] && Math.abs(edited.model.verts[cap][axis] - value - step[axis]) < 1e-12)), [true, true, true, true]);
        continue;
      }
      if (i > step) continue;
      // The form is held, sample for sample, as on a sound cage.
      grid ??= builder.build(record).grid; const after = builder.build(edited.model).grid;
      let differ = after.length === grid.length ? 0 : -1;
      if (!differ) for (let k = 0; k < grid.length; k++) if (grid[k] !== after[k]) differ++;
      assert.deepEqual([after.length > 1000, differ], [true, 0], `${form} ${size} ${cut} ${tool} ${i}: the form as it was`); held++;
    }
  }
  assert.ok(Object.values(count).every(([asked, refused]) => refused > 3 && refused < asked) && held > 6, `${JSON.stringify(count)} asked, and of those refused by the lab itself; ${held} forms judged; ${met} joined`);
  // The Open handle's open end, which the lab joins to the part it faces, with a far point of its cell pulled through the
  // cell: a cell of its own, and joined to nothing.
  const handle = structuredClone(cageForm('handle')), end = cageOuterFaces(handle)[45], far = handle.cells.find(cell => end.every(id => cell.includes(id))).find(id => !end.includes(id));
  assert.ok(builder.edit(handle, cageEditOf(handle, 'extrude', [45])).joined);
  handle.verts[far] = handle.verts[far].map((value, axis) => (value + end.reduce((sum, id) => sum + handle.verts[id][axis], 0) / 4) / 2); handle.freeform = true;
  const own = builder.edit(handle, cageEditOf(handle, 'extrude', [45]));
  assert.deepEqual([typeof byTheLab(handle, cageEditOf(handle, 'extrude', [45])), own.model.verts.length - handle.verts.length, own.model.cells.length - handle.cells.length, own.joined], ['string', 4, 1, undefined]);
  // And the lab's own way is as it was: nothing is let be once an edit is over.
  const folded = pulledAbout('horns', .48, 23), said = cageOuterFaces(folded).slice(0, 16).map((ids, i) => byTheLab(folded, cageEditOf(folded, 'inset', [i]))).filter(each => typeof each === 'string');
  assert.ok(said.length > 3 && said.some(words => cageRefusalWords(words) !== words), `${said.length} refused`);
});

// The form after an Inset or a Loop cut is made from the surface as it was, and so tells nothing of where the new points are.
// Each is a fixed mean of points the cage had: on a cage carried on past two sound ones, in a straight line and until it
// folds, it is what the two sound ones have, carried on alike.
// Seen failing on: a later try's Loop cut at 0.05 whatever was asked; its Inset's border 0.9; its new points 1.3 times too
// far out.
test('an Inset and a Loop cut on a cage pulled about by hand put their new points where they do on a sound one', () => {
  let judged = { inset: 0, loop: 0 }, taken = 0;
  for (const form of FORMS) for (const [seed, far] of [[5, 9], [21, 14]]) {
    const plain = cageForm(form), sound = [seed, seed + 1].map(at => pulledAbout(plain, .05, at)), folded = { ...sound[0], verts: sound[0].verts.map((at, id) => at.map((value, axis) => value + far * (sound[1].verts[id][axis] - value))) };
    const faces = cageOuterFaces(plain), edges = cageOuterEdges(plain), asks = [...faces.flatMap((ids, i) => i % 5 === 1 ? [[.05, .25, .8][i % 3]].map(amount => ({ kind: 'inset', faces: [[...ids]], amount })) : []),
      ...edges.flatMap((ids, i) => i % 9 === 1 ? [{ kind: 'loop', edge: [...ids], at: [.2, .5, .7][i % 3] }] : [])];
    for (const ask of asks) {
      if (typeof byTheLab(folded, ask) !== 'string') { taken++; continue; }
      const [a, b, now] = [sound[0], sound[1], folded].map(record => { try { return builder.edit(record, ask); } catch (error) { return error.message; } });
      if ([a, b, now].some(each => typeof each === 'string')) continue;
      assert.deepEqual([now.model.cells, now.chosen], [a.model.cells, a.chosen], `${form}: ${text(ask)}`);
      const off = Math.max(...now.model.verts.flatMap((at, id) => at.map((value, axis) => Math.abs(value - a.model.verts[id][axis] - far * (b.model.verts[id][axis] - a.model.verts[id][axis])))));
      assert.ok(off < 1e-9, `${form}: ${text(ask)}: ${off} off`); judged[ask.kind]++;
    }
  }
  assert.ok(judged.inset > 12 && judged.loop > 12, `${text(judged)} judged, ${taken} taken by the lab itself`);
});

/** How much clay a cage's form has, in cubic centimetres. */
const clay = record => {
  const { triangles } = builder.build(record); let sum = 0;
  for (let i = 0; i < triangles.length; i += 9) { const [a, b, c, d, e, f, g, h, k] = triangles.subarray(i, i + 9); sum += a * (e * k - f * h) + b * (f * g - d * k) + c * (d * h - e * g); }
  return sum / 6000;
};
// Seen failing on: the mark left out that a cage has once a hand has moved a point of it, so that a cell folded by a later
// try's Inset takes the whole form away at the next edit (the review of 30 December: the clay gone, with no word of the tool's).
test('a tool that only a later try takes, on a form that nobody has moved, leaves a cage that the next tool can go on from', () => {
  let later = 0, went = 0;
  for (const form of FORMS) for (const face of [0, 3]) {
    const plain = cageForm(form), first = builder.edit(plain, cageEditOf(plain, 'inset', [face])).model, had = new Set(cageOuterFaces(plain).map(cagePartKey)), size = clay(first);
    for (const [border, ids] of cageOuterFaces(first).entries()) {
      if (had.has(cagePartKey(ids)) || ids.every(id => id >= plain.verts.length)) continue;
      const ask = cageEditOf(first, 'inset', [border]); if (typeof byTheLab(first, ask) !== 'string') continue;
      later++; assert.equal(first.freeform, undefined);
      const twice = builder.edit(first, ask).model, count = cageOuterFaces(twice).length;
      for (const next of [builder.edit(twice, cageEditOf(twice, 'extrude', [count - 1])).model, cageCreased(twice, [later % cageOuterEdges(twice).length], 1)]) { const now = clay(next); assert.ok(now > .8 * size, `${form}, face ${face}, border ${border}: ${now} of ${size}`); went++; }
    }
  }
  assert.ok(later > 12 && went === 2 * later, `${later} taken by a later try, ${went} gone on from`);
});

/** `record` with every point at one end of an axis (`end`: 1 or -1) taken right through the other end, and as far again as .4. */
const through = (record, axis, end) => {
  const most = Math.max(...record.verts.map(at => end * at[axis])), least = Math.min(...record.verts.map(at => end * at[axis])), by = -end * (most - least + .4);
  const next = { ...record, verts: record.verts.map(at => end * at[axis] > most - .05 ? at.map((value, k) => k === axis ? value + by : value) : at), freeform: true }; delete next.frozen;
  return next;
};
// Seen failing on: the cage's cells taken as they come (each new cell goes in, and takes the form away); the step alone
// turned round; one with a surface from before stored by its faces' corners turned round as well. And since the second review
// of 30 December: a cage turned over only where every cell of it is (after an Inset the one behind it is not, or it alone is,
// by which side was pushed: 46 of 142 Extrudes lost over half the clay), or where every corner outside is; two blocks judged
// as one, or both turned round for the one that is over; a lab file's local widths left where they were in cells written the
// other way round.
test('a cage turned over as a whole, one side pushed right through the other, takes its tools as any other: the new cells go out of the form that shows', () => {
  let grown = 0;
  for (const [axis, side, by] of [[1, 1, -1.9], [0, 1, -2.4], [2, -1, 2.1]]) {
    const box = cageForm('box'), middle = [0, 1, 2].map(k => box.verts.reduce((sum, at) => sum + at[k], 0) / 8);
    const over = { ...box, verts: box.verts.map(at => at.map((value, k) => k === axis && side * (value - middle[k]) > 0 ? value + by : value)), freeform: true }, size = clay(over), centre = [0, 1, 2].map(k => over.verts.reduce((sum, at) => sum + at[k], 0) / 8);
    assert.ok(size > 1 && typeof byTheLab(over, cageEditOf(over, 'extrude', [0])) === 'string');
    cageOuterFaces(over).forEach((ids, face) => {
      const out = [0, 1, 2].map(k => ids.reduce((sum, id) => sum + over.verts[id][k], 0) / 4 - centre[k]), { model, opened } = builder.edit(over, { kind: 'open', faces: [[...ids]] });
      assert.ok(opened.every(({ step }) => step.reduce((sum, value, k) => sum + value * out[k], 0) > 0), `face ${face}: out of the form`);
      const now = clay(builder.edit(over, cageEditOf(over, 'extrude', [face])).model); assert.ok(now > 1.05 * size, `face ${face}: ${size} to ${now}`);
      // Pulled as a hand pulls it, out and then in by less than the slab is thick.
      const pulled = share => clay({ ...model, verts: model.verts.map((at, id) => { const each = opened.find(({ cap }) => cap === id); return each ? at.map((value, k) => value + share * each.step[k]) : at; }), freeform: true });
      const [less, more] = [pulled(-.3), pulled(1.5)]; assert.ok(less > .2 * size && less < now && more > now, `face ${face}: ${less}, ${now}, ${more} of ${size}`); grown++;
    });
    const inset = builder.edit(over, cageEditOf(over, 'inset', [2])).model; assert.ok(Math.abs(clay(inset) - size) < .01 * size, 'an Inset holds the form');
  }
  assert.equal(grown, 18);
  // With a surface from before in it: refused for every face, in words, and Inset and Loop cut hold the form.
  const plain = cageForm('box'), cut = builder.edit(plain, cageEditOf(plain, 'inset', [1])).model, looped = builder.edit(plain, cageEditOf(plain, 'loop', [0])).model, line = cageOuterEdges(plain)[0].map(id => plain.verts[id]), along = [0, 1, 2].findIndex(k => Math.abs(line[0][k] - line[1][k]) > .5);
  let refused = 0;
  for (const [record, axis, end] of [[cut, 0, 1], [cut, 0, -1], [looped, (along + 1) % 3, 1], [looped, (along + 2) % 3, -1]]) {
    const over = through(record, axis, end), size = clay(over); assert.ok(over.detail && size > 1, `${size} cm3`);
    for (const ids of cageOuterFaces(over)) for (const kind of ['extrude', 'open']) { const said = refusal(() => builder.edit(over, { kind, faces: [[...ids]] })); assert.ok(said && cageRefusalWords(said) !== said, `${kind} of ${ids}: ${said}`); refused++; }
    for (const [tool, item] of [['inset', 0], ['inset', 3], ['loop', 1]]) { const now = clay(builder.edit(over, cageEditOf(over, tool, [item])).model); assert.ok(Math.abs(now - size) < .02 * size, `${tool} ${item}: ${size} to ${now}`); }
  }
  assert.equal(refused, 80);
  // Two blocks in one cage, one of them turned over: a new cell of either goes out of it.
  const over = through(plain, 1, 1), pair = { ...plain, verts: [...over.verts, ...plain.verts.map(([x, y, z]) => [x + 6, y, z])], cells: [...plain.cells, ...plain.cells.map(cell => cell.map(id => id + 8))], creases: {}, freeform: true }, size = clay(pair);
  assert.ok(Math.abs(size - clay(over) - clay(plain)) < .01 * size, 'both show');
  cageOuterFaces(pair).forEach((ids, face) => { const now = clay(builder.edit(pair, cageEditOf(pair, 'extrude', [face])).model); assert.ok(now > 1.05 * size, `face ${face} of two blocks: ${size} to ${now}`); });
  // A blend of its own between two cells, as a lab file may have: where it was, in a cage turned over as in one that is not.
  const horns = cageForm('horns'), rule = { cells: [2, 7], uvw: [[.9, .4, .3], [.8, .6, .5]], width: .3 }, sound = { ...horns, freeform: true, junctions: { widths: [rule] } }, turned = { ...sound, verts: horns.verts.map(([x, y, z]) => [-x, y, z]) };
  const places = (record, n = 0) => record.junctions.widths[n].cells.map((cell, i) => { const uvw = record.junctions.widths[n].uvw[i]; return [0, 1, 2].map(axis => record.cells[cell].reduce((sum, id, corner) => sum + record.verts[id][axis] * uvw.reduce((share, value, k) => share * (corner >> k & 1 ? value : 1 - value), 1), 0)); });
  let told = 0; cageOuterFaces(horns).forEach((_, face) => {
    const [mine, other] = [sound, turned].map(record => { try { return builder.edit(record, cageEditOf(record, 'extrude', [face])).model; } catch { return null; } }); if (!mine?.junctions?.widths || !other?.junctions?.widths) return;
    assert.ok(places(mine).every((at, i) => Math.hypot(...places(other)[i].map((value, k) => value - (k ? at[k] : -at[k]))) < 1e-6), `face ${face}: ${places(mine)} against ${places(other)}`); told++;
  });
  assert.ok(told > 10, `${told} with a blend of its own`);
  // Beside one that is not turned over, each of the two with such a blend: that one's stays as well.
  const n = horns.verts.length, two = { ...sound, verts: [...horns.verts, ...turned.verts.map(([x, y, z]) => [x + 12, y, z])], cells: [...horns.cells, ...horns.cells.map(cell => cell.map(id => id + n))], pins: undefined, junctions: { widths: [rule, { ...rule, cells: rule.cells.map(cell => cell + horns.cells.length) }] } };
  let kept = 0; for (const face of [0, 9, 20, 30, 41, 60, 75, 90]) {
    let made; try { made = builder.edit(two, cageEditOf(two, 'extrude', [face])).model; } catch { continue; } if (made.junctions?.widths?.length !== 2) continue;
    for (const which of [0, 1]) assert.ok(places(made, which).every((at, i) => Math.hypot(...at.map((value, k) => value - places(two, which)[i][k])) < 1e-6), `face ${face}, blend ${which}: ${places(made, which)} against ${places(two, which)}`); kept++;
  }
  assert.ok(kept > 3, `${kept} with both`);
});

// Seen failing on: no third try; the engine, or the lab's scripts, left letting folds be once an edit is over.
test('the third try lets folds in the surface\'s own charts be, and neither it nor the second is left so for the edits after it', async () => {
  const own = cageLab(), cage = await loadCageModule({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, own), tries = [];
  const tried = (record, ask, upTo) => { tries.length = 0; return refusal(() => editedCage(own, record, ask, { folding: (may, run) => { tries.push(may); if (may === upTo) throw new Error('stopped here'); return cage.folding(may, run); } })); };
  const thirds = { extrude: 0, inset: 0, loop: 0 };
  // (Cages with charts of their own, after an Inset and a Loop cut, every point then pulled about.)
  for (const form of ['curl', 'handle']) for (const seed of [7, 11]) {
    const plain = cageForm(form), inset = builder.edit(plain, cageEditOf(plain, 'inset', [1])).model, record = pulledAbout(builder.edit(inset, cageEditOf(inset, 'loop', [2])).model, .34, seed);
    for (const [tool, count, step] of [['extrude', cageOuterFaces(record).length, 9], ['loop', cageOuterEdges(record).length, 23], ['inset', cageOuterFaces(record).length, 9]]) for (let i = 0; i < count; i += step) {
      const ask = cageEditOf(record, tool, [i]);
      assert.equal(tried(record, ask), null, `${form} ${seed} ${tool} ${i}`);
      if (tries.length < 2) continue;
      // Asked again with the third try stopped: refused as before, by the first two.
      assert.deepEqual([tried(record, ask, 'charts'), tries.join()], ['stopped here', 'cells,charts']); thirds[tool]++;
    }
  }
  assert.ok(thirds.extrude > 1 && thirds.loop > 1, `${JSON.stringify(thirds)} went to the third try`);
});

// Seen failing on: a cage that a later try made left as one whose folds are refused: the engine then makes no form of it (the
// review of 30 December: an Extrude of a face in the border of an Inset made in the border of an Inset); one marked so
// where the first try took the edit, which is not as the lab makes it.
test('edit after edit on a cage never pulled about: every cage that comes back makes a form, also where only a later try took the edit; Inset and Loop cut hold it as it was', () => {
  let later = 0, held = 0, state = 77; const random = most => { state = state * 16807 % 2147483647; return state % most; };
  const any = tool => record => cageEditOf(record, tool, [random((tool === 'loop' ? cageOuterEdges : cageOuterFaces)(record).length)]);
  const inset = (items, amount) => record => ({ ...cageEditOf(record, 'inset', items), amount }), extrude = (...items) => record => cageEditOf(record, 'extrude', items), loop = (...edge) => () => ({ kind: 'loop', edge, at: .5 });
  const chains = [
    ['box', inset([4], .25), inset([4], .25), extrude(3)], ['box', inset([4], .25), inset([2], .25), extrude(1)], ['box', inset([3], .25), loop(5, 7), inset([8], .25), extrude(15)],
    ['horns', inset([19], .04), extrude(16)], ['handle', inset([3, 1], .03), extrude(1, 0)], ...FORMS.map(form => [form, ...['inset', 'loop', 'extrude', 'inset'].map(any)]),
  ];
  for (const [form, ...steps] of chains) {
    let record = cageForm(form), grid = builder.build(record).grid;
    steps.forEach((ask, step) => {
      const edit = ask(record), what = `${form}, step ${step + 1}: ${text(edit)}`, alone = byTheLab(record, edit), { model } = builder.edit(record, edit);
      if (typeof alone === 'string') { later++; assert.equal(model.freeform, true, what); } else assert.equal(model.freeform, alone.freeform, `${what}: as the lab makes it`);
      let after; try { after = builder.build(model).grid; } catch (error) { assert.fail(`${what}: no form (${error.message})`); }
      if (edit.kind !== 'extrude') { let differ = after.length === grid.length ? 0 : -1; for (let k = 0; !(differ < 0) && k < grid.length; k++) if (grid[k] !== after[k]) differ++; assert.equal(differ, 0, `${what}: the form as it was`); held++; }
      record = model; grid = after;
    });
  }
  assert.ok(later >= 5 && held > 15, `${later} by a later try, ${held} forms held`);
});

// Seen failing on: an engine that stopped, or a fault of the code, tried again; a refusal said in the first try's words
// where the last one's say what stands in the way; more tries than three; a face squeezed flat, or two that do not touch,
// said to turn about a point; "a positive extrusion distance" asked for, which there is no box for.
test('a refused edit is tried twice more with folds let be; an engine that stopped, or a fault of the code itself, is not', () => {
  const model = cageForm('box'), face = cageOuterFaces(model)[0], asked = [];
  const ask = (errors, edit = { kind: 'inset', faces: [face], amount: .25 }) => {
    asked.length = 0; let tries = 0;
    const fails = () => { const error = errors[tries++]; if (error) throw error; };
    const scripts = { Cage: { ...lab.Cage, insetRegion(m, faces, amount) { fails(); return lab.Cage.insetRegion(m, faces, amount); }, extrudeRegion(m, faces) { fails(); return lab.Cage.extrudeRegion(m, faces); }, beginExtrusion(m, faces) { fails(); return lab.Cage.beginExtrusion(m, faces); } } };
    const said = refusal(() => editedCage(scripts, model, edit, { folding: (may, run) => { asked.push(may); return run(); } }));
    return [said, tries, asked.join()];
  };
  const fold = new Error('This cell would collapse.'), other = new Error('Select one connected region of faces.');
  assert.deepEqual(ask([]), [null, 1, '']);
  assert.deepEqual(ask([fold]), [null, 2, 'cells']);
  assert.deepEqual(ask([fold, fold]), [null, 3, 'cells,charts']);
  assert.deepEqual(ask([fold, fold, fold]), ['This cell would collapse.', 3, 'cells,charts']);
  assert.deepEqual(ask([fold, other, other]), ['Select one connected region of faces.', 3, 'cells,charts'], 'what stands in the way of the last try');
  const extrude = faces => ({ kind: 'extrude', faces }), tight = new Error('The selected faces turn too tightly around a vertex to extrude together.');
  // (Two that touch may turn too tightly about the point they share; one by itself, or the two over against each other, cannot.)
  const faces = cageOuterFaces(model), beside = faces.find(ids => ids !== face && ids.some(id => face.includes(id))), across = faces.find(ids => !ids.some(id => face.includes(id)));
  assert.deepEqual([ask([fold, tight, tight], extrude([face]))[0], ask([fold, tight, tight], { kind: 'open', faces: [face] })[0], ask([fold, tight, tight], extrude([face, across]))[0], ask([fold, tight, tight], extrude([face, beside]))[0]],
    ['This cell would collapse.', 'This cell would collapse.', 'This cell would collapse.', tight.message]);
  // (A face beside one that is gathered to a point has no room to go: the lab's last word there is of the distance.)
  const less = new Error('Enter a positive extrusion distance.'), middle = [0, 1, 2].map(k => faces[2].reduce((sum, id) => sum + model.verts[id][k], 0) / 4), gathered = { ...model, verts: model.verts.map((at, id) => faces[2].includes(id) ? [...middle] : at), freeform: true };
  assert.equal(ask([fold, less, less], extrude([face]))[0], 'This cell would collapse.');
  for (const kind of ['extrude', 'open']) assert.equal(refusal(() => builder.edit(gathered, { kind, faces: [face] })), 'This cell would flatten.', kind);
  const stopped = new WebAssembly.RuntimeError('unreachable'), fault = 'The tool failed inside the cage\'s own code, and nothing was changed (x is undefined).';
  assert.deepEqual(ask([stopped]), ['unreachable', 1, '']); assert.deepEqual(ask([fold, stopped]), ['unreachable', 2, 'cells']);
  assert.deepEqual(ask([new TypeError('x is undefined')]), [fault, 1, '']); assert.deepEqual(ask([fold, new TypeError('x is undefined')]), [fault, 2, 'cells']);
});

// Seen failing on: the new points left a step out, or their ends given for other points than they left; the faces given
// back in another order than asked; joined to a part of the cage they face; the points that two of the faces share doubled; the cage handed over changed.
test('an Extrude opened for a pull: the new cells with no depth yet, each end where the point it left stands, with the lab\'s own first step; the ends in the order asked', () => {
  let judged = 0;
  for (const form of FORMS) {
    const plain = cageForm(form), some = cageOuterFaces(plain).length, detailed = builder.edit(plain, cageEditOf(plain, 'inset', [1])).model;
    for (const [record, picks] of [[plain, [[0], [some - 1], [some - 1, 0], ...(form === 'handle' ? [[45]] : [])]], [detailed, [[0], [cageOuterFaces(detailed).length - 1, 2]]], [pulledAbout(form, .4, 5), [[0], [3]]]]) for (const items of picks) {
      const faces = cageOuterFaces(record), asked = items.map(item => [...faces[item]]), before = text(record), had = record.verts.length;
      const { model, part, chosen, opened, joined } = builder.edit(record, { kind: 'open', faces: asked }), of = new Map(opened.map(each => [each.cap, each]));
      assert.equal(text(record), before, 'the cage handed over');
      assert.deepEqual([part, joined, chosen.length, 'frozen' in model, model.freeform, 'detail' in model], ['face', undefined, items.length, false, true, 'detail' in record]);
      // Every end where the point it left stands; the points the cage had where they were.
      assert.equal(text(model.verts.slice(0, had)), text(record.verts)); assert.equal(opened.length, model.verts.length - had);
      for (const { source, cap } of opened) { assert.ok(cap >= had && source < had); assert.deepEqual(model.verts[cap], record.verts[source]); }
      // The faces, in the order asked: each end face of the ends of its own four points, and of the outside.
      chosen.forEach((ids, i) => assert.deepEqual(ids.map(id => of.get(id).source).sort((a, b) => a - b), [...asked[i]].sort((a, b) => a - b), `${form} ${items}: face ${i}`));
      assert.equal(cageChosenAfter(model, { part, chosen }).length, items.length); assert.equal(model.cells.length, record.cells.length + items.length);
      // The first step is the lab's: where it takes the Extrude itself, and joins it to nothing, its ends stand there.
      const extruded = byTheLab(record, { kind: 'extrude', faces: asked });
      assert.ok(opened.every(({ step }) => Math.hypot(...step) > .01), 'some way out, at every point');
      if (typeof extruded === 'string' || extruded.verts.length !== model.verts.length || extruded.cells.length !== model.cells.length) continue;
      for (const { source, cap, step } of opened) assert.ok(Math.hypot(...extruded.verts[cap].map((value, axis) => value - record.verts[source][axis] - step[axis])) < 1e-12, `${form} ${items}: the step of ${source}`);
      judged++;
    }
  }
  assert.ok(judged > 14, `${judged} held against the lab's own`);
  // What is refused is refused as an Extrude is, and past the limits too.
  const handle = cageForm('handle');
  assert.equal(refusal(() => builder.edit(handle, { kind: 'open', faces: [[0, 1, 2, 999]] })), 'Choose faces of the cage\'s outside to extrude.');
  const all = cageOuterFaces(handle); let full = handle, words = null;
  for (let i = 0; i < 60 && !words; i++) try { full = builder.edit(full, { kind: 'open', faces: [cageOuterFaces(full)[0]] }).model; } catch (error) { words = error.message; }
  assert.ok(full.cells.length <= CAGE_MOST.cells && /64/.test(words), `${full.cells.length} cells of ${all.length} faces: ${words}`);
});

test('a cage that a tool would take past 64 cells or 512 points is refused, whatever the lab let through', () => {
  // (The lab's functions refuse most themselves; this is Esper's own limit, the record's, tried on stand-ins for them.)
  const lab = cageLab().Cage, model = cageForm('box'), face = cageOuterFaces(model)[0];
  const scripts = grow => ({ Cage: { ...lab, extrudeRegion(m, faces) { const caps = lab.extrudeRegion(m, faces); grow(m); return caps; } } });
  const words = 'This would take the cage past 64 cells or 512 points, the most a cage holds.';
  const ask = grow => refusal(() => editedCage(scripts(grow), model, { kind: 'extrude', faces: [face] }));
  assert.equal(ask(() => {}), null);
  // The box extruded has 2 cells: with 62 more 64, the most. One more than that is refused.
  const far = n => Array.from({ length: n }, (_, i) => Array.from({ length: 8 }, (_, k) => 1000 + 8 * i + k));
  assert.equal(ask(m => { m.cells.push(...far(62)); }), null, '64 cells in all');
  assert.equal(ask(m => { m.cells.push(...far(63)); }), words, '65 cells');
  // Points likewise: its 8 and 4 new, with 500 more 512; with 501, 513.
  assert.equal(ask(m => { for (let i = 0; i < 500; i++) m.verts.push([i, 50, 0]); }), null, '512 points in all');
  assert.equal(ask(m => { for (let i = 0; i < 501; i++) m.verts.push([i, 50, 0]); }), words, '513 points');
  assert.equal(model.cells.length, 1, 'the cage handed over is not touched');
});

test('the helper answers an edit as it answers a grid: the cage and its new parts, or the refusal as the cage\'s own fault', async () => {
  const record = cageForm('box'), edit = cageEditOf(record, 'extrude', [0]);
  const answer = await cageAnswer(builder, { id: 7, type: 'edit', model: record, edit });
  assert.deepEqual([answer.id, answer.type, answer.edited.part, answer.edited.model.cells.length], [7, 'edited', 'face', 2]);
  const refused = await cageAnswer(builder, { id: 8, type: 'edit', model: record, edit: { kind: 'extrude', faces: [[0, 1, 2, 999]] } });
  assert.deepEqual(refused, { id: 8, type: 'error', error: 'Choose faces of the cage\'s outside to extrude.' }, 'not the helper\'s trouble');
  assert.deepEqual(await cageAnswer(undefined, { id: 9, type: 'edit', model: record, edit }), { id: 9, type: 'error', error: 'The cage helper was not started.', helper: true });
});

test('an edit waits its turn in the helper\'s queue, ahead of a settle not yet begun; a helper in trouble refuses it as its trouble, and one whose start throws likewise', async () => {
  const helpers = [];
  let failStart = false;
  const start = () => {
    if (failStart) throw new Error('no worker');
    const helper = { sent: [], stopped: false, postMessage(message) { this.sent.push(message); }, terminate() { this.stopped = true; } };
    helpers.push(helper); return helper;
  };
  const requests = createCageRequests(new Uint8Array(8), start, { simd: 'simd.wasm', plain: 'plain.wasm' });
  const model = cageForm('box'), edit = cageEditOf(model, 'extrude', [0]);
  const grid = { grid: new Uint8Array(64), triangles: new Float32Array(9), points: new Float32Array(0), normals: new Float32Array(0), voxel: 1, band: 13, bounds: [0, 0, 0, 1, 1, 1] };
  // One under way, a settle waiting: the edit goes ahead of the settle.
  const first = requests.build(model), second = requests.build(model), edited = requests.edit(model, edit);
  assert.deepEqual(helpers[0].sent.map(message => message.type), ['init', 'build']);
  helpers[0].onmessage({ data: { id: helpers[0].sent[1].id, type: 'built', built: grid } });
  await first;
  assert.deepEqual(helpers[0].sent.map(message => message.type), ['init', 'build', 'edit'], 'the edit before the settle that waited');
  assert.deepEqual(helpers[0].sent[2].edit, edit);
  const made = { model: { ...model, cells: [...model.cells, model.cells[0]] }, part: 'face', chosen: [[8, 9, 10, 11]] };
  helpers[0].onmessage({ data: { id: helpers[0].sent[2].id, type: 'edited', edited: made } });
  assert.deepEqual(await edited, made);
  assert.deepEqual(helpers[0].sent.map(message => message.type), ['init', 'build', 'edit', 'build']);
  helpers[0].onmessage({ data: { id: helpers[0].sent[3].id, type: 'built', built: grid } });
  await second;
  // Refused as the cage's own fault: the helper stays.
  const refused = requests.edit(model, edit);
  helpers[0].onmessage({ data: { id: helpers[0].sent[4].id, type: 'error', error: 'This cell would collapse.' } });
  await assert.rejects(refused, error => error.name !== 'CageHelperTrouble' && error.message === 'This cell would collapse.');
  assert.equal(helpers[0].stopped, false);
  // The helper stops under an edit: its trouble, and it is put away.
  const lost = requests.edit(model, edit);
  helpers[0].onerror({ preventDefault() {}, message: '' });
  await assert.rejects(lost, error => error.name === 'CageHelperTrouble' && error.message === 'The cage helper stopped.');
  assert.equal(helpers[0].stopped, true);
  // A helper that cannot be started: the edit is refused as its trouble, and the next asks another.
  failStart = true;
  await assert.rejects(requests.edit(model, edit), error => error.name === 'CageHelperTrouble');
  failStart = false;
  const again = requests.edit(model, edit);
  assert.equal(helpers.length, 2, 'another helper for the next');
  helpers[1].onmessage({ data: { id: helpers[1].sent[1].id, type: 'edited', edited: made } });
  assert.deepEqual(await again, made);
});

test('the page asks its maker for an edit with a copy of the record, and says so where the maker has no tools', async () => {
  clearCageGrids();
  const record = cageForm('box'), edit = cageEditOf(record, 'inset', [0]), asked = [];
  setCageGridMaker({ build: async () => { throw new Error('not asked'); }, edit: async (model, wanted) => { asked.push([model, wanted]); model.verts[0][0] = 99; return builder.edit(cageForm('box'), wanted); } }, () => {});
  const edited = await cageEdited(record, edit);
  assert.equal(edited.part, 'face');
  assert.deepEqual([asked.length, asked[0][0] !== record, asked[0][1]], [1, true, edit]);
  assert.equal(record.verts[0][0], cageForm('box').verts[0][0], 'the record on the page is not the one handed over');
  setCageGridMaker({ build: async () => { throw new Error('not asked'); } }, () => {});
  await assert.rejects(cageEdited(record, edit), /The Cage's tools are not here\./);
  clearCageGrids();
});

// The Inspector's row (cage-tools-view.ts), on stand-ins for its elements.
test('the Inspector\'s row shows the tools of the part picked: Crease and Loop cut for edges, Extrude and Inset for faces, each off with its reason', async () => {
  const element = id => ({ id, hidden: false, disabled: false, title: '', value: '', placeholder: '', textContent: '', blur() {} });
  const parts = Object.fromEntries(['cage-tools', 'cage-crease-field', 'cage-crease', 'cage-tool-loop', 'cage-tool-extrude', 'cage-tool-inset'].map(id => [`#${id}`, element(id)]));
  globalThis.document = { activeElement: null };
  const { createCageToolsView } = await load('cage-tools-view');
  const used = [], creases = [];
  const show = createCageToolsView({ querySelector: selector => parts[selector] }, tool => used.push(tool), weight => creases.push(weight));
  const row = parts['#cage-tools'], field = parts['#cage-crease-field'], box = parts['#cage-crease'];
  const button = tool => parts[`#cage-tool-${tool}`];
  // Points picked, or no Cage: no row.
  show(null);
  assert.equal(row.hidden, true);
  // Faces, none chosen: Extrude and Inset, off, each saying why; no crease box, no Loop cut.
  show({ part: 'face', chosen: 0, working: false, tools: [{ tool: 'extrude', refusal: 'Extrude: choose one or more faces first' }, { tool: 'inset', refusal: 'Inset: choose one or more faces first' }] });
  assert.deepEqual([row.hidden, field.hidden, button('loop').hidden, button('extrude').hidden, button('inset').hidden], [false, true, true, false, false]);
  assert.deepEqual([button('extrude').disabled, button('extrude').title, button('inset').disabled], [true, 'Extrude: choose one or more faces first', true]);
  // One chosen: both on, saying what they do and their key.
  show({ part: 'face', chosen: 1, working: false, tools: [{ tool: 'extrude' }, { tool: 'inset' }] });
  assert.deepEqual([button('extrude').disabled, button('inset').disabled], [false, false]);
  // (Each says its key, and how the hand does the same: cage-pull.ts.)
  assert.match(button('extrude').title, / Shift\+E\. By hand: Shift\+drag a chosen face, or the gizmo, with Move or Rotate\.$/); assert.match(button('inset').title, / I\. By hand, as wide as you like: Shift\+drag a chosen face, or the gizmo, with Scale\.$/);
  // (Half of an Inset's amount lies on each side of the face: a quarter is an eighth of the width along each.)
  assert.equal(cageEditOf(cageForm('box'), 'inset', [0]).amount, 1 / 4); assert.match(button('inset').title, /^Puts a border inside each chosen face, an eighth of its width on each side, /);
  button('extrude').onclick(); button('inset').onclick();
  assert.deepEqual(used, ['extrude', 'inset']);
  // Edges: the crease they have in the box, Mixed where they differ, and Loop cut off with more than one chosen.
  show({ part: 'edge', chosen: 2, crease: .5, working: false, tools: [{ tool: 'crease' }, { tool: 'loop', refusal: 'Loop cut cuts across one edge · Choose one edge' }] });
  assert.deepEqual([field.hidden, box.disabled, box.value, box.placeholder, button('loop').hidden, button('loop').disabled, button('extrude').hidden, button('inset').hidden],
    [false, false, '0.5', '', false, true, true, true]);
  show({ part: 'edge', chosen: 2, working: false, tools: [{ tool: 'crease' }, { tool: 'loop', refusal: 'x' }] });
  assert.deepEqual([box.value, box.placeholder], ['', 'Mixed']);
  show({ part: 'edge', chosen: 0, working: false, tools: [{ tool: 'crease', refusal: 'Crease: choose one or more edges first' }, { tool: 'loop', refusal: 'x' }] });
  assert.deepEqual([box.disabled, box.value, box.placeholder, field.title], [true, '', '', 'Crease: choose one or more edges first']);
  // A crease typed is passed on; what is no number from 0 to 1 is not, and the box says again what the edges have.
  show({ part: 'edge', chosen: 1, crease: 1, working: false, tools: [{ tool: 'crease' }, { tool: 'loop' }] });
  box.value = '0.25'; box.onchange();
  assert.deepEqual(creases, [.25]);
  for (const typed of ['2', '-1', 'abc', '', '  ']) { box.value = typed; box.onchange(); assert.equal(box.value, '1', `"${typed}" is put back`); }
  assert.deepEqual(creases, [.25]);
  box.value = '0'; box.onchange();
  assert.deepEqual(creases, [.25, 0], 'a 0 typed is a crease taken away, not nothing typed');
  // A box being typed in is left alone as the scene is shown again.
  globalThis.document.activeElement = box; box.value = '0.';
  show({ part: 'edge', chosen: 1, crease: 1, working: false, tools: [{ tool: 'crease' }, { tool: 'loop' }] });
  assert.equal(box.value, '0.');
  button('loop').onclick();
  assert.deepEqual(used, ['extrude', 'inset', 'loop']);
});
