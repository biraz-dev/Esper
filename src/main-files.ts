// Opening and exporting files, cut out of main.ts (docs/main-ts-split.md): Import, Repair, To SDF and Export STL,
// each recorded in the work under way that Escape stops (main-context.ts, Work). main() makes it where this code
// stood, and hands it what it may reach (main-context.ts).
import * as THREE from 'three';
import { stlSurfaces, type STLSurface, downloadSTL } from './stl';
import { meshFormat, meshFileRefusal, meshFileName } from './mesh-import';
import { geometryFromMeshData, dataFromGeometry } from './mesh-data';
import { markRepairedGeometry } from './mesh-repair-source';
import { isLocator } from './locator';
import { sourceGeometry, createModifiers } from './modifiers';
import { isModifier } from './modifier-objects';
import { closingAgain, exportCages, exportObjects, exportSDFSources, finerExportNote, meshExportSDFs, slicedExport, slicedExportNote, slicedSolidCount, type SlicedExport } from './export-selection';
import { setWireDisplay } from './wire-display';
import { type SDFMeshing, isSDF, meshSDFAsync, sdfSeed } from './sdf';
import { MAX_VOLUME_MEMORY_MB, type VolumeMetrics } from './volume-types';
import { softenedNote } from './thin-shape';
import { prepareVolumeConversion } from './volume-conversion';
import { sourceShadedSmooth, volumeSourcePositions, sourceSmoothPieces } from './volume-source';
import { setupSDFGuide } from './sdf-guide';
import { type ModelMesh, type Shading } from './scene-state';
import { newCageMesh } from './cage-record';
import { isCage } from './grid-shape';
import { cageFileRefusal, importedCage } from './cage-file';
import { cagesAwaited, cagesComing, cagesLeftOut, formsAwaited } from './object-visibility';
import { cageWaiting, holdCageGrids, type CageLeftOut } from './cage-volumes';
import { importOutOfMemory, OUT_OF_MEMORY, outOfMemory, repairOutOfMemory } from './worker-stop';
import type { BakeJob, Stage, Edits, Chosen, Busy, Registry, Work } from './main-context';
import type { createMeshWorker } from './mesh-worker-client';
import type { createVolumeTextures } from './volume-textures';
import type { createSDFWorker } from './sdf-worker-client';
import type { MeshRepairReport } from './mesh-repair';

function repairSummary(repair: MeshRepairReport): string {
  const removed = repair.removedInvalid + repair.removedDegenerate + repair.removedDuplicates;
  const changes = [repair.weldedVertices ? `Welded ${repair.weldedVertices} vertices` : '',
    removed ? `Removed ${removed} faces` : '', repair.flippedFaces ? `Oriented ${repair.flippedFaces} faces` : '',
    repair.filledHoles ? `Filled ${repair.filledHoles} holes` : ''].filter(Boolean);
  const nearPlanar = repair.warnings.some(warning => warning.startsWith('Near-planar'));
  return `Mesh repaired · ${changes.join(' · ')} · Original retained (Undo)${nearPlanar ? ' · Near-planar caps; inspect shape' : ''}`;
}

export type FilesDeps =
  Pick<Stage, 'workplane' | 'modifiers' | 'tools' | 'selection' | 'objects' | 'sdf' | 'renderer'> &
  Pick<Edits, 'beginEdit' | 'commitEdit' | 'report'> &
  Pick<Chosen, 'getSelected'> &
  Pick<Busy, 'isInteracting' | 'finishDrawing' | 'setSceneBusy'> &
  Pick<Registry, 'registerObject' | 'cuttingSDFs'> & {
  work: Work;
  status: HTMLElement;
  meshWorker: ReturnType<typeof createMeshWorker>;
  modelMaterial: (mesh?: boolean) => THREE.MeshMatcapMaterial;
  getActiveShading(): Shading;
  frameDisplayed: (meshes: THREE.Mesh[]) => void;
  warmConversion: () => void;
  sdfDisplayOn: () => boolean;
  volumeTextures: ReturnType<typeof createVolumeTextures>;
  sdfWorker: ReturnType<typeof createSDFWorker>;
  nameOf: (id: string) => string | undefined;
  sceneLength: (value: number) => string;
};

