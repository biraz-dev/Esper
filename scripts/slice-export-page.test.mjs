import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { page, sphere, withDescendants, wasm, isSDF, normalizeSDF } from './slice-kit.mjs';
import { rng, seeded } from './slice-search-kit.mjs';
import { exportedSTL } from './slice-export-kit.mjs';

// While Export STL makes the file of a sliced form, the page's own thread does what the live site does there and little
// more: the mesher's jobs run on its helper workers, and the file is written in the mesh worker (src/main-files.ts
// selectionSTL). A reviewer found the page working for seconds after the mesher had answered, judging whether the
// pieces of a form written whole lie apart in the file (every corner of both pieces looked up in 27 cells keyed by
// strings): an 80 mm ball of Blend 10 mm sliced by a Line, its other piece moved 3 mm apart, 7.6 s at Detail 4 and
// 1.5 s at Detail 2, where the live site spends nothing; pushed 3 mm in, 1.2 s. Here too, pieces moved a hair (still
// parted) took 0.4 to 1.1 s at Detail 4 joining a part's triangles across frames (keyed by strings too), and pieces in
// place 0.1 s copying them corner by corner.
// The page's own time is all of the export's but the mesher's jobs and the work it hands to the mesh worker (judging
// and joining: stand-ins here, timed apart); it is held against the mesher's time in the same run, so that a slower or
// busier computer slows both. What the export line is told stays what it was.
const { meshSDFAsync, sdfSeed } = await load('sdf');
const { sdfAssemblies } = await load('sdf-scope');
const { executeSDFJob } = await load('sdf-job-executor');
const THREE = await import('three');
const { isObjectHidden, cagesComing, cagesAwaited, cagesLeftOut, formsAwaited } = await load('object-visibility');
const { setCageGridMaker, clearCageGrids, cageWaiting, holdCageGrids } = await load('cage-volumes');
const { newCageMesh } = await load('cage-record');
const { cageForm } = await load('cage-forms');
const { exportCages, exportObjects, exportSDFSources, meshExportSDFs, slicedExport, slicedExportNote, finerExportNote, closingAgain } = await load('export-selection');
const solidsApart = await load('solids-apart');
const joinCorners = await load('join-corners').catch(() => ({}));
const { executeMeshTask } = await load('mesh-job');
// (How the page tells that memory ran out, and what it says then: src/worker-stop.ts.)
const { workerFailure, outOfMemory, OUT_OF_MEMORY } = await load('worker-stop');
const { stlSurfaces } = await load('stl');
const { createModifiers, sourceGeometry } = await load('modifiers');
const { MAX_VOLUME_MEMORY_MB } = await load('volume-types');

const SIZE = 40;
/** The reviewer's scene: a ball 80 mm across, Blend 10 mm, sliced by a Line at x = 6 mm through the cut tools' own
 * Slice; then `change` (the other piece and its cutter moved together, as W moves them). */
function ball(change = () => {}) {
  return seeded(rng(11), () => {
    const objects = [sphere(0, 'Ball', 1)], tools = page(objects);
    tools.selection.select([objects[0]]); tools.cut(tools.pixel(.15, 2), tools.pixel(.15, -2));
    assert.match(tools.reports.at(-1) ?? '', /two pieces/);
    for (const object of objects) {
      object.position.multiplyScalar(SIZE); object.scale.multiplyScalar(SIZE);
      const { sdf } = object.userData;
      if (sdf) for (const key of ['blend', 'wall']) if (typeof sdf[key] === 'number') sdf[key] *= SIZE;
      object.updateMatrixWorld(true);
    }
    const other = objects.find(object => / · other side$/.test(object.name));
    change(withDescendants([other], objects));
    for (const object of objects) object.updateMatrixWorld(true);
    return objects;
  });
}
const moved = by => below => { for (const object of below) object.position.x += by; };

/** Export STL's meshing of `objects` (nothing selected) at `resolution`, as the page makes it: the mesher's jobs timed
 * (`mesher`), and the work the page hands to the mesh worker done by stand-ins (`judged` forms judged apart or not,
 * `joined` parts joined, `worker`: their time there; what is handed over moves there, as the mesh worker's client moves
 * it). `page`: the rest. */
