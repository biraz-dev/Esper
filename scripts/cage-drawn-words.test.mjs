import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { sphere, group, page } from './slice-kit.mjs';
import { enlarged } from './slice-export-kit.mjs';
import { bakery } from './bake-kit.mjs';
import { exportedOnPage, filesPart, js } from './export-page-kit.mjs';

// A Cage still drawn from an older grid is written as drawn, and the words say so (the lead's pick 6, stage 1c's fourth
// round). Where the cage helper stopped while an export, Bake SDF, Mesh Master or the Hollower waited for a moved Cage's
// new grid, the export said "Cage 1 was left out: its form could not be made (The cage helper stopped.)", yet the Cage
// still showed its old pose's grid, took part, and the file held it at that pose; and the footer said the Cage "takes no
// part until it tries again". Now such a Cage is said to be written (baked, meshed) as drawn, its newest form not made
// just now; one with nothing to draw is left out and said so, as before; a line that says nothing was written says
// nothing of the Cages taken as drawn; and the footer says a Cage still drawn stays as drawn until the helper tries again.
//
// Run through the page's own Export STL (main-files.ts, selectionSTL and the button, the mesher's jobs run here as its
// helper workers run them, the Cage's volume jobs too: scripts/export-page-kit.mjs), main-bake.ts's own Bake SDF, Mesh
// Master's and the Hollower's host (scripts/bake-kit.mjs), and main.ts's own wiring of the footer (setCageGridMaker's
// onChange and its teller).
// Seen failing before the change: each Cage drawn said to be left out, and the footer's words that it takes no part.
// Wrong cures, each failing here: the drawn words for every Cage whose newest form could not be made (one with nothing
// to draw too); the drawn Cage left out of the file to match the old words; whether a Cage is drawn judged by the grid it
// showed last, not by what it shows now (a new pose refused for good shows nothing, and was said to be written as
// drawn); the drawn words said after a refusal or a failure too; the footer's words chosen by any Cage in the helper's
// trouble being drawn (a Cage with nothing to draw beside it said to stay as drawn), or left as they were.
//
// And where nothing could be meshed, Mesh Master and the Hollower say the Cages left out after what stopped them, as
// Export STL's line does (they said only "There are no objects to export." of a Cage whose form could not be made, alone
// selected). Seen failing before the change: no Cage named. Wrong cures, each failing here: a refusal worded for the panel
// turned into a stop by the words added; the words joined as a note is ('. ', not ' · ').
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown, cageHelperTrouble, lazyCageGridMaker, cageTroubled, cageWaiting, cageAwaited, cageDetailChanged } = await load('cage-volumes');
const visibility = await load('object-visibility');
const { isObjectHidden, cagesComing, cagesAwaited, cagesLeftOut, formsAwaited, applyObjectVisibility } = visibility;
const { exportCages, exportObjects, slicedExport, slicedExportNote, finerExportNote } = await load('export-selection');
const { isCage } = await load('grid-shape');
const { CAGE_DETAIL_LEVELS } = await load('volume-quality');
const { cageDetailOf, setCageDetail } = await load('cage-record');
const { cageFetchFailed, cageTeller, cageTroubleSaid, CAGE_ENGINE_UNREACHED } = await load('cage-fetch');
const { panelRefused } = await load('panel-refusal');

const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
const stopped = 'The cage helper stopped.';
/** The cage helper in trouble from now on: each grid asked for fails as the helper's trouble, not the cage's. */
const troubled = () => setCageGridMaker({ build: () => Promise.reject(cageHelperTrouble(stopped)) });
/** A Cage named `name` at `at` (millimetres), Blend 0: the Rounded box unless `record` is given. */
function cage(name, at = [0, 0, 0], record = cageForm('box')) {
  const mesh = newCageMesh(structuredClone(record), new THREE.MeshMatcapMaterial(), 'white');
  mesh.userData.parentId = null; mesh.userData.sdf.blend = 0; mesh.name = name; mesh.position.fromArray(at); mesh.updateMatrixWorld();
  return mesh;
}
/** `mesh`'s first point moved, as a drag leaves its record. */
const moved = mesh => {
  const record = mesh.userData.cage;
  mesh.userData.cage = { ...record, verts: record.verts.map((point, n) => n ? point : [point[0] + .3, point[1], point[2]]), freeform: true };
};

// Export STL as the page runs it (scripts/export-page-kit.mjs): the footer's line, and the file written by its digest.
const exported = (objects, selected = []) => exportedOnPage(objects, selected);
const written = 'Exported 1 mesh object(s) to esper.stl in millimetres';
const drawnSaid = done => `Cage 1 is ${done} as drawn: its newest form could not be made just now (${stopped})`;
const leftSaid = name => `${name} was left out: its form could not be made (${stopped})`;

