import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

// The export line puts first what the owner must act on (the review of 19 December). The footer shows about 190
// characters (the whole line on hover), and the Finer where detailed note, which asks nothing of anyone, stood before
// the sliced pieces' notes, so a piece that fails the print check was told out of view. Now, after "Exported … in
// millimetres", come the sliced pieces' warnings (a piece that fails the print check in this file, pieces that would
// not close, a cut that could not be followed, a piece a slicer may join to another); then what was meshed coarser
// and what may come out softened (the third review: a softened note of 180 characters before them pushed a failing
// piece out of view); then the advice for a file of a piece alone, said once, naming every piece it is for (the fourth
// round's check: said straight after its warning, in 187 characters, it pushed what was meshed coarser and what may
// come out softened out of view); then what was written, and the search cut short; then Finer where detailed.
//
// Wrong cures tried, each failing a test: the Finer note before the sliced notes (as before); the sliced notes in their
// old order (the separate solids first); the pieces a slicer may join left after the separate solids; the coarser and
// softened notes before the sliced warnings (as before); the softened note after all the sliced notes; the advice for
// a file of a piece alone said after each warning; the advice said straight after the warnings, before what was meshed
// coarser and what may come out softened (as before), shortened or not; the advice after what was written; the advice
// with no piece named.
const { slicedExport, slicedExportNote, finerExportNote } = await load('export-selection');
const { softenedNote } = await load('thin-shape');
const { cagesComing, cagesAwaited, cagesLeftOut, formsAwaited } = await load('object-visibility');
const { isCage, CAGE_KIND } = await load('grid-shape');
// (How the page tells that memory ran out, and what it says then: src/worker-stop.ts.)
const { outOfMemory, OUT_OF_MEMORY } = await load('worker-stop');

const source = readFileSync(new URL('../src/main-files.ts', import.meta.url), 'utf8');
const start = source.indexOf('  exportButton.onclick = async () => {'), end = source.indexOf('  return { selectionSTL, slicedSolids };', start);
assert.ok(start >= 0 && end > start, 'main-files.ts still sets the Export STL button\'s click, then hands back selectionSTL');
const buttonJS = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

const pieces = () => [{ name: 'Ball', userData: {} }, { name: 'Ball · other side', userData: {} }];
/** What the footer says after Export STL, the page's own button, its file written by a stand-in that tells what `said`
 * holds (as the writer and the parting tell an export's record); `cagesFailed`, each Cage left out, by name, and why its
 * form could not be made; `failing`, why the file could not be written, if it could not. */
async function exportLine(said, meshes = pieces(), names = new Map(), cagesFailed = null, failing = null) {
  const status = { textContent: '' }, exportButton = {};
  const dependencies = { isCage, isInteracting: () => false, workplane: { cancel() {} }, finishDrawing() {}, work: { exporting: false }, setSceneBusy() {}, slicedExport,
    selectionSTL: async (chosen, meshing, spared, told) => {
      if (failing) throw new Error(failing);
      Object.assign(told, said); return new DataView(new ArrayBuffer(84));
    }, downloadSTL() {},
    getSelected: () => [], sdf: { meshing: {} }, exportObjects: () => meshes, exportCages: () => [], objects: meshes, isLocator: () => false, isModifier: () => false,
    softenedNote, nameOf: id => names.get(id), sceneLength: value => `${value} mm`, finerExportNote, slicedExportNote,
    // (No Cage among the stand-ins' meshes: `cagesFailed` is what cagesComing tells of the Cages once they have settled.)
    cagesComing: cagesFailed ? () => Promise.resolve(cagesFailed) : cagesComing, cagesAwaited, cagesLeftOut, formsAwaited, status, exportButton, outOfMemory, OUT_OF_MEMORY };
  new Function(...Object.keys(dependencies), buttonJS)(...Object.values(dependencies));
  await exportButton.onclick();
  return status.textContent;
}
const refined = { marked: 9, cells: 4419, before: 23868, after: 60490 };
const finer = ' · Finer where detailed: 4,419 cells meshed twice as finely, 23,868 triangles became 60,490';
const names = new Map([[1, 'Ball'], [2, 'Ball · other side']]);

