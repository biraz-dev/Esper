// Export STL as the page runs it, for the tests of what its line says and what its file holds
// (scripts/cage-drawn-words.test.mjs, scripts/cage-surface-words.test.mjs): selectionSTL and the Export STL button, cut
// out of main-files.ts, with the mesh worker's own client, its worker a stand-in that does the mesh worker's own tasks,
// and the mesher's jobs run as the helper workers run them (a Cage's and a converted mesh's in the volume kernel), as
// scripts/slice-export-page.test.mjs runs it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { wasm, isSDF, normalizeSDF } from './slice-kit.mjs';

const { isObjectHidden, cagesComing, cagesAwaited, cagesLeftOut, formsAwaited, applyObjectVisibility } = await load('object-visibility');
const { exportCages, exportObjects, exportSDFSources, meshExportSDFs, slicedExport, slicedExportNote, finerExportNote, closingAgain } = await load('export-selection');
const { meshSDFAsync, sdfSeed } = await load('sdf');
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
const { cageWaiting, holdCageGrids } = await load('cage-volumes');
// How the page tells that memory ran out, and what it says then (src/worker-stop.ts).
const { workerFailure, outOfMemory, OUT_OF_MEMORY } = await load('worker-stop');

const kernel = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
/** The mesher's helper workers, as they run a job: a Cage's and a converted mesh's in the volume kernel. */
export const helperRunner = { async run(job) { return needsVolumeCPU(job) ? executeVolumeJob(wasm, kernel, job) : executeSDFJob(wasm, job); }, cancel() {} };
/** `objects` made anew under their own ids, as the page makes a scene again from its undo history (main.ts restoreScene).
 * A Detail that the engine refused was put back so until 24 December, also while a command waited for a Cage's form.
 * Each object in the list gives way to another with its id, name, place and record; the new ones of `rows` are
 * returned. */
export function madeAnew(objects, rows) {
  const anew = objects.map(mesh => Object.assign(mesh.clone(), { uuid: mesh.uuid })), found = rows.map(row => anew[objects.indexOf(row)]);
  anew.forEach(mesh => mesh.updateMatrixWorld());
  objects.splice(0, objects.length, ...anew);
  return found;
}
const filesSource = readFileSync(new URL('../src/main-files.ts', import.meta.url), 'utf8');
/** main-files.ts from `from` up to `to`, as it is. */
export function filesPart(from, to) {
  const start = filesSource.indexOf(from), end = filesSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `main-files.ts still has ${JSON.stringify(from)} before ${JSON.stringify(to)}`);
  return filesSource.slice(start, end);
}
export const js = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const exportJS = js(filesPart('  async function selectionSTL(', '  // How many solids Export STL would write the sliced pieces of')
  + filesPart('  exportButton.onclick = async () => {', '  return { selectionSTL, slicedSolids };'));
let serial = 0;
/** A module of src with its imports given (`imports`), as scripts/mesh-worker.test.mjs loads the client. */
export async function injected(name, imports) {
  const key = `esper-export-page-${++serial}`; globalThis[key] = imports;
  const source = readFileSync(new URL(`../src/${name}.ts`, import.meta.url), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replace(/^import .*?;\n/gm, '');
  try { return await import(`data:text/javascript;base64,${Buffer.from(`const {${Object.keys(imports).join(',')}} = globalThis[${JSON.stringify(key)}];\n${code}`).toString('base64')}`); }
  finally { delete globalThis[key]; }
}

/** Export STL of `objects` pressed on the page, `selected` selected, the scene meshed at `resolution` (and simplified by
 * `decimation`, the scene's own setting, where one is given), its jobs run by `runner` (as the helper workers run
 * them): the footer's line, and the file written, by its digest (none where it could not be). `selected` may be a
 * function instead, the selection as it stands whenever the page asks: a row clicked in the Scene list while the export
 * is under way makes a new list, as the page does. `helper`: the mesh helper's Worker in place of the stand-in (the real
 * one on this thread, scripts/memory-kit.mjs), started with `module` where one is given. `status`: the footer, where a
 * test reads it meanwhile. */
export async function exportedOnPage(objects, selected = [], { resolution = 1, decimation = 0, runner = helperRunner, helper, module, status = { textContent: '' } } = {}) {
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
  // (The stand-in answers a failure in the failure's words alone: what the helper says of memory is the real one's to say.)
  const { createMeshWorker } = await injected('mesh-worker-client', { MeshWorker: helper ?? MeshWorker, executeMeshTask, workerFailure });
  const meshWorker = createMeshWorker(() => {}, module);
  const cuttingSDFs = () => {
    const models = objects.filter(isSDF), held = sdfAssemblies(models, objects);
    return new Set(models.filter(mesh => (normalizeSDF(mesh.userData.sdf).operation !== 'union' || held.has(mesh)) && !isObjectHidden(mesh, objects)));
  };
  const sdfWorker = runner;
  const work = { volumeConversionKey: null, meshOperation: null, exporting: false, slicing: false, conversionRepairing: false, baking: null, ioVersion: 0, cancelFileRead: undefined };
  const exportButton = {};
  const dependencies = {
    modifiers: { update() {} }, getSelected: typeof selected === 'function' ? selected : () => selected, exportCages, exportObjects, objects, exportSDFSources, isSDF, meshWorker, stlSurfaces, MAX_VOLUME_MEMORY_MB,
    cuttingSDFs, meshExportSDFs, meshSDFAsync, sdfSeed, sdfWorker, sourceGeometry, createModifiers, report() {}, closingAgain,
    sdf: { meshing: { resolution, decimation }, geometry: mesh => mesh.geometry }, isCage,
    isInteracting: () => false, workplane: { cancel() {} }, finishDrawing() {}, work, setSceneBusy() {}, slicedExport, downloadSTL: file => downloaded.push(file),
    isLocator: () => false, isModifier: () => false, softenedNote: () => '', nameOf: () => undefined, sceneLength: String, slicedExportNote, finerExportNote,
    cagesComing, cagesAwaited, cagesLeftOut, formsAwaited, status, exportButton, cageWaiting, holdCageGrids, outOfMemory, OUT_OF_MEMORY,
  };
  new Function(...Object.keys(dependencies), `${exportJS}\nreturn { selectionSTL };`)(...Object.values(dependencies));
  await exportButton.onclick();
  return { line: status.textContent, file: downloaded[0] && createHash('sha256').update(new Uint8Array(downloaded[0].buffer, downloaded[0].byteOffset, downloaded[0].byteLength)).digest('hex') };
}