async function exported(objects, resolution = 2) {
  const meshes = exportObjects([], objects), sources = exportSDFSources(meshes, objects, isSDF);
  const models = objects.filter(isSDF), held = sdfAssemblies(models, objects);
  const cutters = models.filter(mesh => (normalizeSDF(mesh.userData.sdf).operation !== 'union' || held.has(mesh)) && !isObjectHidden(mesh, objects));
  const told = slicedExport(), time = { mesher: 0, worker: 0, judged: 0, joined: 0 };
  const runner = { async run(job) { return executeSDFJob(wasm, job); } };
  const timed = async (count, work) => {
    const t = performance.now();
    try { time[count]++; return work(); } finally { time.worker += performance.now() - t; }
  };
  const meshWorker = { apart: pieces => timed('judged', () => solidsApart.piecesApart(pieces)), join: (parts, scale) => timed('joined', () => joinCorners.joinCorners(parts, scale)) };
  const t0 = performance.now();
  const made = await meshExportSDFs(meshes, sources, cutters.filter(mesh => !sources.includes(mesh)), cutters, objects, async chosen => {
    const t = performance.now();
    try { return await meshSDFAsync(chosen, { resolution, decimation: 0 }, undefined, runner, false, 'export', 'export', objects, 0, true); }
    finally { time.mesher += performance.now() - t; }
  }, told, meshWorker);
  const own = performance.now() - t0 - time.mesher - time.worker;
  made.forEach(geometry => geometry.dispose());
  return { told, page: own, ...time };
}
// The page's own time may be at most this share of the mesher's (measured, Detail 2: before, 0.2 in place, 1.4 to 4.7
// where a piece was moved; after, 0.01 to 0.02 in all four).
const SHARE = .1;
const within = (t, said, name) => {
  const line = `${name}: the page's own ${said.page.toFixed(0)} ms against the mesher's ${said.mesher.toFixed(0)} ms (${(said.page / said.mesher).toFixed(2)})`;
  t.diagnostic(line);
  assert.ok(said.page <= SHARE * said.mesher, line);
};

test('a form written whole whose pieces lie apart: the page does not judge every corner, and the line still says nothing of it', async t => {
  const said = await exported(ball(moved(3)));
  assert.deepEqual([said.told.solids, said.told.whole], [0, 0], 'written as drawn, two pieces apart: nothing said');
  within(t, said, 'moved 3 mm apart');
});

test('a form written whole whose pieces touch: the page does not judge every corner, and the line still says it is one solid', async t => {
  const said = await exported(ball(moved(-3)));
  assert.deepEqual([said.told.solids, said.told.whole], [0, 1], 'written as drawn, the pieces touching: said');
  within(t, said, 'pushed 3 mm in');
});

test('pieces a hair apart, and in place: each part\'s triangles are joined without the page copying them corner by corner', async t => {
  for (const [name, change] of [['pushed 1 mm in', moved(-1)], ['in place', undefined]]) {
    const said = await exported(ball(change));
    assert.deepEqual([said.told.solids, said.told.whole ?? 0, said.judged], [2, 0, 0], `${name}: parted, nothing judged`);
    within(t, said, name);
  }
});