test('a sliced piece that fails the print check is told first, in the footer\'s view; Finer where detailed comes last', async () => {
  const line = await exportLine({ solids: 2, order: [1, 2], names, lost: [2], refined });
  assert.ok(line === 'Exported 2 mesh object(s) to esper.stl in millimetres'
    + ' · Ball · other side fails Mesh Master\'s print check in this file, though it passes before being set apart at the cut'
    + ' · For a file of Ball · other side alone, select it and export it: meshed alone, it can differ a little where it blends; check it in Mesh Master'
    + ' · 2 sliced pieces written as 2 separate solids, set 0.01 mm apart at the cut' + finer, line);
  assert.ok(line.indexOf('fails Mesh Master\'s print check') + 'fails Mesh Master\'s print check'.length < 190, 'in the footer\'s view');
  // With nothing sliced, Finer where detailed follows what was exported, as before.
  assert.equal(await exportLine({ refined }, pieces().slice(0, 1)), `Exported 1 mesh object(s) to esper.stl in millimetres${finer}`);
});

test('the sliced pieces that would not close come before what was meshed coarser, and Finer where detailed last', async () => {
  // (A form whose pieces would not close is written again as one solid, as drawn: none parted the second time.)
  const coarse = pieces().map(mesh => ({ ...mesh, userData: { volumeMetrics: { quality: 'export', coarsened: 2 } } }));
  assert.equal(await exportLine({ solids: 0, unclosed: 1, refined }, coarse), 'Exported 2 mesh object(s) to esper.stl in millimetres'
    + ' · Sliced pieces that would not close as separate solids are written as drawn, which may be open too'
    + ' · Volumes sampled 2.0× coarser to fit the RAM allowance; raise it in the Inspector for full detail' + finer);
  // With nothing sliced, what was meshed coarser follows what was exported, as before.
  assert.equal(await exportLine({ refined }, coarse.slice(0, 1)), 'Exported 1 mesh object(s) to esper.stl in millimetres'
    + ' · Volumes sampled 2.0× coarser to fit the RAM allowance; raise it in the Inspector for full detail' + finer);
});

// A Cage's RAM allowance follows its Detail, and it has no box of its own in the Inspector: where only Cages were
// meshed coarser to fit it, the footer says so without telling the owner to raise it there; where a converted mesh
// was too, the advice stays, as before.
// Seen failing: before the Cage's words differed (the advice told of a box a Cage does not have); and on the advice
// left out wherever a Cage was among the coarser ones, a converted mesh beside it.
test('a Cage meshed coarser to fit its RAM allowance is told so without advice it cannot follow', async () => {
  const metrics = { volumeMetrics: { quality: 'export', coarsened: 1.5 } };
  const cageMesh = { name: 'Cage 1', userData: { kind: CAGE_KIND, ...metrics } }, converted = { name: 'Vase', userData: { kind: 'sdf-volume', ...metrics } };
  assert.equal(await exportLine({ refined }, [cageMesh]), 'Exported 1 mesh object(s) to esper.stl in millimetres'
    + ' · Volumes sampled 1.5× coarser to fit the RAM allowance' + finer);
  assert.equal(await exportLine({ refined }, [cageMesh, converted]), 'Exported 2 mesh object(s) to esper.stl in millimetres'
    + ' · Volumes sampled 1.5× coarser to fit the RAM allowance; raise it in the Inspector for full detail' + finer);
  // (A Cage meshed as asked, beside a converted mesh meshed coarser: the advice, for the converted mesh.)
  assert.equal(await exportLine({ refined }, [{ ...cageMesh, userData: { kind: CAGE_KIND } }, converted]), 'Exported 2 mesh object(s) to esper.stl in millimetres'
    + ' · Volumes sampled 1.5× coarser to fit the RAM allowance; raise it in the Inspector for full detail' + finer);
});

