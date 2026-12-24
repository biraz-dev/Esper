// Create, cut out of main.ts (docs/main-ts-split.md): new shapes, polygons, modifiers, curves and instances, Slice
// (cutSDF), Contour and Emboss, and the Create buttons that make them. main() makes it where the buttons' code stood,
// and hands it what it may reach (main-context.ts).
import * as THREE from 'three';
import { parentOf, withDescendants, reparent } from './hierarchy';
import { bendsOf, changedBendsLine, keepingBends } from './sdf-deformation';
import { keysFor } from './hotkeys';
import { createLocatorGeometry, isLocator } from './locator';
import { isModifier, type LatticeData } from './modifier-objects';
import { type CurveData } from './curve-geometry';
import { scaledPrimitiveSizes, NEW_PRIMITIVE_SIZES, type ContourPoint } from './sdf-primitives';
import { DEFAULT_RADIAL } from './radial';
import { DEFAULT_SCATTER, normalizeScatter } from './scatter';
import { type ContourOptions, contourGeometry, contourPolygons } from './contour';
import { applyTransform, captureTransform } from './group-transform';
import { createContourDialog } from './contour-dialog';
import { type ReliefOptions, reliefGeometry } from './relief';
import { createReliefDialog } from './relief-dialog';
import { normalizeField, DEFAULT_FIELD } from './field';
import { instanceModels, isInstance, isInstanceSource } from './instances';
import { modifierFit } from './object-extent';
import { setWireDisplay, type WireDisplay } from './wire-display';
import { type SDFShape, sdfSeed, NEW_SDF, isSDF, normalizeSDF } from './sdf';
import { sliceCages, sliceRefusal, sliceTargets, sliceLeftOut, sliceSDFAsync } from './sdf-slice';
import { disposeSDFGuide } from './sdf-guide';
import { CAGE_FORMS, type CageFormName } from './cage-forms';
import { cageTroubled, holdCageGrids, type CageLeftOut } from './cage-volumes';
import { cagesAwaited, cagesComing, formlessSaid, formsAwaited } from './object-visibility';
import { isSDFOperator } from './sdf-scope';
import { type ModelMesh, type Shading } from './scene-state';
import type { BakeJob, Stage, Edits, Chosen, Busy, Registry, Work, Primitive, DrawShape } from './main-context';
import type { createSDFWorker } from './sdf-worker-client';
import type { CeramicSettings } from './ceramic';
import type { createSurfaceDraw } from './surface-draw';
import type { createCurveEditor } from './curve-editor';
import type { createPolygonEditor } from './polygon-editor';
import type { createMarkingMenu } from './marking-menu';

export type CreateDeps =
  Pick<Stage, 'workplane' | 'modifiers' | 'objects' | 'sdf' | 'selection' | 'letGo'> &
  Pick<Edits, 'beginEdit' | 'commitEdit' | 'report' | 'syncPalette'> &
  Pick<Chosen, 'getSelected'> &
  Pick<Busy, 'isInteracting' | 'finishDrawing' | 'setSceneBusy' | 'placementActive'> &
  Pick<Registry, 'newSDF' | 'newCage' | 'registerObject' | 'outOfView' | 'cuttingSDFs' | 'updateObjectCount' | 'groupUnder' | 'clipboardEntries' | 'placeCopies'> & {
  getSpawnScale(): number;
  modelMaterial: (mesh?: boolean) => THREE.MeshMatcapMaterial;
  getActiveShading(): Shading;
  work: Work;
  sdfWorker: ReturnType<typeof createSDFWorker>;
  arrivingWire: (shading: Shading) => WireDisplay;
  withCurrentGeometry: (label: string, action: () => void, required?: THREE.Mesh[], reads?: THREE.Mesh[]) => Promise<void>;
  shadingMaterial: (shading?: Shading, ceramic?: CeramicSettings) => THREE.MeshMatcapMaterial;
  getCreatingCurve(): boolean;
  setCreatingCurve(value: boolean): void;
  addObject: (kind: Primitive, startup?: boolean) => void;
  getSurfaceDraw(): ReturnType<typeof createSurfaceDraw> | null;
  getCurveEditor(): ReturnType<typeof createCurveEditor> | null;
  getPolygonEditor(): ReturnType<typeof createPolygonEditor> | null;
  chooseDrawShape: (shape: DrawShape) => void;
  getMarkingMenu(): ReturnType<typeof createMarkingMenu> | null;
};