test('Export STL writes a Cage still drawn from an older grid as drawn, and says so; a Cage with nothing to draw is left out, as before', async () => {
  clearCageGrids(); setCageGridMaker(builder);
  const one = cage('Cage 1'), objects = [one];
  await cagesSettled(objects);
  const before = await exported(objects);
  assert.equal(before.line, written);
  // Its first point moved, and the cage helper stops: Cage 1 is still drawn from the grid of the pose before.
  moved(one); troubled();
  const after = await exported(objects);
  assert.equal(after.line, `${written} · ${drawnSaid('written')}`);
  assert.ok(after.file === before.file, 'the file holds Cage 1 as drawn, at the pose before');
  assert.ok(cageShown(one) && !isObjectHidden(one, objects), 'Cage 1 is drawn');
  // Cage 2 added beside it, its form never made: nothing to draw, left out, as before; Cage 1 written as drawn.
  const two = cage('Cage 2', [100, 0, 0], cageForm('curl'));
  objects.push(two);
  const both = await exported(objects);
  assert.equal(both.line, `${written} · ${leftSaid('Cage 2')} · ${drawnSaid('written')}`);
  assert.ok(both.file === before.file, 'the file holds Cage 1 as drawn, and nothing of Cage 2');
  // Cage 2 alone selected: nothing is written, and only Cage 2 is said.
  assert.equal((await exported(objects, [two])).line, `Unable to export: There are no objects to export. · ${leftSaid('Cage 2')}`);
});

// A new pose the cage engine refuses is refused for good: the Cage shows nothing until its record changes, takes no part,
// and is left out, as before, though it was drawn from the grid of its pose before.
test('a Cage whose new pose the engine refuses shows nothing, and is left out of the file and said so, as before', async () => {
  clearCageGrids(); setCageGridMaker(builder);
  const ball = sphere(-80, 'Ball', 30), one = cage('Cage 1');
  await cagesSettled([one]);
  const alone = await exported([ball]);
  assert.equal((await exported([ball, one])).line, 'Exported 2 mesh object(s) to esper.stl in millimetres');
  moved(one);
  const refused = JSON.stringify(one.userData.cage);
  setCageGridMaker({ build: (model, ...rest) => JSON.stringify(model) === refused ? Promise.reject(new Error('This cell would fold over.')) : builder.build(model, ...rest) });
  const after = await exported([ball, one]);
  assert.equal(after.line, `${written} · Cage 1 was left out: its form could not be made (This cell would fold over.)`);
  assert.ok(after.file === alone.file, 'the file holds Ball alone');
});

// A Cage made anew by an Undo shows, while its own grid comes, the grid a Cage of its id showed last (cage-volumes.ts
// standIn): drawn from it, it is written from it, and said so.
test('a Cage made anew by an Undo, drawn from the grid its id showed, is written as drawn and said so', async () => {
  clearCageGrids(); setCageGridMaker(builder);
  const one = cage('Cage 1');
  await cagesSettled([one]);
  const before = await exported([one]);
  // Undone to a pose whose grid was never made (as a project's step may be): the Cage made anew in its place.
  const again = cage('Cage 1');
  again.uuid = one.uuid; again.userData.cage = structuredClone(one.userData.cage); moved(again);
  troubled();
  const after = await exported([again]);
  assert.equal(after.line, `${written} · ${drawnSaid('written')}`);
  assert.ok(after.file === before.file, 'the file holds the grid that stands in for its own');
});

