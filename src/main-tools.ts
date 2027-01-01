// The modelling tools, cut out of main.ts (docs/main-ts-split.md): the cylinder controls and handles, the point
// editors, the cut tools and the Slice switch, On surface, alignment, the Create buttons that stood among them (curve,
// Panel cut, circle) and the Matrix bar, selection modes, channels, Options, pivot and snapping. Each is made here and
// handed to main.ts at once (its setters), as it was assigned there. main() makes it where their code stood, and hands
// it what it may reach (main-context.ts).
import * as THREE from 'three';
import { withDescendants, parentOf, topmost } from './hierarchy';
import { normalizeShellSDF, normalizePanelSDF, PANEL_JOINTS, sdfScopeGroups, sdfAssemblies, sdfAssemblyScope } from './sdf-scope';
import { panelDefaults } from './panel-cuts';
import { isLocator, colorLocator, createLocatorGeometry } from './locator';
import { SOFT_FIELD_NAMES, cageCollapsed, isSoftField, softFieldAlong, softFieldPoints, softFieldShown, type SoftFieldMade } from './cage-fields';
import { cageTintGrid } from './cage-tint';
import { SOFT_CURVE_INDEX, softStretches } from './soft-tint';
import { type CylinderParameters, getCylinderParameters, normalizeCylinderParameters, createCylinderGeometry } from './cylinder';
import { createCylinderControls } from './cylinder-controls';
import { createCylinderHandles } from './cylinder-handles';
import { sourceGeometry, type createModifiers } from './modifiers';
import { isCurve, isModifier, type LatticeData, latticeCount, latticePoint, resizeLattice, updateModifierDisplay } from './modifier-objects';
import { createLatticeHandles } from './lattice-handles';
import { createCageHandles } from './cage-handles';
import { createSoftObjects } from './soft-objects';
import { createSoftSpot, createSoftSpotView, type SoftPress } from './soft-spot';
import { isCarried, isWholeField, wholeShown, type createWholeFields } from './whole-fields';
import { createCageToolsView } from './cage-tools-view';
import { createCageSoftView } from './cage-soft-view';
import { createCageSymmetryView } from './cage-symmetry-view';
import type { SoftCurve } from './cage-soft';
import { createSelectionModes } from './selection-modes';
import { installMatrixBar } from './matrix-bar';
import { mergeWeightedSelection } from './selection-math';
import { circleData } from './curve-geometry';
import { createCurveEditor } from './curve-editor';
import { createPolygonEditor } from './polygon-editor';
import { primitiveBounds, NEW_PRIMITIVE_SIZES, scaledPrimitiveSizes } from './sdf-primitives';
import { createAlignmentControls } from './alignment-controls';
import { type CutShape, createScreenCut, cutBoxReaches, cutSolidReaches } from './screen-cut';
import { createSurfaceRestChoice, createSurfaceDraw, surfacePosition } from './surface-draw';
import { cageFormless, cageUnmade, formsComingSaid, formsComingWhen, isObjectHidden } from './object-visibility';
import { createChannels } from './channels';
import { createOptions } from './options';
import { normalizeRadial } from './radial';
import { createSnapping } from './snapping';
import { createPivotEditor } from './pivot-editor';
import { upgradeNumberInputs } from './number-input';
import { normalizeScatter } from './scatter';
import { normalizeField, patchField, type FieldData } from './field';
import { bendTargets, deformationDescriptor, deformers, isShaped, keepingBends, names, scopedModifiers, staysAsDrawn } from './sdf-deformation';
import { bentBox } from './sdf-warp';
import { inUpdatePass } from './update-pass';
import { defaultShellWall } from './export-selection';
import { isSDF, type SDFWasm, sdfSeed, type SDFShape, SDF_OPERATIONS, normalizeSDF, previewMirrors } from './sdf';
import { normalizeVolumeSettings, volumeAllowanceMB } from './volume-types';
import { sourceSmoothPieces, storedVolumeSettings, volumeSourcePositions } from './volume-source';
import { cutParts } from './sdf-slice';
import { updateSDFGuide, colorSDFGuide } from './sdf-guide';
import { type ModelKind, type ModelMesh, type Shading } from './scene-state';
import { isCage, isGridShape } from './grid-shape';
import { cageDetailOf, junctionBlendOf, setCageDetail } from './cage-record';
import { cageAwaited, cageBottom, cageBounds, cageDetailChanged, cageEdited, cageGuessBounds, cageSlide } from './cage-volumes';
import { cageDetailKeys, cageDetailRefusalOf, cageDetailShown } from './cage-detail';
import { CAGE_DETAIL_LEVELS } from './volume-quality';
import { CAGE_FORMS, type CageFormName } from './cage-forms';
import { commandFor, keysFor, matches } from './hotkeys';
import { boxHoldsPage } from './box-presses';
import type { Stage, Edits, Chosen, Busy, Registry, Primitive, DrawShape } from './main-context';
import type { createProjectSession } from './project-session';
import type { CeramicSettings } from './ceramic';
import type { createMatrixPreview } from './matrix-preview';
import type { PreviewVolume } from './sdf-raymarch';
import type { EnvironmentSettings } from './settings-math';

export type ToolsDeps =
  Pick<Stage, 'wasm' | 'workplane' | 'renderer' | 'view' | 'tools' | 'modifiers' | 'selection' | 'outliner' | 'objects' | 'display' | 'sdf'> &
  Edits &
  Chosen &
  Pick<Busy, 'isInteracting' | 'isSceneBusy' | 'placementActive' | 'finishDrawing'> &
  Pick<Registry, 'removeObjects' | 'cuttingSDFs' | 'groupUnder' | 'registerObject' | 'clipboardEntries' | 'placeCopies' | 'updateObjectCount' | 'newSDF' | 'newCage' | 'worldBounds'> & {
  geometries: Record<Primitive, THREE.BufferGeometry>;
  getCylinderControls(): ReturnType<typeof createCylinderControls> | null;
  setCylinderControls(value: ReturnType<typeof createCylinderControls> | null): void;
  editableCylinder: () => ModelMesh | null;
  getCylinderHandles(): ReturnType<typeof createCylinderHandles> | null;
  setCylinderHandles(value: ReturnType<typeof createCylinderHandles> | null): void;
  /** The clay drawn under a point of the page, and the way it faces there. */
  clayAt: (x: number, y: number) => SoftPress | null;
  /** Whether the last frame drew `owner`, or a shape it holds, as a mesh for all the Fields and Lattices that bend its form. */
  bendsRefused: (owner: THREE.Mesh) => string | null;
  /** The shapes chosen taken together in a group (main-arrange.ts). */
  gatherSelection: () => { said: string; only: THREE.Mesh[] | null; undo: () => void } | { refused: string };
  getSelectionModes(): ReturnType<typeof createSelectionModes> | null;
  setSelectionModes(value: ReturnType<typeof createSelectionModes> | null): void;
  getLatticeHandles(): ReturnType<typeof createLatticeHandles> | null;
  setLatticeHandles(value: ReturnType<typeof createLatticeHandles> | null): void;
  getCageHandles(): ReturnType<typeof createCageHandles> | null;
  setCageHandles(value: ReturnType<typeof createCageHandles> | null): void;
  getSoftSpot(): ReturnType<typeof createSoftSpot> | null;
  setSoftSpot(value: ReturnType<typeof createSoftSpot> | null): void;
  wholeFields: ReturnType<typeof createWholeFields>;
  beginTransform: () => void;
  endTransform: () => void;
  getCurveEditor(): ReturnType<typeof createCurveEditor> | null;
  setCurveEditor(value: ReturnType<typeof createCurveEditor> | null): void;
  addCurve: (data: import("./curve-geometry").CurveData, kind?: "curve" | "circle") => THREE.Mesh<THREE.BufferGeometry<THREE.NormalBufferAttributes, THREE.BufferGeometryEventMap>, THREE.MeshMatcapMaterial, THREE.Object3DEventMap>;
  getCurvePenMark(): number | null;
  setCurvePenMark(value: number | null): void;
  gizmoSuspended: () => boolean;
  getProjectSession(): ReturnType<typeof createProjectSession> | null;
  getPolygonEditor(): ReturnType<typeof createPolygonEditor> | null;
  setPolygonEditor(value: ReturnType<typeof createPolygonEditor> | null): void;
  getScreenCut(): ReturnType<typeof createScreenCut> | null;
  setScreenCut(value: ReturnType<typeof createScreenCut> | null): void;
  addPolygon: (contour: import("./sdf-primitives").ContourPoint[], frame: { position: THREE.Vector3; orientation: THREE.Quaternion; }) => ModelMesh;
  getSurfaceDraw(): ReturnType<typeof createSurfaceDraw> | null;
  setSurfaceDraw(value: ReturnType<typeof createSurfaceDraw> | null): void;
  hasActiveGesture: () => boolean;
  shadingMaterial: (shading?: Shading, ceramic?: CeramicSettings) => THREE.MeshMatcapMaterial;
  getActiveShading(): Shading;
  objectNumbers: Record<ModelKind, number>;
  getSpawnScale(): number;
  getAlignmentControls(): ReturnType<typeof createAlignmentControls> | null;
  setAlignmentControls(value: ReturnType<typeof createAlignmentControls> | null): void;
  withCurrentGeometry: (label: string, action: () => void, required?: THREE.Mesh[], reads?: THREE.Mesh[]) => Promise<void>;
  addPanelCut: () => void;
  getMatrixPreview(): ReturnType<typeof createMatrixPreview>;
  makeBlocks: () => Promise<void>;
  getChannels(): ReturnType<typeof createChannels> | null;
  setChannels(value: ReturnType<typeof createChannels> | null): void;
  applyComponents: () => void;
  duplicateForDrag: (instance?: boolean) => { copies: ModelMesh[]; originals: ModelMesh[]; } | null;
  abandonDuplicate: (duplicate: { copies: ModelMesh[]; originals: ModelMesh[]; }) => void;
  getObjectOptions(): ReturnType<typeof createOptions> | null;
  setObjectOptions(value: ReturnType<typeof createOptions> | null): void;
  meshModifiers: ReturnType<typeof createModifiers>;
  volumesShown: Map<string, { volume: PreviewVolume; own: boolean; }>;
  shellShapeBounds: (mesh: THREE.Mesh) => THREE.Box3;
  /** Whether a model shows with no surface of its own: the card draws it, as it is now or as it was last. */
  shownBare: (mesh: THREE.Mesh) => boolean;
  cutSDF: () => Promise<void>;
  makePanels: () => Promise<void>;
  makePanelsReady: () => boolean;
  getPickingInstance(): ModelMesh | null;
  setPickingInstance(value: ModelMesh | null): void;
  setScatterTarget: (scatter: ModelMesh, id: string | null) => void;
  setInstanceSource: (instance: ModelMesh, id: string | null) => void;
  getPivotEditor(): ReturnType<typeof createPivotEditor> | null;
  setPivotEditor(value: ReturnType<typeof createPivotEditor> | null): void;
  getSnapping(): ReturnType<typeof createSnapping> | null;
  setSnapping(value: ReturnType<typeof createSnapping> | null): void;
  getEnvironment(): EnvironmentSettings;
};