// Export STL as the page runs it: selectionSTL and the Export STL button, cut out of main-files.ts, with the mesh
// worker's own client (mesh-worker-client.ts), its worker a stand-in that does the mesh worker's own tasks (mesh-job.ts)
// on what it is sent, moved there as a worker's messages move (what the page hands over is no longer the page's).
// (Seen failing on the wrong cure that leaves the judging and the joining on the page: main-files.ts not handing them to
// the mesh worker, as the tests above, with stand-ins of their own, cannot tell.)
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
  const key = `esper-slice-export-page-${++serial}`; globalThis[key] = imports;
  const source = readFileSync(new URL(`../src/${name}.ts`, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replace(/^import .*?;\n/gm, '');
  try { return await import(`data:text/javascript;base64,${Buffer.from(`const {${Object.keys(imports).join(',')}} = globalThis[${JSON.stringify(key)}];\n${code}`).toString('base64')}`); }
  finally { delete globalThis[key]; }
}
/** The page exporting `objects` at `resolution`: `tasks`, the kinds of task the mesh worker was sent, in order;
 * `holding`: the kinds its worker answers only when `answer()` is called. */
async function exportingPage(objects, resolution, { holding = [] } = {}) {
  const tasks = [], held = [], downloaded = [];
  class MeshWorker {
    terminated = false; onmessage; onerror;
    constructor() { setTimeout(() => this.onmessage({ data: { type: 'ready' } })); }
    postMessage(message, transfer = []) {
      const { id, task } = structuredClone(message, { transfer });
      tasks.push(task.kind);
      const reply = () => {
        if (this.terminated) return;
        let data;
        try { data = { type: 'result', id, ...executeMeshTask(task) }; } catch (error) { data = { type: 'error', id, error: error.message }; }
        this.onmessage({ data });
      };
      if (holding.includes(task.kind)) held.push(reply); else setTimeout(reply);
    }
    terminate() { this.terminated = true; }
  }
  const { createMeshWorker } = await injected('mesh-worker-client', { MeshWorker, executeMeshTask, workerFailure });
  const meshWorker = createMeshWorker(() => {});
  const models = objects.filter(isSDF), assembled = sdfAssemblies(models, objects);
  const cutters = models.filter(mesh => (normalizeSDF(mesh.userData.sdf).operation !== 'union' || assembled.has(mesh)) && !isObjectHidden(mesh, objects));
  const sdfWorker = { async run(job) { return executeSDFJob(wasm, job); }, cancel() {} };
  const work = { volumeConversionKey: null, meshOperation: null, exporting: false, slicing: false, conversionRepairing: false, baking: null, ioVersion: 0, cancelFileRead: undefined };
  const status = { textContent: '' }, exportButton = {};
  const dependencies = {
    modifiers: { update() {} }, getSelected: () => [], exportCages, exportObjects, objects, exportSDFSources, isSDF, meshWorker, stlSurfaces, MAX_VOLUME_MEMORY_MB,
    cuttingSDFs: () => new Set(cutters), meshExportSDFs, meshSDFAsync, sdfSeed, sdfWorker, sourceGeometry, createModifiers, report() {}, closingAgain,
    sdf: { meshing: { resolution, decimation: 0 }, geometry: mesh => mesh.geometry },
    isInteracting: () => false, workplane: { cancel() {} }, finishDrawing() {}, work, setSceneBusy() {}, slicedExport, downloadSTL: file => downloaded.push(file),
    isLocator: () => false, isModifier: () => false, softenedNote: () => '', nameOf: () => undefined, sceneLength: String, slicedExportNote, finerExportNote, cagesComing, cagesAwaited, cagesLeftOut, formsAwaited, status, exportButton, cageWaiting, holdCageGrids,
    outOfMemory, OUT_OF_MEMORY,
  };
  const { selectionSTL } = new Function(...Object.keys(dependencies), `${exportJS}\nreturn { selectionSTL };`)(...Object.values(dependencies));
  return { selectionSTL, exportButton, tasks, downloaded, status, work, meshWorker, sdfWorker, answer: () => held.splice(0).forEach(reply => reply()) };
}
const digest = (file) => createHash('sha256').update(new Uint8Array(file.buffer, file.byteOffset, file.byteLength)).digest('hex');

test('Export STL as the page runs it hands the judging and the joining to the mesh worker, and writes the file the page writes doing both itself', async () => {
  for (const [name, change, kinds] of [['moved 3 mm apart', moved(3), ['apart', 'stl']], ['pushed 1 mm in', moved(-1), ['join', 'join', 'stl']]]) {
    const exporting = await exportingPage(ball(change), 1), told = slicedExport();
    const file = await exporting.selectionSTL([], undefined, undefined, told);
    assert.equal(exporting.tasks.join(', '), kinds.join(', '), `${name}: what the mesh worker was handed`);
    assert.equal(digest(file), digest((await exportedSTL(ball(change), [], { resolution: 1 })).stl), `${name}: the file`);
  }
});

// The window's keydown handler up to where it turns to the keymap: the Escape that stops the work under way
// (main-arrange.ts), as scripts/make-panels.test.mjs takes it.
const escapeJS = (() => {
  const source = readFileSync(new URL('../src/main-arrange.ts', import.meta.url), 'utf8'), opening = "  window.addEventListener('keydown', event => {\n";
  const start = source.lastIndexOf(opening, source.indexOf('getGeometryCommand()!.abort();')), end = source.indexOf('    const target = event.target as HTMLElement;', start);
  assert.ok(start >= 0 && end > start, 'main-arrange.ts still opens a keydown handler with the Escape that stops the work under way');
  return js(`function escapeKey(event) {\n${source.slice(start + opening.length, end)}}`);
})();

// Escape while Export STL waits for a Cage's form (the Cages' grids are waited for before the scene is looked at) stops
// it there: nothing is downloaded, and the footer says the export was cancelled. It went on waiting, and wrote the file
// once the form came. (Seen failing before; and on the wrong cure that stops it only once the form has come, which may
// be never: here the helper never answers.) Escape here is the page's own, and so is cancelBake, which stops the wait.
// While it waits, the footer says so, and that Escape stops it (it said nothing), and once the wait is over it says that
// it is meshing. (It went back to what it said before the press, as an export with no Cage says nothing until the file
// is written. But after an earlier stop that was "STL export cancelled · … · nothing written", standing for seconds while
// the file was made: the review of 23 December. Seen failing before the change. Wrong cures this catches: nothing said
// while it waits; the waiting words left in the footer while the file is written.)
const cancelJS = (() => {
  const source = readFileSync(new URL('../src/main-bake.ts', import.meta.url), 'utf8'), start = source.indexOf('  function cancelBake() {'), end = source.indexOf('  // A bake: a form as it is shown', start);
  assert.ok(start >= 0 && end > start, 'main-bake.ts still has cancelBake');
  return js(source.slice(start, end));
})();
test('Escape while Export STL waits for a Cage\'s form stops it there: no file is downloaded, and the footer says the export was cancelled', async () => {
  clearCageGrids(); setCageGridMaker({ build: () => new Promise(() => {}) });
  try {
    const cage = newCageMesh(cageForm('box'), new THREE.MeshMatcapMaterial(), 'white');
    cage.userData.parentId = null; cage.name = 'Cage 1'; cage.position.x = 200; cage.updateMatrixWorld();
    const exporting = await exportingPage([...ball(moved(3)), cage], 1);
    const cancelBake = new Function('work', 'sdfWorker', `${cancelJS}\nreturn cancelBake;`)(exporting.work, exporting.sdfWorker);
    const { escapeKey } = new Function('getGeometryCommand', 'getMatrixPreview', 'getStopPanels', 'work', 'cancelBake', 'meshWorker', 'sdfWorker', 'report', 'boxHoldsPage',
      `${escapeJS}\nreturn { escapeKey };`)(() => null, () => ({ making: false }), () => null, exporting.work, cancelBake, exporting.meshWorker, exporting.sdfWorker, () => {}, () => false);
    const done = exporting.exportButton.onclick();
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(exporting.work.exporting, true, 'the export waits for the Cage');
    assert.equal(exporting.status.textContent, 'Export STL · Waiting for Cage 1\'s form · Escape cancels', 'it says so, and that Escape stops it');
    escapeKey({ key: 'Escape', repeat: false, target: {}, preventDefault() {} });
    await Promise.race([done, new Promise(resolve => setTimeout(resolve, 2000))]);
    assert.deepEqual([exporting.status.textContent, exporting.downloaded.length, exporting.work.exporting, exporting.tasks.length], ['STL export cancelled', 0, false, 0]);
    // Its form refused a moment later: once the wait is over, the footer says that the file is being made, not what it
    // said before the press, and then what was written, the Cage left out.
    clearCageGrids(); setCageGridMaker({ build: () => new Promise((_resolve, reject) => setTimeout(() => reject(new Error('This cell would fold over.')), 5)) });
    const writing = await exportingPage([...ball(moved(3)), cage], 1, { holding: ['stl'] });
    writing.status.textContent = 'STL export cancelled · The selection changed while it waited · nothing written';
    const written = writing.exportButton.onclick(), waitingSaid = writing.status.textContent;
    for (let waited = 0; !writing.tasks.includes('stl'); waited++) {
      assert.ok(waited < 20000, 'the file is handed to the writer');
      await new Promise(resolve => setTimeout(resolve, 1));
    }
    const writingSaid = writing.status.textContent;
    writing.answer(); await written;
    assert.deepEqual([waitingSaid, writingSaid, writing.downloaded.length], ['Export STL · Waiting for Cage 1\'s form · Escape cancels', 'Export STL · Meshing · Escape cancels', 1]);
    assert.ok(writing.status.textContent.startsWith('Exported ') && writing.status.textContent.includes(' · Cage 1 was left out: its form could not be made (This cell would fold over.)'),
      writing.status.textContent);
  } finally { setCageGridMaker(undefined); clearCageGrids(); }
});

test('Escape while the mesh worker writes the file of a sliced form stops it there: no file is downloaded, and the footer says the export was cancelled', async () => {
  // (Seen failing on the wrong cures: the mesh worker stopped only where a bake is under way, which an export alone is
  // not; and before: the writer went on, and the file was downloaded.)
  const exporting = await exportingPage(ball(moved(-1)), 1, { holding: ['stl'] });
  const { escapeKey } = new Function('getGeometryCommand', 'getMatrixPreview', 'getStopPanels', 'work', 'cancelBake', 'meshWorker', 'sdfWorker', 'report', 'boxHoldsPage',
    `${escapeJS}\nreturn { escapeKey };`)(() => null, () => ({ making: false }), () => null, exporting.work, () => {}, exporting.meshWorker, exporting.sdfWorker, () => {}, () => false);
  const done = exporting.exportButton.onclick();
  for (let waited = 0; !exporting.tasks.includes('stl'); waited++) {
    assert.ok(waited < 20000, 'the file is handed to the writer');
    await new Promise(resolve => setTimeout(resolve, 1));
  }
  assert.equal(exporting.work.exporting, true, 'the export is under way');
  escapeKey({ key: 'Escape', repeat: false, target: {}, preventDefault() {} });
  // (A writer not stopped answers now.)
  await new Promise(resolve => setTimeout(resolve, 10));
  exporting.answer();
  await done;
  assert.deepEqual([exporting.status.textContent, exporting.downloaded.length, exporting.work.exporting], ['STL export cancelled', 0, false]);
});
