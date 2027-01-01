// Copying and grouping, cut out of main.ts (docs/main-ts-split.md): copy, paste and the Shift+drag duplicate, group,
// ungroup, Shell, Panel cut, delete, show and hide, Drop to Floor, and the page's object keys with the Escape that
// stops the work under way. main() makes it where Drop to Floor stood (the keys stood just before the first Suzanne and
// the history, which add no listeners), and hands it what it may reach (main-context.ts).
import * as THREE from 'three';
import { ceramicOf, type createCeramicLibrary } from './ceramic-materials';
import { withDescendants, parentOf, topmost } from './hierarchy';
import { sdfAddingSolids, normalizeShellSDF, isCuttingNull, isPanelNull, isSDFOperator, normalizePanelSDF } from './sdf-scope';
import { panelDefaults } from './panel-cuts';
import { formatLength } from './hollower';
import { dropToFloor, notDropped } from './floor';
import { createLocatorGeometry, isLocator } from './locator';
import { isModifier } from './modifier-objects';
import { isCage } from './grid-shape';
import { bendsOf, changedBendsLine, keepingBends, names, regroupingTold } from './sdf-deformation';
import { applyObjectVisibility, setObjectsHidden, showObjects, isolateSelection, isolateRefusal, exitIsolation, showAll, isObjectHidden, isObjectVisible, formlessSaid } from './object-visibility';
import { shellForm, defaultShellWall } from './export-selection';
import { isSDF, normalizeSDF, sdfSolidBounds, sdfStandsApart } from './sdf';
import { type ModelMesh, type Shading } from './scene-state';
import { keysFor, matches } from './hotkeys';
import { boxHoldsPage } from './box-presses';
import type { Stage, Edits, Chosen, Busy, Registry, Work, Primitive } from './main-context';
import type { CeramicSettings } from './ceramic';
import type { createMatrixPreview } from './matrix-preview';
import type { createMeshWorker } from './mesh-worker-client';
import type { createSDFWorker } from './sdf-worker-client';
import type { createCurveEditor } from './curve-editor';
import type { createPolygonEditor } from './polygon-editor';
import type { createMarkingMenu } from './marking-menu';
import type { createImageBoards } from './image-boards';
import type { createLatticeHandles } from './lattice-handles';
import type { createPivotEditor } from './pivot-editor';

export type ArrangeDeps =
  Pick<Stage, 'objects' | 'selection' | 'modifiers' | 'outliner' | 'workplane' | 'renderer' | 'tools'> &
  Pick<Edits, 'beginEdit' | 'getHistory' | 'syncPalette' | 'commitEdit' | 'report'> &
  Chosen &
  Pick<Busy, 'isInteracting' | 'placementActive' | 'finishDrawing'> &
  Pick<Registry, 'clipboardEntries' | 'placeCopies' | 'registerObject' | 'removeObjects' | 'groupUnder' | 'updateObjectCount'> & {
  ceramics: ReturnType<typeof createCeramicLibrary>;
  shadingMaterial: (shading?: Shading, ceramic?: CeramicSettings) => THREE.MeshMatcapMaterial;
  getActiveShading(): Shading;
  shellShapeBounds: (mesh: THREE.Mesh) => THREE.Box3;
  geometries: Record<Primitive, THREE.BufferGeometry>;
  NULL_SIZE: number;
  getSpawnScale(): number;
  getPickingInstance(): ModelMesh | null;
  setPickingInstance(value: ModelMesh | null): void;
  getGeometryCommand(): AbortController | null;
  getMatrixPreview(): ReturnType<typeof createMatrixPreview>;
  getStopPanels: () => (() => void) | null;
  work: Work;
  cancelBake: () => void;
  meshWorker: ReturnType<typeof createMeshWorker>;
  sdfWorker: ReturnType<typeof createSDFWorker>;
  getCurveEditor(): ReturnType<typeof createCurveEditor> | null;
  getPolygonEditor(): ReturnType<typeof createPolygonEditor> | null;
  selectAll: (fromOutliner?: boolean) => void;
  changeParent: (children: THREE.Mesh[], parent: THREE.Mesh | null) => void;
  getMarkingMenu(): ReturnType<typeof createMarkingMenu> | null;
  toggleFormOnly: () => boolean;
  getBoards(): ReturnType<typeof createImageBoards> | null;
  frameDisplayed: (meshes: THREE.Mesh[]) => void;
  framedAll: () => ModelMesh[];
  withCurrentGeometry: (label: string, action: () => void, required?: THREE.Mesh[]) => Promise<void>;
  getLatticeHandles(): ReturnType<typeof createLatticeHandles> | null;
  getPivotEditor(): ReturnType<typeof createPivotEditor> | null;
  alignWorkplaneGrid: () => void;
  setGrid: (visible: boolean) => void;
  status: HTMLElement;
};

