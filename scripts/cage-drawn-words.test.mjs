import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { wasm, sphere, isSDF, normalizeSDF, group, page } from './slice-kit.mjs';
import { enlarged } from './slice-export-kit.mjs';
import { bakery } from './bake-kit.mjs';

// A Cage still drawn from an older grid is written as drawn, and the words say so (the lead's pick 6, stage 1c's fourth
// round). Where the cage helper stopped while an export, Bake SDF, Mesh Master or the Hollower waited for a moved Cage's
// new grid, the export said "Cage 1 was left out: its form could not be made (The cage helper stopped.)", yet the Cage
// still showed its old pose's grid, took part, and the file held it at that pose; and the footer said the Cage "takes no
// part until it tries again". Now such a Cage is said to be written (baked, meshed) as drawn, its newest form not made
// just now; one with nothing to draw is left out and said so, as before; a line that says nothing was written says
// nothing of the Cages taken as drawn; and the footer says a Cage still drawn stays as drawn until the helper tries again.
//
// Run through the page's own Export STL (main-files.ts, selectionSTL and the button, the mesher's jobs run here as its
// helper workers run them, the Cage's volume jobs too), main-bake.ts's own Bake SDF, Mesh Master's and the Hollower's
// host (scripts/bake-kit.mjs), and main.ts's own wiring of the footer (setCageGridMaker's onChange and its teller).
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
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown, cageHelperTrouble, lazyCageGridMaker, cageTroubled, cageWaiting } = await load('cage-volumes');
const visibility = await load('object-visibility');
const { isObjectHidden, cagesComing, cagesAwaited, cagesLeftOut, formsAwaited, applyObjectVisibility } = visibility;
const { exportCages, exportObjects, exportSDFSources, meshExportSDFs, slicedExport, slicedExportNote, finerExportNote, closingAgain } = await load('export-selection');
const { meshSDFAsync } = await load('sdf');
const { sdfAssemblies } = await load('sdf-scope');
const { needsVolumeCPU } = await load('sdf-job');
const { executeSDFJob } = await load('sdf-job-executor');
const { executeVolumeJob } = await load('volume');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeMeshTask } = await load('mesh-job');
const { stlSurfaces } = await load('stl');
const { createModifiers, sourceGeometry } = await load('modifiers');
const { MAX_VOLUME_MEMORY_MB } = await load('volume-types');
const { isCage } = await load('grid-shape');
const { CAGE_DETAIL_LEVELS } = await load('volume-quality');
const { cageDetailOf } = await load('cage-record');
const { cageFetchFailed, cageTeller, cageTroubleSaid, CAGE_ENGINE_UNREACHED } = await load('cage-fetch');
const { panelRefused } = await load('panel-refusal');

const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
const kernel = createVolumeKernel(await instantiateVolumeKernel(generated('sphere.wasm')));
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

// Export STL as the page runs it: selectionSTL and the Export STL button, cut out of main-files.ts, with the mesh
// worker's own client, its worker a stand-in that does the mesh worker's own tasks, and the mesher's jobs run as the
// helper workers run them (a Cage's in the volume kernel), as scripts/slice-export-page.test.mjs runs it.
const filesSource = readFileSync(new URL('../src/main-files.ts', import.meta.url), 'utf8');
const filesPart = (from, to) => {
  const start = filesSource.indexOf(from), end = filesSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `main-files.ts still has ${JSON.stringify(from)} before ${JSON.stringify(to)}`);
  return filesSource.slice(start, end);
};
const js = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const exportJS = js(filesPart('  async function selectionSTL(', '  // How many solids Export STL would write the sliced pieces of')
  + filesPart('  exportButton.onclick = async () => {', '  return { selectionSTL, slicedSolids };'));