// Bake SDF, Mesh Master and the Hollower take what Export STL writes: a Cage drawn from an older grid is baked or meshed
// as drawn, and said so; a refusal or a failure, which bakes nothing, says only the Cages left out.
test('Bake SDF, Mesh Master and the Hollower say a Cage still drawn from an older grid is baked or meshed as drawn', async () => {
  // Ball, 100 mm across, Blend 0; Cage 1 beside it, made, then moved as the cage helper stops; Cage 2 never made.
  const scene = (more = false) => {
    const ball = sphere(0, 'Ball', 1.25), objects = [ball];
    enlarged(objects, 40); ball.userData.sdf.blend = 0;
    const one = cage('Cage 1', [70, 0, 0]);
    objects.push(one);
    return { objects, one, ball, more: () => { if (more) objects.push(cage('Cage 2', [0, 0, 150], cageForm('curl'))); applyObjectVisibility(objects); } };
  };
  const made = async (more = false) => {
    clearCageGrids(); setCageGridMaker(builder);
    const { objects, one, ball, more: add } = scene(more);
    await cagesSettled([one]);
    // (Drawn, as the page's next frame draws it once its grid has come.)
    assert.ok(cageShown(one), 'Cage 1 drawn');
    moved(one); troubled(); add();
    return { objects, ball, one };
  };
  const wrong = [];
  const expect = (step, got, wanted) => { if (got !== wanted) wrong.push(`${step}: ${got}`); };
  for (const more of [false, true]) {
    const left = more ? `${leftSaid('Cage 2')} · ` : '';
    {
      const { objects } = await made(more);
      expect(`Mesh Master${more ? ', Cage 2 too' : ''}`, (await bakery(objects).collect([])).note, `${left}${drawnSaid('meshed')}`);
    }
    {
      const { objects } = await made(more);
      expect(`the Hollower${more ? ', Cage 2 too' : ''}`, (await bakery(objects).collect([], true)).note, `${left}${drawnSaid('meshed')}`);
    }
    {
      const { objects } = await made(more);
      // (Said first, as the Cages left out are, before what else the bake did and its own words.)
      const line = await bakery(objects).command([]);
      expect(`Bake SDF${more ? ', Cage 2 too' : ''}`, line.startsWith(`${left}${drawnSaid('baked')} · `) && line.includes(' · Bake SDF · The scene · baked · '), true);
    }
  }
  // A bake refused bakes nothing: Cage 1 alone selected, set to Subtract, only cuts, and nothing is said of it as drawn.
  {
    const { objects, one } = await made(true);
    one.userData.sdf.operation = 'subtract';
    expect('Bake SDF refused', await bakery(objects).command([one]), 'Bake SDF · Cage 1 only cuts: select the shapes it cuts too');
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// And a Cage whose level went back while they waited is baked or meshed at that level, and said so, as Export STL says it
// (scripts/cage-export-waits.test.mjs), and a Slice and Make Panels (cage-slice-waits, cage-panels-waits). Passed before;
// wrong versions, each run and failing here: the Cages at a level put back not said by Bake SDF, or by Mesh Master and
// the Hollower.
test('Bake SDF, Mesh Master and the Hollower say a Cage baked or meshed at the level it went back to', async () => {
  const why = 'its grid would hold 18.0 million samples', said = done => `Cage 1 is ${done} at Balanced: Extra fine could not be made (${why})`, seen = {};
  const run = { 'Mesh Master': objects => bakery(objects).collect([]).then(({ note }) => note), 'the Hollower': objects => bakery(objects).collect([], true).then(({ note }) => note),
    'Bake SDF': objects => bakery(objects).command([]).then(line => line.slice(0, said('baked').length + 3)) };
  for (const [name, press] of Object.entries(run)) {
    clearCageGrids(); setCageGridMaker(builder);
    const ball = sphere(0, 'Ball', 1.25), objects = [ball], one = cage('Cage 1', [70, 0, 0]);
    enlarged(objects, 40); ball.userData.sdf.blend = 0; objects.push(one);
    await cagesSettled([one]); cageShown(one); applyObjectVisibility(objects);
    setCageGridMaker({ build: (model, pixel, ask) => ask?.factor !== 2 ? builder.build(model, pixel, ask) : new Promise((_resolve, reject) => setTimeout(() => reject(new Error(why)), 20)) },
      undefined, ({ mesh, from }) => { setCageDetail(mesh, from); return [mesh]; });
    setCageDetail(one, 'extra-fine'); cageDetailChanged(one, 'balanced', 1); cageShown(one);
    seen[name] = [await press(objects), cageDetailOf(one).id];
  }
  assert.deepEqual(seen, { 'Mesh Master': [said('meshed'), 'balanced'], 'the Hollower': [said('meshed'), 'balanced'], 'Bake SDF': [`${said('baked')} · `, 'balanced'] });
});

// Where nothing could be meshed, Mesh Master and the Hollower stop (their host's collectExport) with what stopped them,
// and the Cages left out are said after it, as Export STL's line says them: they were lost ("Mesh Master stopped: There
// are no objects to export." of a Cage whose form could not be made, alone selected). A refusal worded for the panel is
// said as it is.
test('Mesh Master and the Hollower say the Cages left out where nothing could be meshed', async () => {
  const refused = 'This cell would fold over.', left = `Cage 1 was left out: its form could not be made (${refused})`, wrong = [];
  const none = 'There are no objects to export.', noSurface = 'The selection contains no mesh surfaces to export.';
  for (const hollowing of [false, true]) {
    clearCageGrids(); setCageGridMaker({ build: () => Promise.reject(new Error(refused)) });
    const one = cage('Cage 1'), pot = group('Pot', [one]), objects = [pot, one];
    await cagesSettled([one]);
    for (const [how, chosen, said] of [['nothing selected', [], noSurface], ['Cage 1 selected', [one], none], ['Pot, holding only Cage 1, selected', [pot], noSurface]]) {
      const why = await bakery(objects).collect(chosen, hollowing).then(() => 'collected', error => error.message);
      if (why !== `${said} · ${left}`) wrong.push(`${hollowing ? 'the Hollower' : 'Mesh Master'}, ${how}: ${why}`);
    }
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
  // A ball sliced in two, both pieces handed to Mesh Master together, Cage 1 left out beside them: the panel's refusal.
  clearCageGrids(); setCageGridMaker({ build: () => Promise.reject(new Error(refused)) });
  const ball = sphere(0, 'Ball'), objects = [ball], tools = page(objects);
  tools.selection.select([ball]);
  tools.cut(tools.pixel(.1, 2), tools.pixel(.1, -2));
  const one = cage('Cage 1', [200, 0, 0]);
  objects.push(one);
  await cagesSettled([one]);
  const refusal = await bakery(objects).collect([]).then(() => null, error => error);
  assert.deepEqual(panelRefused(refusal), { message: 'Mesh Master takes one sliced piece at a time, and 2 sliced pieces are here together.',
    detail: 'Select one piece and open Mesh Master again. Export STL writes them together, as separate solids.' });
});

// The export's line when the file could not be written, the button's own code with a stand-in that fails to write it
// (as scripts/export-line-order.test.mjs runs it): the Cages left out are said, as before; not those taken as drawn.
test('an export that fails says the Cages it left out, and nothing of those taken as drawn', async () => {
  const buttonJS = js(filesPart('  exportButton.onclick = async () => {', '  return { selectionSTL, slicedSolids };'));
  const status = { textContent: '' }, exportButton = {}, { outOfMemory, OUT_OF_MEMORY } = await load('worker-stop');
  const left = [{ name: 'Cage 2', reason: stopped }, { name: 'Cage 1', reason: stopped, drawn: true }];
  const dependencies = { isCage, isInteracting: () => false, workplane: { cancel() {} }, finishDrawing() {}, work: { exporting: false }, setSceneBusy() {}, slicedExport,
    selectionSTL: async () => { throw new Error('The selection contains no mesh surfaces to export.'); }, downloadSTL() {},
    getSelected: () => [], sdf: { meshing: {} }, exportObjects: () => [], exportCages: () => [], objects: [], isLocator: () => false, isModifier: () => false,
    softenedNote: () => '', nameOf: () => undefined, sceneLength: String, finerExportNote, slicedExportNote,
    cagesComing: () => Promise.resolve(left), cagesAwaited, cagesLeftOut, formsAwaited, status, exportButton,
    // (How the page tells that memory ran out, and what it says then: src/worker-stop.ts.)
    outOfMemory, OUT_OF_MEMORY };
  new Function(...Object.keys(dependencies), buttonJS)(...Object.values(dependencies));
  await exportButton.onclick();
  assert.equal(status.textContent, `Unable to export: The selection contains no mesh surfaces to export. · ${leftSaid('Cage 2')}`);
});

test('the Cages taken as drawn are named two at most, then how many more, each reason once', () => {
  const drawn = names => names.map(name => ({ name, reason: stopped, drawn: true }));
  assert.equal(cagesLeftOut(drawn(['Cage 1']), 'written'), drawnSaid('written'));
  assert.equal(cagesLeftOut(drawn(['Cage 1', 'Cage 2']), 'baked'), `Cage 1 and Cage 2 are baked as drawn: their newest forms could not be made just now (${stopped})`);
  assert.equal(cagesLeftOut(drawn(['Cage 1', 'Cage 2', 'Cage 3']), 'meshed'), `Cage 1 and 2 more are meshed as drawn: their newest forms could not be made just now (${stopped})`);
  // Nothing written: only those left out.
  assert.equal(cagesLeftOut([...drawn(['Cage 1']), { name: 'Cage 2', reason: stopped }]), leftSaid('Cage 2'));
  assert.equal(cagesLeftOut(drawn(['Cage 1'])), '');
});

// And a Cage taken at the level it went back to, the one chosen for it having been refused (24 December): said by the
// level it was taken at and the one that could not be made, and why where that is known; after those left out and those
// taken as drawn; and, as those are, only where something was written. Wrong cures, each run and failing here: such a
// Cage said to be left out too; said where nothing was written; the empty reason of one kept in brackets.
test('a Cage taken at the level it went back to is said so: its level, the one that could not be made, and why where it is known', () => {
  const why = 'the cage engine stopped part way, perhaps for want of memory';
  const back = (names, { now = 'Balanced', chosen = 'Extra fine', reason = why } = {}) => names.map(name => ({ name, reason, back: { chosen, now } }));
  assert.equal(cagesLeftOut(back(['Cage 1']), 'written'), `Cage 1 is written at Balanced: Extra fine could not be made (${why})`);
  assert.equal(cagesLeftOut(back(['Cage 1', 'Cage 2', 'Cage 3']), 'baked'), `Cage 1 and 2 more are baked at Balanced: Extra fine could not be made (${why})`);
  assert.equal(cagesLeftOut([...back(['Cage 1']), ...back(['Cage 2'], { now: 'Fine' })], 'taken'), `Cage 1 and Cage 2 are taken at the levels they had: Extra fine could not be made (${why})`);
  assert.equal(cagesLeftOut(back(['Cage 1'], { reason: '' }), 'sliced'), 'Cage 1 is sliced at Balanced: Extra fine could not be made');
  assert.equal(cagesLeftOut([...back(['Cage 1'], { reason: '' }), ...back(['Cage 2'])], 'written'), `Cage 1 and Cage 2 are written at Balanced: Extra fine could not be made (${why})`);
  assert.equal(cagesLeftOut([...back(['Cage 1']), { name: 'Cage 2', reason: stopped }], 'written'), `${leftSaid('Cage 2')} · Cage 1 is written at Balanced: Extra fine could not be made (${why})`);
  assert.equal(cagesLeftOut(back(['Cage 1'])), '');
});

// The footer as main.ts wires it: the teller over setCageGridMaker's onChange (the code from "const finest" up to the
// sizes of new shapes, as scripts/cage-detail-inspector.test.mjs runs it), told whether the Cages in the helper's trouble
// are drawn.
const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
function footer(objects, lines) {
  const from = '  const finest = ', to = '  // (Esper is millimetres:';
  const start = mainSource.indexOf(from), end = mainSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start);
  const code = js(mainSource.slice(start, end)).replace(/\bimport\(/g, 'importModule(');
  let told;
  const page = { line: '' };
  const scope = { CAGE_DETAIL_LEVELS, objects, isCage, cageDetailOf, bytes: undefined, lazyCageGridMaker, cageFetchFailed, cageTeller, cageTroubled, cageWaiting, cageAwaited,
    importModule: async () => ({ createCageClient: () => builder }), setCageGridMaker: (maker, onChange) => { told = onChange; },
    putCageDetailBack() {}, report: line => { page.line = line; lines.push(line); }, modifiers: { update() {} }, invalidate() {}, hasActiveGesture: () => false,
    objectOptions: { sync() {} }, inspector: { sync() {} }, document: { querySelector: () => ({ textContent: page.line }), querySelectorAll: () => [] } };
  new Function(...Object.keys(scope), code)(...Object.values(scope));
  assert.equal(typeof told, 'function');
  return told;
}

test('the footer says a Cage still drawn stays as drawn until the helper tries again, never that it takes no part', async () => {
  clearCageGrids();
  const one = cage('Cage 1'), objects = [one], lines = [];
  const told = footer(objects, lines);
  setCageGridMaker(builder, told);
  await cagesSettled(objects);
  // (Drawn, as the page's next frame draws it once its grid has come.)
  assert.ok(cageShown(one), 'Cage 1 drawn');
  moved(one);
  setCageGridMaker({ build: () => Promise.reject(cageHelperTrouble(stopped)) }, told);
  await cagesSettled(objects);
  assert.equal(lines.at(-1), `Cage · The cage helper could not make its newest form just now, so it stays as drawn until it tries again: ${stopped}`);
  // Cage 2 added, its form never made, in the same trouble: it takes no part until the helper tries again, said so.
  const two = cage('Cage 2', [100, 0, 0], cageForm('curl'));
  objects.push(two);
  await cagesSettled([two]);
  assert.equal(lines.at(-1), `Cage · The cage helper could not make its form just now, so it takes no part until it tries again: ${stopped}`);
  assert.ok(!lines.some(line => line.includes('stays as drawn') && line.includes('takes no part')));
  // The engine's build not fetched just now, a Cage drawn: the same, in its own words.
  assert.equal(cageTroubleSaid(CAGE_ENGINE_UNREACHED, true, true), 'Cage · The cage engine could not be fetched just now, so it stays as drawn until it tries again.');
  assert.equal(cageTroubleSaid(CAGE_ENGINE_UNREACHED, true), 'Cage · The cage engine could not be fetched just now, so it takes no part until it tries again.');
});