test('a sliced piece that fails the print check comes before what may come out softened, and what was written after both', async () => {
  // The review's scene: Vase, sliced in two, meshed 2 times coarser, its handle thin beside it; the far piece fails the
  // print check in this file.
  const softened = { ids: ['k'], beside: 'v', thin: 2.4 };
  const vase = [{ name: 'Vase', userData: { volumeMetrics: { quality: 'export', coarsened: 2, softened } } }, { name: 'Vase · other side', userData: {} }];
  const line = await exportLine({ solids: 2, order: [1, 2], names: new Map([[1, 'Vase'], [2, 'Vase · other side']]), lost: [2], refined }, vase,
    new Map([['k', 'Handle'], ['v', 'Vase']]));
  const order = ['Vase · other side fails Mesh Master\'s print check', '2.0× coarser', 'Handle is thin beside Vase (2.4 mm across its thinnest side) and may come out softened',
    'For a file of Vase · other side alone', '2 sliced pieces written as 2 separate solids', 'Finer where detailed'].map(words => line.indexOf(words));
  assert.ok(order.every(at => at >= 0), line);
  assert.deepEqual([...order].sort((a, b) => a - b), order, line);
  assert.ok(line.indexOf('fails Mesh Master\'s print check') + 'fails Mesh Master\'s print check'.length < 190, 'in the footer\'s view');
});