let serial = 0;
/** A module of src with its imports given (`imports`), as scripts/mesh-worker.test.mjs loads the client. */
async function injected(name, imports) {
  const key = `esper-cage-drawn-words-${++serial}`; globalThis[key] = imports;
  const source = readFileSync(new URL(`../src/${name}.ts`, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replace(/^import .*?;\n/gm, '');
  try { return await import(`data:text/javascript;base64,${Buffer.from(`const {${Object.keys(imports).join(',')}} = globalThis[${JSON.stringify(key)}];\n${code}`).toString('base64')}`); }
  finally { delete globalThis[key]; }
}
/** Export STL of `objects` pressed on the page, `selected` selected: the footer's line, and the file written (none where
 * it could not be). */
async function exported(objects, selected = []) {
  applyObjectVisibility(objects);
  const downloaded = [];
  class MeshWorker {
    onmessage; onerror;
    constructor() { setTimeout(() => this.onmessage({ data: { type: 'ready' } })); }
    postMessage(message, transfer = []) {
      const { id, task } = structuredClone(message, { transfer });
      setTimeout(() => {
        let data;
        try { data = { type: 'result', id, ...executeMeshTask(task) }; } catch (error) { data = { type: 'error', id, error: error.message }; }
        this.onmessage({ data });
      });
    }
    terminate() {}
  }
  const { createMeshWorker } = await injected('mesh-worker-client', { MeshWorker, executeMeshTask });
  const meshWorker = createMeshWorker(() => {});
  const cuttingSDFs = () => {
    const models = objects.filter(isSDF), held = sdfAssemblies(models, objects);
    return new Set(models.filter(mesh => (normalizeSDF(mesh.userData.sdf).operation !== 'union' || held.has(mesh)) && !isObjectHidden(mesh, objects)));
  };
  const sdfWorker = { async run(job) { return needsVolumeCPU(job) ? executeVolumeJob(wasm, kernel, job) : executeSDFJob(wasm, job); }, cancel() {} };
  const work = { volumeConversionKey: null, meshOperation: null, exporting: false, slicing: false, conversionRepairing: false, baking: null, ioVersion: 0, cancelFileRead: undefined };
  const status = { textContent: '' }, exportButton = {};
  const dependencies = {
    modifiers: { update() {} }, getSelected: () => selected, exportCages, exportObjects, objects, exportSDFSources, isSDF, meshWorker, stlSurfaces, MAX_VOLUME_MEMORY_MB,
    cuttingSDFs, meshExportSDFs, meshSDFAsync, sdfWorker, sourceGeometry, createModifiers, report() {}, closingAgain,
    sdf: { meshing: { resolution: 1, decimation: 0 }, geometry: mesh => mesh.geometry }, isCage,
    isInteracting: () => false, workplane: { cancel() {} }, finishDrawing() {}, work, setSceneBusy() {}, slicedExport, downloadSTL: file => downloaded.push(file),
    isLocator: () => false, isModifier: () => false, softenedNote: () => '', nameOf: () => undefined, sceneLength: String, slicedExportNote, finerExportNote,
    cagesComing, cagesAwaited, cagesLeftOut, formsAwaited, status, exportButton,
  };
  new Function(...Object.keys(dependencies), `${exportJS}\nreturn { selectionSTL };`)(...Object.values(dependencies));
  await exportButton.onclick();
  return { line: status.textContent, file: downloaded[0] && createHash('sha256').update(new Uint8Array(downloaded[0].buffer, downloaded[0].byteOffset, downloaded[0].byteLength)).digest('hex') };
}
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
  const status = { textContent: '' }, exportButton = {};
  const left = [{ name: 'Cage 2', reason: stopped }, { name: 'Cage 1', reason: stopped, drawn: true }];
  const dependencies = { isCage, isInteracting: () => false, workplane: { cancel() {} }, finishDrawing() {}, work: { exporting: false }, setSceneBusy() {}, slicedExport,
    selectionSTL: async () => { throw new Error('The selection contains no mesh surfaces to export.'); }, downloadSTL() {},
    getSelected: () => [], sdf: { meshing: {} }, exportObjects: () => [], exportCages: () => [], objects: [], isLocator: () => false, isModifier: () => false,
    softenedNote: () => '', nameOf: () => undefined, sceneLength: String, finerExportNote, slicedExportNote,
    cagesComing: () => Promise.resolve(left), cagesAwaited, cagesLeftOut, formsAwaited, status, exportButton };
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
  const scope = { CAGE_DETAIL_LEVELS, objects, isCage, cageDetailOf, bytes: undefined, lazyCageGridMaker, cageFetchFailed, cageTeller, cageTroubled, cageWaiting,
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