export function createMainTools(deps: ToolsDeps) {
  const {
    wasm, geometries, syncPalette, getCylinderControls, setCylinderControls, beginEdit, getHistory, editableCylinder, commitEdit, isInteracting,
    workplane, getCylinderHandles, setCylinderHandles, renderer, view, isSceneBusy, tools, placementActive, clayAt, bendsRefused, gatherSelection, getSelectionModes, setSelectionModes,
    getLatticeHandles, setLatticeHandles, getCageHandles, setCageHandles, getSoftSpot, setSoftSpot, wholeFields, getSelected, beginTransform, modifiers, selection, syncPaletteSoon, endTransform, visibleSelected,
    componentTargets, getCurveEditor, setCurveEditor, addCurve, getCurvePenMark, setCurvePenMark, gizmoSuspended, getProjectSession, outliner,
    removeObjects, report, getPolygonEditor, setPolygonEditor, getScreenCut, setScreenCut, addPolygon, invalidate, cuttingSDFs, objects,
    finishDrawing, getSurfaceDraw, setSurfaceDraw, hasActiveGesture, groupUnder, shadingMaterial, getActiveShading, registerObject, objectNumbers,
    clipboardEntries, placeCopies, updateObjectCount, display, newSDF, newCage, getSpawnScale, getAlignmentControls, setAlignmentControls, withCurrentGeometry,
    addPanelCut, getMatrixPreview, makeBlocks, sdf, shownBare, worldBounds, getChannels, setChannels, applyComponents, duplicateForDrag, abandonDuplicate,
    getObjectOptions, setObjectOptions, meshModifiers, volumesShown, shellShapeBounds, cutSDF, makePanels, makePanelsReady, getPickingInstance,
    setPickingInstance, setScatterTarget, setInstanceSource, getPivotEditor, setPivotEditor, getSnapping, setSnapping, getEnvironment,
  } = deps;

  function changeCylinder(mesh: ModelMesh, patch: Partial<CylinderParameters>) {
    const before = getCylinderParameters(mesh);
    if (!before) return;
    const parameters = normalizeCylinderParameters({ ...before, ...patch });
    if (JSON.stringify(parameters) === JSON.stringify(before)) return;
    const previous = sourceGeometry(mesh);
    mesh.geometry = createCylinderGeometry(wasm, parameters);
    mesh.userData.cylinder = parameters;
    // Free GPU buffers, retaining immutable CPU arrays for history and copies.
    if (previous !== geometries.cylinder) previous.dispose();
    syncPalette();
  }
  setCylinderControls(createCylinderControls({
    onStart: () => beginEdit(),
    onChange: patch => { const mesh = editableCylinder(); if (mesh) changeCylinder(mesh, patch); },
    onEnd: commitEdit,
    isBusy: () => isInteracting() || workplane.placing,
  }));
  setCylinderHandles(createCylinderHandles(renderer.domElement, () => view.camera,
    editableCylinder, getCylinderParameters,
    () => { (document.activeElement as HTMLElement)?.blur(); beginEdit(); },
    (mesh, patch) => changeCylinder(mesh as ModelMesh, patch),
    () => { commitEdit(); syncPalette(); },
    view.setNavigationEnabled, () => !isSceneBusy() && !tools.interacting && !placementActive() && !getSelectionModes()?.interacting, () => !workplane.placing));
  setLatticeHandles(createLatticeHandles(renderer.domElement, () => view.camera,
    () => getSelected().length === 1 && getSelected()[0].visible && getSelected()[0].userData.kind === 'lattice' ? getSelected()[0] : null,
    beginTransform, () => { modifiers.update(); selection.invalidateSurfaceHover(); tools.sync(); syncPaletteSoon(); },
    endTransform, view.setNavigationEnabled,
    () => !isSceneBusy() && !tools.interacting && !placementActive() && !getSelectionModes()?.interacting, () => !workplane.placing,
    () => { const points = getLatticeHandles()?.targets ?? []; tools.setSelected(points.length ? points : visibleSelected()); syncPalette(); }));

  /** A Field that a soft move leaves, under `owner`: named for what it holds, not selected, nor yet in the Scene list
   * (updateObjectCount). Of a Cage's points it moves the points (cage-fields.ts); of any other shape it bends the clay:
   * of all that `owner` holds, or of `only` these. */
  function softField(owner: THREE.Mesh | null, made: SoftFieldMade, only?: readonly THREE.Mesh[] | null): ModelMesh {
    const mesh = new THREE.Mesh(createLocatorGeometry(), shadingMaterial()) as ModelMesh;
    mesh.userData = { kind: 'field', shading: getActiveShading(), parentId: owner?.uuid ?? null, field: made.data, fieldTargets: only?.map(mesh => mesh.uuid) ?? null };
    made.matrix.decompose(mesh.position, mesh.quaternion, mesh.scale);
    const name = SOFT_FIELD_NAMES[made.kind], taken = new Set(objects.map(object => object.name));
    let number = 1;
    while (taken.has(`${name} ${number}`)) number++;
    registerObject(mesh, false, `${name} ${number}`, false);
    return mesh;
  }
  function setSoftField(field: THREE.Mesh, data: FieldData, matrix: THREE.Matrix4) {
    field.userData.field = data;
    field.updateWorldMatrix(true, false);
    if (!matrix.equals(field.matrixWorld)) { matrix.decompose(field.position, field.quaternion, field.scale); field.updateMatrixWorld(true); }
  }
  function syncComponentTools() {
    // (A spot, and a shape's own points or its pivot, are not held at once: the last chosen has the gizmo.)
    if (getSoftSpot()?.targets.length && (getPolygonEditor()?.targets.length || getCurveEditor()?.targets.length || getPivotEditor()?.editing)) getSoftSpot()!.clearSelection(false);
    const points = componentTargets(); tools.setSelected(points.length ? points : visibleSelected()); syncPalette();
  }
  // A Cage's points (docs/cage-in-esper.md, section 4), as a Lattice's: shown while the one Cage is selected.
  setCageHandles(createCageHandles({ canvas: renderer.domElement, getCamera: () => view.camera,
    getSelected: () => getSelected().length === 1 && getSelected()[0].visible && isCage(getSelected()[0]) ? getSelected()[0] : null,
    onStart: beginTransform, onChange: () => { modifiers.update(); selection.invalidateSurfaceHover(); tools.sync(); syncPaletteSoon(); },
    onEnd: endTransform, setNavigation: view.setNavigationEnabled,
    // (While its pivot is edited the Cage's own handles are put away: a click on the clay is the page's, and ends that.)
    canEdit: () => !isSceneBusy() && !tools.interacting && !placementActive() && !getSelectionModes()?.interacting && !getPivotEditor()?.editing, isVisible: () => !workplane.placing && !getPivotEditor()?.editing,
    onSelectionChange: syncComponentTools, onMoved: () => tools.sync(), isKeyFree: event => commandFor(event) === undefined,
    // The Cage's tools (cage-tools.ts): each a step of its own, said in the footer, their buttons in the Inspector.
    tools: { edit: cageEdited, slide: cageSlide, say: (words, instead) => { const status = document.querySelector('#status')!; if (!instead || instead.test(status.textContent ?? '')) status.textContent = words; },
      clayAt, canPress: () => (getSelectionModes()?.mode ?? 'click') === 'click', scales: () => tools.tool === 'scale',
      // (Never inside another edit: a step begun while one is open would join it, and its commit would close it early.)
      editing: () => !!getHistory()?.editing,
      step: change => { beginEdit(); try { change(); modifiers.update(); selection.invalidateSurfaceHover(); tools.sync(); } finally { commitEdit(); } syncPaletteSoon(); },
      show: createCageToolsView(document, tool => getCageHandles()?.useTool(tool), weight => getCageHandles()?.setCrease(weight),
        (percent, done) => getCageHandles()?.slideTo(percent, done)),
      showSoft: createCageSoftView(document, patch => { getCageHandles()?.setSoft(patch); invalidate(); syncPaletteSoon(); },
        () => renderer.domElement.focus({ preventScroll: true })),
      showSymmetry: createCageSymmetryView(document, patch => { getCageHandles()?.setSymmetry(patch); invalidate(); syncPaletteSoon(); },
        () => renderer.domElement.focus({ preventScroll: true })),
      // (The gradient on the clay has changed, soft-tint.ts: a frame, please.)
      tinted: invalidate,
      // A soft move kept as a Field (cage-fields.ts): a Field under the Cage, in the gesture's own Undo step (the
      // step is open: endTransform commits it after the handles have ended). It is not selected: the Cage's points
      // stay chosen, so that the next nudge can join it.
      fieldTint: () => {
        const spot = getSoftSpot()?.tint;
        if (spot) return spot;
        const chosen = getSelected(), field = chosen[0];
        if (chosen.length === 1 && isWholeField(field) && field.userData.hidden !== true) return { object: field, stretches: new Float32Array(0), reach: 1, curve: 0, shares: wholeShown(field, objects) };
        if (chosen.length !== 1 || !isSoftField(field) || field.userData.hidden === true) return null;
        const cage = parentOf(field, objects), shown = cage && isCage(cage) && cage.visible ? softFieldShown(field) : null, along = shown ? softFieldPoints(cage!, field) : null;
        if (along) { const grid = cageTintGrid(cage!, along, shown!.reach, shown!.curve); return grid && { object: cage!, stretches: new Float32Array(0), reach: shown!.reach, curve: SOFT_CURVE_INDEX[shown!.curve], grid }; }
        return shown ? { object: cage!, stretches: softStretches(shown.stretches), reach: shown.reach, curve: SOFT_CURVE_INDEX[shown.curve] } : null;
      },
      fields: {
        leave: (cage, made) => {
          const mesh = softField(cage, made);
          // (Not selected, so the page is told of it here: its row in the Scene list, the count in the footer.)
          updateObjectCount();
          return mesh;
        },
        // (A turn or a scale joined about another line or point sets the Field to stand elsewhere: cage-fields.ts.)
        join: setSoftField,
      } } }));
  // A spot pressed on any other shape's surface, moved softly (soft-spot.ts): an ordinary Field under the shape holds it.
  const spotOwner = () => {
    const chosen = getSelected(), object = chosen[0];
    if (chosen.length !== 1 || !object.visible || isCage(object) || isModifier(object)) return null;
    // (A cutter has no clay of its own to press.)
    if (isSDF(object) && normalizeSDF(object.userData.sdf).operation !== 'union') return null;
    // (A group, by the shapes it holds; an empty null, or one that shows pictures, has no surface to press.)
    return !isLocator(object) || withDescendants([object], objects).some(held => !isLocator(held) && !isModifier(held)) ? object : null;
  };
  // Several shapes chosen, which a pull on one of them takes together: what a group of them would let a spot be pressed on.
  // (Told by the topmost of them: a group chosen with all it holds, the Field of an earlier pull among it, is that group.)
  const spotCrowd = () => {
    const chosen = getSelected(), tops = topmost(chosen, objects);
    // (A Cage chosen with its own Fields is one Cage, and no group is made round it: alone, it has its points to pull.)
    if (chosen.length < 2 || tops.length === 1 && isCage(tops[0]) || tops.some(object => !object.visible || isModifier(object))) return null;
    return withDescendants(chosen, objects).some(held => !isLocator(held) && !isModifier(held) && !(isSDF(held) && normalizeSDF(held.userData.sdf).operation !== 'union')) ? chosen : null;
  };
  // A Field bends the clay before any Symmetry over it mirrors one side, also one inside a chosen group: a spot
  // pressed on the mirrored side takes hold of the clay it shows, on the other. (By what stands over the shape that
  // was pressed, the outermost mirror first.)
  function spotPlace(object: THREE.Mesh, at: THREE.Vector3, way: THREE.Quaternion, pressed: THREE.Mesh) {
    const mirrors = previewMirrors(pressed, objects), name = object.name || 'This shape';
    if (!mirrors) return `${name} is repeated by a Radial, a Scatter or a path · Take it out to pull a soft spot, then put it back`;
    const point = at.clone(), normal = new THREE.Vector3(0, 1, 0).applyQuaternion(way), flips = new THREE.Matrix3();
    let mirrored = false;
    for (const mirror of mirrors.reverse()) {
      const frame = mirror.matrixWorld, inverse = frame.clone().invert();
      if (point.clone().applyMatrix4(inverse).x >= 0) continue;
      const flip = frame.clone().multiply(new THREE.Matrix4().makeScale(-1, 1, 1)).multiply(inverse);
      point.applyMatrix4(flip); normal.applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(flip)); flips.premultiply(new THREE.Matrix3().setFromMatrix4(flip)); mirrored = true;
    }
    return { at: point, way: mirrored ? new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), normal) : way, flip: mirrored ? flips : undefined };
  }
  const boxOf = (rows: THREE.Mesh[]) => {
    const box = new THREE.Box3();
    for (const held of withDescendants(rows, objects)) if (!isLocator(held) && !isModifier(held)) box.union(worldBounds(held));
    const size = box.isEmpty() ? new THREE.Vector3() : box.getSize(new THREE.Vector3());
    return Math.max(size.x, size.y, size.z);
  };
  // Whole shapes moved softly (soft-objects.ts): whatever the gizmo moves whole, but for one Cage alone, whose points
  // have the gizmo and B.
  const softObjects = createSoftObjects({ objects, isApart: wholeFields.isApart, isCopying: () => tools.duplicating, say: words => { document.querySelector('#status')!.textContent = words; },
    getChosen: () => {
      const chosen = getSelected();
      return chosen.length && !componentTargets().length && !getPivotEditor()?.editing && topmost(chosen, objects).every(object => object.visible && isCarried(object) && !wholeFields.isApart(object)) && !(chosen.length === 1 && isCage(chosen[0])) ? chosen : null;
    },
    fields: { make: softField, set: setSoftField, kept: updateObjectCount, settled: wholeFields.adopt } });
  setSoftSpot(createSoftSpot({ shapes: softObjects, spanOf: boxOf, canvas: renderer.domElement, getCamera: () => view.camera, getSelected: spotOwner, getCrowd: spotCrowd, gather: gatherSelection, place: spotPlace,
    surfaceAt: clayAt, canPress: () => (getSelectionModes()?.mode ?? 'click') === 'click',
    onTake: () => { getPolygonEditor()?.clearSelection(false); getCurveEditor()?.clearSelection(false); },
    // (Box, Lasso and Paint would take the press.)
    onOn: () => getSelectionModes()?.setMode('click'),
    isKeyFree: event => { const command = commandFor(event); return command === undefined || command === 'toggle-board'; },
    holds: object => withDescendants([object], objects),
    sizeOf: object => boxOf([object]),
    onStart: beginTransform, onChange: () => { modifiers.update(); selection.invalidateSurfaceHover(); tools.sync(); syncPaletteSoon(); }, onEnd: endTransform,
    setNavigation: view.setNavigationEnabled,
    canEdit: () => !isSceneBusy() && !tools.interacting && !placementActive() && !getSelectionModes()?.interacting && !getSurfaceDraw()?.active && !getPivotEditor()?.editing, isVisible: () => !workplane.placing,
    onSelectionChange: syncComponentTools, redraw: invalidate, say: words => { document.querySelector('#status')!.textContent = words; },
    show: createSoftSpotView(document, patch => { getSoftSpot()?.set(patch); syncPaletteSoon(); }, () => renderer.domElement.focus({ preventScroll: true })),
    fields: {
      make: softField, set: setSoftField, drop: field => removeObjects([field as ModelMesh]), kept: updateObjectCount,
      tooMany: bendsRefused,
      // (Nor one that a cut was made after: the next nudge pulls the form as cut, by a Field of its own.)
      last: (field, owner) => objects.includes(field as ModelMesh) && objects.filter(object => object.userData.kind === 'field' && parentOf(object, objects) === owner).at(-1) === field
        && !objects.some(object => object.userData.unbentBy?.includes(field.uuid)),
    } }));
  setCurveEditor(createCurveEditor({
    canvas: renderer.domElement, getCamera: () => view.camera,
    getSelected: () => getSelected().length === 1 && getSelected()[0].visible && isCurve(getSelected()[0]) ? getSelected()[0] : null,
    getWorkplane: () => workplane, onCreate: data => addCurve(data),
    onStart: beginTransform, onChange: () => { modifiers.update(); tools.sync(); syncPaletteSoon(); }, onEnd: endTransform,
    onSelectionChange: syncComponentTools,
    onDrawingChange: (drawing, curve) => {
      if (drawing) setCurvePenMark(getHistory()?.mark() ?? null);
      tools.setSuspended(gizmoSuspended()); getSelectionModes()?.setActive(!isSceneBusy() && !placementActive() && tools.tool === 'select');
      getProjectSession()?.syncBusy();
      syncPalette(); outliner.sync(getSelected());
      document.querySelector('#add-curve')!.setAttribute('aria-pressed', String(drawing));
      document.querySelector('#status')!.textContent = drawing ? 'Bézier · Click to add a knot · Drag to pull handles · Enter finishes · Escape ends the pen'
        : curve ? 'Curve · Select knots or handles · W/E/R transforms selection · Child curves repeat their parent 8 times'
        : 'Curve cancelled.';
    },
    onDiscard: draft => {
      // Back to where history stood as the pen began; should it no longer
      // hold that, the draft goes as an edit of its own.
      const mark = getCurvePenMark(); setCurvePenMark(null);
      if (mark !== null && getHistory()?.rollback(mark)) syncPalette();
      else { beginEdit(); selection.select(null); removeObjects([draft as ModelMesh]); commitEdit(); }
      // (The draft gone and no curve left to edit, by getSelected's test above: the pen made nothing.)
      if (!(getSelected().length === 1 && getSelected()[0].visible && isCurve(getSelected()[0]))) report('Curve cancelled.');
    },
    setNavigation: view.setNavigationEnabled, canEdit: () => !isSceneBusy() && !tools.interacting && !workplane.placing && !getSelectionModes()?.interacting && !getPolygonEditor()?.drawing && !getScreenCut()?.active,
  }));
  setPolygonEditor(createPolygonEditor({
    canvas: renderer.domElement, getCamera: () => view.camera,
    getSelected: () => getSelected().length === 1 && getSelected()[0].visible && getSelected()[0].userData.kind === 'sdf-polygon' ? getSelected()[0] : null,
    getWorkplane: () => workplane, onCreate: addPolygon,
    onStart: beginTransform, onChange: () => { modifiers.update(); tools.sync(); syncPaletteSoon(); }, onEnd: endTransform,
    onSelectionChange: syncComponentTools, onError: report,
    onDrawingChange: (drawing, polygon) => {
      tools.setSuspended(gizmoSuspended());
      getSelectionModes()?.setActive(!isSceneBusy() && !placementActive() && tools.tool === 'select');
      getProjectSession()?.syncBusy();
      syncPalette(); outliner.sync(getSelected());
      document.querySelector('[data-add-sdf="polygon"]')!.setAttribute('aria-pressed', String(drawing));
      report(drawing ? 'Polygon · Click points · Click the first point or Enter to close · Escape cancels'
        : polygon ? 'Polygon · Select points or handles · Right-click a point to toggle Bézier handles · Extrusion height and bevel in Options'
        : 'Polygon cancelled.');
      invalidate();
    },
    setNavigation: view.setNavigationEnabled,
    canEdit: () => !isSceneBusy() && !tools.interacting && !workplane.placing && !getSelectionModes()?.interacting && !getCurveEditor()?.drawing && !getScreenCut()?.active,
  }));
  const cutButtons: Record<CutShape, HTMLButtonElement> = { line: document.querySelector<HTMLButtonElement>('#screen-cut')!,
    circle: document.querySelector<HTMLButtonElement>('#screen-cut-circle')!, polygon: document.querySelector<HTMLButtonElement>('#screen-cut-polygon')! };
  const lineCutModels = () => { const cutting = cuttingSDFs(); return objects.filter(mesh => mesh.visible && isSDF(mesh) && !cutting.has(mesh)); };
  // What a line cut cuts: the selected solids (a selected group stands for
  // what it holds) when there are any, otherwise every visible solid.
  const lineCutTargets = () => {
    const models = lineCutModels(), chosen = new Set(withDescendants(getSelected(), objects));
    const picked = models.filter(mesh => chosen.has(mesh));
    return picked.length ? picked : models;
  };
  // Where a shape lies, as it is drawn now: by its own numbers and what bends it. Never by the mesh it has: the usual
  // display makes it none, and one that a command had made stays the shape's while the shape is changed (a ball put on
  // the floor at 12 mm and made 100 was cut by a box for one of 48); and a pull carries the clay out of the shape's own
  // box, so that a line across a horn missed the solids.
  function lineCutBounds(mesh: THREE.Mesh, bends: ReturnType<typeof lineCutBends>) {
    mesh.updateWorldMatrix(true, false);
    const source = isGridShape(mesh) && !isCage(mesh) ? sourceGeometry(mesh) : null;
    if (source && !source.boundingBox) source.computeBoundingBox();
    const own = isCage(mesh) ? cageBounds(mesh) : source ? source.boundingBox!.clone() : primitiveBounds(mesh.userData.kind, mesh.userData.sdf);
    return own.isEmpty() ? own : bentBox(own.applyMatrix4(mesh.matrixWorld), bends.get(mesh) ?? []);
  }
  // (What bends each shape, all worked out in one pass: update-pass.ts. Asked for shape by shape, what each Field bends
  // was worked out again for every one.)
  const lineCutBends = () => inUpdatePass(() => new Map<THREE.Mesh, ReturnType<typeof deformationDescriptor>>(objects.filter(isSDF).map(mesh => [mesh, deformationDescriptor(mesh, objects)])));
  // The cut tools (screen-cut.ts): a line (a box takes one side), a circle (a
  // cylinder through it) or a polygon (a prism through it), drawn on the
  // screen. They start at once: what they need of the solids is their boxes,
  // which shapes have without meshes.
  // Ctrl+Shift held (below) takes the tool out for as long as they are held.
  const cutHold = { timer: null as ReturnType<typeof setTimeout> | null, held: false };
  let sliceMode = false;
  function startCut(shape: CutShape, held = false) {
    if (getScreenCut()?.active) { if (!held) getScreenCut()!.begin(shape); return; }
    if (isInteracting()) return;
    workplane.cancel(); finishDrawing(); getSurfaceDraw()?.cancel(); getScreenCut()?.begin(shape, held);
  }
  setScreenCut(createScreenCut({ canvas: renderer.domElement, buttons: cutButtons, getCamera: () => view.camera,
    getBounds: () => { const bends = lineCutBends(); return lineCutTargets().reduce((bounds, mesh) => bounds.union(lineCutBounds(mesh, bends)), new THREE.Box3()); },
    // (Nothing to cut but Cages with no form, cageFormless: said so, rather than that there is no solid. Those still
    // being made first: they come in a moment, or later where the cage helper could not make them just now.)
    whyEmpty: () => {
      const formless = lineCutTargets().filter(mesh => cageFormless(mesh, objects)), coming = formless.filter(mesh => cageFormless(mesh, objects) === 'coming');
      if (coming.length) { const said = formsComingSaid(coming); return `${said[0].toUpperCase()}${said.slice(1)} · Try again ${formsComingWhen(coming)}`; }
      if (!formless.length) return undefined;
      const whose = formless.length === 1 ? `${formless[0].name}'s form` : `The forms of ${formless.slice(0, -1).map(mesh => mesh.name).join(', ')} and ${formless.at(-1)!.name}`;
      return `${whose} could not be made, and a shape with no form takes no part`;
    },
    canStart: () => !isSceneBusy() && !hasActiveGesture() && !placementActive(), setNavigation: view.setNavigationEnabled, report,
    // (The gizmo's own press handler has run by then: tools.ts listens first.)
    yields: () => tools.interacting, slicing: () => sliceMode,
    onActiveChange: () => { tools.setSuspended(gizmoSuspended()); getSelectionModes()?.setActive(!isSceneBusy() && !placementActive() && tools.tool === 'select'); getProjectSession()?.syncBusy(); syncPalette(); outliner.sync(getSelected()); invalidate(); },
    onCommit: cut => {
      const name = cut.shape === 'line' ? 'Line cut' : cut.shape === 'circle' ? 'Circle cut' : 'Polygon cut';
      // (What it says: a Slice in its own words.)
      const word = sliceMode ? 'Slice' : name, verb = sliceMode ? 'slice' : 'cut';
      // (Whether the cut reaches a box: a Line all that lies beyond it, a circle's or outline's cutter what it passes through.)
      const reaches = (bounds: THREE.Box3) => !bounds.isEmpty() && (cut.shape === 'line'
        ? bounds.intersectsPlane(cut.plane) || cut.plane.distanceToPoint(bounds.getCenter(new THREE.Vector3())) > 0 : cutSolidReaches(cut, bounds));
      const bends = lineCutBends(), boxOf = (mesh: THREE.Mesh) => lineCutBounds(mesh, bends), reached = (mesh: THREE.Mesh) => reaches(boxOf(mesh));
      // (Still held: out again for the next cut, whatever became of this one.)
      const again = () => { if (cutHold.held) startCut(cut.shape, true); };
      // A Cage whose form is still being made (object-visibility.ts cageFormless) takes no part yet, and what the cut
      // would reach of it nobody can tell exactly until its grid has come. Its guess box can be told at once
      // (cage-volumes.ts cageGuessBounds), and its surface will lie inside it: a cut that does not reach that box cannot
      // reach the Cage once it comes, and goes ahead (stage 1 stopped it, for a Cage 290 mm away: the merge review of 20
      // December). Among what the cut may take, or where its cutter will cut, one whose guess box the cut reaches stops
      // the cut, said plainly, to be made again in a moment, or later where the cage helper could not make its form just
      // now (never "hidden": its eye is open). One whose form could not be made takes no part, as a hidden shape takes
      // none, and stops nothing. (One hidden by its eye whose grid has never been made stops it too, below.) So does one
      // drawn from a grid it showed before, its newest still to come (its points just moved, or its Detail just chosen),
      // where the cut reaches its guess box with the box it shows (`awaited`): judged by the box it showed, a Cage not
      // selected in a group taken whole, or one hidden there, that its newest form brought into the cut's reach was not
      // seen, and once its grid came it was cut (the final review of 22 December).
      const guessed = (mesh: THREE.Mesh) => { mesh.updateWorldMatrix(true, false); return cageGuessBounds(mesh).applyMatrix4(mesh.matrixWorld); };
      const awaited = (mesh: THREE.Mesh) => isCage(mesh) && !cageUnmade(mesh) && cageAwaited(mesh) ? guessed(mesh).union(boxOf(mesh)) : null;
      const sayComing = (coming: readonly THREE.Mesh[]) => {
        if (coming.length) report(`${word} · Not ${sliceMode ? 'sliced' : 'cut'}: ${formsComingSaid(coming)} · ${sliceMode ? 'Slice' : 'Cut'} again ${formsComingWhen(coming)}`);
        return coming.length > 0;
      };
      const stillComing = (meshes: readonly THREE.Mesh[]) => sayComing(meshes.filter(mesh => cageFormless(mesh, objects) === 'coming' ? reaches(guessed(mesh))
        : !isObjectHidden(mesh, objects) && reaches(awaited(mesh) ?? new THREE.Box3())));
      if (stillComing(lineCutTargets())) { again(); return; }
      const affected = lineCutTargets().filter(reached);
      const target = [...getSelected()].reverse().find(mesh => affected.includes(mesh)) ?? affected[0];
      if (!target) { report(`${word} · ${cut.shape === 'line' ? 'The line' : 'It'} missed the solids to ${verb}`); again(); return; }
      // A cutter with a parent cuts only that parent's branch (sdf-scope.ts).
      // One cut object keeps the cutter beneath it. Several go into a group
      // with the cutter, as the lattice does: the group they already share
      // when nothing else in it is in reach, else a new one.
      const roots = affected.filter(mesh => !affected.some(other => other !== mesh && withDescendants([other], objects).includes(mesh)));
      // Nothing is taken out of a group (a cutter of its own would cut it no
      // longer, a Shell would hollow it no longer, a Slice's piece would lose
      // it): what goes into a new group is, for each shape reached, the
      // group holding it at the level they all share, whole, with what the
      // cut does not reach. Told by where they sit, not by what the groups
      // hold. A Field or Lattice there that bends one of them by name goes
      // in with it, and so does all else it bends there: a Field bends only
      // what stands beside it. (Shapes that share a group are taken as they
      // were: the level they share is that group.) One that bends that group
      // itself stays in it: it bends the new group too. And one stays where
      // it is that would bring in what works on all about it, so that in the
      // new group it would work on less: a cutter (a shape or a group set to
      // Subtract or Intersect), a Scatter or a curve working on what holds
      // it, an instance with no source picked, the shape such an instance
      // copies from beside it, a piece of a Scatter (or one that another
      // brought in with it would bring in). So does one that would bring in
      // a piece of an earlier Slice without its other side: the new group holds
      // the cutter, so there the piece would blend with its other side (sdf-scope.ts).
      // What it bends here loses that bend, and the footer says so.
      // (sdf-deformation.ts keepingBends: G does the same.)
      const above = (mesh: THREE.Mesh) => { const chain: THREE.Mesh[] = []; for (let at = parentOf(mesh, objects); at && !chain.includes(at); at = parentOf(at, objects)) chain.push(at); return chain; };
      const level = roots.length > 1 ? above(roots[0]).find(at => roots.every(mesh => above(mesh).includes(at))) ?? null : null;
      const whole = (mesh: ModelMesh) => { let at = mesh; for (let up = parentOf(at, objects); up && up !== level; up = parentOf(at, objects)) at = up; return at; };
      const kept = roots.length > 1 ? keepingBends([...new Set(roots.map(whole))], objects, true, true) : null;
      const members = kept?.moving ?? roots;
      const shared = members.every(mesh => parentOf(mesh, objects) === parentOf(members[0], objects)) ? parentOf(members[0], objects) : null;
      const reuse = roots.length > 1 && !!shared && isLocator(shared)
        && withDescendants([shared], objects).every(mesh => !lineCutModels().includes(mesh) || affected.includes(mesh) || !reached(mesh));
      // (Where the cutter goes into the group they share, nothing moves.)
      const unbent = reuse || !kept ? [] : kept.left;
      // (Said right after the tool's name, before its standing words: the status bar cuts a long line short.)
      const bendsLost = unbent.length ? `${unbent.map(({ bend, lost }) => `${names(lost)} ${lost.length > 1 ? 'are' : 'is'} no longer bent by ${bend.name}`).join(' · ')}`
        + ` · ${keysFor('undo')[0] ?? 'Undo'} puts ${unbent.length > 1 || unbent[0].lost.length > 1 ? 'them' : 'it'} back · ` : '';
      // A cut the selection limits must not cut a shape not selected that
      // comes in with a group taken whole (`seen`). Nor may any cut reach a
      // shape that is not on show (hidden, or isolated out of view) where its
      // cutter will cut: in a group taken whole, in the group the cut shapes
      // share, or beneath the one shape cut. Nobody chose it, nor saw the cut
      // reach it: hidden, it takes no part, and shown again it was found cut;
      // isolated out of view, it is part of the form all the same. Either
      // way it cuts nothing, and says what to do, of all of them at once:
      // done, the cut goes ahead (told one at a time, the owner met another
      // refusal after doing as the first said).
      // `beyond`: one not selected that a Line's box does not meet, judged by all that lies beyond the line (a cut of
      // its group whole would reach it): said to lie there, not to be reached.
      type Blocker = { mesh: ModelMesh; holder: ModelMesh; seen: boolean; beyond?: boolean };
      const blockers: Blocker[] = [], holding = (within: ModelMesh[], mesh: ModelMesh) => within.find(member => withDescendants([member], objects).includes(mesh))!;
      // Reached by the cutter itself (a line's box, not all that lies beyond the line: a shape far along the line is
      // never cut).
      const meetsBox = (bounds: THREE.Box3) => !bounds.isEmpty() && (cut.shape === 'line' ? cutBoxReaches(cut, bounds) : cutSolidReaches(cut, bounds));
      const meets = (mesh: THREE.Mesh) => meetsBox(boxOf(mesh));
      if (roots.length > 1 && !reuse) {
        const own = new Set(withDescendants(roots, objects)), models = lineCutModels();
        for (const mesh of withDescendants(members, objects)) if (!own.has(mesh) && models.includes(mesh) && !affected.includes(mesh) && reached(mesh))
          blockers.push({ mesh, holder: holding(members, mesh), seen: true, ...(cut.shape === 'line' && !meets(mesh) ? { beyond: true } : {}) });
      }
      const within = roots.length === 1 ? roots : reuse ? [shared!] : members;
      if (stillComing(withDescendants(within, objects))) { again(); return; }
      {
        // A hidden one, by what the cutter itself reaches (meets). One inside the group of a bake's originals while that
        // group is hidden (main-bake.ts stowForm), at any depth and whatever its own eye says, is a copy put by, which
        // takes no part in the form: cut with its group, as any hidden shape was before (else a cut of a group it is in
        // was refused for it, and its words would undo the bake: shown, a shape shows the groups above it, the
        // originals over their baked copy). Shown again by the owner, that group's shapes are judged as any others.
        const putBy = (mesh: THREE.Mesh) => {
          for (let at: THREE.Mesh | null = mesh; at; at = parentOf(at, objects)) if (at.userData.bakeOriginals === true && at.userData.hidden === true) return true;
          return false;
        };
        // A Cage hidden by its eye whose grid has not been made yet (object-visibility.ts cageUnmade: a project just
        // opened, say) has no box: whether the cutter reaches it nobody can tell exactly until its grid has come, which
        // looking at it asks for. Where the cutter meets its guess box, it stops the cut as a Cage on show still being
        // made does, said so (to be cut again in a moment, or later where the cage helper could not make its form just
        // now), before anything else that stops the cut: then it is judged by its box, as any hidden shape is, and all
        // that stops the cut is said at once. (It was said to be one the cut "may reach", to be shown or taken out of its
        // group, though the same cut went ahead a moment later, once its grid had come: the review of 20 December.) Where
        // the cutter does not meet its guess box it will not meet the Cage, and the cut goes ahead. One whose form could
        // not be made takes no part, and stops nothing.
        const held = sdfAssemblies(objects.filter(isSDF), objects), unmade: ModelMesh[] = [];
        for (const mesh of withDescendants(within, objects)) if (!mesh.visible && isSDF(mesh) && normalizeSDF(mesh.userData.sdf).operation === 'union'
          && !held.has(mesh) && !putBy(mesh)) {
          if (meets(mesh)) blockers.push({ mesh, holder: holding(within, mesh), seen: false });
          else if (cageUnmade(mesh) ? meetsBox(guessed(mesh)) : meetsBox(awaited(mesh) ?? new THREE.Box3())) unmade.push(mesh);
        }
        if (sayComing(unmade)) { again(); return; }
      }
      if (blockers.length) {
        const one = blockers.length === 1, chosen = new Set(withDescendants(getSelected(), objects)), limiting = getSelected().length > 0;
        const told = blockers.map(({ mesh, holder, seen }) => {
          const who = one ? 'it' : mesh.name, inside = holder !== mesh;
          // (One a Field or Lattice brings in: it bends it with a shape cut.)
          const bend = inside ? undefined : members.find(other => ['field', 'lattice'].includes(other.userData.kind as string) && bendTargets(other, objects).includes(mesh));
          const by = bend && `${bend.name} bends it with ${bendTargets(bend, objects).find(other => other !== mesh)?.name ?? 'a shape cut'}`;
          const state = seen ? 'not selected' : isObjectHidden(mesh, objects) ? 'hidden' : 'isolated out of view';
          const why = inside ? `${state}${seen ? ' but is' : ''} in ${holder.name}` : by ? `${state}${seen ? ' but' : ', and'} ${by}` : state;
          // What it takes: chosen and on show where the cutter goes (shown, and the group it is in selected whole where
          // a selection limits the cut, unless another of them asks so already), or out of there. (Out of the group the
          // outermost object that keeps it from show, below the group: the one hidden or isolated.)
          const out = (() => { let at: THREE.Mesh = mesh; for (let up = parentOf(at, objects); up && up !== holder; up = parentOf(up, objects)) if (!up.visible) at = up; return at; })();
          const away = out === mesh ? who : out.name;
          const limited = limiting && !chosen.has(mesh) && !blockers.some(other => other.seen && other.holder === holder);
          const fix = seen ? `Select ${inside ? `${holder.name} whole` : `${who} too`}, or nothing`
            : !limited ? inside ? `Show ${who}, or take ${away} out of ${holder.name}` : `Show ${who}`
            : inside ? `Show ${who} and select ${holder.name} whole, or take ${away} out of ${holder.name}` : `Show ${who}, select ${who} too`;
          return { mesh, why, fix };
        });
        const fixes = [...new Set(told.map(({ fix }) => fix))];
        const named = (some: typeof told, first: boolean) => some.map(({ mesh, why }, i) => `${mesh.name}${i || !first ? '' : ' too'}, which is ${why}`)
          .map((part, i, all) => i && i === all.length - 1 ? `and ${part}` : part).join(', ');
        // Several not selected in one group, in one clause, whether the cutter meets them or they lie beyond the line
        // (the third review: Near, Far and Farther, each "not selected but is in Pot", pushed what to do out of the
        // footer's view).
        const inGroup = new Map<ModelMesh, number[]>();
        blockers.forEach(({ seen, holder, mesh }, i) => { if (seen && holder !== mesh) inGroup.set(holder, [...inGroup.get(holder) ?? [], i]); });
        const together = [...inGroup].filter(([, some]) => some.length > 1), apart = (i: number) => !together.some(([, some]) => some.includes(i));
        const listed = (names: string[]) => `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
        const reach = told.filter((_, i) => apart(i) && !blockers[i].beyond), past = told.filter((_, i) => apart(i) && blockers[i].beyond);
        report(`${word} · Not ${sliceMode ? 'sliced' : 'cut'}: ${[...together.map(([holder, some]) => `${listed(some.map(i => blockers[i].mesh.name))} are in ${holder.name} but not selected`),
          reach.length ? `it would reach ${named(reach, true)}` : '',
          past.length ? `${named(past, false)}, ${past.length > 1 ? 'lie' : 'lies'} beyond the line too` : ''].filter(Boolean).join('; ')} · ${fixes.length === 1
          ? `${fixes[0]}${fixes[0] === 'Show it' ? '' : ','} and ${verb} again` : `${fixes.map((fix, i) => i ? fix[0].toLowerCase() + fix.slice(1) : fix).join('; ')}; then ${verb} again`}`);
        again(); return;
      }
      // A Slice makes two pieces only where what its cutter will cut lies on
      // each side of it, not where the cut passes all that by within its box.
      // That is the cut solids with all they hold, or all of the group they
      // share when the cutter goes in there: every shape there that adds,
      // isolated out of view or not; a hidden one takes no part.
      if (sliceMode) {
        const cutting = cuttingSDFs(), solids = withDescendants(reuse ? [shared!] : members, objects)
          .filter(mesh => isSDF(mesh) && !cutting.has(mesh) && !isObjectHidden(mesh, objects));
        if (!cutParts(wasm as unknown as SDFWasm, solids, objects, cut)) {
          report(`${word} · ${cut.shape === 'line' ? 'The line' : 'It'} does not cross the solids: nothing to part`); again(); return;
        }
      }
      // (What was chosen stays chosen, a group by the shapes it holds: the next pull, or the next cut, takes it whole again.)
      const keepSelected = getSelected().filter(mesh => withDescendants([mesh], objects).some(held => affected.includes(held)));
      beginEdit();
      const parent = roots.length === 1 ? roots[0] : reuse ? shared! : groupUnder(members);
      const mesh = new THREE.Mesh(sdfSeed(), shadingMaterial());
      // Shown, so that it cuts (a hidden cutter takes no part); a hard
      // cutter's guide draws only while it is selected (sdf-guide.ts).
      const kind = cut.shape === 'line' ? 'sdf-cube' : cut.kind;
      mesh.userData = { kind, shading: getActiveShading(), parentId: parent?.uuid ?? null,
        sdf: { blend: 0, operation: 'subtract', hardCut: true, ...(cut.shape === 'line' ? { width: 2, height: 2, depth: 2 } : cut.sdf) },
        // (A line's box: its manipulator on the cutting face, within the model's view.)
        ...(cut.shape === 'line' ? { pivot: { position: [-1, 0, 0], rotation: [0, 0, 0, 1] } } : {}) };
      mesh.position.copy(cut.position); mesh.quaternion.copy(cut.orientation); mesh.scale.setScalar(cut.shape === 'line' ? cut.size : cut.scale);
      registerObject(mesh, false, `${name} ${objectNumbers[kind] + 1}`, false);
      // (Bent with the form, as it was once, its cutter went out of the way of a horn that a soft pull had drawn out, and
      // a cut across the horn took nothing off.)
      staysAsDrawn(mesh, objects);
      // A slice separates: what was cut is copied whole, cutter and all, and
      // the copy's cutter keeps what the first removes. Both sides stay, each
      // a piece of its own, live SDFs as before; what is drawn reaches right
      // through the form, so they are always apart. The copy stands beside
      // the original in the hierarchy.
      // The copy's cutter is the first's own shape in the same place, set to
      // keep what is inside it (Intersect), with Hard edge ticked: a line's
      // box, a circle's cylinder, a polygon's prism alike. Hard edge makes
      // the kept piece square like the hole it leaves, so the two pieces add
      // up to the form (the owner's word, 12 December; unticked, the piece
      // follows the form's blend and is rounded on a blended primitive,
      // falling short of its hole). A line's copy used to be cut by a second
      // box on the line's other side: two boxes, each worked out in its own
      // frame, could disagree about the cut in the last bit and leave a sheet
      // of nothing between the pieces, and a far shape of a shared group,
      // beyond their reach, was in both pieces (the owner's choice, 14
      // December: docs/slice-pieces-apart.md, choice A).
      if (sliceMode) {
        // What bends the form from outside it, a pull on the group it stands in say, stays where it is as the other side
        // is moved away: that side would lose its bend and, its cutter gone along with it, the clay it was to keep (a
        // horn sliced off one of three balls pulled together was gone from the screen). So it has copies of those of its
        // own beneath it, as it has of what stands beneath the form; the first ones do not bend it. (All are copied in the
        // order they stand in the scene's list then, which is the order they bend in: from different places they come
        // together here.)
        const branch = new Set(withDescendants([parent], objects)), over = (deformers(parent, objects) as ModelMesh[]).filter(bend => !branch.has(bend) && isShaped(bend));
        const listed = clipboardEntries([parent, ...over]), original = (entry: ModelMesh) => objects.find(object => object.uuid === entry.userData.sourceId)!;
        if (over.length) listed.sort((a, b) => a.userData.sourcePlace - b.userData.sourcePlace);
        for (const entry of listed) if (over.includes(original(entry))) {
          entry.userData.parentId = parent.uuid;
          if (entry.userData.lattice) entry.userData.lattice.targets = null; else delete entry.userData.fieldTargets;
        }
        // (What stands beneath one of those is no part of the form.)
        const copies = placeCopies(listed.filter(entry => branch.has(original(entry)) || over.includes(original(entry))));
        for (const entry of listed) entry.material.dispose();
        const piece = copies.find(copy => copy.userData.sourceId === parent.uuid)!, twin = copies.find(copy => copy.userData.sourceId === mesh.uuid)!;
        if (over.length) piece.userData.unbentBy = [...(piece.userData.unbentBy as string[] | undefined) ?? [], ...over.map(bend => bend.uuid)];
        twin.userData.sdf = { ...twin.userData.sdf, operation: 'intersect', hardEdge: true };
        piece.userData.parentId = parent.userData.parentId ?? null;
        // The two pieces belong together: marked so, they never blend with each other (sdf-scope.ts), while each
        // still blends with every other shape. Nothing shows the mark. A piece sliced again hands its mark on,
        // so all the pieces of the original stay apart from one another. The copy keeps the marks inside it as its
        // original has them (any other copy is dealt fresh ones, object-copies.ts): the pieces of an earlier Slice
        // held in this one are still that Slice's pieces, in both.
        for (const copy of copies) {
          const mark: unknown = objects.find(object => object.uuid === copy.userData.sourceId)?.userData.sliceId;
          if (typeof mark === 'string') copy.userData.sliceId = mark; else delete copy.userData.sliceId;
        }
        parent.userData.sliceId = piece.userData.sliceId = typeof parent.userData.sliceId === 'string' ? parent.userData.sliceId : parent.uuid;
        // Which of the pieces was there before (`sliceFirst`). Shapes fold in the order of their ids and the other
        // side's are fresh, so the pieces together stand in the fold where that piece stands (sdf-scope.ts): where
        // the form stood, or its fillets against other shapes would shift when it is sliced. One piece of a mark
        // says so: what is cut, unless a piece of its mark already does. Its other side never does; the copies
        // inside the other side say what their originals say.
        delete piece.userData.sliceFirst;
        if (!objects.some(object => object.userData.sliceId === parent.userData.sliceId && object.userData.sliceFirst === true)) parent.userData.sliceFirst = true;
        // A Field or lattice beside it that is set to bend what was cut by
        // name, and is not shaped yet, will bend its other side too, so that
        // the two still meet (its copy bends the copy).
        for (const object of objects) if (!branch.has(object) && !copies.includes(object) && !over.includes(object)) {
          const lattice = object.userData.lattice as LatticeData | undefined;
          if (lattice?.targets?.includes(parent.uuid)) object.userData.lattice = { ...lattice, targets: [...lattice.targets, piece.uuid] };
          if (object.userData.fieldTargets?.includes(parent.uuid)) object.userData.fieldTargets = [...object.userData.fieldTargets, piece.uuid];
        }
        // (And so do the Fields that move it whole: the copies stand where those have put it already.)
        wholeFields.sliced(copies);
        const named = (base: string) => { let candidate = base; for (let n = 2; objects.some(object => object !== piece && object !== twin && object.name === candidate); n++) candidate = `${base} ${n}`; return candidate; };
        piece.name = named(`${parent.name} · ${cut.shape === 'line' ? 'other side' : 'inside'}`); twin.name = named(`${mesh.name} · keeps`);
        selection.select(piece); updateObjectCount();
        modifiers.update(); commitEdit();
        report(`Slice · ${bendsLost}${parent.name} is two pieces now: ${piece.name} is selected, W moves it away · Each keeps its own cutter (Scene list) · Undo joins them again`);
        again(); return;
      }
      selection.select(keepSelected.length ? keepSelected : roots.length > 1 ? parent : target); updateObjectCount();
      modifiers.update(); commitEdit();
      report(`${name} · ${bendsLost}Cutter added ${roots.length === 1 ? `beneath ${parent.name}` : reuse ? `to ${parent.name}, with the cut solids` : `to ${parent.name}, a new group holding the cut solids`} · It cuts only there · Select it in the Scene list to move it; its eye turns the cut off`);
      again();
    },
  }));
  for (const shape of ['line', 'circle', 'polygon'] as const) { cutButtons[shape].disabled = false; cutButtons[shape].onclick = () => startCut(shape); }
  // Slice: a switch for the cut tools. On, a cut separates (onCommit above) instead of removing.
  const sliceButton = document.querySelector<HTMLButtonElement>('#screen-cut-slice')!;
  sliceButton.disabled = false;
  sliceButton.onclick = () => {
    sliceMode = !sliceMode; sliceButton.setAttribute('aria-pressed', String(sliceMode));
    // (With a cut tool out, its label on the view says at once what becomes of what is red.)
    if (getScreenCut()?.active) getScreenCut()!.relabel();
    report(sliceMode ? 'Slice is on · A cut now separates: both sides stay, as two pieces · Pick Line, Circle or Poly cut, or hold Ctrl+Shift' : 'Slice is off · A cut removes again');
  };
  // Ctrl+Shift held a moment (not on the way to a chord: Ctrl+Shift+Z) takes
  // the cut tool out, with the shape it was last out with, until they are
  // let go; a cut being drawn then is finished first.
  const typing = () => { const focus = document.activeElement as HTMLElement | null; return !!focus && (focus.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(focus.tagName)); };
  const dropCutHold = () => {
    if (cutHold.timer !== null) { clearTimeout(cutHold.timer); cutHold.timer = null; }
    if (!cutHold.held) return;
    cutHold.held = false;
    if (getScreenCut()?.momentary && !getScreenCut()!.drawing) getScreenCut()!.cancel();
  };
  window.addEventListener('keydown', event => {
    if (event.repeat) return;
    if ((event.key === 'Control' || event.key === 'Shift') && event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey) {
      if (cutHold.held || cutHold.timer !== null || typing() || getScreenCut()?.active) return;
      cutHold.timer = setTimeout(() => {
        cutHold.timer = null;
        // (Not over another tool that is out: a curve being drawn, a workplane being placed, Draw on surface. Those stay.
        // Nor while a box that holds the page is open: the keys are its own, as Ctrl+Shift+K being recorded in Hotkeys.)
        if (typing() || isInteracting() || placementActive() || getSurfaceDraw()?.active || boxHoldsPage()) return;
        cutHold.held = true; startCut(getScreenCut()?.shape ?? 'line', true);
      }, 150);
    } else if (!(getScreenCut()?.active && (event.key === 'Escape' || event.key === ' ' || event.code === 'Space' || event.key === 'Enter' || event.key === 'Backspace'))) dropCutHold();
  }, true);
  window.addEventListener('keyup', event => { if (event.key === 'Control' || event.key === 'Shift') dropCutHold(); }, true);
  window.addEventListener('blur', dropCutHold);
  // Draw on surface (surface-draw.ts): while its button is on, a press on a
  // surface puts the shape chosen there, turned to the surface (its +Y the
  // surface's normal, as the workplane is set), its middle on the surface
  // (Centre, the default) or its base on it (Base, chosen beside the tool);
  // the drag from the press sizes it. Beside what it was drawn on in the
  // hierarchy, so that it joins that form. A shape picked in Create while
  // the tool is out is the shape drawn, not one more at the origin: a Cage
  // too, of the form picked.
  let drawShape: DrawShape = 'sphere';
  const drawButton = document.querySelector<HTMLButtonElement>('#draw-on-surface')!;
  const drawTiles = () => {
    for (const tile of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-add-sdf]'))) if (tile.dataset.addSdf !== 'polygon') tile.setAttribute('aria-pressed', String(!!getSurfaceDraw()?.active && tile.dataset.addSdf === drawShape));
    for (const tile of Array.from(document.querySelectorAll<HTMLButtonElement>('[data-add-cage]'))) tile.setAttribute('aria-pressed', String(!!getSurfaceDraw()?.active && `cage:${tile.dataset.addCage}` === drawShape));
  };
  const drawCage = () => drawShape.startsWith('cage:') ? drawShape.slice(5) as CageFormName : null;
  const drawName = () => { const cage = drawCage(); return cage ? `Cage: ${CAGE_FORMS.find(entry => entry.name === cage)!.label}` : `SDF ${drawShape[0].toUpperCase()}${drawShape.slice(1)}`; };
  const surfaceRest = createSurfaceRestChoice({ container: document.querySelector('#tool-context'), report });
  const drawHint = () => `Draw on surface · ${drawName()}${surfaceRest.rest === 'base' ? ' · Base on the surface' : ''} · Press on a surface and drag for its size · A press on nothing turns the view · Create picks another shape · Escape puts the tool away`;
  function chooseDrawShape(shape: DrawShape) { drawShape = shape; drawTiles(); report(drawHint()); }
  setSurfaceDraw(createSurfaceDraw({ canvas: renderer.domElement, button: drawButton, getCamera: () => view.camera,
    surfaceAt: (x, y) => selection.surfaceAt(x, y),
    canStart: () => !isInteracting() && !placementActive(), setNavigation: view.setNavigationEnabled, report,
    onActiveChange: active => { surfaceRest.setShown(active); tools.setSuspended(gizmoSuspended()); drawTiles(); syncPalette(); invalidate(); if (active) report(drawHint()); },
    place: (frame, size, on) => {
      const before = [...getSelected()], under = display.model(on) as ModelMesh;
      beginEdit();
      const cage = drawCage(), mesh = cage ? newCage(cage) : newSDF(drawShape as SDFShape) as ModelMesh;
      mesh.userData.parentId = under?.userData.parentId ?? null;
      // (Base: how far the shape's own box reaches below its middle, at its new size, lifted clear of the surface as it is sized.
      // A Cage's, as each step of the drag asks: its surface's once its grid has come, its points' until then.)
      const rest = surfaceRest.rest, own = rest === 'base' && !cage ? primitiveBounds(mesh.userData.kind, mesh.userData.sdf).min.y : 0;
      const bottom = () => rest === 'base' && cage ? cageBottom(mesh) : own;
      // The drag's length is the size as a ball's radius: while it lasts the shape is scaled to it, and as it ends
      // that scale goes into its sizes (Scale 1, sizes that read true in millimetres).
      const unit = NEW_PRIMITIVE_SIZES.sphere.radius!, made = { ...mesh.userData.sdf }, shape = drawShape;
      const sized = (value: number) => {
        mesh.scale.setScalar(value / unit); mesh.position.copy(surfacePosition(frame, value / unit, bottom(), rest)); mesh.updateMatrixWorld(); syncPaletteSoon(); invalidate();
      };
      mesh.quaternion.copy(frame.orientation); sized(size);
      // (A Cage named after its form, as Add > Cage names it.)
      registerObject(mesh, false, cage ? CAGE_FORMS.find(entry => entry.name === cage)!.label : undefined);
      // (Drawn on a shape in a group that was pulled about, it goes into that group, whose bends would carry it off.)
      staysAsDrawn(mesh, objects); modifiers.update();
      return {
        resize: sized,
        commit: value => {
          sized(value ?? unit * getSpawnScale());
          // (The panels follow at once: the drag's own sync, while it lasted, showed the scale.)
          // (A Cage has no sizes to take its scale: it keeps it.)
          if (!cage) { mesh.userData.sdf = { ...made, ...scaledPrimitiveSizes(NEW_PRIMITIVE_SIZES[shape as SDFShape], mesh.scale.x) }; mesh.scale.setScalar(1); mesh.updateMatrixWorld(); }
          modifiers.update(); commitEdit(); syncPaletteSoon();
          report(`${mesh.name} · Drawn on ${under?.name ?? 'the surface'}${value === null ? ' at the usual size (drag for another)' : ''} · Press again for the next · Escape puts the tool away`);
        },
        cancel: () => { selection.select(before.filter(mesh => objects.includes(mesh))); removeObjects([mesh]); modifiers.update(); commitEdit(); },
      };
    } }));
  drawButton.disabled = false;
  drawButton.onclick = () => {
    if (getSurfaceDraw()!.active) { getSurfaceDraw()!.cancel(); report('Draw on surface is off.'); return; }
    if (isInteracting()) return;
    workplane.cancel(); finishDrawing(); getScreenCut()?.cancel(); getSurfaceDraw()!.begin();
  };
  // A press on the view cube, the lens or Reset view while a tool is out leaves the tool's own line in the footer (view.ts).
  view.setToolOut(() => placementActive() || !!getSurfaceDraw()?.active);
  setAlignmentControls(createAlignmentControls({ getSelected: () => getSelected(), getObjects: () => objects,
    isBusy: () => isInteracting() || placementActive() || !!componentTargets().length,
    onStart: () => beginEdit(), onChange: () => { modifiers.update(); tools.sync(); syncPalette(); outliner.sync(getSelected()); }, onEnd: commitEdit, report,
    // (Align measures each selected row with all it holds, alignment.ts: the Cages among those are waited for too.)
    withGeometry: action => { void withCurrentGeometry('Align', action, getSelected(), withDescendants(getSelected(), objects)); } }));
  document.querySelector<HTMLButtonElement>('#add-curve')!.onclick = () => { if (!isInteracting()) { workplane.cancel(); getSurfaceDraw()?.cancel(); getPolygonEditor()?.finishDrawing(); getCurveEditor()!.beginDrawing(); } };
  document.querySelector<HTMLButtonElement>('#add-panel-cut')!.onclick = addPanelCut;
  document.querySelector<HTMLButtonElement>('#add-circle')!.onclick = () => {
    if (isInteracting()) return;
    workplane.cancel(); finishDrawing();
    beginEdit(); addCurve(circleData(), 'circle'); commitEdit();
  };
  installMatrixBar(document.querySelector('#tool-context'), () => renderer.domElement.focus({ preventScroll: true }), invalidate,
    // (Detail changed on the bar: the form is checked again at the new fineness.)
    () => getMatrixPreview().detailChanged(),
    // (The Seams tick: the ribbons are shown or put away, and worked out if the answer on show has none.)
    () => getMatrixPreview().seamsChanged(),
    // (A size of the joggle: the waves are laid and drawn again from the answer on show.)
    () => getMatrixPreview().joggleChanged(),
    // (The Explode slider: the pieces' patches slide off, or are put away at rest.)
    () => getMatrixPreview().explodeChanged(),
    // (The Wall tick: the exploded pieces are drawn as shells, or as skins again.)
    () => getMatrixPreview().wallChanged(),
    // (A size of the buttons: the backs are asked for again at the new size.)
    () => getMatrixPreview().buttonsChanged(),
    // (Make blocks: the blocks or backs on show made solids in the Scene list; pressed again while making, stopped.)
    () => { void makeBlocks(); });
  setSelectionModes(createSelectionModes(renderer.domElement, () => view.camera, {
    getCandidates: () => {
      const object = getSelected().length === 1 && getSelected()[0].visible ? getSelected()[0] : null;
      if (object?.userData.kind === 'lattice') {
        object.updateWorldMatrix(true, false);
        return Array.from({ length: latticeCount(object) }, (_, i) => ({ id: String(i), position: latticePoint(object, i).applyMatrix4(object.matrixWorld) }));
      }
      if (object && isCage(object)) return getCageHandles()!.candidates();
      if (object && isCurve(object)) return getCurveEditor()!.candidates();
      if (object?.userData.kind === 'sdf-polygon') return getPolygonEditor()!.candidates();
      // A shape drawn without a mesh is found by its own extent.
      return objects.filter(mesh => mesh.visible).map(mesh => shownBare(mesh)
        ? { id: mesh.uuid, position: new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld), bounds: worldBounds(mesh) } : display.selectionCandidate(mesh));
    },
    onSelect: (hits, operation) => {
      if (isSceneBusy()) return;
      const object = getSelected().length === 1 && getSelected()[0].visible ? getSelected()[0] : null;
      if (object?.userData.kind === 'lattice') {
        const current = getLatticeHandles()!.targets.map(point => ({ id: String(point.userData.latticePoint), weight: point.userData.selectionWeight ?? 1 }));
        const next = mergeWeightedSelection(current, hits, operation);
        getLatticeHandles()!.selectPoints(next.map(point => Number(point.id)), next.map(point => point.weight));
      } else if (object && isCage(object)) {
        const handles = getCageHandles()!, next = mergeWeightedSelection(handles.chosen, operation === 'subtract' ? handles.takenOut(hits) : hits, operation);
        handles.select(next.map(point => Number(point.id)), next.map(point => point.weight));
      } else if (object && isCurve(object)) {
        const current = getCurveEditor()!.targets.map(point => ({ id: String(point.userData.curvePoint), weight: point.userData.selectionWeight ?? 1 }));
        const next = mergeWeightedSelection(current, hits, operation);
        getCurveEditor()!.selectPoints(next.map(point => point.id), next.map(point => point.weight));
      } else if (object?.userData.kind === 'sdf-polygon') {
        const current = getPolygonEditor()!.targets.map(point => ({ id: String(point.userData.polygonPoint), weight: point.userData.selectionWeight ?? 1 }));
        const next = mergeWeightedSelection(current, hits, operation);
        getPolygonEditor()!.selectPoints(next.map(point => point.id), next.map(point => point.weight));
      } else {
        const next = mergeWeightedSelection(visibleSelected().map(mesh => ({ id: mesh.uuid, weight: 1 })), hits, operation);
        selection.select(next.map(point => objects.find(mesh => mesh.uuid === point.id)!).filter(Boolean));
      }
    },
    canSelect: () => tools.tool === 'select' && !isInteracting() && !placementActive(),
    setNavigation: view.setNavigationEnabled,
  }));
  function cycleSelection() {
    if (getScreenCut()?.active) getScreenCut()!.cancel();
    if (isInteracting()) return;
    if (tools.tool === 'select') getSelectionModes()!.cycle();
    tools.setTool('select');
    getSelectionModes()!.setActive(!isSceneBusy() && !placementActive());
  }
  document.querySelector<HTMLButtonElement>('[data-tool="select"]')!.onclick = cycleSelection;
  // (Not typed in a field or a box, nor while a box that holds the page is open, though the focus has fallen from it to
  // the page, as it does when Hotkeys redraws its rows: that key is the box's.)
  window.addEventListener('keydown', event => {
    const target = event.target as HTMLElement;
    if (!matches(event, 'tool-select') || event.repeat || target.isContentEditable || target.closest('input, select, textarea, dialog') ||
      boxHoldsPage()) return;
    event.preventDefault(); event.stopImmediatePropagation(); cycleSelection();
  }, true);
  // (Points that a soft selection only carries along are not typed at: a value typed moves what is chosen.)
  setChannels(createChannels({ getTargets: () => componentTargets().length ? componentTargets().filter(target => target.userData.selectionSoft !== true) : getSelected(),
    getObjects: () => objects, onStart: beginTransform,
    onChange: () => { applyComponents(); modifiers.update(); tools.sync(); syncPaletteSoon(); }, onEnd: endTransform,
    isBusy: () => isInteracting() || placementActive(),
    // Shift+middle-drag on a channel scrubs a copy, as Shift+drag on a handle does.
    duplicate: () => duplicateForDrag(false),
    abandonDuplicate: duplicate => abandonDuplicate(duplicate as NonNullable<ReturnType<typeof duplicateForDrag>>) }));
  // Every number field takes arithmetic, units and relative changes.
  upgradeNumberInputs(document);
  setObjectOptions(createOptions({ getSelected: () => getSelected(),
    cagePointsOnSurface: { get: () => getCageHandles()?.onSurface ?? true, set: on => { getCageHandles()?.setOnSurface(on); invalidate(); } },
    cagePart: { get: () => getCageHandles()?.part ?? 'point', set: part => { getCageHandles()?.setPart(part); invalidate(); } },
    pointsChosen: () => componentTargets().length > 0,
    cageDetail: { shown: cages => cageDetailShown(cages, objects), refusal: (cages, id) => cageDetailRefusalOf(cages, id, objects), keys: cages => cageDetailKeys(cages) }, getArrayCost: mesh => meshModifiers.arrayCost(mesh), getSmoothPieces: mesh => sourceSmoothPieces(mesh), isBent: mesh => !!deformationDescriptor(mesh, objects)?.some(bend => bend.kind === 'field'), getVolumeStride: mesh => { const shown = volumesShown.get(mesh.uuid); return shown?.own ? shown.volume.stride : undefined; }, getStoredBand: mesh => storedVolumeSettings(mesh, objects).bandVoxels, onStart: () => beginEdit(),
    // A soft Field's own row: its falloff, and Collapse, which writes its move (and those of the soft Fields above it
    // on the same Cage) into the Cage's own points and removes them, as one step.
    softField: {
      curve: (field, curve) => {
        const data = field.userData.field as FieldData | undefined;
        if (!data?.soft || data.soft.curve === curve || isSceneBusy()) return;
        beginEdit();
        field.userData.field = normalizeField({ ...data, soft: { ...data.soft, curve: curve as SoftCurve } });
        modifiers.update(); commitEdit(); invalidate(); syncPaletteSoon();
      },
      along: (field, on) => {
        const data = field.userData.field as FieldData | undefined, cage = parentOf(field, objects);
        if (!data?.soft || !isSoftField(field) || !!data.soft.along === on || isSceneBusy()) return;
        const along = on && cage && isCage(cage) ? softFieldAlong(cage, field, objects) : null;
        if (on && !along) return;
        beginEdit();
        field.userData.field = normalizeField({ ...data, soft: { core: data.soft.core, curve: data.soft.curve, ...(along ? { along } : {}) } });
        modifiers.update(); commitEdit(); invalidate(); syncPaletteSoon();
      },
      // Move shapes whole: a Field that bends what it stands over moves instead the shapes beside it, each whole; and back.
      whole: (field, on) => {
        const data = field.userData.field as FieldData;
        if (isSceneBusy() || isWholeField(field) === on || isSoftField(field)) return;
        beginEdit();
        const { soft: _soft, whole, ...bends } = data;
        if (on) field.userData.field = normalizeField({ ...bends, soft: { core: [0, 0, 0, 0, 0, 0, 1], curve: 'smooth' }, whole: [] });
        else {
          field.userData.field = normalizeField(bends);
          // (At the top of the list it bends what it is told to: the shapes it moved.)
          const beside = new Set(objects.filter(object => parentOf(object, objects) === parentOf(field, objects)).map(object => object.uuid));
          if (field.userData.fieldTargets === null && !parentOf(field, objects)) field.userData.fieldTargets = whole!.map(member => member.id).filter(id => beside.has(id));
        }
        wholeFields.update(); modifiers.update(); commitEdit(); invalidate(); syncPaletteSoon();
        const count = (field.userData.field as FieldData).whole?.length;
        document.querySelector('#status')!.textContent = !on ? `${field.name || 'Field'} · It bends the shapes now` : count ? `${field.name || 'Field'} · It moves ${count} shape${count === 1 ? '' : 's'} beside it whole, and bends none`
          : `${field.name || 'Field'} · No shape stands beside it within its Radius: it moves none yet`;
      },
      collapse: field => {
        const status = document.querySelector('#status')!, cage = parentOf(field, objects);
        if (isSceneBusy()) return;
        if (isWholeField(field)) {
          // (Its shapes stay where it has put them; a hidden one has put them nowhere.)
          if (field.userData.hidden === true) { status.textContent = `Collapse · ${field.name || 'This Field'} is hidden · Show it first, or delete it`; return; }
          beginEdit();
          const count = (field.userData.field as FieldData).whole!.length;
          wholeFields.release(field); selection.select(null); removeObjects([field as ModelMesh]);
          modifiers.update(); commitEdit(); invalidate(); syncPaletteSoon();
          status.textContent = `Collapse · ${count} shape${count === 1 ? ' stays' : 's stay'} where ${field.name || 'the Field'} put ${count === 1 ? 'it' : 'them'} · Undo brings the Field back`;
          return;
        }
        if (!isSoftField(field)) return;
        const collapsed = cage && isCage(cage) ? cageCollapsed(cage, field, objects) : null;
        if (!cage || !collapsed) { status.textContent = 'Collapse · This Field moves no Cage: it stands under none'; return; }
        if ('hidden' in collapsed) {
          status.textContent = collapsed.hidden === field ? `Collapse · ${field.name || 'This Field'} is hidden · Show it first, or delete it to take its move back`
            : `Collapse · ${collapsed.hidden.name || 'A Field'}, above it, is hidden, and acts before this one · Show or delete it first`;
          return;
        }
        beginEdit();
        cage.userData.cage = collapsed.record;
        selection.select(cage);
        removeObjects(collapsed.fields as ModelMesh[]);
        modifiers.update(); commitEdit(); invalidate(); syncPaletteSoon();
        const count = collapsed.fields.length;
        status.textContent = `Collapse · ${count === 1 ? `${field.name || 'The Field'} is` : `${count} Fields are`} written into ${cage.name || 'the Cage'}'s own points · The form is as it was · Undo brings ${count === 1 ? 'it' : 'them'} back`;
      },
    },
    onChange: (mesh, patch) => {
      if (mesh.userData.kind === 'radial') mesh.userData.radial = normalizeRadial({ ...mesh.userData.radial, ...patch });
      else if (mesh.userData.kind === 'scatter') mesh.userData.scatter = normalizeScatter({ ...mesh.userData.scatter, ...patch });
      else if (mesh.userData.kind === 'field') mesh.userData.field = patchField(mesh.userData.field, patch);
      else if (mesh.userData.kind === 'sdf-volume' && Object.keys(patch).some(key => key in mesh.userData.volume || key === 'smooth' || key === 'crisp' || key === 'smoothShading' || key === 'finer')) {
        // (Smooth, Crisp edges, Smooth shading and Finer where detailed are flags, there only while they are on.)
        mesh.userData.volume = normalizeVolumeSettings({ ...mesh.userData.volume, ...patch, ...('smooth' in patch ? { smooth: !!patch.smooth } : {}), ...('crisp' in patch ? { crisp: !!patch.crisp } : {}),
          ...('smoothShading' in patch ? { smoothShading: !!patch.smoothShading } : {}), ...('finer' in patch ? { finer: !!patch.finer } : {}) });
        // Smooth makes several times the triangles: the allowance is for those converted.
        if (patch.smooth) mesh.userData.volume.memoryLimitMB = volumeAllowanceMB(volumeSourcePositions(mesh, true).length / 9, mesh.userData.volume.memoryLimitMB);
      }
      // A Cage's Junction blend, typed in millimetres, kept in the lab's units (cage-record.ts): a new record,
      // its keys where they were.
      else if (patch.junctionBlend !== undefined && isCage(mesh)) mesh.userData.cage = { ...mesh.userData.cage, blend: junctionBlendOf(patch.junctionBlend) };
      // A Cage's Detail, by its place among the levels (volume-quality.ts CAGE_DETAIL_LEVELS), kept on it beside its
      // record: its grid at the new level is asked for exactly, and if it cannot be made the level is put back, the
      // history's mark before this step handed on to say whether the step can simply be taken back (main.ts).
      else if (patch.cageDetail !== undefined && isCage(mesh)) {
        const level = CAGE_DETAIL_LEVELS[patch.cageDetail], from = cageDetailOf(mesh).id;
        if (level) { setCageDetail(mesh, level.id); cageDetailChanged(mesh, from, getHistory()?.mark()); }
      }
      else if (isSDF(mesh)) {
        const operation = patch.operation === undefined ? mesh.userData.sdf?.operation : SDF_OPERATIONS[patch.operation];
        // A Blend set on a cutter is what it asks for: it clears a hard cut, and unticks Hard edge.
        mesh.userData.sdf = normalizeSDF({ ...mesh.userData.sdf, ...patch, operation,
          ...(patch.hardEdge !== undefined ? { hardEdge: !!patch.hardEdge } : {}),
          ...(patch.blend !== undefined ? { hardCut: false, hardEdge: false } : {}) });
        updateSDFGuide(mesh); colorSDFGuide(mesh, getSelected().some(object => object === mesh), mesh === getSelected()[getSelected().length - 1]);
      }
      else if (isLocator(mesh) && ['operation', 'blend', 'wall', 'joint', 'key', 'spacing', 'clearance'].some(key => patch[key] !== undefined)) {
        // A null set to Subtract or Intersect: its SDFs cut as one; set to
        // Shell: they are hollowed to its wall; set to Panel: a cutting
        // plane for Make Panels (sdf-scope.ts). A Shell's wall is the one
        // typed, or the one it has: the rule's (defaultShellWall) stands in
        // only where there is none, for a null newly set to Shell.
        const current = mesh.userData.sdf as Record<string, unknown> | undefined;
        const operation = patch.operation === undefined ? current?.operation as string ?? 'union'
          : patch.operation === 3 ? 'shell' : patch.operation === 4 ? 'panel' : SDF_OPERATIONS[patch.operation] ?? 'union';
        if (operation === 'shell') mesh.userData.sdf = normalizeShellSDF({ operation, wall: patch.wall ?? current?.wall }, defaultShellWall(mesh, objects, shellShapeBounds));
        else if (operation === 'panel') {
          const { joint, ...sizes } = patch;
          mesh.userData.sdf = normalizePanelSDF({ ...current, ...sizes, operation, ...(joint !== undefined ? { joint: PANEL_JOINTS[joint] } : {}) },
            panelDefaults(objects, objects));
        }
        else {
          const blend = THREE.MathUtils.clamp(patch.blend ?? (current?.blend as number | undefined) ?? 0, 0, 1000);
          mesh.userData.sdf = { blend: Number.isFinite(blend) ? blend : 0, operation };
        }
        colorLocator(mesh, getSelected().some(object => object === mesh), mesh === getSelected()[getSelected().length - 1]);
        outliner.sync(getSelected());
      }
      else if (isCurve(mesh)) mesh.userData.curve.copies = THREE.MathUtils.clamp(Math.round(patch.copies), 1, 64);
      // A new size renumbers the points: the point selection goes back to the cage.
      else if (mesh.userData.kind === 'lattice' && resizeLattice(mesh, [patch.latticeX, patch.latticeY, patch.latticeZ])) getLatticeHandles()?.clearSelection();
      updateModifierDisplay(mesh); modifiers.update(); syncPalette();
    }, onEnd: commitEdit,
    isBusy: () => isInteracting() || placementActive(),
    onSlice: cutSDF,
    onMakePanels: () => { void makePanels(); }, canMakePanels: makePanelsReady,
    getMeshing: () => ({ ...sdf.meshing, triangles: sdf.triangles, limited: sdf.limited, limitReason: sdf.limitReason, volumeScene: getSelected().some(mesh => mesh.userData.kind === 'sdf-volume'),
      drawn: sdf.drawn.size }),
    onPickInstanceSource: instance => { setPickingInstance(getPickingInstance() ? null : instance as ModelMesh);
      document.querySelector('#status')!.textContent = !getPickingInstance() ? ''
        : instance.userData.kind === 'scatter' ? 'Click the surface to scatter over · Esc cancels' : 'Click the object or group to instance · Esc cancels'; },
    onClearInstanceSource: instance => instance.userData.kind === 'scatter' ? setScatterTarget(instance as ModelMesh, null) : setInstanceSource(instance as ModelMesh, null),
    isPickingInstanceSource: () => !!getPickingInstance(),
    objectName: id => { const object = objects.find(mesh => mesh.uuid === id); return object ? object.name || object.userData.kind : undefined; },
    cutterGroup: mesh => {
      const id = sdfScopeGroups([mesh], objects).get(mesh)?.[0], group = id ? objects.find(object => object.uuid === id) : undefined;
      return group ? group.name || group.userData.kind : null;
    },
    assemblyOf: mesh => {
      const outermost = sdfAssemblies([mesh], objects).get(mesh)?.[0], node = outermost && objects.find(object => object.uuid === outermost.id);
      return node ? node.name || 'its group' : null;
    },
    assemblyReach: mesh => {
      const group = sdfAssemblyScope(mesh, objects);
      return { group: group ? group.name || group.userData.kind : null, shapes: withDescendants([mesh], objects).filter(isSDF).length };
    },
    onMeshingChange: patch => {
      const before = sdf.meshing;
      sdf.setMeshing(patch);
      try { localStorage.setItem('esper-sdf-meshing-v1', JSON.stringify(sdf.meshing)); } catch { /* Optional browser preference. */ }
      // (A project keeps the detail and the decimation, not Fast drag (rust/src/project.rs): a change of either is
      // saved for recovery as an edit is, or Restore would bring back the one before it. Only once the recovery is
      // this session's: project-session.ts.)
      const after = sdf.meshing;
      if (after.resolution !== before.resolution || after.decimation !== before.decimation) getProjectSession()?.scheduleSettingRecovery();
      modifiers.update(); syncPalette();
    } }));
  setPivotEditor(createPivotEditor({ getSelected: visibleSelected,
    canEdit: () => !isInteracting() && !placementActive() && !getLatticeHandles()?.targets.length && !getCageHandles()?.targets.length && !getCurveEditor()?.targets.length && !getPolygonEditor()?.targets.length,
    onSelectionChange: () => { syncComponentTools(); if (getPivotEditor()?.editing && (tools.tool === 'select' || tools.tool === 'scale')) tools.setTool('translate'); },
    onStart: beginTransform, onEnd: endTransform, withGeometry: action => { void withCurrentGeometry('Center pivot', action, getSelected()); } }));
  setSnapping(createSnapping({ canvas: renderer.domElement, getCamera: () => view.camera,
    getObjects: () => objects, displaySurface: display.surface, getWorkplane: () => workplane,
    getMoving: () => getPivotEditor()?.editing ? [] : withDescendants(getSelected(), objects), getGridSpacing: () => getEnvironment().gridSpacing }));
  return { chooseDrawShape };
}