export function createFiles(deps: FilesDeps) {
  const {
    isInteracting, workplane, finishDrawing, work, setSceneBusy, status, meshWorker, modelMaterial, getActiveShading, beginEdit, registerObject,
    commitEdit, frameDisplayed, warmConversion, getSelected, report, modifiers, tools, selection, sdfDisplayOn, volumeTextures, objects, sdf,
    sdfWorker, renderer, cuttingSDFs, nameOf, sceneLength,
  } = deps;
  const fileInput = document.querySelector<HTMLInputElement>('#stl-file')!;
  const importButton = document.querySelector<HTMLButtonElement>('#import-stl')!;
  const exportButton = document.querySelector<HTMLButtonElement>('#export-stl')!;
  importButton.disabled = exportButton.disabled = false;
  importButton.onclick = () => { if (!isInteracting()) fileInput.click(); };
  fileInput.onchange = async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    if (isInteracting()) { fileInput.value = ''; return; }
    workplane.cancel(); finishDrawing();
    const version = ++work.ioVersion;
    work.meshOperation = 'import'; setSceneBusy(true);
    status.textContent = `Importing ${file.name} · Escape cancels`;
    // A cage the cage lab saved (.esper): a Cage, checked whole before it is
    // made, as an imported mesh arrives (cage-file.ts). An Esper project is
    // Open project's.
    const cage = /\.esper$/i.test(file.name);
    try {
      const cancelled = new Promise<never>((_resolve, reject) => {
        work.cancelFileRead = () => reject(Object.assign(new Error('Import cancelled'), { name: 'AbortError' }));
      });
      // Too large a file or too many triangles is told from its size and
      // header, before a hundred megabytes of it are read (and an Esper
      // project from its first bytes). An STL, an OBJ and a 3MF all become
      // the same imported mesh, its surface only.
      const format = meshFormat(file.name), head = await Promise.race([file.slice(0, 84).arrayBuffer(), cancelled]);
      const refusal = cage ? cageFileRefusal(file.size, head) : meshFileRefusal(format, file.size, head);
      if (refusal) throw new Error(refusal);
      const bytes = await Promise.race([file.arrayBuffer(), cancelled]);
      work.cancelFileRead = undefined;
      if (version !== work.ioVersion) throw Object.assign(new Error('Import cancelled'), { name: 'AbortError' });
      let mesh: ModelMesh, name: string, note: string | undefined;
      if (cage) {
        const read = importedCage(new Uint8Array(bytes), file.name);
        mesh = newCageMesh(read.file.cage, modelMaterial(false), getActiveShading()); name = read.name;
      } else {
        const imported = await meshWorker.import(bytes, format);
        if (version !== work.ioVersion) throw Object.assign(new Error('Import cancelled'), { name: 'AbortError' });
        mesh = new THREE.Mesh(geometryFromMeshData(imported.data), modelMaterial());
        mesh.userData = { kind: 'stl', shading: getActiveShading() };
        name = meshFileName(file.name) || `Imported ${format.toUpperCase()}`; note = imported.note;
      }
      mesh.position.copy(workplane.position);
      mesh.quaternion.copy(workplane.orientation);
      beginEdit();
      registerObject(mesh, false, name);
      commitEdit();
      frameDisplayed([mesh]);
      status.textContent = `Imported ${file.name}${note ? ` · ${note}` : ''}`;
      // (A mesh is likely to be converted next: To SDF's helper is made ready. A Cage needs none.)
      if (!cage) warmConversion();
    } catch (error) {
      // (Out of memory, on the page or in the mesh helper, words of Import's own: worker-stop.ts.)
      status.textContent = (error as Error)?.name === 'AbortError' ? 'Import cancelled'
        : outOfMemory(error) ? importOutOfMemory(error, cage)
        : `Unable to import: ${error instanceof Error ? error.message : String(error)}`;
    } finally {
      fileInput.value = ''; // Allow choosing the same file again.
      work.cancelFileRead = undefined;
      work.meshOperation = null; setSceneBusy(false);
    }
  };
  document.querySelector<HTMLButtonElement>('#repair-mesh')!.onclick = async () => {
    if (isInteracting() || getSelected().length !== 1) return;
    const mesh = getSelected()[0];
    if (!['stl', 'sphere', 'cube', 'cylinder', 'suzanne'].includes(mesh.userData.kind)) return;
    workplane.cancel(); finishDrawing();
    const source = sourceGeometry(mesh), version = ++work.ioVersion;
    work.meshOperation = 'repair'; setSceneBusy(true);
    report('Repairing mesh on the CPU · Escape cancels');
    try {
      const result = await meshWorker.repair(dataFromGeometry(source));
      if (version !== work.ioVersion) throw Object.assign(new Error('Repair cancelled'), { name: 'AbortError' });
      const repair = result.report;
      if (!repair.closed) {
        const issues = [repair.boundaryEdges ? `${repair.boundaryEdges} boundary edges` : '',
          repair.nonManifoldEdges ? `${repair.nonManifoldEdges} nonmanifold edges` : '',
          repair.inconsistentEdges ? `${repair.inconsistentEdges} inconsistent edges` : ''].filter(Boolean);
        const reason = repair.warnings.find(warning => warning.startsWith('Opening skipped:'))
          ?? repair.warnings.find(warning => !warning.startsWith('Self-intersections'));
        const remaining = issues.length ? `${issues.join(' · ')} remain after the attempted repair` : 'No reliable solid';
        report(`Repair incomplete · ${remaining}${reason ? ` · ${reason}` : ''} · Original mesh preserved`);
        return;
      }
      if (!repair.changed) { report('Mesh already closed · No repair needed'); return; }
      const geometry = geometryFromMeshData(result.data);
      markRepairedGeometry(geometry, source, repair);
      beginEdit(); mesh.geometry = geometry;
      modifiers.update(); tools.sync(); selection.invalidateSurfaceHover(); commitEdit();
      report(repairSummary(repair));
    } catch (error) {
      // (Out of memory, on the page or in the mesh helper, words of Repair's own: worker-stop.ts.)
      report((error as Error)?.name === 'AbortError' ? 'Mesh repair cancelled · Original mesh preserved'
        : outOfMemory(error) ? `${repairOutOfMemory(error)} · Original mesh preserved`
        : `Unable to repair: ${error instanceof Error ? error.message : String(error)} · Original mesh preserved`);
    } finally { work.meshOperation = null; setSceneBusy(false); }
  };
  document.querySelector<HTMLButtonElement>('#convert-volume')!.onclick = async () => {
    if (isInteracting() || getSelected().length !== 1) return;
    const mesh = getSelected()[0];
    if (!['stl', 'sphere', 'cube', 'cylinder', 'suzanne'].includes(mesh.userData.kind)) return;
    workplane.cancel(); finishDrawing();
    work.volumeConversionKey = `convert:${mesh.uuid}`;
    setSceneBusy(true);
    report('Volume · Checking and converting the source mesh on the CPU · Escape cancels');
    const version = ++work.ioVersion, original = mesh.geometry;
    let repaired: THREE.BufferGeometry | null = null, repairNote = '';
    // A mesh that was shaded smooth (Suzanne) relied on its normals to look
    // smooth: it is rounded first (smooth-source.ts; Smooth in the Inspector
    // turns that off). One that was not (an STL, a mesh decimated for flat
    // faces) is converted as modelled, and Smooth turns it on.
    const smooth = sourceShadedSmooth(mesh);
    // The GPU display's far texture needs the source's tree: its worker
    // builds it while the grid is made.
    if (sdfDisplayOn()) volumeTextures.prepare(volumeSourcePositions(mesh, smooth));
    try {
      let converted;
      try { converted = await prepareVolumeConversion(mesh, objects, sdf.meshing, sdfWorker, work.volumeConversionKey, { smooth }); }
      catch (error) {
        // An open, inconsistently wound or degenerate mesh (Suzanne's eye
        // holes) is repaired, as Repair Mesh would, and converted again; one
        // Undo restores the original. A valid mesh never pays for the repair.
        if (!/closed and consistently wound|degenerate triangle|no reliable enclosed volume/.test(error instanceof Error ? error.message : '')) throw error;
        if (version !== work.ioVersion) throw Object.assign(new Error('Conversion cancelled'), { name: 'AbortError' });
        const source = sourceGeometry(mesh);
        report('Volume · The mesh is open; repairing a copy before converting · Escape cancels');
        work.conversionRepairing = true;
        let checked;
        try { checked = await meshWorker.repair(dataFromGeometry(source)); }
        finally { work.conversionRepairing = false; }
        if (version !== work.ioVersion) throw Object.assign(new Error('Conversion cancelled'), { name: 'AbortError' });
        if (!checked.report.closed || !checked.report.changed) throw new Error('Mesh must be closed and consistently wound, and the automatic repair could not close it. Try Repair Mesh for details');
        repaired = geometryFromMeshData(checked.data);
        markRepairedGeometry(repaired, source, checked.report);
        repairNote = repairSummary(checked.report).replace(/^Mesh repaired · /, 'Repaired first: ').replace(/ · Original retained \(Undo\)/, '');
        mesh.geometry = repaired;
        if (sdfDisplayOn()) volumeTextures.prepare(volumeSourcePositions(mesh, smooth));
        try { converted = await prepareVolumeConversion(mesh, objects, sdf.meshing, sdfWorker, work.volumeConversionKey, { smooth }); }
        finally { mesh.geometry = original; }
      }
      beginEdit();
      // Commit only a validated source; original buffers and graph identity stay.
      if (repaired) mesh.geometry = repaired;
      mesh.userData.kind = 'sdf-volume';
      // An SDF now: drawn from its volume, it shows no edges (undo restores them).
      setWireDisplay(mesh.material, 'off');
      mesh.userData.volume = converted.settings; mesh.userData.volumeMetrics = converted.metrics;
      mesh.userData.sdf = { blend: 0, operation: 'union' };
      setupSDFGuide(mesh, renderer.domElement);
      modifiers.update(); commitEdit();
      report(`Volume · Converted${repairNote ? ` · ${repairNote}` : ''}${converted.settings.smooth && sourceSmoothPieces(mesh) > 1 ? ' · Smoothed first, as it was shaded (Smooth in the Inspector)' : ''} · Undo restores the mesh · Detail is in Options`);
    } catch (error) {
      if (repaired && mesh.geometry === repaired) mesh.geometry = original;
      report((error as Error)?.name === 'AbortError' ? 'Volume conversion cancelled'
        : `Unable to convert: ${error instanceof Error ? error.message : String(error)} · Original mesh preserved`);
    } finally { work.volumeConversionKey = null; setSceneBusy(false); }
  };
  // What Export STL writes for the selection (nothing selected: the scene);
  // Mesh Master starts from the same triangles. A bake gives the selection
  // it read (`chosen`), its own mesh detail (`meshing`) and the cutters it
  // leaves cutting (`spared`: bakeSubject).
  // `told`: the pieces of a Slice exported together are written as solids
  // of their own, and it is filled with what was done (export-selection.ts
  // SlicedExport); without it, the form as drawn.
  async function selectionSTL(chosen: readonly ModelMesh[] = getSelected(), meshing: Partial<SDFMeshing> = sdf.meshing, spared?: ReadonlySet<THREE.Mesh>,
    told?: SlicedExport): Promise<DataView<ArrayBuffer>> {
    // Export only the requested dependencies. An unrelated failed volume must
    // not block an ordinary mesh or a valid selected SDF component.
    modifiers.update();
    const meshes = exportObjects(chosen, objects);
    // Remesh a selected SDF subset on its own, so it exports a complete union
    // rather than open ownership fragments from its unselected neighbors.
    // (Without the Cages with no form that an instance among them shows, in a group beside shapes that have one.)
    const sources = exportSDFSources(meshes, objects, isSDF, true), sdfSelection = sources.filter(mesh => !cageWaiting(mesh)), formless = sources.filter(cageWaiting);
    // The file is written in the mesh worker: a large one would hold up the
    // page for a second or more (STLExporter, then the clean-up of SDF surfaces).
    if (!sdfSelection.length && !formless.length) return meshWorker.stl(stlSurfaces(meshes, MAX_VOLUME_MEMORY_MB), MAX_VOLUME_MEMORY_MB);
    // Include operator constraints even when only an additive target is
    // selected. They define that target's current solid, not extra exports.
    const cutting = cuttingSDFs(), constraints = objects.filter(mesh => cutting.has(mesh) && !sdfSelection.includes(mesh) && !spared?.has(mesh));
    // Every job of it (a sliced form's parts, and the export written again where a solid is not closed) takes one grid of
    // each Cage it takes in, though another comes meanwhile (cage-volumes.ts holdCageGrids): their forms have come already
    // (Export STL, Bake SDF and the panels wait for them first).
    const release = holdCageGrids(exportCages(chosen, objects));
    try {
      // (A sliced form's parts are joined, and whether the pieces of one written whole lie apart judged, in the mesh worker.)
      const surfaces = !sdfSelection.length ? new Map<THREE.Mesh, THREE.BufferGeometry>() : await meshExportSDFs(meshes, sdfSelection, constraints, objects.filter(mesh => cutting.has(mesh) && !spared?.has(mesh)), objects,
        models => meshSDFAsync(models, meshing, undefined, sdfWorker, false, 'export', 'export', objects, 0, true), told, meshWorker);
      // (They have no surface, whatever the display meshed of them last.)
      for (const cage of formless) surfaces.set(cage, sdfSeed());
      const proxies = objects.map(object => {
        const proxy = object.clone(false); proxy.uuid = object.uuid;
        proxy.geometry = sourceGeometry(object); proxy.material = object.material.clone();
        return proxy;
      });
      const evaluator = createModifiers(proxies, report, proxy => {
        const original = objects.find(mesh => mesh.uuid === proxy.uuid)!;
        return surfaces.get(original) ?? sdf.geometry(original);
      });
      let parts: STLSurface[];
      try {
        evaluator.update();
        // Baked Slice pieces can accompany live SDFs. Keep their STL cleanup
        // allowance consistent with exporting the same pieces on their own.
        parts = stlSurfaces(proxies.filter(proxy => meshes.some(mesh => mesh.uuid === proxy.uuid)), MAX_VOLUME_MEMORY_MB, told?.solids ? proxy => told.parts.get(proxy.uuid) : undefined);
      } finally {
        proxies.forEach(proxy => proxy.material.dispose()); proxies.length = 0; evaluator.update();
        surfaces.forEach(geometry => geometry.dispose());
      }
      // (The writer tells which order it wrote the solids in, and any still lost: the export line names those.)
      const file = await meshWorker.stl(parts, MAX_VOLUME_MEMORY_MB, told?.solids ? told : undefined);
      // A parted form is never written with a solid that is not closed: where one is not, the export is written again
      // with that form as one solid, as drawn (which may be open too, as under a Symmetry at the cut), and `told` says
      // what that one did.
      const again = told && closingAgain(told);
      if (!told || !again) return file;
      const written = await selectionSTL(chosen, meshing, spared, again);
      Object.assign(told, { whole: undefined, instanced: undefined, order: undefined, lost: undefined, near: undefined, open: undefined, stopped: undefined }, again);
      return written;
    } finally { release(); }
  }
  // How many solids Export STL would write the sliced pieces of `chosen` as (none parted: 0), worked out as the
  // export works it out but with nothing meshed. Mesh Master and the Hollower ask before they mesh: they take one
  // piece at a time.
  async function slicedSolids(chosen: readonly ModelMesh[] = getSelected()): Promise<number> {
    const meshes = exportObjects(chosen, objects), sdfSelection = exportSDFSources(meshes, objects, isSDF), cutting = cuttingSDFs();
    return slicedSolidCount(meshes, sdfSelection, objects.filter(mesh => cutting.has(mesh) && !sdfSelection.includes(mesh)), objects.filter(mesh => cutting.has(mesh)), objects);
  }
  exportButton.onclick = async () => {
    if (isInteracting()) return;
    workplane.cancel(); finishDrawing();
    work.exporting = true; setSceneBusy(true);
    let left: CageLeftOut[] = [];
    try {
      // (The grids still coming of the Cages that go into the file are waited for, the scene held: they take part once
      // they have come. Those that could not be made are left out, and said, by name, whether the file is written or
      // not; one still drawn from a grid it showed before is written as drawn, and said so once the file is written.
      // Not a Cage that has no part in the file: export-selection.ts exportCages. Escape stops the wait as it stops
      // the export, and nothing is downloaded: a job stands for the wait, main-arrange.ts.)
      const cages = exportCages(getSelected(), objects), coming = cagesComing(objects, cages);
      if (coming) {
        const job: BakeJob = { cancelled: false, panel: false }, picked = [...getSelected()];
        work.baking ??= job;
        // (While a form is still to come, the footer says so, and that Escape stops it: it said nothing, so nobody was told.)
        const awaited = formsAwaited(objects, cages);
        if (awaited) status.textContent = `Export STL · Waiting for ${awaited} · Escape cancels`;
        try { left = await cagesAwaited(coming, job); } finally { if (work.baking === job) work.baking = null; }
        // (The file is the selection made at the press, or none. The Scene list takes clicks while the scene is held, and
        // what is written is read once the wait is over: a row clicked meanwhile was written in place of what was
        // selected at the press, under the usual line, and a Cage of its own was written as it then stood, its newest
        // form never waited for. The same rows in the same order are no change, told by their ids, as Bake SDF tells
        // them: main-bake.ts stillSelected.)
        if (getSelected().length !== picked.length || getSelected().some((mesh, i) => mesh.uuid !== picked[i].uuid)) {
          status.textContent = 'STL export cancelled · The selection changed while it waited · nothing written'; return;
        }
      }
      // (The file is being made: said of every export. The footer went on saying what it had said before the press, and
      // after a stop that was "STL export cancelled · … · nothing written", standing while the next file was made.)
      status.textContent = 'Export STL · Meshing · Escape cancels';
      // (`written`: the selection the file is made of. A row clicked while it is meshed changes the selection, not the
      // file, and the line counted the rows selected at the end.)
      const told = slicedExport(), written = getSelected();
      downloadSTL(await selectionSTL(written, sdf.meshing, undefined, told));
      const meshes = exportObjects(written, objects);
      // A volume scene too large for its RAM allowance, or for the mesher, at
      // the chosen detail was exported more coarsely; say so, and how to get
      // full detail where an allowance gives it: a converted mesh's, in the
      // Inspector (a Cage's follows its Detail, with no box of its own).
      const coarse = objects.filter(mesh => mesh.userData.volumeMetrics?.quality === 'export' && (mesh.userData.volumeMetrics.coarsened ?? 1) > 1);
      const exported = coarse.map(mesh => mesh.userData.volumeMetrics as VolumeMetrics), raisable = coarse.some(mesh => !isCage(mesh));
      const coarsened = Math.max(1, ...exported.map(metrics => metrics.coarsened ?? 1)), cells = exported.some(metrics => metrics.coarsenedFor === 'cells');
      // Thin shapes that were given fewer steps than they asked for, so that the form beside them could be exported at all.
      const softened = meshes.flatMap(mesh => mesh.userData.volumeMetrics?.quality === 'export' ? [(mesh.userData.volumeMetrics as VolumeMetrics).softened] : []).find(Boolean);
      // Finer where detailed: how much of the form it meshed finer, over every job of the export (rust/src/adaptive.rs).
      // Said last, as it asks nothing of anyone. First, as the footer shows about 190 characters, the sliced pieces'
      // warnings, which ask most (the third review: a softened note before them pushed a failing piece out of view), and
      // after them a Cage left out (a warning too, but one that also shows on the screen, and was said as its form failed);
      // then what was meshed coarser or may come out softened; then the advice for a file of a piece alone (the fourth
      // round's check: before them, it pushed them out of view); then what was written.
      const finerNote = finerExportNote(told.refined), leftOut = cagesLeftOut(left, 'written');
      status.textContent = `Exported ${meshes.filter(mesh => !isLocator(mesh) && !isModifier(mesh)).length} mesh object(s) to esper.stl in millimetres${
        slicedExportNote(told, 'warnings')}${leftOut ? ` · ${leftOut}` : ''}${coarsened > 1
        ? cells ? ` · Sampled ${coarsened.toFixed(1)}× coarser: one lattice spans the form, and the mesher takes at most 8 million cells`
          : ` · Volumes sampled ${coarsened.toFixed(1)}× coarser to fit the RAM allowance${raisable ? '; raise it in the Inspector for full detail' : ''}` : ''}${
        softenedNote(softened, nameOf, sceneLength)}${slicedExportNote(told, 'advice')}${slicedExportNote(told, 'written')}${finerNote}`;
    } catch (error) {
      // (Nothing written: the Cages left out are said, not those that would have been written as drawn.)
      // Out of memory, wherever in the export's work (on the page, in the mesher's worker, in the mesh helper as it
      // writes the file, or the browser without room for one of them: worker-stop.ts), the page's sentence, alone, as
      // Mesh Master and the Hollower say it: a Cage left out is said beside what is written, once the scene fits.
      const leftOut = cagesLeftOut(left);
      status.textContent = (error as Error)?.name === 'AbortError' ? 'STL export cancelled'
        : outOfMemory(error) ? OUT_OF_MEMORY
        : `Unable to export: ${error instanceof Error ? error.message : String(error)}${leftOut ? ` · ${leftOut}` : ''}`;
    } finally { work.exporting = false; setSceneBusy(false); }
  };
  return { selectionSTL, slicedSolids };
}