export function createArrange(deps: ArrangeDeps) {
  const {
    isInteracting, placementActive, beginEdit, getHistory, objects, selection, visibleSelected, modifiers, outliner, getSelected, syncPalette,
    commitEdit, report, clipboardEntries, ceramics, placeCopies, componentTargets, shadingMaterial, getActiveShading, registerObject, removeObjects,
    groupUnder, updateObjectCount, shellShapeBounds, finishDrawing, workplane, geometries, NULL_SIZE, getSpawnScale, getPickingInstance,
    setPickingInstance, getGeometryCommand, getMatrixPreview, getStopPanels, work, cancelBake, meshWorker, sdfWorker, getCurveEditor,
    getPolygonEditor, selectAll, changeParent, renderer, getMarkingMenu, toggleFormOnly, getBoards, frameDisplayed, framedAll, withCurrentGeometry,
    getLatticeHandles, getPivotEditor, tools, alignWorkplaneGrid, setGrid, status,
  } = deps;

  function changeVisibility(change: () => number, message = 'Object visibility updated') {
    if (isInteracting() || placementActive()) return;
    beginEdit();
    const changed = change();
    applyObjectVisibility(objects);
    selection.select(visibleSelected());
    modifiers.update(); outliner.sync(getSelected()); syncPalette();
    commitEdit();
    if (changed) report(message);
  }
  document.querySelector<HTMLButtonElement>('#hide-selection')!.onclick = () => changeVisibility(() => setObjectsHidden(getSelected(), true), 'Selection hidden · Use the Outliner eyes or Show All to reveal it');
  document.querySelector<HTMLButtonElement>('#show-selection')!.onclick = () => changeVisibility(() => showObjects(getSelected(), objects), 'Selection shown');
  // (A bake's hidden originals alone stay hidden: isolated, they left an empty view. Isolate does nothing, and says why.)
  document.querySelector<HTMLButtonElement>('#isolate-selection')!.onclick = () => {
    const refused = isolateRefusal(getSelected(), objects);
    if (!refused) changeVisibility(() => isolateSelection(getSelected(), objects), 'Selection isolated · Exit Isolate returns to the scene as it was');
    else if (!isInteracting() && !placementActive()) report(refused);
  };
  document.querySelector<HTMLButtonElement>('#exit-isolation')!.onclick = () => changeVisibility(() => exitIsolation(objects), 'Isolation ended · What was hidden stays hidden; Show All reveals it');
  document.querySelector<HTMLButtonElement>('#show-all')!.onclick = () => changeVisibility(() => showAll(objects), 'All objects shown');
  // An in-app clipboard snapshots the object, not its outline/manipulator.
  // Geometry/textures are immutable and shared; transforms/materials are copied.
  let clipboard: ModelMesh[] = [];
  function copySelection() {
    for (const mesh of clipboard) mesh.material.dispose();
    clipboard = clipboardEntries(getSelected());
  }
  function pasteSelection() {
    beginEdit();
    // (A ceramic copied a while ago shows its picture as the library keeps it now: while nothing showed it, that
    // picture kept an earlier light, or was let go.)
    for (const entry of clipboard) {
      const ceramic = entry.userData.shading === 'ceramic' ? ceramicOf(entry.material) : null;
      if (ceramic) entry.material.matcap = ceramics.texture(ceramic);
    }
    placeCopies(clipboard);
    commitEdit();
  }
  // Shift+drag on a transform handle: duplicate in place inside the edit the
  // drag is about to open, so the copy and its transform undo together. The
  // clipboard is untouched.
  function duplicateForDrag(instance = false) {
    if (!getSelected().length || componentTargets().length) return null;
    if (instance) return instancesForDrag();
    beginEdit();
    const entries = clipboardEntries(getSelected()), copies = placeCopies(entries, true);
    for (const entry of entries) entry.material.dispose();
    return { copies, originals: entries.filter(entry => entry.userData.clipboardSelected).map(entry => objects.find(mesh => mesh.uuid === entry.userData.sourceId)!).filter(Boolean) };
  }
  // Alt+Shift+drag: an instance of each selected root (a group brings its whole
  // hierarchy), placed on it, selected, and moved by the drag.
  function instancesForDrag() {
    const roots = getSelected().filter(mesh => !getSelected().some(other => other !== mesh && withDescendants([other], objects).includes(mesh)));
    if (!roots.length) return null;
    beginEdit();
    const copies = roots.map(root => {
      const mesh = new THREE.Mesh(createLocatorGeometry(), shadingMaterial()) as ModelMesh;
      mesh.userData = { kind: 'instance', shading: getActiveShading(), parentId: root.userData.parentId ?? null, instanceSourceId: root.uuid };
      mesh.position.copy(root.position); mesh.quaternion.copy(root.quaternion); mesh.scale.copy(root.scale);
      // (One kept as its exact matrix gives the instance that matrix, as in addInstance.)
      if (!root.matrixAutoUpdate) { mesh.matrixAutoUpdate = false; mesh.matrix.copy(root.matrix); mesh.matrixWorldNeedsUpdate = true; }
      registerObject(mesh, false);
      return mesh;
    });
    modifiers.update();
    selection.select(copies);
    return { copies, originals: roots };
  }
  // A Shift+click on a handle that never moved leaves no stacked duplicate.
  function abandonDuplicate(duplicate: { copies: ModelMesh[]; originals: ModelMesh[] }) {
    selection.select(duplicate.originals);
    removeObjects(duplicate.copies);
  }
  // G: the selection goes into a new Group null. A Field or Lattice bends
  // only its parent, or what stands beside it by name, so what bends the
  // selection goes in with it, and where the selection stands in one group
  // (or all at the top) all else such a one bends there comes too: the new
  // group is a plain one where they all stood (sdf-deformation.ts
  // keepingBends). What cannot keep its bend is named in the footer, and what
  // comes to be bent that was not.
  function groupSelection() {
    if (isInteracting() || !getSelected().length) return;
    const chosen = [...getSelected()], roots = chosen.filter(mesh => !chosen.some(other => other !== mesh && withDescendants([other], objects).includes(mesh)));
    const { moving, stays } = keepingBends(roots, objects, roots.every(mesh => parentOf(mesh, objects) === parentOf(roots[0], objects)));
    const staying = stays.map(({ bend, why }) => `${bend.name} stays where it is: ${why}`);
    if (!moving.length) { report(`Group: nothing to group · ${staying.join(' · ')}`); return; }
    const bent = bendsOf(objects);
    beginEdit();
    const group = groupUnder(moving);
    modifiers.update(); selection.select(group); updateObjectCount(); commitEdit();
    const also = moving.filter(mesh => !roots.includes(mesh)), bends = changedBendsLine(bent, objects, keysFor('undo')[0] ?? 'Undo'), ungroup = keysFor('ungroup-selection')[0];
    report([`Group · ${group.name} holds the selection`, ...also.length ? [`Also in it, so that nothing loses its bend: ${also.map(mesh => mesh.name).join(', ')}`] : [], ...staying,
      ...bends ? [bends] : [], ...ungroup ? [`${ungroup} ungroups it`] : []].join(' · '));
  }
  // The shapes chosen, taken together for a soft pull (soft-spot.ts): the group they are all of already, or a new one as
  // G makes it, selected. It joins the edit of the pull, which goes on; `undo` puts all back as it was, for a pull that
  // comes to nothing. `only`: the shapes to pull, where the group holds others too, which nobody chose.
  function gatherSelection(): { said: string; only: THREE.Mesh[] | null; undo: () => void } | { refused: string } {
    const chosen = [...getSelected()], roots = topmost(chosen, objects), parent = parentOf(roots[0], objects), beside = roots.every(mesh => parentOf(mesh, objects) === parent);
    const { moving, stays, left } = keepingBends(roots, objects, beside);
    // (A Field, a Symmetry or a Radial with no shape under it is no shape left out. Nor is what cuts the shapes: it goes
    // along with all of them, as a cutter beneath a shape goes with that one.)
    const shapeless = (mesh: THREE.Mesh) => isSDFOperator(mesh) || isCuttingNull(mesh) || withDescendants([mesh], objects).every(held => isModifier(held));
    const pulled = (rows: readonly ModelMesh[]): { only: THREE.Mesh[] | null; words: string[] } => rows.some(mesh => !roots.includes(mesh) && !shapeless(mesh)) ? { only: roots, words: [`Only ${names(roots)} ${roots.length > 1 ? 'are' : 'is'} pulled`] } : { only: null, words: [] };
    // (A group, or a shape, chosen with what it holds is that one alone; and so is a group that would come into a new one
    // whole. A cutter has no clay to pull, and a Cage alone has its points for it.)
    const held = parent ? objects.filter(mesh => parentOf(mesh, objects) === parent) : [];
    const group = roots.length === 1 && !isSDFOperator(roots[0]) && !isCage(roots[0]) ? roots[0] : parent && isLocator(parent) && beside && held.every(mesh => moving.includes(mesh) || shapeless(mesh)) ? parent : null;
    // (Each way back ends the edit begun here, which nothing else may: with the scene as it was, that leaves no step.)
    if (group) {
      const { only, words } = pulled(group === parent ? held : []);
      beginEdit(); selection.select(group);
      return { said: [`${group.name} holds ${only ? 'them' : 'it, and bends together'}`, ...words].join(' · '), only, undo() { selection.select(chosen); commitEdit(); } };
    }
    const key = keysFor('group-selection')[0] ?? 'G', stuck = roots.find(mesh => !moving.includes(mesh)), going = new Set<THREE.Mesh>(withDescendants(moving, objects));
    const refused = stuck ? `${stuck.name} cannot go into a group with the others${stays[0] ? `: ${stays[0].why}` : ''}`
      : regroupingTold(roots, moving, objects, () => sdfStandsApart(going, objects), key)
        ?? (left[0] ? `${left[0].bend.name} bends ${names(left[0].lost)} and cannot come along${left[0].why ? `: ${left[0].why}` : ''} · ${key} groups them without it` : null);
    if (refused) return { refused };
    const bent = bendsOf(objects), parents = moving.map(mesh => mesh.userData.parentId as string | null | undefined), { only, words } = pulled(moving);
    beginEdit();
    const made = groupUnder(moving);
    modifiers.update(); selection.select(made); updateObjectCount();
    const also = moving.filter(mesh => !roots.includes(mesh)), bends = changedBendsLine(bent, objects, keysFor('undo')[0] ?? 'Undo');
    // (A cutter in a group cuts only there: said where there is anything else it could come to cut.)
    const biting = roots.filter(mesh => isSDFOperator(mesh) || isCuttingNull(mesh)), alone = !objects.some(mesh => isSDF(mesh) && !going.has(mesh));
    if (biting.length && !alone) words.push(`${names(biting)} cut${biting.length > 1 ? '' : 's'} only in ${made.name} now`);
    return { said: [`${made.name} holds them${only ? '' : ', and bends together'}`, ...also.length ? [`Also in it, so that nothing loses its bend: ${also.map(mesh => mesh.name).join(', ')}`] : [], ...words, ...bends ? [bends] : []].join(' · '), only,
      undo() {
        moving.forEach((mesh, i) => { mesh.userData.parentId = parents[i]; });
        selection.select(null); removeObjects([made]); modifiers.update(); selection.select(chosen); updateObjectCount(); commitEdit();
      } };
  }
  // An SDF shell: the SDF shapes go into a new null set to Shell
  // (sdf-scope.ts), hollowed to `wall` as they are, live: they stay
  // editable, and a cutter opens the wall where it passes. With nothing
  // selected, the scene's. Refused, saying why, where something solid is no
  // SDF (a mesh: To SDF makes one of it, or the Hollower hollows it). The
  // Hollower's Bake SDF is the other way to an SDF hollow: one new object
  // of the form as it looks, walled across what its cutters cut.
  function shellSelection(): { group: ModelMesh; bends: string } | { refused: string } {
    if (isInteracting()) return { refused: 'Finish what is in progress first.' };
    const chosen = shellForm(getSelected(), objects).filter(mesh => !isModifier(mesh) || isLocator(mesh));
    const members = withDescendants(chosen, objects);
    // (A cutting group's shapes are set to Add too, but they only bite: sdfAddingSolids.)
    const solids = sdfAddingSolids(members.filter(mesh => isSDF(mesh) && normalizeSDF(mesh.userData.sdf).operation === 'union'), objects);
    if (!solids.length) {
      // (With nothing selected it takes what is shown, shellForm. Where every shape that would add to a form is hidden,
      // there are shapes all the same: it says they are hidden, not that there are none. A Cage on show with no form yet
      // is not hidden, nor one whose form could not be made: it says which, object-visibility.ts formlessSaid, and then
      // that the rest are hidden, where they are.)
      const adding = getSelected().length ? [] : sdfAddingSolids(objects.filter(mesh => isSDF(mesh) && normalizeSDF(mesh.userData.sdf).operation === 'union'), objects);
      const unseen = adding.length > 0 && adding.every(mesh => isObjectHidden(mesh, objects));
      const formless = unseen ? formlessSaid(adding, objects, 'Shell again', 'the other SDF shapes are hidden (show them, or select them)') : '';
      return { refused: formless ? `Nothing shown to hollow: ${formless}.` : unseen
        ? 'Nothing shown to hollow: the SDF shapes are hidden (show them, or select them).'
        : 'No SDF shapes to hollow: an SDF shell hollows SDF shapes (To SDF makes one of a mesh).' };
    }
    const mesh = members.find(object => !isSDF(object) && !isLocator(object) && !isModifier(object));
    if (mesh) return { refused: `${mesh.name} is a mesh: To SDF makes an SDF of it first, or the Hollower's Bake mesh hollows it as a mesh.` };
    // (A Field or Lattice beside them comes in only when all it bends does,
    // and all it holds: in a Shell, what else it bends or holds would be
    // hollowed. sdf-deformation.ts.)
    const bent = bendsOf(objects), tops = chosen.filter(mesh => !chosen.some(other => other !== mesh && withDescendants([other], objects).includes(mesh)));
    const also = keepingBends(tops, objects, false).moving.filter(mesh => !tops.includes(mesh));
    beginEdit();
    const group = groupUnder([...chosen, ...also], 'Shell');
    group.userData.sdf = normalizeShellSDF({ operation: 'shell' }, defaultShellWall(group, objects, shellShapeBounds));
    modifiers.update(); selection.select(group); updateObjectCount(); commitEdit();
    return { group, bends: changedBendsLine(bent, objects, keysFor('undo')[0] ?? 'Undo') };
  }
  function shellCommand() {
    const done = shellSelection();
    if ('refused' in done) { report(`Shell · ${done.refused}`); return; }
    // (A bend lost or gained is said first: the status bar cuts a long line short.)
    report(`Shell · ${done.bends ? `${done.bends} · ` : ''}${done.group.name} hollows its SDFs to a ${formatLength(done.group.userData.sdf.wall)} wall · the Inspector sets it; a shape set to Subtract opens it`);
  }
  // A Panel cut (a null set to Panel, sdf-scope.ts) through the middle of
  // the selected SDFs (or the scene's), level with the workplane, its square
  // about as wide as they are.
  function addPanelCut() {
    if (isInteracting()) return;
    finishDrawing(); workplane.cancel();
    const chosen = getSelected().length ? withDescendants(getSelected().filter(mesh => !isPanelNull(mesh)), objects) : [];
    const pool = sdfAddingSolids((chosen.length ? chosen : objects).filter(mesh => isSDF(mesh) && normalizeSDF(mesh.userData.sdf).operation === 'union' && isObjectVisible(mesh, objects)), objects);
    const box = sdfSolidBounds(pool);
    beginEdit();
    const cut = new THREE.Mesh(geometries.null, shadingMaterial());
    const size = box.isEmpty() ? NULL_SIZE * getSpawnScale() * 2 : Math.max(...box.getSize(new THREE.Vector3()).toArray()) * 1.25;
    cut.userData = { kind: 'null', shading: getActiveShading(), parentId: null, displayScale: [size, size, size],
      sdf: normalizePanelSDF({ operation: 'panel', joint: 'keys' }, panelDefaults(pool, objects)) };
    if (box.isEmpty()) cut.position.copy(workplane.position); else box.getCenter(cut.position);
    cut.quaternion.copy(workplane.orientation);
    const number = objects.filter(isPanelNull).length + 1;
    registerObject(cut, false, `Panel Cut ${number}`, false);
    modifiers.update(); selection.select(cut); updateObjectCount(); commitEdit();
    report('Panel cut · Move and rotate it to where the form should part (W, E); add more for more pieces; Make Panels (Inspector) cuts them all');
  }
  // Alt+G: selected nulls go away; what they held moves up a level, unchanged.
  function ungroupSelection() {
    const groups = getSelected().filter(isLocator);
    if (isInteracting() || !groups.length) { if (!groups.length) report('Ungroup: select a group (a null) first'); return; }
    beginEdit();
    const freed = objects.filter(mesh => !groups.includes(mesh) && groups.some(group => mesh.userData.parentId === group.uuid));
    // (What a Field or Lattice bent it mostly still bends, main.ts removeObjects. A shape that stays and loses a bend
    // all the same, or gains one because a Field comes to stand beside it, is named, as after the other commands.)
    const bent = bendsOf(objects);
    selection.select(null);
    removeObjects(groups);
    selection.select(freed.filter(mesh => objects.includes(mesh)));
    commitEdit();
    const bends = changedBendsLine(bent, objects, keysFor('undo')[0] ?? 'Undo');
    report(`Ungroup · ${groups.length === 1 ? groups[0].name : `${groups.length} groups`} removed · ${freed.length} object(s) kept where they were${bends ? ` · ${bends}` : ''}`);
  }
  function deleteSelection() {
    // A source pick still waiting ends here: the deselection below would
    // otherwise be taken as the pick and select the instance again, just
    // before it is removed.
    setPickingInstance(null);
    beginEdit();
    const removed = [...new Set(getSelected().flatMap(mesh => isModifier(mesh) ? [mesh] : withDescendants([mesh], objects)))];
    const bent = bendsOf(objects);
    selection.select(null);
    removeObjects(removed);
    commitEdit();
    // (Delete says nothing of its own. A shape that stays and loses or gains a bend by it is named, as after Ungroup.)
    const bends = changedBendsLine(bent, objects, keysFor('undo')[0] ?? 'Undo');
    if (bends) report(`Delete · ${bends}`);
  }
  window.addEventListener('keydown', event => {
    // Escape stops the work under way, but not while a box that holds the page is open (a modal dialog: the rename
    // box, Hotkeys, the cheatsheet): that Escape is the box's, which closes it, and the work goes on, as the cut tools
    // leave a box its keys (typedIn, screen-cut.ts). Typed in the box or not: when Hotkeys redraws its rows (a key set
    // or taken off), the focus falls from the box to the page, and the browser still closes the box. (Not every
    // dialog: Settings is one, and an Escape typed in it docked stops the work, as one from the view or an Inspector
    // field does.) The key's repeats while it is held are the same press: once its first closed the box, they find
    // none open, and leave the work alone too.
    const stops = event.key === 'Escape' && !event.repeat && !boxHoldsPage();
    if (stops && getGeometryCommand()) { event.preventDefault(); getGeometryCommand()!.abort(); return; }
    // (Make blocks under way: stopped, and nothing is added.)
    if (stops && getMatrixPreview().making) { event.preventDefault(); getMatrixPreview().cancelMake(); report('Make blocks cancelled · nothing was added'); return; }
    // (Make Panels under way: stopped, and the form is as it was.)
    if (stops && getStopPanels()) { event.preventDefault(); getStopPanels()!(); return; }
    // (The Hollower's bake, and Mesh Master's and the Hollower's wait for the Cages' forms, are the panels' own jobs
    // (`panel`), stopped by their closing, which Escape does: hollower-panel.ts, mesh-master-panel.ts. Bake SDF waiting
    // for the Cages' forms has only its job under way: main-bake.ts.)
    if (stops && (work.volumeConversionKey || work.meshOperation || work.exporting || work.slicing || work.baking) && !work.baking?.panel) {
      event.preventDefault();
      cancelBake();
      if (work.meshOperation) { work.ioVersion++; work.cancelFileRead?.(); meshWorker.cancel(); }
      if (work.volumeConversionKey) sdfWorker.cancel?.(work.volumeConversionKey);
      if (work.conversionRepairing) { work.ioVersion++; meshWorker.cancel(); }
      // (Export STL, and Bake SDF meshing the form: the mesher's jobs, and the mesh worker's part, the writer's above
      // all, which can take seconds. Stopped, the export downloads nothing and says it was cancelled.)
      if (work.exporting) { sdfWorker.cancel?.('export'); meshWorker.cancel(); }
      if (work.slicing) sdfWorker.cancel?.('slice');
      return;
    }
    const target = event.target as HTMLElement;
    // (Keys typed in a field or a box are theirs, and every key while a box that holds the page is open, though the
    // focus has fallen from it to the page, as it does when Hotkeys redraws its rows: Delete or Ctrl+Z there must not
    // act on the scene beneath the box.)
    if (event.repeat || isInteracting() || target.isContentEditable ||
      target.closest('input, select, textarea, dialog') || boxHoldsPage()) return;
    const key = event.key.toLowerCase();
    if ((getCurveEditor()?.drawing || getPolygonEditor()?.drawing) && ['z', 'a', 'p', 'c', 'v', 'delete', 'backspace'].includes(key)) finishDrawing();
    // Keys come from the keymap (Settings → Hotkeys); these are the defaults'
    // own rules, such as Enter renaming only from the viewport or Outliner.
    const objectKeys = ['delete-selection', 'parent-selection', 'unparent-selection', 'group-selection', 'ungroup-selection', 'rename-selection', 'copy-selection', 'paste'];
    if (matches(event, 'undo')) {
      event.preventDefault(); getHistory()?.undo();
    } else if (matches(event, 'redo')) {
      event.preventDefault(); getHistory()?.redo();
    } else if (matches(event, 'select-all')) {
      event.preventDefault();
      selectAll(!!target.closest('#object-list'));
    } else if (componentTargets().length && objectKeys.some(id => matches(event, id))) {
      event.preventDefault();
      document.querySelector('#status')!.textContent = 'Point selection active · Press Escape or select the object in the Outliner for object operations';
    } else if (matches(event, 'unparent-selection')) {
      event.preventDefault();
      changeParent(getSelected(), null);
    } else if (matches(event, 'parent-selection')) {
      event.preventDefault();
      if (getSelected().length > 1) changeParent(getSelected().slice(0, -1), getSelected()[getSelected().length - 1]);
    } else if (matches(event, 'group-selection')) {
      event.preventDefault();
      if (getSelected().length) groupSelection(); else report('Group: select the objects to group first');
    } else if (matches(event, 'ungroup-selection')) {
      event.preventDefault();
      ungroupSelection();
    } else if (matches(event, 'rename-selection') && (target === renderer.domElement || !!target.closest('#object-list'))) {
      event.preventDefault();
      // (Not over the open marking menu: the rename box would lie on top of it. The menu takes Enter itself; a key such
      // as F2, given to Rename in Hotkeys, it lets by.)
      if (!getMarkingMenu()?.isOpen) outliner.renameSelection();
    } else if (matches(event, 'form-only')) {
      event.preventDefault();
      report(toggleFormOnly() ? `Form only · The grid and the guides are hidden · ${keysFor('form-only')[0] ?? 'H'} shows them again` : 'The grid and the guides are back as they were');
    } else if (matches(event, 'toggle-board') && getBoards()?.present) {
      event.preventDefault();
      getBoards()!.toggle();
      report(`Mood board ${getBoards()!.shown ? 'shown' : 'hidden'}`);
    } else if (matches(event, 'frame-selection')) {
      event.preventDefault();
      frameDisplayed(getSelected().length ? withDescendants(getSelected(), objects) : framedAll());
    } else if (matches(event, 'copy-selection') && getSelected().length) {
      event.preventDefault();
      copySelection();
    } else if (matches(event, 'paste') && clipboard.length) {
      event.preventDefault();
      pasteSelection();
    } else if (matches(event, 'delete-selection') && getSelected().length) {
      event.preventDefault();
      deleteSelection();
    }
  });
  const floorButton = document.querySelector<HTMLButtonElement>('#drop-to-floor')!;
  floorButton.disabled = false;
  floorButton.onclick = () => {
    if (isInteracting() || !objects.length) return;
    void withCurrentGeometry('Drop to Floor', () => {
      const targets = getSelected().length ? getSelected() : objects;
      // A selected descendant travels with its selected ancestor, only once.
      const roots = targets.filter(mesh => {
        for (let parent = parentOf(mesh, objects); parent; parent = parentOf(parent, objects)) {
          if (targets.includes(parent)) return false;
        }
        return true;
      });
      beginEdit();
      // (`found`: whether anything could be measured, kept for the words below, so nothing is measured twice.)
      const branches = roots.map(mesh => withDescendants([mesh], objects)), found: { measured?: boolean } = {};
      const moved = dropToFloor(branches, workplane, objects, found);
      // (Points chosen on a dropped shape, a polygon's or a curve's, go down with it: chosen again where they now
      // are, the move arrows on them, and a nudge moves them by the nudge alone.)
      if (moved) for (const editor of [getPolygonEditor(), getCurveEditor()]) { const points = editor?.selection; if (points) editor!.selectPoints(points.keys, points.weights); }
      // (So do a lattice's, when a shape under it brings it down, and the pivot while Edit Pivot is on: its move arrows
      // are put back on it.)
      if (moved) { const points = getLatticeHandles()?.selection; if (points) getLatticeHandles()!.selectPoints(points.indices, points.weights); getPivotEditor()?.reseat(); }
      commitEdit();
      tools.sync();
      syncPalette();
      selection.invalidateSurfaceHover();
      alignWorkplaneGrid();
      setGrid(true);
      // (Nothing moved: on the workplane already, or why there was nothing to put down: a cutter, a path, a hidden pick.)
      status.textContent = moved ? `Dropped ${moved} object branch${moved === 1 ? '' : 'es'} onto the workplane`
        : notDropped(branches, workplane, objects, getSelected().length > 0, found.measured);
    }, withDescendants(getSelected().length ? getSelected() : objects, objects).filter(mesh => mesh.visible && isObjectVisible(mesh, objects)));
  };
  return {
    duplicateForDrag, abandonDuplicate, changeVisibility, addPanelCut, copySelection, getClipboard: () => clipboard, pasteSelection, deleteSelection,
    groupSelection, gatherSelection, ungroupSelection, shellCommand,
  };
}