export function createCreate(deps: CreateDeps) {
  const {
    isInteracting, finishDrawing, workplane, beginEdit, newSDF, newCage, getSpawnScale, registerObject, modifiers, commitEdit, report, outOfView,
    modelMaterial, getActiveShading, getSelected, objects, cuttingSDFs, work, setSceneBusy, sdf, sdfWorker, arrivingWire, selection, letGo,
    updateObjectCount, withCurrentGeometry, shadingMaterial, groupUnder, getCreatingCurve, setCreatingCurve, syncPalette, addObject, getSurfaceDraw,
    getCurveEditor, getPolygonEditor, chooseDrawShape, placementActive, getMarkingMenu, clipboardEntries, placeCopies,
  } = deps;
  function addSDF(shape: SDFShape) {
    if (isInteracting()) return;
    finishDrawing(); workplane.cancel(); beginEdit();
    const mesh = newSDF(shape);
    // (The size Scale gives new objects with nothing selected goes into its sizes: Scale 1, sizes that read true.)
    if (getSpawnScale() !== 1) mesh.userData.sdf = { ...mesh.userData.sdf, ...scaledPrimitiveSizes(NEW_PRIMITIVE_SIZES[shape], getSpawnScale()) };
    mesh.position.copy(workplane.position); mesh.quaternion.copy(workplane.orientation);
    registerObject(mesh, false); modifiers.update(); commitEdit();
    report(outOfView(mesh) ? `${mesh.name} is out of view · F frames it`
      : 'SDF · Move primitives together to merge · Adjust Blend in Options · Buried shapes remain in the Outliner');
  }
  function addPolygon(contour: ContourPoint[], frame: { position: THREE.Vector3; orientation: THREE.Quaternion }): ModelMesh {
    const material = modelMaterial(false);
    const mesh = new THREE.Mesh(sdfSeed(), material);
    mesh.userData = { kind: 'sdf-polygon', shading: getActiveShading(), sdf: { ...NEW_SDF, ...NEW_PRIMITIVE_SIZES.polygon, contour } };
    mesh.position.copy(frame.position); mesh.quaternion.copy(frame.orientation);
    registerObject(mesh, false); modifiers.update(); return mesh;
  }
  // Add > Cage (docs/cage-in-esper.md): one of the cage lab's starting forms, placed as a new shape is, at the
  // workplane, and named after its form. It shows once the cage helper has made its grid (cage-volumes.ts).
  function addCage(form: CageFormName) {
    if (isInteracting()) return;
    finishDrawing(); workplane.cancel(); beginEdit();
    const mesh = newCage(form);
    // (The size Scale gives new objects with nothing selected: a Cage has no sizes to take it, so its scale does.)
    if (getSpawnScale() !== 1) mesh.scale.setScalar(getSpawnScale());
    mesh.position.copy(workplane.position); mesh.quaternion.copy(workplane.orientation);
    registerObject(mesh, false, CAGE_FORMS.find(entry => entry.name === form)!.label); modifiers.update(); commitEdit();
    // (A form the cage helper could not make just now, added again: no moment is promised, in the words the page says it
    // in when the helper fails, main.ts.)
    report(outOfView(mesh) ? `${mesh.name} is out of view · F frames it`
      : `Cage · ${mesh.name} · ${cageTroubled(mesh) ? 'The cage helper could not make its form just now, so it takes no part until it tries again'
        : 'It shows once its form is made, in a moment'} · Blend, Add/Subtract/Intersect and Junction blend in the Inspector`);
  }
  async function cutSDF() {
    if (isInteracting() || !getSelected().length || !getSelected().every(isSDF)) return;
    // (A hidden cutter cuts nothing; hidden targets take no part: said, and nothing touched. A Cage whose form is still
    // to come is waited for first, below.)
    const early = sliceRefusal(getSelected(), objects, true); if (early) { report(`Slice: ${early}`); return; }
    workplane.cancel(); finishDrawing();
    const chosen = [...getSelected()];
    work.slicing = true; setSceneBusy(true);
    let release = () => {};
    try {
      // The Cages it takes in (sdf-slice.ts sliceCages) are waited for, as Export STL waits for its own, the scene held:
      // a Cage just moved, or at a Detail just chosen, is sliced from its newest grid, not from the one it still showed
      // (the final review of 22 December: a drag's coarse preview made into both pieces, unsaid). Escape stops the wait
      // as it stops the Slice: a job stands for it (main-arrange.ts).
      const cages = sliceCages(chosen, objects), coming = cagesComing(objects, cages);
      let left: CageLeftOut[] = [];
      if (coming) {
        const job: BakeJob = { cancelled: false, panel: false };
        work.baking ??= job;
        const awaited = formsAwaited(objects, cages);
        if (awaited) report(`Slice · Waiting for ${awaited} · Escape cancels`);
        try { left = await cagesAwaited(coming, job); } finally { if (work.baking === job) work.baking = null; }
      }
      // (The Scene list takes clicks while the scene is held: a selection changed meanwhile is not sliced.)
      if (getSelected().length !== chosen.length || getSelected().some((mesh, i) => mesh !== chosen[i])) {
        report('Slice cancelled · The selection changed while it waited · Original objects preserved'); return;
      }
      // (Asked again: a Cage the cage helper could not make just now, with nothing to draw, is said so.)
      const refusal = sliceRefusal(getSelected(), objects); if (refusal) { report(`Slice: ${refusal}`); return; }
      const cutter = getSelected()[getSelected().length - 1];
      const targets = sliceTargets(getSelected(), objects);
      // (Selected hidden targets beside shown ones take no part, and the line says so; so is a Cage sliced as drawn.)
      const leftOut = sliceLeftOut(getSelected(), objects, left);
      const cutting = cuttingSDFs();
      const constraints = objects.filter(mesh => cutting.has(mesh) && mesh !== cutter && !targets.includes(mesh));
      // (Both pieces from one grid of each Cage, though another comes between their jobs: cage-volumes.ts holdCageGrids.)
      release = holdCageGrids(cages);
      report('Slice · Preparing both pieces on the CPU · Escape cancels');
      // Validate and prepare both pieces before changing the live scene.
      const geometry = await sliceSDFAsync([...targets, ...constraints], cutter, objects, sdf.meshing, sdfWorker, 'slice');
      const materialSource = targets.find(mesh => !cutting.has(mesh)) ?? targets[0];
      const pieces = geometry.map((geometry, index) => {
        const center = geometry.boundingBox!.getCenter(new THREE.Vector3());
        geometry.translate(-center.x, -center.y, -center.z);
        const mesh = new THREE.Mesh(geometry, materialSource.material.clone());
        // Meshes now, so they arrive with their edges on, as any new mesh.
        setWireDisplay(mesh.material, arrivingWire(materialSource.userData.shading as Shading));
        mesh.userData = { kind: 'stl', shading: materialSource.userData.shading }; mesh.position.copy(center);
        mesh.name = `${materialSource.name} · ${index ? 'inside' : 'outside'}`;
        return mesh;
      });
      beginEdit(); selection.select(null);
      const removed = new Set([...targets, cutter]);
      for (const mesh of objects) if (!removed.has(mesh) && removed.has(parentOf(mesh, objects) as ModelMesh)) {
        // Baked helpers remain available at scene root without applying twice.
        // Model children/linked copies follow the outside piece.
        mesh.userData.parentId = isModifier(mesh) ? null : pieces[0].uuid;
      }
      for (const mesh of removed) {
        objects.splice(objects.indexOf(mesh), 1); selection.release(mesh); mesh.removeFromParent(); disposeSDFGuide(mesh); letGo(mesh.material);
      }
      for (const mesh of pieces) registerObject(mesh, false, mesh.name, false);
      updateObjectCount();
      modifiers.update(); selection.select(pieces); commitEdit();
      report(`Slice · Two independent mesh objects created${leftOut ? ` · ${leftOut}` : ''} · Undo restores the editable SDF sources`);
    } catch (error) { report((error as Error)?.name === 'AbortError' ? 'Slice cancelled · Original objects preserved'
      : `Slice: ${error instanceof Error ? error.message : String(error)}`); }
    finally { release(); work.slicing = false; setSceneBusy(false); }
  }
  function addModifier(kind: 'lattice' | 'symmetry' | 'radial' | 'field' | 'scatter') {
    if (isInteracting() || (kind === 'lattice' && !getSelected().length)) return;
    finishDrawing();
    workplane.cancel();
    void withCurrentGeometry('Add modifier', () => {
      const targets = getSelected().filter(mesh => mesh.userData.kind !== 'lattice' && mesh.userData.kind !== 'field');
      if (kind === 'lattice' && !targets.length) return;
      const roots = targets.filter(mesh => !targets.some(other => other !== mesh && withDescendants([other], objects).includes(mesh)));
      // A Field or Lattice bends what stands side by side: over shapes in
      // different groups it would bend none of them.
      if ((kind === 'field' || kind === 'lattice') && roots.length > 1 && !roots.every(object => parentOf(object, objects) === parentOf(roots[0], objects))) {
        document.querySelector('#status')!.textContent = `A ${kind === 'field' ? 'Field' : 'Lattice'} bends shapes side by side: select shapes in one group, or group them first`;
        return;
      }
      modifiers.update();
      // (What goes under it takes along a Field or Lattice beside it only when
      // all that one bends goes too, and all it holds: sdf-deformation.ts
      // keepingBends.)
      const bent = bendsOf(objects), moving = () => keepingBends(roots, objects, false).moving;
      beginEdit();
      const mesh = new THREE.Mesh(createLocatorGeometry(), shadingMaterial());
      mesh.userData = { kind, shading: getActiveShading() };
      mesh.quaternion.copy(workplane.orientation);
      const parent = roots.length && roots.every(object => parentOf(object, objects) === parentOf(roots[0], objects))
        ? parentOf(roots[0], objects) : null;
      mesh.userData.parentId = parent?.uuid ?? null;
      const orientationInverse = new THREE.Matrix4().makeRotationFromQuaternion(mesh.quaternion).invert();
      // (Each model's own extent, the cutters left out: modifierFit.)
      const { bounds, blend } = modifierFit(roots, objects, orientationInverse);
      // A smooth join can bulge past its shapes by a quarter of the blend.
      if (!bounds.isEmpty()) bounds.expandByScalar(blend / 4);
      if (bounds.isEmpty()) bounds.setFromCenterAndSize(workplane.position.clone().applyMatrix4(orientationInverse), new THREE.Vector3(50, 50, 50));
      const size = bounds.getSize(new THREE.Vector3()).max(new THREE.Vector3(2.5, 2.5, 2.5));
      if (kind === 'lattice' || kind === 'field') {
        mesh.position.copy(bounds.getCenter(new THREE.Vector3()).applyQuaternion(mesh.quaternion));
        if (kind === 'lattice') {
          mesh.scale.copy(size.multiplyScalar(1.04));
          // It bends its parent's branch: the one selected object, or a new
          // group holding the selection and the lattice (its siblings).
          mesh.userData.lattice = { offsets: Array(81).fill(0), targets: null } satisfies LatticeData;
          if (roots.length > 1) mesh.userData.parentId = groupUnder(moving(), 'Lattice group').uuid;
        } else {
          mesh.userData.field = normalizeField({ ...DEFAULT_FIELD, radius: Math.max(2.5, size.length() / 2) });
          mesh.userData.fieldTargets = targets.length <= 1 ? null : roots.map(object => object.uuid);
        }
        if (targets.length === 1) mesh.userData.parentId = targets[0].uuid;
        else if (kind === 'lattice' && roots.length === 1) mesh.userData.parentId = roots[0].uuid;
      } else {
        mesh.position.copy(roots.length ? roots.reduce((sum, object) => sum.add(object.position), new THREE.Vector3()).divideScalar(roots.length) : workplane.position);
        mesh.userData.symmetrySize = Math.max(size.y, size.z) * .6;
        if (kind === 'radial') mesh.userData.radial = { ...DEFAULT_RADIAL };
        if (kind === 'scatter') mesh.userData.scatter = { ...DEFAULT_SCATTER };
      }
      registerObject(mesh, false);
      if (kind !== 'lattice' && kind !== 'field' && roots.length) reparent(moving(), mesh, objects);
      modifiers.update();
      selection.select(mesh);
      commitEdit();
      // (A bend lost or gained is said right after the name, before the standing words: the status bar cuts a long
      // line short, and after 176 letters of a Lattice's line these were the words it cut.)
      const bends = changedBendsLine(bent, objects, keysFor('undo')[0] ?? 'Undo'), said = (name: string, standing: string) => `${name} · ${bends ? `${bends} · ` : ''}${standing}`;
      document.querySelector('#status')!.textContent = kind === 'lattice'
        ? said('Lattice', `${roots.length > 1 ? 'Grouped with the selection under Lattice group: it bends its siblings · ' : ''}Click or Shift-click points · W/E/R transforms selected points · Escape returns to the lattice`)
        : kind === 'field' ? said('Field', 'Assign a transform in Options, then move/rotate/scale its influence sphere')
        : kind === 'radial' ? said('Radial', 'Children repeat around local Y · Count and radius are in Options')
        : kind === 'scatter' ? said('Scatter', 'Its children are the pieces · Pick the surface to cover in Options (or parent the Scatter to it)')
        : said('Symmetry', 'Children use local +X mirrored across YZ · Delete keeps the children');
    });
  }
  function addCurve(data: CurveData, kind: 'curve' | 'circle' = 'curve') {
    const parent = getSelected().length === 1 && !isModifier(getSelected()[0]) && !isLocator(getSelected()[0]) ? getSelected()[0] : null;
    const mesh = new THREE.Mesh(createLocatorGeometry(), shadingMaterial());
    mesh.userData = { kind, shading: getActiveShading(), parentId: parent?.uuid ?? null, curve: data };
    mesh.position.copy(workplane.position);
    mesh.quaternion.copy(workplane.orientation);
    if (kind === 'circle' && parent) mesh.position.copy(parent.position);
    setCreatingCurve(true);
    try { registerObject(mesh, false); }
    finally { setCreatingCurve(false); }
    modifiers.update();
    return mesh;
  }
  function setInstanceSource(instance: ModelMesh, id: string | null) {
    beginEdit();
    if (id) instance.userData.instanceSourceId = id; else delete instance.userData.instanceSourceId;
    modifiers.update(); syncPalette(); commitEdit();
    document.querySelector('#status')!.textContent = instance.userData.instanceStatus;
  }
  function setScatterTarget(scatter: ModelMesh, id: string | null) {
    beginEdit();
    scatter.userData.scatter = normalizeScatter({ ...scatter.userData.scatter, targetId: id });
    modifiers.update(); syncPalette(); commitEdit();
  }
  function addInstance() {
    if (isInteracting()) return;
    workplane.cancel(); finishDrawing(); beginEdit();
    const source = getSelected().length === 1 && isInstanceSource(getSelected()[0]) ? getSelected()[0] : null;
    const mesh = new THREE.Mesh(createLocatorGeometry(), shadingMaterial());
    mesh.userData = { kind: 'instance', shading: getActiveShading(), parentId: source?.uuid ?? null };
    mesh.position.copy(source?.position ?? workplane.position);
    mesh.quaternion.copy(source?.quaternion ?? workplane.orientation);
    if (source) mesh.scale.copy(source.scale);
    // A source kept as its exact matrix (a turned shape squashed along another axis, group-transform.ts) is drawn
    // from that matrix, not its fields: the instance keeps it too, as a duplicate does, so it sits on its source.
    if (source && !source.matrixAutoUpdate) { mesh.matrixAutoUpdate = false; mesh.matrix.copy(source.matrix); mesh.matrixWorldNeedsUpdate = true; }
    registerObject(mesh, false); modifiers.update(); syncPalette(); commitEdit();
    document.querySelector('#status')!.textContent = mesh.userData.instanceStatus;
  }
  for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-add]'))) {
    button.disabled = false;
    button.onclick = () => addObject(button.dataset.add as Primitive);
  }
  for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-add-sdf]'))) {
    button.disabled = false; button.onclick = () => {
      if (button.dataset.addSdf === 'polygon') {
        if (isInteracting()) return;
        workplane.cancel(); getSurfaceDraw()?.cancel(); getCurveEditor()?.finishDrawing(); getPolygonEditor()?.beginDrawing();
      } else if (getSurfaceDraw()?.active) chooseDrawShape(button.dataset.addSdf as SDFShape);
      else addSDF(button.dataset.addSdf as SDFShape);
    };
  }
  // (While Draw on surface is out, the Cage chosen is the one it draws.)
  for (const button of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-add-cage]'))) {
    const form = button.dataset.addCage as CageFormName;
    button.disabled = false; button.onclick = () => { if (getSurfaceDraw()?.active) chooseDrawShape(`cage:${form}`); else addCage(form); };
  }
  document.querySelector<HTMLButtonElement>('#add-lattice')!.onclick = () => addModifier('lattice');
  const symmetryButton = document.querySelector<HTMLButtonElement>('#add-symmetry')!;
  symmetryButton.disabled = false;
  symmetryButton.onclick = () => addModifier('symmetry');
  document.querySelector<HTMLButtonElement>('#add-radial')!.onclick = () => addModifier('radial');
  document.querySelector<HTMLButtonElement>('#add-field')!.onclick = () => addModifier('field');
  document.querySelector<HTMLButtonElement>('#add-scatter')!.onclick = () => addModifier('scatter');
  // Contour: the selection's outline on the workplane, extruded solid or as a
  // cookie cutter's wall. The originals stay as they are.
  // (What Contour and Emboss read of the selection: the rows on show among it and all it holds, those that have a surface.
  // Asked again once the wait is over. Before it (`soon`), an SDF shape with none counts too, and a linked copy, which
  // may show one: the display meshes the shapes a command reads, and the usual one, which draws them on the GPU, no
  // other. Asked only before the wait, both refused a Cage selected, "select the objects to outline first", and left one
  // in a group out without a word.)
  const readRows = () => withDescendants(getSelected(), objects).filter(mesh => mesh.visible && !isModifier(mesh) && !isLocator(mesh));
  const surfacesRead = (soon = false) => readRows().filter(mesh => !!mesh.geometry.getAttribute('position')?.count || soon && (isSDF(mesh) || isInstance(mesh)));
  // (Why nothing of the selection had a surface once the wait was over: a Cage whose form could not be made, a cutter, or
  // a shape wholly inside another. That last was said of all three. Of a linked copy, what it shows is looked at.)
  const nothingRead = (what: string) => {
    const rows = readRows(), read = rows.flatMap(row => isInstance(row) ? instanceModels(row, objects) : [row]);
    return formlessSaid(rows, objects) || (read.length && read.every(isSDFOperator) ? 'a cutter has no surface of its own'
      : `the selection has no surface to ${what} (a shape wholly inside another has none)`);
  };
  function createContour(settings: ContourOptions) {
    if (!surfacesRead(true).length) { report('Contour: select the objects to outline first'); return; }
    void withCurrentGeometry('Contour', () => {
      const sources = surfacesRead();
      if (!sources.length) { report(`Contour: ${nothingRead('outline')}`); return; }
      const plane = new THREE.Matrix4().compose(workplane.position, workplane.orientation, new THREE.Vector3(1, 1, 1));
      const geometry = contourGeometry(sources, plane, settings);
      if (!geometry) { report('Contour: the selection has no outline on the workplane (seen edge-on, or too large at this detail)'); return; }
      // The object's origin sits on the plane at the outline's centre.
      const centre = geometry.boundingBox!.getCenter(new THREE.Vector3()).setY(0);
      geometry.translate(-centre.x, 0, -centre.z);
      geometry.computeBoundingBox(); geometry.computeBoundingSphere();
      const material = modelMaterial();
      const mesh = new THREE.Mesh(geometry, material) as ModelMesh;
      mesh.userData = { kind: 'stl', shading: getActiveShading() };
      mesh.position.copy(centre.applyMatrix4(plane));
      mesh.quaternion.copy(workplane.orientation);
      beginEdit();
      registerObject(mesh, false, settings.mode === 'cutter' ? 'Cookie cutter' : 'Contour');
      selection.select(mesh);
      commitEdit();
      report(`${mesh.name} · ${settings.mode === 'cutter' ? 'Wall' : 'Outline'} of ${sources.length} object${sources.length === 1 ? '' : 's'} on the workplane`);
    }, getSelected(), withDescendants(getSelected(), objects));
  }
  // (Nor over the open marking menu, run by a key given to it in Hotkeys: the menu's own item runs once it has closed.)
  const contourDialog = createContourDialog({ onCreate: createContour, isBusy: () => isInteracting() || placementActive() || !!getMarkingMenu()?.isOpen });
  // Emboss: a relief of the selection's heights on a plate on the workplane.
  function createRelief(settings: ReliefOptions) {
    const chosen = surfacesRead(true);
    if (!chosen.length) { report('Emboss: select the design to emboss first'); return; }
    if (settings.method === 'squash') { squashEmboss(settings, chosen); return; }
    void withCurrentGeometry('Emboss', () => {
      const sources = surfacesRead();
      if (!sources.length) { report(`Emboss: ${nothingRead('emboss')}`); return; }
      const plane = new THREE.Matrix4().compose(workplane.position, workplane.orientation, new THREE.Vector3(1, 1, 1));
      const geometry = reliefGeometry(sources, plane, settings);
      if (!geometry) { report('Emboss: the selection has no area seen from the workplane (seen edge-on, or too large at this detail)'); return; }
      const centre = geometry.boundingBox!.getCenter(new THREE.Vector3()).setY(0);
      geometry.translate(-centre.x, 0, -centre.z);
      geometry.computeBoundingBox(); geometry.computeBoundingSphere();
      const material = modelMaterial();
      const mesh = new THREE.Mesh(geometry, material) as ModelMesh;
      mesh.userData = { kind: 'stl', shading: getActiveShading() };
      mesh.position.copy(centre.applyMatrix4(plane));
      mesh.quaternion.copy(workplane.orientation);
      beginEdit();
      registerObject(mesh, false, settings.invert ? 'Deboss' : 'Relief');
      selection.select(mesh);
      commitEdit();
      report(`${mesh.name} · ${sources.length} object${sources.length === 1 ? '' : 's'} on the workplane${settings.mirror ? ' · mirrored' : ''}`);
    }, getSelected(), withDescendants(getSelected(), objects));
  }
  // Emboss by squashing: an SDF block of the design's outline, beside the
  // original, with a copy of the design squashed along the workplane normal
  // into it: added on top (emboss), or flipped face down and subtracted
  // (press in). Everything stays live SDF, so every part remains editable.
  // (`chosen`: the design's shapes, one whose surface the display makes for the command among them: surfacesRead.)
  function squashEmboss(settings: ReliefOptions, chosen: ModelMesh[]) {
    const meshes = chosen.filter(mesh => !isSDF(mesh) && !isInstance(mesh));
    if (meshes.length) {
      report(`Emboss (squashed SDF) needs SDF objects: convert ${meshes.map(mesh => mesh.name).join(', ')} with Convert to SDF, or use the Height map method`);
      return;
    }
    const roots = getSelected().filter(mesh => !getSelected().some(other => other !== mesh && withDescendants([other], objects).includes(mesh)));
    void withCurrentGeometry('Emboss', () => {
      const sources = chosen.filter(mesh => mesh.geometry.getAttribute('position')?.count);
      if (!sources.length) { report(`Emboss: ${nothingRead('emboss')}`); return; }
      const plane = new THREE.Matrix4().compose(workplane.position, workplane.orientation, new THREE.Vector3(1, 1, 1));
      const toPlane = plane.clone().invert(), point = new THREE.Vector3(), box = new THREE.Box3();
      for (const mesh of sources) {
        const position = mesh.geometry.getAttribute('position');
        mesh.updateWorldMatrix(true, false);
        const matrix = toPlane.clone().multiply(mesh.matrixWorld);
        for (let i = 0; i < position.count; i++) box.expandByPoint(point.fromBufferAttribute(position, i).applyMatrix4(matrix));
      }
      const height = box.max.y - box.min.y;
      const { polygons: outlines, dropped } = contourPolygons(sources, plane, settings.margin);
      // An outline no polygon can follow (at a polygon's 64 points it would
      // cross itself, or it is over 2000 units across) has no block: make
      // nothing, rather than part of an emboss or a block that cannot be
      // drawn or saved.
      if (dropped) {
        report('Emboss (squashed SDF): the outline is too intricate or too large for a block (a polygon of 64 points, 2000 units across at most): use the Height map method');
        return;
      }
      if (!outlines.length || !(height > 0)) { report('Emboss: the selection has no area seen from the workplane'); return; }
      const squash = Math.max(settings.depth, 1e-6) / height;
      // Beside the original, so the subtraction never touches it.
      const shift = (box.max.x - box.min.x) + settings.margin * 2 + (box.max.x - box.min.x) * .25;
      const top = settings.invert ? settings.base + settings.depth : settings.base;
      beginEdit();
      // Each block's origin is its own outline's centre, moved beside the
      // design: its points stay as small as the outline, however far the
      // design lies from the workplane's origin.
      const blocks = outlines.map(({ centre, contour }) => {
        const block = addPolygon(contour, { position: new THREE.Vector3(centre[0] + shift, top / 2, centre[1]).applyMatrix4(plane), orientation: workplane.orientation.clone() });
        block.userData.sdf = normalizeSDF({ ...block.userData.sdf, height: top, blend: 0 });
        block.name = 'Emboss block';
        return block;
      });
      // The copy: squashed to the depth (flipped face down to press in), its
      // base resting a little into the block's top so they join.
      const entries = clipboardEntries(roots), copies = placeCopies(entries);
      for (const entry of entries) entry.material.dispose();
      const overlap = settings.invert ? -settings.depth * .02 : settings.depth * .05;
      // In the plane's frame: squash (flipped to press in) from the design's
      // base, mirror about its own centre, then set it on the block beside it.
      const centre = (box.min.x + box.max.x) / 2;
      const local = new THREE.Matrix4().makeTranslation(shift, top - overlap, 0);
      if (settings.mirror) local.multiply(new THREE.Matrix4().makeTranslation(centre, 0, 0))
        .multiply(new THREE.Matrix4().makeScale(-1, 1, 1)).multiply(new THREE.Matrix4().makeTranslation(-centre, 0, 0));
      local.multiply(new THREE.Matrix4().makeScale(1, settings.invert ? -squash : squash, 1))
        .multiply(new THREE.Matrix4().makeTranslation(0, -box.min.y, 0));
      const delta = plane.clone().multiply(local).multiply(toPlane);
      // A blend wider than the relief would round it away.
      const blend = settings.depth * .25;
      // Pressed in, a copied group (a null) cuts as one, set to Subtract: the
      // shapes in it keep their own settings. Shapes set to Subtract under a
      // plain group would cut only inside that group, never the block.
      // (A shell or a panel cut keeps its own setting, and its shapes are set to Subtract as before.)
      const byId = new Map(copies.map(copy => [copy.uuid, copy]));
      const cutsAsOne = (copy: ModelMesh) => copy.userData.kind === 'null' && [undefined, 'union', 'subtract'].includes(copy.userData.sdf?.operation);
      const inCopiedGroup = (copy: ModelMesh) => {
        for (let above = byId.get(copy.userData.parentId); above; above = byId.get(above.userData.parentId)) if (cutsAsOne(above)) return true;
        return false;
      };
      for (const copy of copies) {
        applyTransform(captureTransform(copy), delta);
        const grouped = settings.invert && inCopiedGroup(copy);
        if (settings.invert && cutsAsOne(copy) && !grouped) copy.userData.sdf = { ...copy.userData.sdf, blend: 0, operation: 'subtract' };
        if (!isSDF(copy)) continue;
        const sdf = normalizeSDF(copy.userData.sdf);
        copy.userData.sdf = normalizeSDF({ ...sdf, blend: Math.min(sdf.blend, blend), ...(settings.invert && !grouped ? { operation: 'subtract' as const, blend: 0 } : {}) });
      }
      const copyRoots = copies.filter(copy => !copies.some(other => other.uuid === copy.userData.parentId));
      // Pressed in, one emboss: the other outlines' blocks sit under the
      // first, with the copy, so what is pressed in cuts every block, not
      // only the first. (Raised, the blocks stay as they were.)
      if (settings.invert) reparent(blocks.slice(1), blocks[0], objects);
      reparent(copyRoots, blocks[0], objects);
      modifiers.update();
      selection.select(blocks);
      commitEdit();
      report(`Emboss · ${settings.invert ? 'Pressed into' : 'Raised on'} a block of the outline${settings.mirror ? ' · mirrored' : ''} · All parts stay editable SDF`);
    }, getSelected(), withDescendants(getSelected(), objects));
  }
  // (Nor over the open marking menu, as Contour.)
  const reliefDialog = createReliefDialog({ onCreate: createRelief, isBusy: () => isInteracting() || placementActive() || !!getMarkingMenu()?.isOpen });
  document.querySelector<HTMLButtonElement>('#add-relief')!.onclick = () => {
    if (!getSelected().length) { report('Emboss: select the design to emboss first'); return; }
    reliefDialog.open();
  };
  document.querySelector<HTMLButtonElement>('#add-contour')!.onclick = () => {
    if (!getSelected().length) { report('Contour: select the objects to outline first'); return; }
    contourDialog.open();
  };
  document.querySelector<HTMLButtonElement>('#add-instance')!.onclick = addInstance;
  return { setScatterTarget, setInstanceSource, addCurve, addPolygon, cutSDF, reliefDialog, contourDialog };
}
