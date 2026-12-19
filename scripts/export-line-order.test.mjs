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
// piece out of view); then what was written, and the search cut short; then Finer where detailed. A piece's advice
// for a file of it alone is said once, for all the pieces it is for.
//
// Wrong cures tried, each failing a test: the Finer note before the sliced notes (as before); the sliced notes in their
// old order (the separate solids first); the pieces a slicer may join left after the separate solids; the coarser and
// softened notes before the sliced warnings (as before); the softened note after all the sliced notes; the advice for
// a file of a piece alone said after each warning.
const { slicedExport, slicedExportNote, finerExportNote } = await load('export-selection');
const { softenedNote } = await load('thin-shape');

const source = readFileSync(new URL('../src/main-files.ts', import.meta.url), 'utf8');
const start = source.indexOf('  exportButton.onclick = async () => {'), end = source.indexOf('  return { selectionSTL, slicedSolids };', start);
assert.ok(start >= 0 && end > start, 'main-files.ts still sets the Export STL button\'s click, then hands back selectionSTL');
const buttonJS = ts.transpileModule(source.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

const pieces = () => [{ name: 'Ball', userData: {} }, { name: 'Ball · other side', userData: {} }];
/** What the footer says after Export STL, the page's own button, its file written by a stand-in that tells what `said`
 * holds (as the writer and the parting tell an export's record). */
async function exportLine(said, meshes = pieces(), names = new Map()) {
  const status = { textContent: '' }, exportButton = {};
  const dependencies = { isInteracting: () => false, workplane: { cancel() {} }, finishDrawing() {}, work: { exporting: false }, setSceneBusy() {}, slicedExport,
    selectionSTL: async (chosen, meshing, spared, told) => { Object.assign(told, said); return new DataView(new ArrayBuffer(84)); }, downloadSTL() {},
    getSelected: () => [], sdf: { meshing: {} }, exportObjects: () => meshes, objects: meshes, isLocator: () => false, isModifier: () => false,
    softenedNote, nameOf: id => names.get(id), sceneLength: value => `${value} mm`, finerExportNote, slicedExportNote, status, exportButton };
  new Function(...Object.keys(dependencies), buttonJS)(...Object.values(dependencies));
  await exportButton.onclick();
  return status.textContent;
}
const refined = { marked: 9, cells: 4419, before: 23868, after: 60490 };
const finer = ' · Finer where detailed: 4,419 cells meshed twice as finely, 23,868 triangles became 60,490';
const names = new Map([[1, 'Ball'], [2, 'Ball · other side']]);

test('a sliced piece that fails the print check is told first, in the footer\'s view; Finer where detailed comes last', async () => {
  const line = await exportLine({ solids: 2, order: [1, 2], names, lost: [2], refined });
  assert.equal(line, 'Exported 2 mesh object(s) to esper.stl in millimetres'
    + ' · Ball · other side fails Mesh Master\'s print check in this file, though it passes before being set apart at the cut; for a file of it alone,'
    + ' select it and export it: it is meshed without the other pieces, so where it blends with another shape it can come out a little different; check it in Mesh Master'
    + ' · 2 sliced pieces written as 2 separate solids, set 0.01 mm apart at the cut' + finer);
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

test('a sliced piece that fails the print check comes before what may come out softened, and what was written after both', async () => {
  // The review's scene: Vase, sliced in two, meshed 2 times coarser, its handle thin beside it; the far piece fails the
  // print check in this file.
  const softened = { ids: ['k'], beside: 'v', thin: 2.4 };
  const vase = [{ name: 'Vase', userData: { volumeMetrics: { quality: 'export', coarsened: 2, softened } } }, { name: 'Vase · other side', userData: {} }];
  const line = await exportLine({ solids: 2, order: [1, 2], names: new Map([[1, 'Vase'], [2, 'Vase · other side']]), lost: [2], refined }, vase,
    new Map([['k', 'Handle'], ['v', 'Vase']]));
  const order = ['Vase · other side fails Mesh Master\'s print check', '2.0× coarser', 'Handle is thin beside Vase (2.4 mm across its thinnest side) and may come out softened',
    '2 sliced pieces written as 2 separate solids', 'Finer where detailed'].map(words => line.indexOf(words));
  assert.ok(order.every(at => at >= 0), line);
  assert.deepEqual([...order].sort((a, b) => a - b), order, line);
  assert.ok(line.indexOf('fails Mesh Master\'s print check') + 'fails Mesh Master\'s print check'.length < 190, 'in the footer\'s view');
});

test('the advice for a file of a piece alone is said once, for every piece it is for', () => {
  const told = { ...slicedExport(), solids: 3, order: [1, 2, 3], names: new Map([[1, 'Pot'], [2, 'Lid'], [3, 'Spout']]), lost: [2], near: [3] };
  const note = slicedExportNote(told), alone = '; for a file of Lid or Spout alone, select it and export it: it is meshed without the other pieces,';
  assert.equal(note.split('for a file of').length, 2, note);
  assert.ok(note.includes(alone) && note.indexOf(alone) > note.indexOf('Spout still lies within'), note);
  // One piece, or pieces of one warning: as before.
  assert.ok(slicedExportNote({ ...told, near: [] }).includes('though it passes before being set apart at the cut; for a file of it alone, select it and export it'));
  assert.ok(slicedExportNote({ ...told, lost: [], near: [2, 3] }).includes('so a slicer may join them there; for a file of each alone, select each and export it'));
});

test('among the sliced pieces\' notes, the warnings come first, then what was written, and the search cut short last', () => {
  const told = { ...slicedExport(), solids: 3, order: [1, 2, 3], names: new Map([[1, 'Pot'], [2, 'Lid'], [3, 'Spout']]), lost: [2], near: [3],
    unclosed: 1, whole: 1, joined: 1, instanced: 1, stopped: true };
  const note = slicedExportNote(told);
  const order = ['Lid fails Mesh Master\'s print check', 'would not close as separate solids', 'whose cut could not be followed', 'Spout still lies within',
    '3 sliced pieces written as 3 separate solids', 'that another shape joins', 'that an instance shows together', 'was cut short'].map(words => note.indexOf(words));
  assert.ok(order.every(at => at >= 0), note);
  assert.deepEqual([...order].sort((a, b) => a - b), order, note);
});