test('what was meshed coarser, and what may come out softened, follow a failing piece\'s warning at once, in the footer\'s view', async () => {
  // The fourth round's check, through this same button: a sliced piece fails the print check in the file, and its form
  // was meshed 2 times coarser, or has a thin handle, or both. Said straight after the piece's warning, the advice for a
  // file of it alone (187 characters) pushed what was meshed coarser to character 381 and what may come out softened
  // to 425, where the footer shows about 190. The warning itself ends at character 170, so the two could not both be
  // in view with any advice before them: the advice comes after them, shorter, naming the piece.
  const softened = { ids: ['k'], beside: 'v', thin: 2.4 }, handle = new Map([['k', 'Handle'], ['v', 'Vase']]);
  const cases = [
    ['coarser, for the RAM allowance', 'Ball', { coarsened: 2 }, ' · Volumes sampled 2.0× coarser'],
    ['coarser, for one lattice', 'Ball', { coarsened: 1.6, coarsenedFor: 'cells' }, ' · Sampled 1.6× coarser'],
    ['softened', 'Vase', { softened }, ' · Handle is thin beside Vase'],
    ['coarser and softened', 'Vase', { coarsened: 2, softened }, ' · Volumes sampled 2.0× coarser'],
  ];
  const wrong = [];
  for (const [label, name, metrics, note] of cases) {
    const other = `${name} · other side`, told = { solids: 2, order: [1, 2], names: new Map([[1, name], [2, other]]), lost: [2], refined };
    const line = await exportLine(told, [{ name, userData: { volumeMetrics: { quality: 'export', ...metrics } } }, { name: other, userData: {} }], handle);
    const warning = ` · ${other} fails Mesh Master's print check in this file, though it passes before being set apart at the cut`;
    const at = line.indexOf(note), advice = line.indexOf(` · For a file of ${other} alone, select it and export it`);
    if (!(at === line.indexOf(warning) + warning.length && at < 190 && advice > line.indexOf('coarser') && advice > line.indexOf('softened')
      && advice < line.indexOf('2 sliced pieces written'))) wrong.push(`${label}: ${line}`);
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

test('the advice for a file of a piece alone is said once, naming every piece it is for, after the warnings', () => {
  const told = { ...slicedExport(), solids: 3, order: [1, 2, 3], names: new Map([[1, 'Pot'], [2, 'Lid'], [3, 'Spout']]), lost: [2], near: [3] };
  const note = slicedExportNote(told), alone = ' · For a file of Lid or Spout alone, select it and export it: meshed alone, it can differ a little where it blends; check it in Mesh Master';
  assert.equal(note.split('For a file of').length, 2, note);
  assert.ok(note.includes(alone) && note.indexOf(alone) > note.indexOf('Spout still lies within'), note);
  // One piece, or pieces of one warning: named all the same.
  assert.ok(slicedExportNote({ ...told, near: [] }).includes('though it passes before being set apart at the cut · For a file of Lid alone, select it and export it'));
  assert.ok(slicedExportNote({ ...told, lost: [], near: [2, 3] }).includes('so a slicer may join them there · For a file of Lid or Spout alone, select it and export it'));
});

test('among the sliced pieces\' notes, the warnings come first, then what was written, and the search cut short last', () => {
  const told = { ...slicedExport(), solids: 3, order: [1, 2, 3], names: new Map([[1, 'Pot'], [2, 'Lid'], [3, 'Spout']]), lost: [2], near: [3],
    unclosed: 1, whole: 1, joined: 1, instanced: 1, stopped: true };
  const note = slicedExportNote(told);
  const order = ['Lid fails Mesh Master\'s print check', 'would not close as separate solids', 'whose cut could not be followed', 'Spout still lies within',
    'For a file of Lid or Spout alone', '3 sliced pieces written as 3 separate solids', 'that another shape joins', 'that an instance shows together', 'was cut short'].map(words => note.indexOf(words));
  assert.ok(order.every(at => at >= 0), note);
  assert.deepEqual([...order].sort((a, b) => a - b), order, note);
});

// A Cage whose form could not be made is left out of the file, and said (docs/cage-in-esper.md). The note is a warning:
// it comes straight after the sliced pieces' warnings, which keep their place in the footer's view (what the file holds
// of a sliced piece can be learnt only here, while a Cage left out shows nothing on the screen either, and was said
// when its form failed), and before what was meshed coarser, what may come out softened, the advice, what was written
// and Finer where detailed. Wrong cures tried, each failing this test: the note last (as merged); the note first, before
// the sliced pieces' warnings (the failing piece pushed out of the footer's view); the note after what was meshed
// coarser and what may come out softened.
test('a Cage left out of the file is said among the warnings: after the sliced pieces\' warnings, before what was meshed coarser and the rest', async () => {
  const reason = 'The cage\'s surface could not be made.', cage = ` · Cage 1 was left out: its form could not be made (${reason})`, failed = [{ name: 'Cage 1', reason }];
  const softened = { ids: ['k'], beside: 'v', thin: 2.4 };
  const vase = [{ name: 'Vase', userData: { volumeMetrics: { quality: 'export', coarsened: 2, softened } } }, { name: 'Vase · other side', userData: {} }];
  const line = await exportLine({ solids: 2, order: [1, 2], names: new Map([[1, 'Vase'], [2, 'Vase · other side']]), lost: [2], refined }, vase,
    new Map([['k', 'Handle'], ['v', 'Vase']]), failed);
  const warning = ' · Vase · other side fails Mesh Master\'s print check in this file, though it passes before being set apart at the cut';
  assert.ok(line.startsWith(`Exported 2 mesh object(s) to esper.stl in millimetres${warning}${cage} · Volumes sampled 2.0× coarser`), line);
  assert.ok(line.endsWith(finer) && line.split('was left out').length === 2, line);
  assert.ok(line.indexOf('fails Mesh Master\'s print check') + 'fails Mesh Master\'s print check'.length < 190, 'in the footer\'s view');
  // With nothing sliced: straight after what was exported, before what was meshed coarser.
  const coarse = [{ name: 'Ball', userData: { volumeMetrics: { quality: 'export', coarsened: 2 } } }];
  assert.equal(await exportLine({ refined }, coarse, new Map(), failed), `Exported 1 mesh object(s) to esper.stl in millimetres${cage}`
    + ' · Volumes sampled 2.0× coarser to fit the RAM allowance; raise it in the Inspector for full detail' + finer);
});

// An export that fails says the Cages it left out too (the review of 20 December): with every piece of a sliced Cage
// left without a form, it said only "Unable to export: The selection contains no mesh surfaces to export.", which the
// Cage's form not made explains. With no Cage, as before.
test('an export that fails still says the Cages it left out', async () => {
  const empty = 'The selection contains no mesh surfaces to export.';
  assert.equal(await exportLine({}, pieces(), new Map(), [{ name: 'Cage 1', reason: 'This cell would fold over.' }], empty),
    `Unable to export: ${empty} · Cage 1 was left out: its form could not be made (This cell would fold over.)`);
  assert.equal(await exportLine({}, pieces(), new Map(), null, empty), `Unable to export: ${empty}`);
});
