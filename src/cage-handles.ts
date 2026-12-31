import * as THREE from 'three';
import { setAttribute, setProperty } from './dom-sync';
import { boxHoldsPage } from './box-presses';
import { cageBuilt, endCageDrag, startCageDrag } from './cage-volumes';
import { cagePointWorld, movedCage, pinnedPoints, type CageGestureStart } from './cage-edit';
import type { CageRecord } from './cage-record';
import { CAGE_PARTS, cageFaceEdges, cageLinks, cageOuterEdges, cageOuterFaces, cagePartCount, cagePartKey, cagePartPoints, cagePartsPoints, type CagePart } from './cage-parts';
import { SOFT_REACH_SHARE, softCore, softPoints, softReach, softReachDragged, type SoftCore, type SoftSettings } from './cage-soft';
import { cageTintGrid } from './cage-tint';
import { faceInSight, lineNear, skinFaceAt } from './cage-pick';
import { insetLines, insetPulled, pullGrown, pulledCage, pulledOut, stepAt, stepsOf } from './cage-pull';
import { CAGE_AXES, cageAhead, cageAxisOf, cageMirror, cageMirrored, cageLedParts, cageOneSided, cageSide, cageOpenedTwins, cageStrays, cageTwinned, cageTwinParts, type CageAxis, type CageMirror } from './cage-symmetry';
import type { WeightedSelection } from './selection-math';
import { pixelAt, pullAlong, pullWay } from './hand-pull';
import { createSoftRing } from './soft-ring';
import { SOFT_CURVE_INDEX, softStretches, softTint, type SoftTint } from './soft-tint';
import { setSoftStrength, softDragWay, softStrength, softStrengthDragged, strengthLook, strengthSaid, strengthWords } from './soft-strength';
import { SOFT_FIELD_NAMES, cageBaseUnder, cageFieldsActing, cageFieldsOf, cageForm, previewCageField, softFieldJoined, softFieldMade, type CageField, type CageFieldPreview,
  softFieldFrame, softFieldsHold, softFieldsKept, type SoftKind } from './cage-fields';
import type { FieldData } from './field';
import { CAGE_TOOLS, cageRefusalWords, cageChosenAfter, cageCreased, cageCreaseOf, cageEditOf, CAGE_SLIDE_MOST, cageSlid, cageSlideMeets, cageSlideMerges, cageSlideWords, cageToolFor, cageToolRefusal, cageToolsOf,
  type CageEdit, type CageEdited, type CageOpened, type CageRail, type CageSlide, type CageTool } from './cage-tools';
import { CAGE_MM_PER_UNIT, isCage } from './grid-shape';
import { turnMemory, turnShare } from './turn-share';

export { cageOuterEdges } from './cage-parts';

// A Cage's points (docs/cage-in-esper.md, section 4), edited as Esper edits a Lattice's (lattice-handles.ts): select
// the Cage and its points show, on its surface where the cage helper found their places (cage-build.ts, with every
// grid), or, with Points on surface off, where the control points themselves are, the control cage drawn between
// them. Click and Shift-click pick them; Box, Lasso and Paint pick them too (main-tools.ts), Paint's weights giving
// a soft selection; W, E and R move, scale and turn them with the gizmo, through invisible targets (`cagePoint`), and
// a point can be dragged in the view's plane. While they move, the Cage is drawn by the drag chain of
// cage-volumes.ts; Escape cancels the gesture, then returns to the whole cage.
//
// Its edges and faces (stage 2; cage-parts.ts: those of its outside, as the lab chooses from): 1, 2 and 3 choose what
// is picked, points, edges or faces, as in the lab, and so does the Inspector. An edge or a face has a handle at its
// middle, on the surface where the helper found it, and is picked, boxed, lassoed, painted and dragged as a point is;
// what moves is its points (an edge's two, a face's four), through the same targets. The outer edges are drawn along
// the surface while edges or faces are picked, those chosen in the accent colour, a chosen face filled. A face is also
// picked by a click anywhere on it, and an edge by one on its line (the owner's word of 30 December: `pickOn`).
//
// With Shift held the chosen faces are pulled (their word of the same day; cage-pull.ts): Move and Turn pull a new cell
// out of each, as Extrude makes one, and the hand has its end from the first moment; Scale insets them, by as much as
// it scales them down. A chosen face can be pulled by itself too, by its handle or its clay: straight out, or in. Each
// pull is one Undo step, and leaves the new faces chosen, ready for the next. (Points and edges move as they do without
// Shift: a cell can only be put on a face.)
//
// With Symmetry on (their word of that day too; cage-symmetry.ts) the twin of what is chosen, across one of the Cage's own
// middle planes, is lit, and every move, pull and tool is carried out on both sides. What is chosen stays the one side's:
// its twin is worked out from it wherever something is made of the choice. A twin pressed is the one the hand has from
// there: the choice goes over to its side.

export type CageHandlesOptions = {
  canvas: HTMLCanvasElement;
  getCamera: () => THREE.Camera;
  /** The Cage whose points show: the one selected, shown, or none. */
  getSelected: () => THREE.Mesh | null;
  onStart: () => void; onChange: () => void; onEnd: () => void;
  setNavigation: (enabled: boolean) => void;
  canEdit: () => boolean; isVisible: () => boolean;
  onSelectionChange: () => void;
  /** The selected points' targets were put where the points now are (the Cage's new form came, the switch was
   * turned): the gizmo goes with them. */
  onMoved: () => void;
  /** Whether no command has this key (hotkeys.ts): 1, 2 and 3 choose points, edges and faces only where none has, and
   * the tools' keys work only where none has. */
  isKeyFree?: (event: KeyboardEvent) => boolean;
  /** The Cage's structural tools (cage-tools.ts). `edit`: a cage after Extrude, Inset or Loop cut, asked of the cage
   * helper (cage-volumes.ts cageEdited), or one with a slid loop merged into the next. `slide`: the rails a Slide moves
   * along (cageSlide), with Symmetry on those of the loop's twin too. `step`: one Undo step around `change`. `say`: the footer. `show`: the tools' buttons
   * (cage-tools-view.ts), told what they may do now, or nothing while no edges or faces are picked. */
  tools?: {
    edit: (record: CageRecord, edit: Exclude<CageEdit, { kind: 'slide' }>) => Promise<CageEdited>;
    slide?: (record: CageRecord, edges: number[][], twins?: number[]) => Promise<CageSlide>;
    step: (change: () => void) => void;
    /** Whether an edit is open (a slider held, a value being scrubbed): a step now would close it early. */
    editing?: () => boolean;
    /** The footer. `instead`: only where it still says such words (a tool that is let go of says nothing over newer ones). */
    say: (words: string, instead?: RegExp) => void;
    show?: (state: CageToolsState | null) => void;
    /** Soft selection's row (cage-soft-view.ts), told its settings, or nothing while no Cage's points show. */
    showSoft?: (state: (SoftSettings & { carried: number; mirrored?: boolean }) | null) => void;
    /** Symmetry's row (cage-symmetry-view.ts), told its settings, or nothing while no Cage's points show. */
    showSymmetry?: (state: CageSymmetryState | null) => void;
    /** The clay under a place on the page, for a chosen face pulled by its own clay; and whether a press on the view is
     * for choosing now, and not Box's, Lasso's or Paint's. */
    clayAt?: (x: number, y: number) => { object: THREE.Object3D; point: THREE.Vector3 } | null;
    canPress?: () => boolean;
    /** Whether the tool in hand is Scale: a face pulled by itself is then inset. */
    scales?: () => boolean;
    /** The gradient the display lays on the clay has changed (soft-tint.ts): the page draws a frame. */
    tinted?: () => void;
    /** What to tint while a soft Field is selected: its Cage, by the Field's own stretches, reach and falloff. */
    fieldTint?: () => SoftTint | null;
    /** A soft move kept as a Field (cage-fields.ts): `leave` puts a new Field under the Cage, where `matrix` says, in
     * the gesture's own Undo step, and returns it; `join` gives a kept Field its data after one more nudge. Without
     * them a soft move moves the points themselves. */
    fields?: { leave(cage: THREE.Mesh, made: { matrix: THREE.Matrix4; data: FieldData; kind: SoftKind }): THREE.Mesh | null; join(field: THREE.Mesh, data: FieldData, matrix: THREE.Matrix4): void };
  };
};
/** What the tools' buttons show: the part picked, the crease the chosen edges have (none where they differ, or none is
 * chosen), each tool of that part with why it cannot be used now, if it cannot, and whether one is at work. */
export type CageToolsState = { part: 'edge' | 'face'; chosen: number; crease?: number; tools: { tool: CageTool; refusal?: string }[]; working: boolean;
  /** Slide, while edges are picked: why it cannot be used now, if it cannot, and whether a slide is under way. */
  slide?: { refusal?: string; sliding: boolean } };

/** What Symmetry's row shows: whether it is on and across which plane, how many of the Cage's points, edges or faces,
 * whichever are picked (`of`), have a twin there (none told while it is off), and, where no point has, the axis across
 * which some do. */
export type CageSymmetryState = { on: boolean; axis: CageAxis; part: CagePart; twins: number; of: number; better?: CageAxis };

/** A pull about to begin (`holdPull`): the way the hand works, the gizmo's Move, Turn or Scale, or a face pulled by
 * itself. `far`: how many pixels the pointer is from where it was pressed; `factor`: how far the gizmo has scaled;
 * `face` and `out`: the face pulled by itself, and how many millimetres out (`up`: it looks at the eye, and the hand's way
 * up the screen is out). A face pulled by itself with Scale in hand is a `scale`, with a `factor` as the gizmo's. */
export type CagePullHeld = { way: 'translate' | 'rotate' | 'scale' | 'face'; far: () => number; factor?: () => number; face?: number; out?: () => number; up?: boolean };
/** How far a pointer goes before it pulls anything, in pixels; brought back as near, it has pulled nothing. */
const PULL_LEAST = 4;

const geometry = new THREE.BufferGeometry();
geometry.boundingBox = new THREE.Box3(new THREE.Vector3(), new THREE.Vector3());
const material = new THREE.MeshBasicMaterial();
/** How large a pixel at the Cage's middle is in its own units, as the lab asks its preview for one while a point is
 * dragged (cage/editor.js: the view's height at the form over its editing rows, 340 at most along its longer side). */
export function cagePreviewPixel(mesh: THREE.Mesh, camera: THREE.Camera, width: number, height: number): number {
  mesh.updateWorldMatrix(true, false); camera.updateMatrixWorld();
  const bounds = cageBuilt(mesh)?.bounds, middle = bounds
    ? new THREE.Vector3((bounds[0] + bounds[3]) / 2, (bounds[1] + bounds[4]) / 2, (bounds[2] + bounds[5]) / 2).applyMatrix4(mesh.matrixWorld)
    : new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld);
  let across: number;
  if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
    const view = camera as THREE.PerspectiveCamera, depth = Math.max(1e-6, -middle.applyMatrix4(view.matrixWorldInverse).z);
    across = 2 * depth * Math.tan(THREE.MathUtils.degToRad(view.fov) / 2) / view.zoom;
  } else {
    const view = camera as THREE.OrthographicCamera;
    across = (view.top - view.bottom) / view.zoom;
  }
  const rows = Math.max(1, Math.floor(height * Math.min(1, 340 / Math.max(width, height, 1))));
  const scale = mesh.matrixWorld.getMaxScaleOnAxis() * CAGE_MM_PER_UNIT;
  const pixel = across / rows / scale;
  return Number.isFinite(pixel) && pixel > 0 ? pixel : 0.01;
}

export function createCageHandles(options: CageHandlesOptions) {
  const { canvas, getCamera, getSelected, onStart, onChange, onEnd, setNavigation, canEdit, isVisible, onSelectionChange, onMoved, isKeyFree, tools } = options;
  const overlay = document.createElement('div');
  overlay.className = 'cage-handles';
  overlay.setAttribute('role', 'group');
  overlay.setAttribute('aria-label', 'Cage points');
  overlay.hidden = true;
  const wires = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  wires.setAttribute('class', 'cage-wires');
  wires.setAttribute('aria-hidden', 'true');
  overlay.append(wires);
  canvas.parentElement!.append(overlay);
  let owner: THREE.Mesh | null = null, points: THREE.Mesh[] = [];
  // What is picked: points, or the outer edges or faces (cage-parts.ts). With edges or faces, those chosen, by their
  // numbers there, and each one's weight (Paint's); `points` are then the targets of the points they move.
  let part: CagePart = 'point', items: number[] = [], itemWeights: number[] = [];
  // Soft selection (cage-soft.ts): on, the points within the reach of what is chosen move with it, by their weights.
  // Their targets come after the chosen points' in `points`, marked `selectionSoft`. `softOf`: each such point's
  // weight; `softFor`: the record and the grid those weights were measured on (measured again when either changes).
  let soft: SoftSettings = { on: false, reach: 0, curve: 'smooth', field: true };
  let softOf = new Map<number, number>(), softFor: { record: unknown; built: unknown } | null = null;
  // Symmetry: whether it is on, and across which plane; and the twins there, for the record last asked about. A gesture, a
  // pull and a slide keep the twins they began with (`mirrorNow`): none of their poses is judged anew. `lit`: those by
  // which the handles were marked last.
  let symmetry: { on: boolean; axis: CageAxis } = { on: false, axis: 'x' };
  let mirrored: { record: CageRecord; mirror: CageMirror } | null = null, twinned: { mirror: CageMirror; cells: object; part: CagePart; of: ArrayLike<number> } | null = null, litBy: CageMirror | null = null;
  /** What is said of a tool, or a pull, whose Cage is no longer the one selected when its answer comes. */
  const LET_GO = 'The Cage was let go of meanwhile, so nothing was done';
  /** What the footer says while a tool or a pull is at work, or is waited for by the next: once that is let go of, none of it
   * is true any longer. */
  const AT_WORK = /· (Working|Another tool is still at work|The last pull is still being made)$/;
  type Leading = { mirror: CageMirror; alone: ReadonlySet<number>; level: ReadonlySet<number>; met: ReadonlySet<number> };
  function mirrorNow(object: THREE.Mesh): CageMirror | null {
    if (gesture?.owner === object) return gesture.pull?.put ? gesture.pull.put.mirror : gesture.mirror;
    if (slide?.object === object && slide.mirror !== undefined) return slide.mirror;
    if (!symmetry.on) return null;
    const record = object.userData.cage as CageRecord;
    if (mirrored?.record !== record || mirrored.mirror.axis !== symmetry.axis) mirrored = { record, mirror: cageMirror(record, symmetry.axis) };
    return mirrored.mirror;
  }
  /** The twin of each part of the kind picked, by number, -1 for none; nothing while Symmetry is off. */
  function twinParts(object: THREE.Mesh, mirror = mirrorNow(object)): ArrayLike<number> | null {
    const record = object.userData.cage as CageRecord;
    if (!mirror) return null;
    if (twinned?.mirror !== mirror || twinned.cells !== record.cells || twinned.part !== part) twinned = { mirror, cells: record.cells, part, of: cageTwinParts(record, part, mirror.twins) };
    return twinned.of;
  }
  /** The twins of `list`, of the parts picked, that are not in it themselves. (Where one of two points is pinned neither
   * moves the other, cageMirrored: it is not lit.) */
  function twinsOf(object: THREE.Mesh, list: readonly number[]): number[] {
    const of = twinParts(object), pinned = heldPoints(object);
    return of ? list.flatMap(item => of[item] >= 0 && !list.includes(of[item]) && !pinned.has(item) && !pinned.has(of[item]) ? [of[item]] : []) : [];
  }
  /** The one of `list` that `item`, not in it itself, is lit as the twin of; or -1. */
  function twinIn(object: THREE.Mesh, item: number, list: readonly number[] = chosen()): number {
    const twin = twinParts(object)?.[item] ?? -1, pinned = heldPoints(object);
    return twin >= 0 && !list.includes(item) && list.includes(twin) && !pinned.has(item) && !pinned.has(twin) ? twin : -1;
  }
  /** The pinned points, where points are picked. (An edge or a face moves by those of its points that are not, and the tools
   * work on it all the same.) */
  const heldPoints = (object: THREE.Mesh): ReadonlySet<number> => part === 'point' ? pinnedPoints(object.userData.cage as CageRecord) : new Set();
  /** `item` and its twin, which goes out of a choice with it: by that it would still be lit, or, of two pinned points, the one
   * left would go over to it (pick). */
  function bothOf(object: THREE.Mesh, item: number): number[] {
    const twin = twinParts(object)?.[item] ?? -1;
    return twin >= 0 && twin !== item ? [item, twin] : [item];
  }
  /** `item` taken out of a choice, `list` and its `weights`; and its twin with it. */
  function without(object: THREE.Mesh, item: number, list: number[], weights: number[]) {
    for (const each of bothOf(object, item)) { const at = list.indexOf(each); if (at >= 0) { list.splice(at, 1); weights.splice(at, 1); } }
  }
  /** The hand takes hold of `item`, one that is chosen or lit as the twin of one: with Symmetry it is the part chosen last
   * from here, so that the choice comes together on its side (pick), and the gizmo is the hand's on that side too. (Where the two
   * lie in one place, brought together in the middle, a press tells nothing of the side: it is the one that is chosen.) */
  function grasp(object: THREE.Mesh, item: number) {
    const of = twinParts(object); if (!of || of[item] === item) return;
    const list = chosen(), at = list.includes(item) ? list.indexOf(item) : list.indexOf(of[item]); if (at < 0) return;
    const record = object.userData.cage as CageRecord, { verts } = record, { twins } = mirrorNow(object)!;
    const one = of[item] >= 0 && cagePartPoints(record, part, item).every(id => verts[id].every((value, k) => Math.abs(value - verts[twins[id]][k]) < 1e-6)) ? list[at] : item;
    if (list[at] === one && at === list.length - 1) return;
    const weights = chosenWeights(), others = list.flatMap((_, i) => i === at ? [] : [i]);
    pick(object, [...others.map(i => list[i]), one], true, [...others, at].map(i => weights[i]));
  }
  /** What Symmetry makes of a move of the choice: the mirror; the points chosen that move `alone`, those of parts that
   * have no twin; and the `level` ones, those of parts that lie across the plane, which stay there also while something
   * chosen beside them leads. Nothing where none has a twin. (What is lit on the other side is what moves there: a face of
   * which three corners have a twin and one has none would leave the other side's torn. And so would one that reaches over the
   * middle and has no twin, if the hand took the corners along that it has in common with what is lit there: `met`, which go
   * as the lit part does, but for a number typed.) */
  function leading(object: THREE.Mesh): Leading | null {
    const mirror = mirrorNow(object), of = twinParts(object), record = object.userData.cage as CageRecord;
    if (!mirror || !of) return null;
    const points = (which: (item: number) => boolean) => new Set(chosen().filter(which).flatMap(item => cagePartPoints(record, part, item)));
    const across = points(item => of[item] === item), sided = points(item => of[item] >= 0 && of[item] !== item), rest = [...points(item => of[item] < 0)].filter(id => !across.has(id) && !sided.has(id));
    const met = new Set(rest.filter(id => sided.has(mirror.twins[id])));
    return across.size + sided.size ? { mirror, alone: new Set(rest.filter(id => !met.has(id))), level: new Set([...across].filter(id => !sided.has(id))), met } : null;
  }
  /** What the mirror does to a place in the world. */
  function reflection(object: THREE.Mesh, { axis, at }: CageMirror): THREE.Matrix4 {
    const over = CAGE_AXES.indexOf(axis), flat = new THREE.Vector3(1, 1, 1).setComponent(over, -1);
    return object.matrixWorld.clone().multiply(new THREE.Matrix4().makeScale(flat.x, flat.y, flat.z).setPosition(new THREE.Vector3().setComponent(over, 2 * at * CAGE_MM_PER_UNIT)))
      .multiply(object.matrixWorld.clone().invert());
  }
  /** Symmetry switched on or off, or its plane chosen (the Inspector). Not while a gesture is under way. True if anything
   * changed. */
  function setSymmetry(patch: Partial<{ on: boolean; axis: CageAxis }>): boolean {
    if (slide) tools?.say('Symmetry stays as it is while a loop slides · Try again when that is done');
    if (gesture || drag || slide) return false;
    const object = getSelected(), next = { ...symmetry, ...patch };
    // (Switched on: across the plane it had last, unless another gives more of this Cage's points a twin.)
    if (next.on && !symmetry.on && !patch.axis && object) next.axis = cageAxisOf(object.userData.cage as CageRecord, symmetry.axis);
    if (next.on === symmetry.on && next.axis === symmetry.axis) return false;
    symmetry = next;
    // (The twins are lit, and a soft selection's weights measured as its moves now go: leavesField.)
    if (owner && owner === object) rechoose();
    const state = symmetryState();
    tools?.say(!symmetry.on ? 'Symmetry off · Only what you choose changes'
      : state && !state.twins ? `Symmetry across ${symmetry.axis.toUpperCase()} · This Cage's two sides are not alike there, so no ${part} has a twin${state.better ? ` · Across ${state.better.toUpperCase()} they are` : ''}`
      : `Symmetry across ${symmetry.axis.toUpperCase()} · What you do on one side is done on the other${state && state.twins < state.of ? `, where they are alike: ${state.twins} of ${state.of} ${part}s have a twin` : ''}${soft.on && soft.field !== false && tools?.fields ? ' · A soft move then moves the points themselves, and leaves no Field' : ''}`);
    tellRows();
    return true;
  }
  function symmetryState(): CageSymmetryState | null {
    const object = getSelected();
    if (!object) return null;
    // (A loop that slides on one side alone lights no twin, and the two sides are as alike as they were.)
    const record = object.userData.cage as CageRecord, mirror = slide?.object === object && slide.sides === 'alone' ? slide.whole : mirrorNow(object);
    const twins = mirror ? cageTwinned({ twins: twinParts(object, mirror)! }) : 0;
    // (Of the Cage as a gesture found it: its poses are not each looked through anew.)
    const better = mirror && !cageTwinned(mirror) ? betterAxis(gesture?.owner === object ? gesture.base : slide?.object === object ? slide.record : record, mirror.axis) : undefined;
    return { ...symmetry, part, twins, of: cagePartCount(record, part), ...(better ? { better } : {}) };
  }
  /** The axis across which a Cage is alike, but for a point here and there, where it is not across `axis`: looked for once
   * for each record. */
  let elsewhere: { record: CageRecord; axis: CageAxis; better?: CageAxis } | null = null;
  function betterAxis(record: CageRecord, axis: CageAxis): CageAxis | undefined {
    if (elsewhere?.record !== record || elsewhere.axis !== axis) {
      const found = cageAxisOf(record, axis);
      elsewhere = { record, axis, ...(found !== axis && cageTwinned(cageMirror(record, found)) >= .75 * record.verts.length ? { better: found } : {}) };
    }
    return elsewhere.better;
  }
  /** The Inspector's rows of soft selection and Symmetry, told how things stand. */
  function tellRows() {
    const any = !!getSelected();
    tools?.showSoft?.(any ? { ...soft, carried: owner === getSelected() ? softOf.size : 0, ...(symmetry.on ? { mirrored: true } : {}) } : null);
    tools?.showSymmetry?.(any ? symmetryState() : null);
  }
  // `softHeart`: the stretches of what is chosen that the weights were measured from (their ends are chosen points).
  // The display tints the clay by the same measure (soft-tint.ts): `tell` hands it the stretches where the chosen
  // points' targets now are, so the gradient follows a drag, and asks the page for a frame when they have changed.
  let softHeart: SoftCore[] = [];
  function tellTint() {
    // (A soft Field that is selected shows its own reach on its Cage: the page says so, cage-fields.ts.)
    const field = tools?.fieldTint?.() ?? null;
    // (Nothing asked and nothing held: nothing to do, at every frame of every Cage shown.)
    if (!soft.on && !softTint.tint && !field) return;
    const object = getSelected(), on = soft.on && !gesture?.pull && !!owner && owner === object && softHeart.length > 0 && !overlay.hidden;
    const at = new Map<number, THREE.Vector3>();
    if (on) for (const point of firm()) at.set(point.userData.cagePoint as number, point.position);
    // (A side that two chosen faces share is one stretch, at the heavier weight: the display holds only so many.)
    const once = new Map<string, SoftCore>();
    if (on) for (const stretch of softHeart) {
      const key = `${Math.min(stretch.a, stretch.b)} ${Math.max(stretch.a, stretch.b)}`, had = once.get(key);
      if (!had || had.weight < stretch.weight) once.set(key, stretch);
    }
    // (With Symmetry, those of the other side as well, where the hand's are mirrored.)
    const leads = on ? leading(object!) : null, across = leads ? reflection(object!, leads.mirror) : null;
    const twin = (id: number) => { const other = leads?.mirror.twins[id] ?? -1; return other >= 0 && !leads!.alone.has(id) && !leads!.alone.has(other) ? other : -1; };
    const stretches = on ? softStretches([...once.values()].flatMap(({ a, b, weight }) => {
      if (!at.has(a) || !at.has(b)) return [];
      const ends = [at.get(a)!, at.get(b)!], [c, d] = [twin(a), twin(b)], told = ([one, other]: THREE.Vector3[]) => ({ a: one.toArray(), b: other.toArray(), weight });
      return c >= 0 && d >= 0 && !once.has(`${Math.min(c, d)} ${Math.max(c, d)}`) ? [told(ends), told(ends.map(end => end.clone().applyMatrix4(across!)))] : [told(ends)];
    })) : null;
    // (Along the cage: how much each of its points moves, spread over the clay as it is drawn, cage-tint.ts.)
    const along = on && !!soft.along, shown = along ? places(object!) : [], moving = new Map(points.map(point => [point.userData.cagePoint as number, point]));
    const heavy = (point: THREE.Mesh | undefined) => point ? point.userData.selectionWeight as number ?? 1 : 0;
    const grid = along ? cageTintGrid(object!, (object!.userData.cage as CageRecord).verts.map((_, id) => {
      const point = moving.get(id), other = moving.get(twin(id));
      if (heavy(other) > heavy(point)) return { at: other!.position.clone().applyMatrix4(across!).toArray(), weight: heavy(other) };
      return { at: (point?.position ?? targetPlace(object!, id, shown)).toArray(), weight: heavy(point) };
    }), softReach(soft.reach), soft.curve) : null;
    const was = softTint.tint, now = along ? grid && { object: object!, stretches: new Float32Array(0), reach: softReach(soft.reach), curve: SOFT_CURVE_INDEX[soft.curve], grid, look: strengthLook() } : stretches?.length ? { object: object!, stretches, reach: softReach(soft.reach), curve: SOFT_CURVE_INDEX[soft.curve], look: strengthLook() } : field;
    const same = !was || !now ? was === now : was.object === now.object && was.reach === now.reach && was.curve === now.curve && was.look === now.look
      && was.grid === now.grid && was.stretches.length === now.stretches.length && was.stretches.every((value, i) => value === now.stretches[i])
      && (was.shares === now.shares || !!was.shares && !!now.shares && was.shares.size === now.shares.size && [...now.shares].every(([shape, share]) => was.shares!.get(shape) === share));
    if (!same) { softTint.tint = now; tools?.tinted?.(); }
  }
  // (How the display had it in the frame drawn last, on the overlay: a browser test waits on it.)
  softTint.told = () => { overlay.dataset.softTint = softTint.shown; };
  const isSoft = (point: THREE.Mesh) => point.userData.selectionSoft === true;
  const firm = () => points.filter(point => !isSoft(point));
  // Points on surface (the Inspector's switch): the points where the surface has them, else the control cage.
  let onSurface = true;
  // A gesture under way on the points (the gizmo's, or a point dragged): where it began.
  // A gesture on the points. `record` is the form as it began (the Cage's record with its Fields' moves in it), which
  // the handles' places are read from; `base` the Cage's own record and `fields` the Fields over it. `core` and
  // `centre`: what was chosen, in the world, for a Field this gesture may leave; `left`: that Field as it stands.
  // `mirror` and `side`: Symmetry, as the gesture began, and the side the hand is on (cage-symmetry.ts cageSide).
  type Left = { preview: CageFieldPreview; kind: SoftKind | null };
  type Gesture = CageGestureStart & { owner: THREE.Mesh; base: CageRecord; fields: CageField[]; core: number[]; ends: number[]; centre: THREE.Vector3; made: object; joined: object;
    join: Kept | null; left: Left | null; cancelled: boolean; pull: Pull | null; mirror: CageMirror | null; side: 1 | -1 | 0; over: ReadonlySet<number> };
  let gesture: Gesture | null = null;
  // Chosen faces pulled with Shift held. `opening`: new cells for them with no depth yet (cage-tools.ts, `open`), asked of
  // the helper ahead of the pull, as Shift goes down, for one record and one choice; `opened`: its new points, each with
  // its first step as the form has it. `asked`: the faces chosen, and with Symmetry (`mirror`) their twins. `held`: the pull
  // the gesture that begins now is to be.
  type Opening = { object: THREE.Mesh; record: CageRecord; form: CageRecord; mirror: CageMirror | null; asked: number[]; edited?: CageEdited; opened?: CageOpened[]; refused?: string };
  let opening: Opening | null = null, held: CagePullHeld | null = null;
  // `put`: the opened cage in the Cage's place, with its form, the Fields over it and what puts the Fields back; none
  // while nothing is pulled; `mirror`, its Symmetry, and `side`, the gesture's. `hand`: what the hand has come to, where
  // that is anything. `amount`: an Inset's border. `refused`: why nothing comes of it, once said.
  type Pull = CagePullHeld & { opening: Opening | null; items: number[]; weights: number[]; side: 1 | -1 | 0; put: { base: CageRecord; form: CageRecord; fields: CageField[]; mirror: CageMirror | null; back: () => void } | null; amount: number; hand?: Hand; refused?: string };
  type Hand = { now: { at: THREE.Vector3; linear?: THREE.Matrix3 }[]; grown: number } | { out: number };
  // A pull let go before its cells had come: made as they come, in an Undo step of its own. `stood`: where the Cage stood.
  let late: { opening: Opening; pull: Pull; handles: Gesture['handles']; hand: Hand; stood: THREE.Matrix4 } | null = null;
  // The Field the last soft move left, and all that must still be as it was for the next nudge to join it (the
  // owner's rule: the same selection, reach and falloff, the same kind of move, nothing else done in between).
  type Kept = { field: THREE.Mesh; owner: THREE.Mesh; base: CageRecord; chosen: string; reach: number; curve: string; data: FieldData; matrix: THREE.Matrix4; kind: SoftKind };
  let kept: Kept | null = null;
  const chosenKey = () => `${part}:${chosen().join(',')}:${chosenWeights().join(',')}`;
  // (With Symmetry on, the points themselves: a Field holds one side's move.)
  const leavesField = () => soft.on && soft.field !== false && !!tools?.fields && !symmetry.on;
  const raycaster = new THREE.Raycaster(), pointer = new THREE.Vector2();
  let redraw = () => {};
  // A handle dragged in the view's plane (`plane`), or a face pulled by itself (`pull`: by its handle or its clay, from
  // where it was pressed there; `along`: how far a place of the pointer pulls it). `click`: what a press let go of
  // before it was a drag does. `first`: what is done as it becomes one.
  type Drag = { object: THREE.Mesh; id: number; x: number; y: number; started: boolean; click?: () => void; first?: () => void }
    & ({ button: HTMLButtonElement; plane: THREE.Plane; start: THREE.Vector3; positions: THREE.Vector3[]; index: number; pull?: undefined }
      | { button?: undefined; pull: { face: number; at: THREE.Vector3; along?: (event: PointerEvent) => number; out: number; far: number } });
  let drag: Drag | null = null;
  // A press with Shift on a chosen face's clay that may yet be dragged on, and the pointer whose press became a pull,
  // until it is let go: the end of that press is not a click on the view.
  let armed: { event: PointerEvent; object: THREE.Mesh; face: number; at: THREE.Vector3 } | null = null, spent: number | null = null;
  // Points on one spot share the nearest one's handle (as a Lattice's do): keyed by that handle's point.
  let stacks = new Map<number, number[]>();
  // (A handle for each point, edge and face, made as first shown: those of the part picked show.)
  const pools: Record<CagePart, HTMLButtonElement[]> = { point: [], edge: [], face: [] };
  let buttons = pools.point;
  const lines: SVGLineElement[] = [], curves: SVGPolylineElement[] = [], fills: SVGPolygonElement[] = [], cuts: SVGPolylineElement[] = [];

  /** Where each of the Cage's points shows, in the world, as the grid it shows has them; and whether it faces the
   * view there (a point on the far side of the form is not offered). Null for a point with no place on the surface. */
  type Place = { at: THREE.Vector3 | null; facing: boolean };
  function places(object: THREE.Mesh): Place[] {
    object.updateWorldMatrix(true, false);
    // (The form's points: the Cage's own, moved by the Fields that stand under it.)
    const record = cageForm(object), count = record.verts.length, built = onSurface ? cageBuilt(object) : undefined;
    const controls = () => record.verts.map((_, id) => ({ at: cagePointWorld(object, record, id), facing: true }));
    if (!built || built.points.length !== 3 * count) return controls();
    const { points: surface, normals } = built;
    // (A cage folded flat has no surface: its control points stay editable, as the lab keeps them.)
    if (!surface.some(Number.isFinite)) return controls();
    const placed = seat(object);
    return record.verts.map((_, id) => placed(surface, 3 * id, normals, 3 * id));
  }
  /** A place on `object`'s surface, from the helper's millimetres to the world, and whether the form faces the view
   * there, by the way out of it: none for a place the surface does not have. */
  function seat(object: THREE.Mesh) {
    const camera = getCamera(); camera.updateMatrixWorld();
    const eye = new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld), look = camera.getWorldDirection(new THREE.Vector3());
    const perspective = (camera as THREE.PerspectiveCamera).isPerspectiveCamera;
    const turn = new THREE.Matrix3().getNormalMatrix(object.matrixWorld);
    return (surface: Float32Array, i: number, normals: Float32Array, n: number): Place => {
      if (!Number.isFinite(surface[i])) return { at: null, facing: false };
      const at = new THREE.Vector3(surface[i], surface[i + 1], surface[i + 2]).applyMatrix4(object.matrixWorld);
      const way = new THREE.Vector3(normals[n], normals[n + 1], normals[n + 2]).applyMatrix3(turn);
      const toward = perspective ? eye.clone().sub(at) : look.clone().negate();
      return { at, facing: !(way.lengthSq() > 0) || way.dot(toward) > 0 };
    };
  }
  /** The outer edges' and faces' places the grid `object` shows carries, where the points show on the surface and it
   * carries them for this cage (a grid from before an edit of its cells, or a stand-in's, carries none). */
  function laidParts(object: THREE.Mesh) {
    const record = object.userData.cage as CageRecord, built = onSurface ? cageBuilt(object) : undefined, laid = built?.parts;
    if (!built || !laid || built.points.length !== 3 * record.verts.length || !built.points.some(Number.isFinite)) return undefined;
    const edges = cageOuterEdges(record).length, faces = cagePartCount(record, 'face');
    return laid.along >= 2 && laid.edges.length === 3 * laid.along * edges && laid.edgeNormals.length === 3 * edges && laid.faces.length === 3 * faces
      && laid.faceNormals.length === 3 * faces ? laid : undefined;
  }
  /** Where the eye is in the object's own space, with 1 behind it, or the way to one that is far off, with 0. */
  function eyeIn(object: THREE.Mesh, camera: THREE.Camera): [number, number, number, number] | undefined {
    if (Math.abs(object.matrixWorld.determinant()) < 1e-12) return undefined;
    const near = (camera as THREE.PerspectiveCamera).isPerspectiveCamera ? 1 : 0;
    const eye = new THREE.Vector4(0, 0, 1 - near, near).applyMatrix4(camera.matrixWorld).applyMatrix4(object.matrixWorld.clone().invert());
    return [eye.x, eye.y, eye.z, near];
  }
  /** Where each handle of the part picked shows, as `places` says it for points: an edge's and a face's at its middle,
   * on the surface where the grid has it, else midway between its control points. */
  function handlePlaces(object: THREE.Mesh): Place[] {
    if (part === 'point') return places(object);
    object.updateWorldMatrix(true, false);
    const record = cageForm(object), count = cagePartCount(record, part), laid = laidParts(object);
    if (laid) {
      const placed = seat(object), middle = laid.along >> 1;
      return Array.from({ length: count }, (_, item) => part === 'edge' ? placed(laid.edges, 3 * (laid.along * item + middle), laid.edgeNormals, 3 * item)
        : placed(laid.faces, 3 * item, laid.faceNormals, 3 * item));
    }
    return Array.from({ length: count }, (_, item) => {
      const ids = cagePartPoints(record, part, item), at = new THREE.Vector3();
      for (const id of ids) at.add(cagePointWorld(object, record, id));
      return { at: at.divideScalar(ids.length), facing: true };
    });
  }
  /** What is chosen of the part picked, and each one's weight: points by their numbers, edges and faces by theirs. */
  const chosen = () => part === 'point' ? firm().map(point => point.userData.cagePoint as number) : [...items];
  const chosenWeights = () => part === 'point' ? firm().map(point => (point.userData.selectionWeight ?? 1) as number) : [...itemWeights];
  /** Where a selected point's target goes: its place on the surface, or else its control point. */
  function targetPlace(object: THREE.Mesh, id: number, shown = places(object)) {
    return shown[id]?.at ?? cagePointWorld(object, cageForm(object), id);
  }
  /** Each handle of the part picked shows whether it is chosen and by what weight, which was chosen last, and by how much
   * it is carried along (soft selection): a point by its own weight, an edge or a face by the mean of its points', those
   * chosen (`whole`) counting whole. */
  function mark(object: THREE.Mesh | null, whole: ReadonlySet<number>) {
    const picked = chosen(), weights = chosenWeights(), active = picked[picked.length - 1];
    const weighed = new Map(picked.map((index, i) => [index, weights[i]])), record = object?.userData.cage as CageRecord | undefined;
    // (With Symmetry the twins of what is chosen are lit as well, and what is carried along on one side is on the other.)
    const leads = object && leading(object), lit = new Set(object ? twinsOf(object, picked) : []);
    litBy = object && mirrorNow(object);
    // (While faces are pulled nothing is carried along.)
    const soft = softOf.size > 0 && !gesture?.pull, share = (id: number) => whole.has(id) ? 1 : softOf.get(id) ?? 0;
    const mirrored = (id: number) => leads && leads.mirror.twins[id] >= 0 && !leads.alone.has(id) && !leads.alone.has(leads.mirror.twins[id]) ? share(leads.mirror.twins[id]) : 0;
    const carriedAt = (index: number) => {
      if (!soft || !record || weighed.has(index) || lit.has(index)) return 0;
      const of = cagePartPoints(record, part, index);
      return of.length ? of.reduce((sum, id) => sum + Math.max(share(id), mirrored(id)), 0) / of.length : 0;
    };
    buttons.forEach((button, index) => {
      const carried = carriedAt(index);
      setAttribute(button, 'aria-pressed', String(weighed.has(index)));
      setProperty(button.dataset, 'active', String(index === active));
      setProperty(button.dataset, 'twin', String(lit.has(index)));
      setProperty(button.dataset, 'soft', String(carried > 0));
      button.style.setProperty('--selection-weight', String(weighed.get(index) ?? carried));
    });
    overlay.dataset.selectedPoints = String(points.length - softOf.size);
    overlay.dataset.softPoints = String(softOf.size);
    overlay.dataset.selectedParts = String(picked.length);
  }
  /** The handles marked again as things stand. */
  const remark = (object: THREE.Mesh) => mark(object, new Set(firm().map(point => point.userData.cagePoint as number)));
  function choose(object: THREE.Mesh | null, indices: number[], notify = true, weights?: number[]) {
    owner = object;
    const count = object ? (object.userData.cage as CageRecord).verts.length : 0;
    const ids = [...new Set(indices)].filter(i => Number.isInteger(i) && i >= 0 && i < count);
    const shown = object ? places(object) : [];
    const orientation = object ? object.getWorldQuaternion(new THREE.Quaternion()).toArray() : [0, 0, 0, 1];
    const target = (id: number, weight: number, carried: boolean) => {
      const point = new THREE.Mesh(geometry, material);
      point.name = `Cage point ${id + 1}`;
      point.userData.cagePoint = id;
      point.userData.componentOrientation = orientation;
      // (What the Inspector and the selection bar call what is chosen, cage-parts.ts cageChosenLabel: edges or faces;
      // and, under a soft selection, the points chosen, not all that move.)
      if (part !== 'point') point.userData.cageChosen = { part, count: items.length };
      else if (soft.on) point.userData.cageChosen = { part, count: ids.length };
      point.userData.selectionWeight = weight;
      if (carried) point.userData.selectionSoft = true;
      point.position.copy(targetPlace(object!, id, shown));
      return point;
    };
    points = object ? ids.map(id => target(id, weights?.[indices.indexOf(id)] ?? 1, false)) : [];
    if (part === 'point' || !object) { items = []; itemWeights = []; }
    // The points carried along (soft selection): measured between the places the points show at, from the chosen
    // points themselves, or the chosen edges' and faces' own stretches.
    softOf = new Map(); softFor = null; softHeart = [];
    if (object && soft.on && ids.length) {
      const record = object.userData.cage as CageRecord;
      const core = part === 'point' ? softCore(ids.map(id => [id]), points.map(point => point.userData.selectionWeight as number))
        : softCore(items.map(item => cagePartPoints(record, part, item)), itemWeights);
      softHeart = core;
      // (Where a move leaves a Field, the weights are the Field's own: measured between the points' own places. Where
      // the points themselves move, between the places they show at.)
      const form = cageForm(object), own = leavesField();
      const carried = softPoints(record.verts.map((_, id) => (own ? cagePointWorld(object, form, id) : targetPlace(object, id, shown)).toArray()), core, new Set(ids), soft, pinnedPoints(record), cageLinks(record));
      carried.ids.forEach((id, i) => { softOf.set(id, carried.weights[i]); points.push(target(id, carried.weights[i], true)); });
      softFor = { record: cageForm(object), built: cageBuilt(object) };
    }
    mark(object, new Set(ids));
    if (notify) onSelectionChange();
  }
  /** Chooses `list` of the part picked: points themselves, or edges or faces, whose points then move (each point's
   * weight the most any of its parts has). With Symmetry on one side, that of the one chosen last. */
  function pick(object: THREE.Mesh | null, list: number[], notify = true, weights?: number[]) {
    if (!object) { choose(null, [], notify); return; }
    const record = object.userData.cage as CageRecord, count = cagePartCount(record, part), mirror = mirrorNow(object);
    const picked = [...new Set(list)].filter(item => Number.isInteger(item) && item >= 0 && item < count), shares = picked.map(item => weights?.[list.indexOf(item)] ?? 1);
    const sided = mirror ? cageOneSided(record, part, picked, mirror) : picked;
    if (part === 'point') { choose(object, sided, notify, shares); return; }
    items = sided; itemWeights = shares;
    const moved = cagePartsPoints(record, part, items, itemWeights);
    choose(object, moved.ids, notify, moved.weights);
  }
  /** The choice made again as it stands: the points a soft selection carries along are measured afresh. */
  function rechoose(notify = true) {
    if (!owner) return;
    const weights = chosenWeights();
    pick(owner, [...chosen()], notify, weights);
  }
  /** The reach a soft selection starts with on `object`: a share of the longest side of the box of its points. */
  function startingReach(object: THREE.Mesh | null): number {
    if (!object) return 10;
    const box = new THREE.Box3();
    cageForm(object).verts.forEach((_, id) => box.expandByPoint(cagePointWorld(object, cageForm(object), id)));
    const size = box.getSize(new THREE.Vector3());
    return softReach(SOFT_REACH_SHARE * Math.max(size.x, size.y, size.z), 10);
  }
  /** Soft selection switched, or its reach or curve set (the Inspector, B): what is chosen then carries the points
   * within its reach. Not while a gesture is under way. True if anything changed. */
  function setSoft({ strength, ...patch }: Partial<SoftSettings> & { strength?: number }, notify = true): boolean {
    if (gesture || drag || slide) return false;
    // (The strength is one for every soft selection, soft-strength.ts, and changes nothing of what is carried.)
    const stronger = strength !== undefined && setSoftStrength(strength), told = () => {
      if (stronger) { tools?.say(strengthWords()); tellRows(); redraw(); }
      return stronger;
    };
    const next: SoftSettings = { ...soft, ...patch };
    next.reach = next.reach > 0 ? softReach(next.reach, soft.reach) : 0;
    if (next.on && !(next.reach > 0)) next.reach = startingReach(getSelected());
    next.field = next.field !== false; next.along = next.along === true;
    if (next.on === soft.on && next.reach === soft.reach && next.curve === soft.curve && next.field === soft.field && next.along === !!soft.along) return told();
    const leaves = next.field !== soft.field, way = next.along !== !!soft.along;
    soft = next;
    if (owner && owner === getSelected()) rechoose(notify);
    const any = owner === getSelected() && points.length > 0;
    tools?.say(!soft.on ? 'Soft selection off · Only what is chosen moves'
      : leaves ? soft.field ? 'Soft selection · A move leaves a Field under the Cage, which holds it: the points stay where they were' : 'Soft selection · A move moves the points themselves, and leaves nothing behind'
      : way ? soft.along ? 'Soft selection · Surface: the reach goes along the form, so one finger moves and not the one beside it' : 'Soft selection · Volume: the reach goes straight through space, whatever lies between'
      : any ? `Soft selection · Reach ${softSaid(soft.reach)} mm${strengthSaid()} · ${softOf.size} more point${softOf.size === 1 ? '' : 's'} move${softOf.size === 1 ? 's' : ''} with what is chosen · B switches it off, B held and dragged sets the reach, up and down the strength`
      : `Soft selection · Reach ${softSaid(soft.reach)} mm${strengthSaid()} · Choose points, edges or faces: those near them will move too · B switches it off`);
    // (The Inspector's row, whatever is chosen: with nothing chosen the page is not told of a new choice.)
    tellRows();
    return true;
  }
  const softSaid = (reach: number) => reach >= 100 ? reach.toFixed(0) : reach >= 10 ? reach.toFixed(1) : reach.toFixed(2);
  /** Points, edges or faces picked from now: what was chosen is let go, as the lab lets it go. */
  function setPart(next: CagePart, notify = true) {
    if (next === part || !CAGE_PARTS.includes(next)) return;
    finish(true);
    for (const button of buttons) setProperty(button, 'hidden', true);
    items = []; itemWeights = [];
    part = next; buttons = pools[next];
    overlay.dataset.part = next;
    overlay.setAttribute('aria-label', `Cage ${next}s`);
    // (Of the Cage selected now: after an Undo the one that owned the choice is the scene's no longer.)
    choose(owner && owner === getSelected() ? owner : null, [], notify);
  }
  /** Puts the targets where their points now show, when no gesture holds them: true if any moved. */
  function reseat(object: THREE.Mesh): boolean {
    if (gesture || drag || !points.length) return false;
    const shown = places(object);
    let moved = false;
    for (const point of points) {
      const at = targetPlace(object, point.userData.cagePoint as number, shown);
      if (point.position.distanceToSquared(at) > 1e-18 || !point.matrixAutoUpdate || point.scale.x !== 1 || point.scale.y !== 1 || point.scale.z !== 1
        || point.quaternion.w !== 1) {
        point.position.copy(at); point.quaternion.identity(); point.scale.setScalar(1); point.matrixAutoUpdate = true; point.updateMatrix();
        moved = true;
      }
    }
    return moved;
  }
  function ray(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect();
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2);
    const camera = getCamera(); camera.updateMatrixWorld();
    raycaster.setFromCamera(pointer, camera);
    return raycaster.ray;
  }
  // A soft Field dragged by the gizmo (the Field is selected, not its Cage): its Cage is drawn as a drag draws it,
  // light while it moves and sharp when let go (cage-volumes.ts), since every pose of the Field is a new form.
  let fieldDrag: THREE.Mesh | null = null;
  function begin() {
    const object = owner, pulls = held;
    held = null;
    const under = !getSelected() && !fieldDrag ? tools?.fieldTint?.()?.object as THREE.Mesh | undefined : undefined;
    // (A soft spot's tint is of a shape that is no Cage: soft-spot.ts.)
    if (under && isCage(under)) {
      const rect = canvas.getBoundingClientRect();
      fieldDrag = under;
      startCageDrag(under, cagePreviewPixel(under, getCamera(), rect.width, rect.height));
    }
    // (A slide has the step to itself: it moves no handle, so no gesture is begun under it.)
    if (!object || gesture || slide || !points.length || object !== getSelected()) return;
    object.updateWorldMatrix(true, false);
    const base = object.userData.cage as CageRecord, record = cageForm(object);
    // (The gizmo's turn and scale are read from the targets: each starts unturned, at scale 1.)
    for (const point of points) { point.quaternion.identity(); point.scale.setScalar(1); point.matrixAutoUpdate = true; point.updateMatrix(); }
    // What is chosen, where the form has its points now: the stretches a Field left by this gesture will measure
    // from. (The points' own places, not where their handles show on the surface: a Field moves the cage's points,
    // and a chosen point must lie on what was chosen to move whole.)
    const at = new Map(firm().map(point => [point.userData.cagePoint as number, cagePointWorld(object, record, point.userData.cagePoint as number)]));
    const core = softHeart.flatMap(({ a, b, weight }) => at.has(a) && at.has(b) ? [...at.get(a)!.toArray(), ...at.get(b)!.toArray(), weight] : []);
    const ends = softHeart.flatMap(({ a, b }) => at.has(a) && at.has(b) ? [a, b] : []);
    const centre = [...at.values()].reduce((sum, place) => sum.add(place), new THREE.Vector3()).divideScalar(Math.max(1, at.size));
    const join = kept && kept.owner === object && kept.base === base && kept.chosen === chosenKey() && kept.reach === soft.reach && kept.curve === soft.curve && !!kept.data.soft?.along === !!soft.along
      && kept.field.userData.field === kept.data && kept.field.matrixWorld.equals(kept.matrix) && cageFieldsOf(object).at(-1) === kept.field ? kept : null;
    // (Nothing of the scene changes here: the page's Undo step looks at it after this.)
    // (With Symmetry: the hand is on the side of what was chosen last, or taken hold of since: grasp.)
    const mirror = mirrorNow(object), side = mirror ? cageSide(base, part, chosen(), mirror) : 0;
    // (One let go before its cells came, of a Cage that is no longer there as it was, as after an Undo: it cannot be made.)
    if (late && (late.opening.object !== object || late.opening.record !== base)) { late = null; tools!.say('Extrude · The Cage changed meanwhile, so nothing was done · Try again', AT_WORK); }
    const pull: Pull | null = pulls && tools && part === 'face' && items.length ? { ...pulls, items: [...items], weights: [...itemWeights], side, put: null, amount: 0, opening: working || late || pulls.way === 'scale' ? null : openAhead(true),
      ...(working || late ? { refused: working ? 'Another tool is still at work' : 'The last pull is still being made' } : {}) } : null;
    gesture = { owner: object, record, base, fields: cageFieldsActing(object).fields, core, ends, centre, made: {}, joined: {}, join, left: null, cancelled: false, pull, mirror, side, over: beyond(object, mirror, side), handles: points.map(point => {
      const id = point.userData.cagePoint as number;
      return { id, handle: point.position.clone(), point: cagePointWorld(object, record, id), weight: THREE.MathUtils.clamp(point.userData.selectionWeight ?? 1, 0, 1), soft: isSoft(point) };
    }) };
    const rect = canvas.getBoundingClientRect();
    startCageDrag(object, cagePreviewPixel(object, getCamera(), rect.width, rect.height));
    if (!pull) return;
    mark(object, new Set());
    if (pull.refused) tools!.say(`${pullName(pull)} · ${pull.refused}`);
    // (Whether these faces can be inset at all goes by how they lie to each other, not by the border: asked now, so that
    // one that cannot be is said while the hand is at it, and no lines are drawn for it.)
    else if (pull.way === 'scale') tools!.edit(base, cageEditOf(base, 'inset', [...pull.items, ...twinsOf(object, pull.items)])).catch(error => {
      if (gesture?.pull !== pull || gesture.cancelled) return;
      pull.refused = cageRefusalWords(error instanceof Error ? error.message : String(error)); pull.amount = 0;
      tools!.say(`Inset · ${pull.refused}`); redraw();
    });
  }
  function apply() {
    // (After Escape the page lays the points out once more, back where they began, and then ends the gesture:
    // nothing is made of that. A turn's memory would read the unturned points as the whole turn nearest it.)
    if (!gesture || gesture.cancelled || gesture.owner !== owner || !owner) return;
    if (gesture.pull) { pullOn(gesture, gesture.pull); return; }
    // (The form the hand asks for: the gesture began from the form, so this is where each point should show.)
    const next = movedCage(owner, gesture, handed(gesture, points.map(standing)));
    // A soft move kept as a Field: the Cage's own record stays, and the Field, shown before it is kept, makes the form.
    const left = leavesField() ? leaving() : null;
    previewCageField(owner, left?.preview ?? null);
    gesture.left = left;
    // Else the points themselves move: under Fields, each to the place that then shows where the hand put it.
    const moved = left || next === gesture.record ? gesture.base : !gesture.fields.length ? next
      : cageBaseUnder(gesture.base, gesture.fields, new Map(next.verts.flatMap((place, id) => place !== gesture!.record.verts[id] ? [[id, place] as [number, [number, number, number]]] : [])));
    const leads = left ? null : leading(owner), made = leads ? cageMirrored(gesture.base, moved, leads.mirror, sharesOf(gesture, leads), gesture.side, leads.level) : moved;
    if (made !== owner.userData.cage) owner.userData.cage = made;
  }
  /** The points that Symmetry has go as the hand's mirror image though no twin leads them (`handed`): on the other side from
   * the hand, those of a chosen part that has no twin (cageStrays), and those that a soft selection carries along. None where
   * nothing chosen has a twin: all of it then goes with the hand. */
  function beyond(object: THREE.Mesh, mirror: CageMirror | null, side: 1 | -1 | 0): ReadonlySet<number> {
    const record = object.userData.cage as CageRecord, of = mirror && side ? twinParts(object, mirror) : null;
    if (!mirror || !of || !chosen().some(item => of[item] >= 0 && of[item] !== item)) return new Set();
    const strays = cageStrays(record, part, chosen(), mirror, side);
    const over = CAGE_AXES.indexOf(mirror.axis), rest = new Set(chosen().filter(item => !strays.includes(item)).flatMap(item => cagePartPoints(record, part, item)));
    const there = points.filter(isSoft).map(point => point.userData.cagePoint as number).filter(id => side * (record.verts[id][over] - mirror.at) < 0);
    return new Set([...strays.flatMap(item => cagePartPoints(record, part, item)).filter(id => !rest.has(id)), ...there]);
  }
  /** The targets as they stand (`now`), those of `over` where the hand's mirror image has them: its change as it is at the
   * place across from each, by the point's own share of it, taken back over. (A number typed is no one change: each target
   * goes to it, on whichever side.) */
  function handed({ owner: object, mirror, over, handles }: Gesture, now: Stand[]): Stand[] {
    // (Read from the chosen point that Paint gave the most: none may move whole.)
    const lead = handles.reduce((best, { soft: carried, weight }, i) => !carried && weight > (handles[best]?.weight ?? 0) ? i : best, -1);
    if (!mirror || !over.size || lead < 0) return now;
    const { handle: from, weight: most } = handles[lead], { at, linear } = now[lead], to = at.clone().sub(from).divideScalar(most).add(from), due = (place: THREE.Vector3) => place.clone().sub(from).applyMatrix3(linear).add(to);
    if (handles.some(({ handle, soft: carried, weight }, i) => !carried && now[i].at.distanceTo(handle.clone().lerp(due(handle), weight)) > 1e-6 * (1 + to.length()))) return now;
    const across = reflection(object, mirror), flip = new THREE.Matrix3().setFromMatrix4(across);
    return now.map((stand, i) => {
      const { id, handle, soft: carried, weight } = handles[i];
      if (!over.has(id)) return stand;
      const there = handle.clone().applyMatrix4(across), offset = there.clone().sub(handle), share = carried && weight < 1 ? turnShare(stand.linear, weight, turnMemory(handles[lead])) : null;
      const turned = share ? offset.clone().applyMatrix3(share).sub(offset) : offset.clone().applyMatrix3(stand.linear).sub(offset).multiplyScalar(weight);
      return { at: there.add(stand.at).sub(handle).add(turned).applyMatrix4(across), linear: flip.clone().multiply(stand.linear).multiply(flip) };
    });
  }
  /** How much of the hand's move each point takes in this gesture, below zero for one that moves `alone`. (A number typed
   * moves what is chosen and nothing else: a point only carried along that stands where it did has no part in it. And of a
   * point and its twin both chosen the hand has the one on its own side, whatever weights Paint gave the two; or, where a
   * number typed has brought both to one place along the axis, the one on that side: neither is to go through the other.) */
  function sharesOf({ owner: object, handles, base, side }: Gesture, { mirror, alone, met }: Leading) {
    const { axis, at, twins } = mirror, over = CAGE_AXES.indexOf(axis), ahead = cageAhead(base, mirror), had = new Set(handles.filter(handle => !handle.soft).map(({ id }) => id));
    const back = object.matrixWorld.clone().invert(), along = (place: THREE.Vector3) => place.clone().applyMatrix4(back).getComponent(over) / CAGE_MM_PER_UNIT - at, put = new Map(handles.map(({ id }, i) => [id, along(points[i].position)]));
    // (A number typed turns and scales nothing: a quarter turn of the two brings them to one place along the axis as well. And
    // the hand takes all that is chosen as far, from wherever each was: two that lay in one place are then in one place still.)
    const as = new Map(handles.map(({ id }, i) => [id, plain(points[i])]));
    const went = handles.flatMap(({ id, handle, weight, soft: carried }) => carried || !weight ? [] : [{ from: along(handle), by: (put.get(id)! - along(handle)) / weight }]);
    const dragged = went.some(({ from }) => Math.abs(from - went[0].from) > 1e-6) && went.every(({ by }) => Math.abs(by - went[0].by) < 1e-6);
    const typed = (id: number) => !dragged && as.get(id) && as.get(twins[id]) && Math.abs(put.get(id)! - put.get(twins[id])!) < 1e-6 ? Math.sign(put.get(id)!) : 0;
    const follows = (id: number) => had.has(id) && had.has(twins[id]) && (typed(id) || side) * ahead(id) < 0;
    const of = new Map(handles.map(({ id, handle, weight, soft: carried }, i) => {
      if (alone.has(id) || met.has(id) && typed(id)) return [id, -1];
      if (follows(id)) return [id, 0];
      return [id, carried && points[i].position.equals(handle) && as.get(id) ? 0 : weight];
    }));
    return (id: number) => of.get(id) ?? 0;
  }
  /** Whether a target is neither turned nor scaled. */
  const plain = ({ quaternion: { x, y, z }, scale }: THREE.Mesh) => !x && !y && !z && scale.x === 1 && scale.y === 1 && scale.z === 1;
  /** Where a target stands, and how the gizmo has turned and scaled it. */
  type Stand = { at: THREE.Vector3; linear: THREE.Matrix3 };
  const standing = (point: THREE.Mesh): Stand => { if (point.matrixAutoUpdate) point.updateMatrix(); return { at: point.position.clone(), linear: new THREE.Matrix3().setFromMatrix4(point.matrix) }; };
  const pullName = (pull: CagePullHeld) => CAGE_TOOLS[pull.way === 'scale' ? 'inset' : 'extrude'].name;
  /** New cells for the chosen faces, with no depth yet, asked of the cage helper: at once, where they were asked for ahead
   * (as Shift went down, or as the last pull ended). `afresh`: one refused before is asked again. `faces`: those that
   * are about to be pulled, where they are not the chosen ones. */
  function openAhead(afresh = false, faces: readonly number[] = items): Opening | null {
    const object = getSelected();
    if (!tools || !object || owner !== object || part !== 'face' || !faces.length || working || slide) return null;
    const record = object.userData.cage as CageRecord, form = cageForm(object), mirror = mirrorNow(object);
    // (With Symmetry in one order whichever side the choice is on: a twin pressed takes the choice over to its side.)
    const list = mirror ? [...faces, ...twinsOf(object, faces)].sort((a, b) => a - b) : [...faces];
    if (opening && opening.object === object && opening.record === record && opening.form === form && opening.mirror?.axis === mirror?.axis && !(afresh && opening.refused !== undefined)
      && opening.asked.length === list.length && opening.asked.every((item, i) => item === list[i])) return opening;
    const mine: Opening = opening = { object, record, form, mirror, asked: list }, open = () => ({ kind: 'open' as const, faces: list.map(item => [...cageOuterFaces(record)[item]]) });
    // (Under Fields the form's own first steps are asked for too: the hand has the form, and not the record.)
    const { edit } = tools, asked = [edit(record, open()), ...(form === record ? [] : [edit(form, open())])];
    Promise.all(asked).then(answers => { mine.edited = answers[0]; mine.opened = answers[answers.length - 1].opened ?? []; }, error => { mine.refused = cageRefusalWords(error instanceof Error ? error.message : String(error)); })
      .then(() => opensNow(mine));
    return mine;
  }
  /** The cells of `mine` have come, or were refused: the pull that waits for them goes on, or one let go meanwhile is made. */
  function opensNow(mine: Opening) {
    if (gesture?.pull?.opening === mine) { if (!gesture.cancelled) { apply(); onChange(); } return; }
    // (While the hand is at something else it waits: lateNow.)
    if (late?.opening !== mine || !mine.edited && mine.refused === undefined || gesture || drag) return;
    const { pull, handles, hand, stood } = late, object = mine.object;
    late = null;
    if (mine.refused !== undefined) { tools!.say(`Extrude · ${mine.refused}`); return; }
    if (getSelected() !== object) { tools!.say(`Extrude · ${LET_GO}`, AT_WORK); return; }
    object.updateWorldMatrix(true, false);
    if (object.userData.cage !== mine.record || !stood.equals(object.matrixWorld) || owner !== object || part !== 'face' || !canEdit() || tools!.editing?.()) { tools!.say('Extrude · The Cage changed or the page was busy meanwhile, so nothing was done · Try again'); return; }
    // (What is chosen by now stays chosen: of a face that was pulled its new end, whichever was chosen last and on whichever
    // side; any other by its points, as the new cells number the faces anew.)
    const { asked, edited } = mine, others = !items.length || items.some(item => !asked.includes(item)), weights = [...itemWeights];
    const since = items.map(item => asked.includes(item) ? edited!.chosen[asked.indexOf(item)] : cagePartPoints(mine.record, 'face', item));
    tools!.step(() => {
      pose(object, pull, handles, hand);
      const now = cageChosenAfter(object.userData.cage as CageRecord, { part: 'face', chosen: since });
      if (others) pick(object, now, true, weights); else { items = now; itemWeights = weights; pullChosen(object); }
    });
    if (others) tools!.say(`Extrude · ${asked.length} new cell${asked.length === 1 ? '' : 's'} pulled out · Ctrl+Z undoes`);
    redraw();
  }
  /** A pull let go before its cells came is made now that the hand is free again, if they have come meanwhile. (Once the
   * gesture that ends here has its own Undo step, and the gizmo has heard that it was let go: it holds the page until then.) */
  function lateNow() {
    if (late) { const { opening: waits } = late; setTimeout(() => opensNow(waits)); }
  }
  /** The opened cage in the Cage's place, as the hand has it; where the handles are then. */
  function pose(object: THREE.Mesh, pull: Pull, handles: Gesture['handles'], hand: Hand) {
    const { record, mirror, asked, edited, opened } = pull.opening!, cells = edited!.model;
    if (!pull.put) {
      const back = softFieldsKept(object);
      object.userData.cage = cells;
      softFieldsHold(object, record);
      pull.put = { base: cells, form: cageForm(object), fields: cageFieldsActing(object).fields, mirror: mirror && { ...mirror, twins: cageOpenedTwins(record, mirror.twins, asked, edited!) }, back };
      // (The end faces of those chosen: with Symmetry their twins' are there too.)
      const ends = cageChosenAfter(cells, edited!);
      items = pull.items.map(item => ends[asked.indexOf(item)]); itemWeights = [...pull.weights];
      mark(object, new Set());
    }
    const { base, form, fields } = pull.put, now = 'out' in hand ? pulledOut(object, opened!, handles, cagePartPoints(record, 'face', pull.face!), hand.out) : hand.now;
    const next = pulledCage(object, form, opened!, handles, now, 'out' in hand ? 0 : hand.grown);
    const moved = fields.length ? cageBaseUnder(base, fields, new Map(opened!.map(({ cap }) => [cap, next.verts[cap]] as const))) : next;
    if (!pull.put.mirror) { object.userData.cage = moved; return now; }
    const { share, level } = pulledShares(pull);
    object.userData.cage = cageMirrored(base, moved, pull.put.mirror, share, pull.side, level);
    return now;
  }
  /** How much of the hand's move the end points of the new cells take: those of the faces it has. (Of a face and its twin
   * both chosen it has the one on its own side.) And the `level` ones, of faces that lie across the plane (leading). */
  function pulledShares({ opening: from, items: mine, weights, side }: Pull) {
    const { record, mirror, asked, edited } = from!, twins = cageTwinParts(record, 'face', mirror!.twins), of = new Map<number, number>(), had = new Set(cageLedParts(record, 'face', mine, mirror!, side));
    const ends = (item: number) => edited!.chosen[asked.indexOf(item)], sided = new Set(mine.filter(item => twins[item] !== item).flatMap(ends));
    mine.forEach((item, i) => { if (had.has(item)) for (const id of ends(item)) of.set(id, Math.max(of.get(id) ?? 0, weights[i] ?? 1)); });
    return { share: (id: number) => of.get(id) ?? 0, level: new Set(mine.filter(item => twins[item] === item).flatMap(ends).filter(id => !sided.has(id))) };
  }
  /** The Cage as it was before the pull, the faces chosen then chosen again. */
  function unpose(object: THREE.Mesh, pull: Pull) {
    if (!pull.put) return;
    pull.put.back(); pull.put = null;
    object.userData.cage = pull.opening!.record;
    items = [...pull.items]; itemWeights = [...pull.weights];
    mark(object, new Set());
  }
  /** What the hand has pulled so far, drawn. */
  function pullOn(at: Gesture, pull: Pull) {
    const object = at.owner, several = items.length + twinsOf(object, items).length > 1;
    if (pull.refused) return;
    if (pull.way === 'scale') {
      pull.amount = pull.far() <= PULL_LEAST ? 0 : insetPulled(pull.factor?.() ?? 1);
      // (Half of the amount lies on each side: cage-pull.ts insetLines.)
      tools!.say(pull.amount ? `Inset · A border ${Math.round(50 * pull.amount)}% of the face's width on each side · Let go to cut it in, Escape to leave it`
        : `Inset · ${pull.face === undefined ? `Scale the face${several ? 's' : ''} down` : 'Drag'} to give ${several ? pull.face === undefined ? 'them' : 'the faces' : pull.face === undefined ? 'it' : 'the face'} a border`);
      redraw();
      return;
    }
    const now = points.map(standing), whole = at.handles.findIndex(handle => !handle.soft);
    // (The angle is followed at every pose, those that wait for the cells too: turn-share.ts.)
    const hand: Hand = pull.way === 'face' ? { out: pull.out?.() ?? 0 } : { now: handed(at, now), grown: pull.way === 'rotate' ? pullGrown(now[whole].linear, turnMemory(pull)) : 0 };
    // (Back where it pressed; or gone far and hardly anything moved by it, as across the gizmo's arrow or along the face: a cell a
    // hair deep would be kept, and change the whole form. A turn grows its cell from the first degree on, by itself.)
    const moved = 'out' in hand ? Math.abs(hand.out) : Math.max(...at.handles.map(({ handle }, i) => now[i].at.distanceTo(handle)));
    const back = pull.far() <= PULL_LEAST || !(moved > (pull.way === 'rotate' ? .5 : PULL_LEAST) * pixelAt(getCamera(), at.handles[whole].handle, canvas.getBoundingClientRect().height));
    pull.hand = back ? undefined : hand;
    if (back) {
      unpose(object, pull); if (pull.way === 'face') resting(at);
      tools!.say(`Extrude · Drag ${pull.up ? 'up ' : ''}to pull ${several ? 'new cells out of the faces' : 'a new cell out of the face'}${pull.up ? ', down to push in' : ''}`);
      return;
    }
    if (pull.opening!.refused !== undefined) { pull.refused = pull.opening!.refused; tools!.say(`Extrude · ${pull.refused}`); return; }
    if (!pull.opening!.edited) { tools!.say('Extrude · Working'); return; }
    const stand = pose(object, pull, at.handles, hand), keep = `Let go to keep ${several ? 'the new cells' : 'the new cell'}, Escape to leave ${several ? 'them' : 'it'}`;
    if ('out' in hand) {
      // (The gizmo, and what the Inspector says of the points, go with the face.)
      points.forEach((point, i) => { if (stand[i]) { point.position.copy(stand[i].at); point.updateMatrix(); } });
      tools!.say(`Extrude · ${softSaid(Math.abs(hand.out))} mm ${hand.out < 0 ? 'in' : 'out'} · ${keep}`);
    } else tools!.say(`Extrude · ${keep}`);
  }
  /** The targets where they were as the gesture began. */
  function resting({ handles }: Gesture) {
    handles.forEach(({ handle }, i) => {
      const point = points[i];
      if (!point) return;
      point.position.copy(handle); point.quaternion.identity(); point.scale.setScalar(1); point.matrixAutoUpdate = true; point.updateMatrix();
    });
  }
  /** The new end faces are what is chosen now, and the next pull's cells are asked for ahead of anything else. */
  function pullChosen(object: THREE.Mesh) {
    pick(object, [...items], true, [...itemWeights]);
    const count = items.length, both = twinsOf(object, items).length ? ' on both sides' : '';
    tools?.say(`Extrude${both} · ${count} new face${count === 1 ? '' : 's'} chosen · Shift+drag pulls the next out of ${count === 1 ? 'it' : 'them'} · Ctrl+Z undoes`);
    openAhead();
  }
  /** The pull is let go of. */
  function pullOver(ended: Gesture, pull: Pull) {
    const object = ended.owner;
    // (Undone from the menu, or the Cage let go of, while the hand was at it: nothing is made, and nothing chosen.)
    if (getSelected() !== object) {
      if (pull.put) { pull.put.back(); object.userData.cage = pull.opening!.record; }
      if (!ended.cancelled) tools?.say(`${pullName(pull)} · ${LET_GO}`);
    }
    else if (!ended.cancelled && pull.put) pullChosen(object);
    else {
      if (owner === object) { resting(ended); remark(object); }
      if (ended.cancelled || pull.refused) { /* nothing is made of it */ }
      else if (pull.way === 'scale') { if (pull.amount) askFor('inset', object, pull.items, pull.amount); }
      // (What the hand came to is kept, and made as the cells come.)
      else if (pull.hand && !pull.opening!.edited) late = { opening: pull.opening!, pull, handles: ended.handles, hand: pull.hand, stood: object.matrixWorld.clone() };
    }
    endCageDrag(object);
  }
  /** The Field this gesture leaves, as its handles stand: what the hand did to what is chosen (read from a chosen
   * point that moves whole) joined to the Field the last nudge left, or a Field of its own. None where nothing
   * chosen moves whole, or where the change is no move, turn or scale: the points then move themselves. */
  function leaving(): Left | null {
    if (!gesture || !gesture.core.length) return null;
    const whole = gesture.handles.findIndex(handle => !handle.soft && handle.weight === 1), point = points[whole];
    if (!point) return null;
    if (point.matrixAutoUpdate) point.updateMatrix();
    const turned = new THREE.Matrix3().setFromMatrix4(point.matrix);
    const change = { linear: turned, travel: point.position.clone().sub(gesture.handles[whole].handle.clone().applyMatrix3(turned)) };
    // (Nothing moved yet, or moved back to where it began: the Field to join stays as it is, and nothing is kept.)
    const idle = turned.elements.every((value, i) => value === (i % 4 === 0 ? 1 : 0)) && !(change.travel.lengthSq() > 0);
    if (idle) return gesture.join ? { preview: { field: gesture.join.field, matrix: gesture.join.matrix, data: gesture.join.data }, kind: null } : null;
    // A Field holds one change. What is chosen whole must all have made it (a value typed in a Position box sets
    // each chosen point to it, which is no one move), and the carried points must have come along (a typed value
    // moves only what is chosen): else the points themselves move.
    for (let i = 0; i < gesture.handles.length; i++) {
      const { handle, soft: carried, weight } = gesture.handles[i], other = points[i];
      if (carried || weight !== 1 || !other || other === point) continue;
      const due = handle.clone().applyMatrix3(turned).add(change.travel);
      if (other.position.distanceTo(due) > 1e-6 * (1 + due.length())) return null;
    }
    const most = gesture.handles.reduce((best, handle, i) => handle.soft && points[i] && handle.weight > (gesture!.handles[best]?.weight ?? 0) ? i : best, -1);
    if (most >= 0) {
      const { position, quaternion, scale } = points[most];
      if (position.equals(gesture.handles[most].handle) && quaternion.x === 0 && quaternion.y === 0 && quaternion.z === 0 && scale.x === 1 && scale.y === 1 && scale.z === 1) return null;
    }
    const join = gesture.join, joined = join ? softFieldJoined(join.matrix, join.data, change, gesture.joined, join.kind) : null;
    if (join && joined) return { preview: { field: join.field, matrix: joined.matrix, data: joined.data }, kind: null };
    const made = softFieldMade(change, gesture.core, gesture.centre, soft.reach, soft.curve, gesture.made);
    if (!made) return null;
    const data: FieldData = soft.along ? { ...made.data, soft: { ...made.data.soft!, along: { ends: gesture.ends, frame: softFieldFrame(gesture.owner, made.matrix) } } } : made.data;
    return { preview: { field: null, matrix: made.matrix, data }, kind: made.kind };
  }
  function cancel() {
    if (fieldDrag) { endCageDrag(fieldDrag); fieldDrag = null; }
    if (!gesture) return;
    // (Whichever Cage's points show by now: the gesture's own Cage is as it was, and nothing is kept of it.)
    if (gesture.pull) { unpose(gesture.owner, gesture.pull); tools?.say(`${pullName(gesture.pull)} cancelled · nothing changed`); }
    previewCageField(gesture.owner, null); gesture.left = null; gesture.cancelled = true;
    gesture.owner.userData.cage = gesture.base;
    if (!owner || gesture.owner !== owner) return;
    resting(gesture);
  }
  function end() {
    // (A soft Field moved elsewhere on its Cage takes hold of the points there.)
    if (fieldDrag) { softFieldsHold(fieldDrag); endCageDrag(fieldDrag); fieldDrag = null; }
    if (!gesture) return;
    lateNow();
    if (gesture.pull) { const pulled = gesture; gesture = null; pullOver(pulled, pulled.pull!); return; }
    const ended = gesture.owner, left = gesture.left, join = gesture.join, base = gesture.base;
    gesture = null;
    previewCageField(ended, null);
    // The Field is kept, in the gesture's own Undo step (the page commits it after this): one more under the Cage,
    // or the last one with this nudge in it.
    if (left && tools?.fields && left.preview.data !== join?.data) {
      const { field, data, matrix } = left.preview, joined = field && join?.field === field;
      const now = joined ? (tools.fields.join(field, data, matrix), field) : tools.fields.leave(ended, { matrix: left.preview.matrix, data, kind: left.kind ?? 'move' });
      if (now) {
        now.updateWorldMatrix(true, false);
        kept = { field: now, owner: ended, base, chosen: chosenKey(), reach: soft.reach, curve: soft.curve, data: now.userData.field as FieldData, matrix: now.matrixWorld.clone(),
          kind: joined ? join!.kind : left.kind ?? 'move' };
        tools.say(joined ? `${now.name || 'Field'} · This nudge joined it · Select it in the Scene list to change, hide or delete it`
          : `${now.name || SOFT_FIELD_NAMES[left.kind ?? 'move']} · A Field under ${ended.name || 'the Cage'} holds this move: the points stay where they were · Select it in the Scene list to change, hide or delete it`);
      }
    }
    endCageDrag(ended);
  }
  function finish(cancelled: boolean) {
    armed = null;
    if (!drag) return;
    const current = drag, holder = current.button ?? overlay; drag = null;
    if (cancelled && current.started) cancel();
    if (holder.hasPointerCapture(current.id)) holder.releasePointerCapture(current.id);
    setNavigation(true);
    if (current.started) { onChange(); onEnd(); } else lateNow();
  }
  /** The part whose clay was clicked at `clay`, in the world: the face there, or the edge whose line (as it is drawn) is
   * at `x`, `y` of the page. -1 for none; nothing where the Cage shows no form of its present cells yet. */
  function partUnder(object: THREE.Mesh, clay: THREE.Vector3, x: number, y: number): number | undefined {
    if (part === 'edge') return edgeUnder(x, y);
    const skin = cageBuilt(object)?.skin, faces = cageOuterFaces(object.userData.cage as CageRecord);
    if (!skin || skin.corners.length !== 4 * faces.length) return undefined;
    object.updateWorldMatrix(true, false);
    if (Math.abs(object.matrixWorld.determinant()) < 1e-12) return -1;
    const face = skinFaceAt(skin, clay.clone().applyMatrix4(object.matrixWorld.clone().invert()).toArray());
    return face < 0 || skin.corners.subarray(4 * face, 4 * face + 4).every(id => faces[face].includes(id)) ? face : undefined;
  }
  /** The edge whose line, as it is drawn, is at `x`, `y` of the page; -1 for none. */
  function edgeUnder(x: number, y: number): number {
    const bounds = canvas.parentElement!.getBoundingClientRect(), number = (line: SVGElement, name: string) => Number(line.getAttribute(name));
    const shown = <L extends SVGElement>(list: L[], places: (line: L) => [number, number][]) => list.map(line => line.getAttribute('visibility') === 'visible' ? places(line) : null);
    const drawn = shown(lines, line => [[number(line, 'x1'), number(line, 'y1')], [number(line, 'x2'), number(line, 'y2')]]);
    return lineNear(drawn.some(Boolean) ? drawn : shown(curves, line => line.getAttribute('points')!.split(' ').map(place => place.split(',').map(Number) as [number, number])), x - bounds.left, y - bounds.top);
  }
  /** The way out of a face, in the world: the first step of its new cell, where the helper has told it. Until then as the lab will
   * take it, so that a pull goes the same way whether it has or not: square to the face's own four points, on the side that its
   * surface faces (which by itself may face 40 degrees another way, as beside an Inset), or where it has none away from the
   * middle of its own cell (that of the whole Cage is no guide in a limb). */
  function wayOut(object: THREE.Mesh, face: number): THREE.Vector3 {
    const record = object.userData.cage as CageRecord, ids = cagePartPoints(record, 'face', face), out = new THREE.Vector3();
    if (opening?.object === object && opening.record === record && opening.opened) out.copy(stepAt(stepsOf(object, opening.opened), ids));
    if (!(out.lengthSq() > 0)) {
      const place = (id: number) => new THREE.Vector3(...record.verts[id]), middle = (list: number[]) => list.reduce((sum, id) => sum.add(place(id)), new THREE.Vector3()).divideScalar(list.length);
      const normals = laidParts(object)?.faceNormals, faces = normals ? new THREE.Vector3().fromArray(normals, 3 * face) : middle(ids).sub(middle(record.cells.find(cell => ids.every(id => cell.includes(id)))!));
      out.crossVectors(place(ids[2]).sub(place(ids[0])), place(ids[3]).sub(place(ids[1])));
      if (!(out.lengthSq() > 0)) out.copy(faces); else if (out.dot(faces) < 0) out.negate();
      out.applyMatrix3(new THREE.Matrix3().setFromMatrix4(object.matrixWorld));
    }
    return out.lengthSq() > 0 ? out.normalize() : new THREE.Vector3(0, 1, 0);
  }
  /** The press on a face, pressed at `at` in the world, has become a drag: the face, and those chosen with it, are pulled. */
  function pullFace(from: Drag & { button?: undefined }) {
    const { pull, x, y, object } = from, view = canvas.getBoundingClientRect();
    grasp(object, pull.face);
    // With Scale the tool in hand the face is inset, its border as wide as the hand has gone, whichever way.
    if (tools?.scales?.()) {
      const wide = faceWidth(object, pull.face), pixel = pixelAt(getCamera(), pull.at, view.height);
      pull.along = () => 0;
      held = { way: 'scale', face: pull.face, far: () => pull.far, factor: () => 1 - 2 * pull.far * pixel / wide };
      return;
    }
    const out = wayOut(object, pull.face);
    pull.along = pullAlong(getCamera(), view, pull.at, out, { clientX: x, clientY: y });
    held = { way: 'face', face: pull.face, out: () => pull.out, far: () => pull.far, up: pullWay(getCamera(), view, pull.at, out).up };
  }
  /** How wide a face is, in the world: the mean of the ways across it from the middle of each side to that of the one over
   * against it, on the surface where the grid has them. */
  function faceWidth(object: THREE.Mesh, face: number): number {
    const record = cageForm(object), laid = laidParts(object), ids = cageOuterFaces(record)[face], middles = cageFaceEdges(record)[face].map(({ edge }, k) => {
      const at = laid ? new THREE.Vector3().fromArray(laid.edges, 3 * (laid.along * edge + (laid.along >> 1))).applyMatrix4(object.matrixWorld) : new THREE.Vector3(NaN);
      return Number.isFinite(at.x) ? at : cagePointWorld(object, record, ids[k]).add(cagePointWorld(object, record, ids[(k + 1) % 4])).multiplyScalar(.5);
    });
    return Math.max(1e-9, (middles[0].distanceTo(middles[2]) + middles[1].distanceTo(middles[3])) / 2);
  }
  // A press with Shift on a chosen face's own clay. (On its way up, once the gizmo has had the press, as a soft spot's is.)
  window.addEventListener('pointerdown', event => { if (event.isPrimary) spent = null; }, true);
  window.addEventListener('pointerdown', event => {
    armed = null;
    const object = getSelected();
    if (part !== 'face' || !object || owner !== object || !items.length || !tools?.clayAt || !event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || event.target !== canvas
      || event.button !== 0 || !event.isPrimary || drag || gesture || slide || softKey || !canEdit() || !isVisible() || !(tools.canPress?.() ?? true)) return;
    const clay = tools.clayAt(event.clientX, event.clientY), face = clay?.object === object ? partUnder(object, clay.point, event.clientX, event.clientY) : undefined;
    if (face === undefined || !items.includes(face) && twinIn(object, face) < 0) return;
    armed = { event, object, face, at: clay!.point };
    if (!tools.scales?.()) openAhead();
  });
  for (const type of ['pointerup', 'pointercancel'] as const) window.addEventListener(type, event => { if (event.pointerId === spent) spent = null; });
  overlay.addEventListener('lostpointercapture', () => { if (drag && !drag.button) finish(true); });
  function makeButton(index: number) {
    const button = document.createElement('button'), made = part;
    button.type = 'button';
    button.dataset[made === 'point' ? 'cagePoint' : made === 'edge' ? 'cageEdge' : 'cageFace'] = String(index);
    button.setAttribute('aria-label', `Cage ${made} ${index + 1}`);
    button.setAttribute('aria-pressed', 'false');
    button.title = `Click to select · Shift-click to toggle · W/E/R moves, scales and turns selected ${made}s · Drag to move in the view plane${made === 'face' && tools ? ' · Shift+drag pulls a new cell out, or with Scale insets it' : ''}`;
    button.onpointerdown = event => {
      const object = getSelected();
      // (A finger that lands while another is down, as a pinch's second does, takes no point.)
      if (!object || drag || slide || event.button !== 0 || !event.isPrimary || !canEdit()) return;
      object.updateWorldMatrix(true, false);
      if (Math.abs(object.matrixWorld.determinant()) < 1e-12) return;
      event.preventDefault(); event.stopPropagation();
      canvas.focus({ preventScroll: true });
      if (made !== part) return;
      const indices = owner === object ? chosen() : [];
      const weights = owner === object ? chosenWeights() : [];
      // (With Symmetry one lit as the twin of a chosen one counts as chosen: `mine`, the one of the two that is.)
      const mine = (i: number) => indices.includes(i) ? i : twinIn(object, i, indices);
      const stack = stacks.get(index) ?? [index], all = stack.every(i => mine(i) >= 0);
      let click: (() => void) | undefined, first: (() => void) | undefined;
      if (event.shiftKey) {
        const toggle = () => {
          for (const i of stack) if (all) without(object, i, indices, weights); else if (mine(i) < 0) { indices.push(i); weights.push(1); }
          pick(object, indices, true, weights);
        };
        // A click adds it, or lets it go; a drag is as without Shift: one that was chosen goes with the others, and another by
        // itself. (So one that was chosen is let go of only as the button is; and one that was not does not take along
        // what is chosen still from the last pull.)
        if (all) click = () => { if (getSelected() === object) { toggle(); redraw(); } };
        else { toggle(); first = () => pick(object, stack); }
        if (made === 'face' && tools) {
          const at = handlePlaces(object)[index]?.at;
          if (!at) { click?.(); return; }
          setNavigation(false);
          drag = { object, id: event.pointerId, x: event.clientX, y: event.clientY, started: false, pull: { face: index, at, out: 0, far: 0 }, ...(click ? { click } : {}), ...(first ? { first } : {}) };
          // (Not by the button: the faces are numbered anew as the cells come, and it is then another's.)
          overlay.setPointerCapture(event.pointerId);
          if (!tools.scales?.()) openAhead(false, first ? stack : items);
          return;
        }
      }
      // Grabbing an already selected point moves the whole point selection, with Symmetry on the side of the one grabbed.
      else if (!all) pick(object, stack);
      else grasp(object, index);
      setNavigation(false);
      const anchor = part === 'point' ? targetPlace(object, index) : handlePlaces(object)[index]?.at ?? targetPlace(object, cagePartPoints(object.userData.cage as CageRecord, part, index)[0]);
      const normal = getCamera().getWorldDirection(new THREE.Vector3());
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, anchor);
      const start = ray(event).intersectPlane(plane, new THREE.Vector3());
      if (!start) { setNavigation(true); return; }
      drag = { object, id: event.pointerId, button, plane, start, positions: points.map(point => point.position.clone()), index,
        x: event.clientX, y: event.clientY, started: false, ...(click ? { click } : {}), ...(first ? { first } : {}) };
      button.setPointerCapture(event.pointerId);
    };
    button.onlostpointercapture = () => { if (drag?.button === button) finish(true); };
    overlay.append(button);
    return button;
  }
  window.addEventListener('pointermove', event => {
    if (armed && event.pointerId === armed.event.pointerId) {
      // (Held from the view until it is known which it is: a click's own tremble turns nothing.)
      const { event: { clientX: x, clientY: y }, object, face, at } = armed;
      if (event.buttons === 0) armed = null;
      else if (Math.hypot(event.clientX - x, event.clientY - y) <= PULL_LEAST) { event.stopPropagation(); return; }
      else {
        armed = null; spent = event.pointerId;
        // (The choice, or the Cage, may have been changed since by a key.)
        if (getSelected() === object && owner === object && part === 'face' && (items.includes(face) || twinIn(object, face) >= 0) && !gesture && !drag && canEdit()) {
          setNavigation(false);
          drag = { object, id: event.pointerId, x, y, started: false, pull: { face, at, out: 0, far: 0 } };
        }
      }
    }
    if (event.buttons === 0 && event.pointerId === spent && !drag) spent = null;
    if (!drag && event.pointerId === spent) { event.preventDefault(); event.stopPropagation(); return; }
    if (!drag || event.pointerId !== drag.id) return;
    event.preventDefault(); event.stopPropagation();
    const far = Math.hypot(event.clientX - drag.x, event.clientY - drag.y), { object } = drag;
    if (!drag.started) {
      if (far <= PULL_LEAST) return;
      drag.first?.();
      if (!drag.button) pullFace(drag);
      // (Pressed with Shift, it is taken hold of only now: a click would have let go of it.)
      else if (drag.first || drag.click) { grasp(object, drag.index); drag.positions = points.map(point => point.position.clone()); }
      // (The page's beginTransform: the Undo step, and this editor's own begin.)
      onStart(); drag.started = true;
      begin();
    }
    if (!drag.button) { drag.pull.out = drag.pull.along!(event); drag.pull.far = far; apply(); onChange(); return; }
    const hit = ray(event).intersectPlane(drag.plane, new THREE.Vector3());
    if (!hit) return;
    const delta = hit.sub(drag.start).multiplyScalar(soft.on ? softStrength() : 1), { positions } = drag;
    points.forEach((point, i) => { point.position.copy(positions[i]).addScaledVector(delta, point.userData.selectionWeight ?? 1); point.updateMatrix(); });
    apply(); onChange();
  }, { capture: true, passive: false });
  window.addEventListener('pointerup', event => {
    if (event.pointerId === armed?.event.pointerId) armed = null;
    held = null;
    if (event.pointerId !== drag?.id) return;
    // (One that began on the clay goes on to the view, which counts the pointers that are down.)
    if (event.pointerId !== spent) { event.preventDefault(); event.stopPropagation(); }
    const { started, click } = drag;
    finish(false);
    if (!started) click?.();
  }, true);
  window.addEventListener('pointercancel', event => { if (event.pointerId === armed?.event.pointerId) armed = null; held = null; if (event.pointerId === drag?.id) finish(true); }, true);
  window.addEventListener('blur', () => finish(true));
  // B, as Maya's: pressed and let go, it switches soft selection; held while the pointer is dragged sideways in the
  // view, it sets the reach, a ring round what is chosen showing how far.
  let softKey: { dragged: boolean } | null = null;
  let reaching: { id: number; x: number; y: number; way: 'reach' | 'strength' | null; strength: number; reach: number; perPixel: number } | null = null;
  const isSoftKey = (event: KeyboardEvent) => (event.key === 'b' || event.key === 'B') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
  const ring = createSoftRing(wires);
  function showRing() {
    const chosen = firm(), object = owner;
    if (!reaching || !object || !chosen.length) { ring.hide(); return; }
    const camera = getCamera(), rect = canvas.getBoundingClientRect(), bounds = canvas.parentElement!.getBoundingClientRect(), middle = new THREE.Vector3();
    camera.updateMatrixWorld();
    for (const point of chosen) middle.add(point.position);
    const p = middle.divideScalar(chosen.length).project(camera);
    // (Placed as the handles are: by the canvas, within the view that holds it.)
    ring.show(rect.left - bounds.left + (p.x + 1) / 2 * rect.width, rect.top - bounds.top + (1 - p.y) / 2 * rect.height, soft.reach / reaching.perPixel, softStrength(), soft.curve);
  }
  /** How many millimetres a pixel of the screen spans at what is chosen (at the Cage's middle, with nothing chosen). */
  function screenPixel(object: THREE.Mesh, height: number): number {
    const camera = getCamera(), chosen = firm(), middle = new THREE.Vector3();
    camera.updateMatrixWorld();
    if (chosen.length) { for (const point of chosen) middle.add(point.position); middle.divideScalar(chosen.length); }
    else middle.setFromMatrixPosition(object.matrixWorld);
    const view = camera as THREE.PerspectiveCamera & THREE.OrthographicCamera;
    const across = view.isPerspectiveCamera ? 2 * Math.max(1e-6, -middle.applyMatrix4(view.matrixWorldInverse).z) * Math.tan(THREE.MathUtils.degToRad(view.fov) / 2) / view.zoom
      : (view.top - view.bottom) / view.zoom;
    return Math.max(1e-9, across / Math.max(1, height));
  }
  function endReach() {
    if (!reaching) return;
    reaching = null;
    ring.hide();
    setNavigation(true);
    // (Now the gizmo is told of the points that move, and the Inspector's row of the reach.)
    rechoose();
    tellRows();
    redraw();
  }
  window.addEventListener('pointerdown', event => {
    const object = getSelected(), target = event.target as Node | null;
    if (!softKey || reaching || !object || event.button !== 0 || !event.isPrimary || gesture || drag || slide || !canEdit() || !isVisible()
      || !(target === canvas || target && overlay.contains(target))) return;
    event.preventDefault(); event.stopImmediatePropagation();
    softKey.dragged = true;
    const rect = canvas.getBoundingClientRect();
    if (!soft.on) {
      soft = { ...soft, on: true, reach: soft.reach > 0 ? soft.reach : startingReach(object) };
      tools?.say(`Soft selection · Reach ${softSaid(soft.reach)} mm${strengthSaid()} · B held and dragged sets the reach, up and down the strength`);
    }
    reaching = { id: event.pointerId, x: event.clientX, y: event.clientY, way: null, strength: softStrength(), reach: soft.reach, perPixel: screenPixel(object, rect.height) };
    setNavigation(false);
    rechoose(false); showRing(); redraw();
  }, true);
  window.addEventListener('pointermove', event => {
    if (!reaching || event.pointerId !== reaching.id) return;
    // (Its button let go where the page did not hear of it: the reach is set, and follows the pointer no further.)
    if (event.buttons === 0) { endReach(); return; }
    event.preventDefault(); event.stopImmediatePropagation();
    // (Sideways the reach, up and down the strength: whichever the drag set out to do, to its end.)
    reaching.way ??= softDragWay(event.clientX - reaching.x, event.clientY - reaching.y);
    if (!reaching.way) return;
    if (reaching.way === 'strength') {
      setSoftStrength(softStrengthDragged(reaching.strength, reaching.y - event.clientY)); tools?.say(strengthWords());
      tellRows(); redraw();
      return;
    }
    soft = { ...soft, reach: softReachDragged(reaching.reach, event.clientX - reaching.x, reaching.perPixel) };
    rechoose(false); showRing();
    tools?.say(`Soft selection · Reach ${softSaid(soft.reach)} mm${strengthSaid()} · ${softOf.size} more point${softOf.size === 1 ? '' : 's'} within it`);
    tellRows();
    redraw();
  }, true);
  for (const type of ['pointerup', 'pointercancel'] as const) window.addEventListener(type, event => { if (reaching && event.pointerId === reaching.id) { event.stopImmediatePropagation(); endReach(); } }, true);
  window.addEventListener('keyup', event => {
    if (!softKey || !(event.key === 'b' || event.key === 'B')) return;
    const tapped = !softKey.dragged;
    softKey = null;
    endReach();
    // (A box that holds the page opened during the press: its keys are its own, and nothing is switched under it.)
    if (boxHoldsPage()) return;
    if (tapped && getSelected() && canEdit() && isVisible()) { setSoft({ on: !soft.on }); redraw(); }
  }, true);
  window.addEventListener('blur', () => { softKey = null; endReach(); });
  window.addEventListener('keydown', event => {
    // (Shift, with faces chosen: they may be about to be pulled. The key stays everyone's.)
    if (event.key === 'Shift' && !event.repeat && !drag && !gesture && canEdit() && isVisible() && !(event.target as HTMLElement).closest('input, select, textarea, dialog, [contenteditable="true"]') && !boxHoldsPage()) openAhead();
    if (drag) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.key === 'Escape') finish(true);
    } else if (isSoftKey(event) && getSelected() && isVisible() && canEdit() && !slide
      && !(event.target as HTMLElement).closest('input, select, textarea, dialog, [contenteditable="true"]') && !boxHoldsPage()) {
      // (Held: the pointer's drag sets the reach. What the key does is decided as it is let go. While a Cage's
      // points show, B is theirs, ahead of a command that has the key elsewhere: the Mood Board's, as shipped.)
      event.preventDefault(); event.stopImmediatePropagation();
      if (!event.repeat && !softKey) softKey = { dragged: false };
    } else if (slide && event.key === 'Escape' && !boxHoldsPage()) {
      // Escape during a slide puts the loop back where it was, wherever the focus is (on the slider, as a rule).
      event.preventDefault(); event.stopImmediatePropagation();
      slideTo(0, true);
    } else if (late && !gesture && canEdit() && event.key === 'Escape' && !boxHoldsPage() && !(event.target as HTMLElement).closest('input, select, textarea, dialog, [contenteditable="true"]')) {
      // Escape after a pull that was let go before its cells came: it is not made. (While a Box is drawn, or the gizmo is held, Escape is theirs.)
      event.preventDefault(); event.stopImmediatePropagation();
      late = null; tools?.say('Extrude cancelled · nothing changed');
    } else if (event.key === 'Escape' && points.length && canEdit() &&
      !(event.target as HTMLElement).closest('input, select, textarea, dialog, [contenteditable="true"]') &&
      // (Nor while a box that holds the page is open: its Escape, though the focus has fallen from it to the page.)
      !boxHoldsPage()) {
      event.preventDefault(); event.stopImmediatePropagation(); pick(owner, []);
    } else if ((event.key === '1' || event.key === '2' || event.key === '3') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
      // 1, 2 and 3, as in the lab: points, edges, faces, while a Cage's handles show. (Not typed in a field, nor
      // under a box that holds the page, nor where a command of the owner's has the key.)
      && getSelected() && isVisible() && canEdit() && !slide && !(event.target as HTMLElement).closest('input, select, textarea, dialog, [contenteditable="true"]')
      && !boxHoldsPage() && (isKeyFree?.(event) ?? true)) {
      event.preventDefault(); event.stopImmediatePropagation();
      setPart(CAGE_PARTS[Number(event.key) - 1]);
      // (The new handles at once, not with the frame the key's release asks for.)
      redraw();
    } else {
      // The tools' keys (cage-tools.ts), while edges or faces are picked: Shift+E, I and L, as in the lab. Under the
      // same rules as 1, 2 and 3; a key that is no tool's here is left alone.
      const tool = !event.repeat && tools && getSelected() ? cageToolFor(part, toolCombo(event)) : undefined;
      if (tool && isVisible() && canEdit() && !(event.target as HTMLElement).closest('input, select, textarea, dialog, [contenteditable="true"]')
        && !boxHoldsPage() && (isKeyFree?.(event) ?? true)) {
        event.preventDefault(); event.stopImmediatePropagation();
        useTool(tool);
        redraw();
      }
    }
  }, true);
  /** A key as the tools name theirs (CAGE_TOOLS): a letter, with Shift where it is held; none with Ctrl, Alt or Meta. */
  function toolCombo(event: KeyboardEvent): string | null {
    if (event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1) return null;
    return `${event.shiftKey ? 'Shift+' : ''}${event.key.toUpperCase()}`;
  }
  /** A tool asked of the helper and not yet answered: nothing else is begun meanwhile. */
  let working = false;
  /** The edges that Loop cut and Slide are asked for: of one and its twin both chosen, the one on the hand's side, since
   * either is done on both. */
  function cutsAcross(object: THREE.Mesh, list: readonly number[], mirror = mirrorNow(object)): readonly number[] {
    return mirror && part === 'edge' ? cageLedParts(object.userData.cage as CageRecord, 'edge', list, mirror) : list;
  }
  /** What the tools' buttons may do now (CageToolsState), or nothing while no edges or faces are picked. */
  function toolsState(): CageToolsState | null {
    const object = getSelected();
    if (!tools || !object || part === 'point') return null;
    const record = object.userData.cage as CageRecord, mine = owner === object ? items : [], busy = !canEdit() || !isVisible(), one = cutsAcross(object, mine);
    return { part, chosen: mine.length, ...(part === 'edge' && cageCreaseOf(record, mine) !== undefined ? { crease: cageCreaseOf(record, mine) } : {}),
      tools: cageToolsOf(part).map(tool => {
        const refusal = cageToolRefusal(tool, part, (tool === 'loop' ? one : mine).length) ?? (working || slide ? 'A tool is at work' : busy ? 'Finish the active operation first' : undefined);
        return refusal ? { tool, refusal } : { tool };
      }), working,
      // (A slide under way is not refused by the work it makes itself.)
      ...(part === 'edge' && tools.slide ? { slide: { sliding: !!slide, ...(slide ? (working ? { refusal: 'A tool is at work' } : {}) : slideRefusal(mine.length, busy) ? { refusal: slideRefusal(mine.length, busy) } : {}) } } : {}) };
  }
  /** Creases the chosen edges by `weight` (0 to 1), in one Undo step. */
  function crease(weight: number) {
    const object = getSelected();
    if (!tools || !object || object !== owner || part !== 'edge' || working || slide || !canEdit() || tools.editing?.()) return;
    const record = object.userData.cage as CageRecord, twins = twinsOf(object, items), next = cageCreased(record, [...items, ...twins], weight);
    if (next === record) return;
    tools.step(() => { object.userData.cage = next; });
    const now = cageCreaseOf(next, items) ?? 0;
    tools.say(`Crease${twins.length ? ' on both sides' : ''} · ${items.length} edge${items.length === 1 ? '' : 's'} at ${Number(now.toFixed(2))}${now ? '' : ', smooth again'}`);
  }
  /** Uses `tool` on what is chosen. Crease turns the chosen edges crisp, or smooth again where all are crisp. The
   * others are asked of the cage helper: when the cage comes back it takes the Cage's place in one Undo step and its
   * new faces or edges are chosen, unless the Cage has changed meanwhile, when nothing is done and the footer says so. */
  function useTool(tool: CageTool) {
    const object = getSelected();
    if (!tools || !object) return;
    const { name } = CAGE_TOOLS[tool];
    if (working || slide) { tools.say(`${name} · Another tool is still at work`); return; }
    const mine = owner !== object ? [] : tool === 'loop' ? cutsAcross(object, items) : items;
    const refusal = !canEdit() || tools.editing?.() ? 'Finish the active operation first' : cageToolRefusal(tool, part, mine.length);
    if (refusal) { tools.say(refusal); return; }
    if (tool === 'crease') { crease(cageCreaseOf(object.userData.cage as CageRecord, mine) === 1 ? 0 : 1); return; }
    askFor(tool, object, mine);
  }
  /** Asks the cage helper for `tool` on `list` of the edges or faces of `object`, and puts the cage that comes back in its
   * place. `amount`: how wide an Inset's border is, where the hand has said. */
  function askFor(tool: Exclude<CageTool, 'crease'>, object: THREE.Mesh, list: readonly number[], amount?: number) {
    if (!tools) return;
    // (What is asked, worked out before anything is marked as at work.)
    // (With Symmetry the twins of what is chosen as well: the new faces that are theirs come after the others.)
    const record = object.userData.cage as CageRecord, twins = twinsOf(object, list), asked = cageEditOf(record, tool, [...list, ...twins], amount);
    const name = `${CAGE_TOOLS[tool].name}${twins.length ? ' on both sides' : ''}`;
    working = true;
    tools.say(`${name} · Working`);
    tools.edit(record, asked).then(edited => {
      working = false;
      // Another shape is selected by now, or this one was made anew (Undo, a project opened): nothing is done, and
      // nothing said over what the footer says of that.
      if (getSelected() !== object) tools!.say(`${name} · ${LET_GO}`, AT_WORK);
      else if (object.userData.cage !== record) tools.say(`${name} · The Cage changed meanwhile, so nothing was done · Try again`);
      else if (gesture || drag || !canEdit() || tools.editing?.()) tools.say(`${name} · The page was busy when the new cage came, so nothing was done · Try again`);
      else {
        tools.step(() => {
          object.userData.cage = edited.model;
          softFieldsHold(object, record);
          if (part !== edited.part) setPart(edited.part, false);
          const made = cageChosenAfter(edited.model, edited);
          pick(object, twins.length && edited.part === 'face' && !edited.joined ? made.slice(0, list.length) : made, true);
        });
        const count = items.length, what = `${edited.part}${count === 1 ? '' : 's'}`;
        tools.say(edited.joined
          ? `${name} · The new cell met the cage and was joined to it${count ? ` · ${count} ${what} of the join chosen` : ''} · Ctrl+Z undoes`
          : `${name} · ${count} new ${what} chosen · W moves ${count === 1 ? 'it' : 'them'} · Ctrl+Z undoes`);
      }
      redraw(); tools.show?.(toolsState());
    }, error => {
      working = false;
      tools.say(`${name} · ${cageRefusalWords(error instanceof Error ? error.message : String(error))}`);
      redraw(); tools.show?.(toolsState());
    });
    tools.show?.(toolsState());
  }
  /** Why Slide cannot be begun now, or nothing. */
  const slideRefusal = (count: number, busy: boolean) => !count ? 'Slide: choose an edge first' : working ? 'A tool is at work' : busy ? 'Finish the active operation first' : undefined;
  /** A slide under way (cage-tools.ts, Slide): the Cage and its record as the slide began, how far the slider stands,
   * and, once the helper has answered, the rails and the edges that slide. `open`: its Undo step is open, as a drag's is.
   * `let`: the slider was let go before the rails came. `mirror`: its Symmetry, none where the loop slides by itself
   * (`whole`: as it was when the slide began, for the Inspector's count); `sides`: whether its twin slides with it, or it
   * slides on this side `alone`, the other having no such loop. */
  type Slide = { object: THREE.Mesh; record: CageRecord; percent: number; mirror: CageMirror | null; whole: CageMirror | null; sides?: 'both' | 'alone'; rails?: CageRail[]; edges?: number[][]; stops?: CageSlide['stops']; open?: true; let?: true; shown?: CageRecord };
  let slide: Slide | null = null;
  const signed = (percent: number) => `${percent > 0 ? '+' : ''}${Math.round(percent)}%`;
  /** The slide's pose at `percent`, drawn. */
  function slidTo(percent: number) {
    if (!slide?.rails) return;
    const next = cageSlid(slide.record, slide.rails, percent);
    slide.shown = next;
    if (slide.object.userData.cage !== next) { slide.object.userData.cage = next; onChange(); }
  }
  /** The slide is over: its step closed, the slider free again. `back`: the Cage, where it still shows the slide's
   * pose, is first put back as it was before the slide (the slide was dropped, not let go). */
  function slideOver(words?: string, back = false) {
    const ended = slide;
    slide = null;
    if (back && ended?.shown && ended.object.userData.cage === ended.shown) { ended.object.userData.cage = ended.record; onChange(); }
    if (ended?.open) { endCageDrag(ended.object); onEnd(); }
    if (words) tools?.say(words);
    redraw(); tools?.show?.(toolsState());
  }
  /** Whether the slide's Cage is still as the slide left it: selected, on show, its record the one last drawn. */
  const slideHolds = () => !!slide && part === 'edge' && getSelected() === slide.object && owner === slide.object && slide.object.userData.cage === (slide.shown ?? slide.record);
  /**
   * The Inspector's Slide slider stands at `percent` (-100 to 100; `done`: it was let go). The first move asks the
   * helper for the rails of the loop through the chosen edges, and chooses that loop; from then each move draws the
   * pose, as a drag does (at Balanced, in one Undo step). Let go short of either end, the loop stays where it was
   * slid. Let go at an end, it is merged into the loop it reached, which the helper is asked for; a merge refused
   * puts the loop back where it began.
   */
  function slideTo(percent: number, done = false) {
    const object = getSelected();
    if (!tools?.slide || !Number.isFinite(percent)) return;
    if (!slide) {
      if (!object || part !== 'edge' || !percent) { if (done) tools.show?.(toolsState()); return; }
      const refusal = slideRefusal(owner === object ? items.length : 0, !canEdit() || !isVisible() || !!tools.editing?.() || !!gesture || !!drag);
      if (refusal) { tools.say(refusal); tools.show?.(toolsState()); return; }
      const record = object.userData.cage as CageRecord, edges = cageOuterEdges(record), mirror = mirrorNow(object);
      // (Of a loop and its twin both chosen, the one on the hand's side: the other slides as its twin.)
      const asked = cutsAcross(object, items, mirror).map(item => [...edges[item]]);
      const mine: Slide = { object, record, percent, mirror, whole: mirror, ...(done ? { let: true as const } : {}) };
      slide = mine;
      tools.say('Slide · Working');
      tools.slide(record, asked, ...(mine.mirror ? [Array.from(mine.mirror.twins)] : [])).then(planned => {
        if (slide !== mine) return;
        // (Another shape selected, the Cage changed or the page busy since: nothing is done.)
        if (!slideHolds() || gesture || drag || !canEdit() || tools.editing?.()) {
          const here = getSelected() === mine.object;
          if (!here) tools!.say(`Slide · ${LET_GO}`, AT_WORK);
          slideOver(here ? 'Slide · The Cage changed or the page was busy meanwhile, so nothing was done · Try again' : undefined);
          return;
        }
        mine.rails = planned.rails; mine.edges = planned.edges; mine.stops = planned.stops;
        // (What is lit on the other side is what moves there.)
        const slides = new Set(planned.rails.map(rail => rail[1]));
        if (planned.both) mine.sides = 'both';
        else if (mine.mirror && !planned.rails.every(([, id]) => slides.has(mine.mirror!.twins[id]))) { mine.sides = 'alone'; mine.mirror = null; }
        pick(mine.object, cageChosenAfter(mine.record, { part: 'edge', chosen: planned.edges }), true);
        onStart(); mine.open = true;
        // (Its poses are drawn at the level a drag's are, and sharpen when it is over.)
        const rect = canvas.getBoundingClientRect();
        startCageDrag(mine.object, cagePreviewPixel(mine.object, getCamera(), rect.width, rect.height));
        if (mine.let) slideEnd(); else { slidTo(mine.percent); slideSaid(); }
      }, error => {
        if (slide !== mine) return;
        slideOver(`Slide · ${cageSlideWords(error instanceof Error ? error.message : String(error))}`);
      });
      tools.show?.(toolsState());
      return;
    }
    // (While its merge is being made the slider is deaf: the merge is not asked twice, nor dropped by a move.)
    if (working) return;
    slide.percent = percent;
    if (done) slide.let = true;
    if (!slide.rails) return;
    // (The Cage is no longer the slide's, another shape selected, say: the slide is dropped, its pose taken back.)
    if (!slideHolds()) { slideOver(undefined, true); return; }
    if (done) slideEnd(); else { slidTo(percent); slideSaid(); }
  }
  function slideSaid() {
    if (!slide) return;
    const meets = slideMeets(slide), ends = cageSlideMerges(slide.percent), far = `${slidBy(slide)} of the way to ${meets ? 'the middle, where the loop meets its twin' : 'the next loop'}`;
    tools?.say(slideStops(slide) ? `Slide · ${far}${ends ? ' · This is as far as it goes: a loop that stops part way round the cage is not merged' : ''}`
      : ends ? `Slide · Let go here to merge the loop ${meets ? 'and its twin into one, half way between them' : slide.sides === 'both' ? 'and its twin into those they have reached' : `into the one it has reached${onThisSide(slide)}`}`
      : `Slide · ${far} · Drag to ${meets ? 'the end to make them one' : slide.stops ? 'that end to merge the two' : 'either end to merge the two'}`);
  }
  /** Said where Symmetry is on and the loop goes, or is merged, on one side alone. */
  const onThisSide = ({ sides }: Slide) => sides === 'alone' ? ', on this side alone' : '';
  /** Whether the loop cannot be merged at the end the slider is on the side of. */
  const slideStops = ({ stops, percent }: Slide) => !!stops?.includes(percent > 0 ? 1 : -1);
  /** How far along the loop is drawn (cageSlid), as it is said. */
  const slidBy = ({ percent }: Slide) => signed(Math.max(-CAGE_SLIDE_MOST, Math.min(CAGE_SLIDE_MOST, percent)));
  /** Whether the loop and its twin come together where the slider now takes them (cage-tools.ts). */
  const slideMeets = ({ rails, sides, percent }: Slide) => sides === 'both' && !!rails && cageSlideMeets(rails, percent);
  /** The slider was let go: the loop stays, or is merged into the next. */
  function slideEnd() {
    const mine = slide;
    if (!mine?.rails || !mine.edges || !tools) return;
    const meets = slideMeets(mine), count = mine.edges.length, loop = `${count} edge${count === 1 ? '' : 's'}${mine.sides === 'both' ? ', and as many on the other side,' : mine.sides ? ' on this side alone' : ''}`;
    if (!cageSlideMerges(mine.percent) || slideStops(mine)) {
      slidTo(mine.percent);
      slideOver(mine.percent ? `Slide · ${loop} slid ${slidBy(mine)} of the way to ${meets ? 'the middle' : 'the next loop'} · Ctrl+Z undoes` : 'Slide · The loop is back where it was');
      return;
    }
    slidTo(mine.percent);
    working = true;
    tools.say(meets ? 'Slide · Merging the loop and its twin into one' : mine.sides === 'both' ? 'Slide · Merging the loop and its twin into those they have reached' : 'Slide · Merging the loop into the one it has reached');
    // (The edges the helper planned for, whatever is chosen by now.)
    tools.edit(mine.record, { kind: 'merge', edges: mine.edges.map(edge => [...edge]), side: mine.percent > 0 ? 1 : -1, ...(mine.sides === 'both' ? { twins: Array.from(mine.mirror!.twins) } : {}) }).then(edited => {
      working = false;
      if (slide !== mine) return;
      // (The Cage is no longer the slide's: the merged cage is not put in its place, and the pose is taken back.)
      if (!slideHolds()) { slideOver(undefined, true); return; }
      mine.object.userData.cage = edited.model;
      softFieldsHold(mine.object, mine.record);
      pick(mine.object, cageChosenAfter(edited.model, edited), true);
      onChange();
      const fewer = mine.record.verts.length - edited.model.verts.length;
      slideOver(`Slide · ${meets ? 'The loop and its twin were merged into one, half way between them' : mine.sides === 'both' ? 'The loop and its twin were merged into those they reached' : `The loop was merged into the one it reached${onThisSide(mine)}`}: ${fewer} point${fewer === 1 ? '' : 's'} fewer, the form as it was · Ctrl+Z undoes`);
    }, error => {
      working = false;
      if (slide !== mine) return;
      slideOver(`Slide · ${cageSlideWords(error instanceof Error ? error.message : String(error))} · The loop is back where it was`, true);
    });
    tools.show?.(toolsState());
  }
  /** What Symmetry makes of the choice, for the palette's line; nothing while it is off. */
  function twinWords(object: THREE.Mesh): string {
    const of = twinParts(object), list = chosen(), one = list.length === 1;
    if (!of) return '';
    const others = twinsOf(object, list).length, alone = list.filter(item => of[item] < 0).length, across = list.filter(item => of[item] === item).length;
    const pinned = heldPoints(object), held = list.filter(item => of[item] >= 0 && of[item] !== item && !pinned.has(item) && pinned.has(of[item])).length;
    const said = [...(others ? [`${others === 1 && one ? 'its twin moves' : `${others} twin${others === 1 ? ' moves' : 's move'}`} too`] : []),
      ...(held ? [`${one ? 'its twin is' : `${held} twin${held === 1 ? ' is' : 's are'}`} pinned and stay${held === 1 ? 's' : ''} put`] : []),
      ...(across ? [across === list.length ? `${one ? 'it stays' : 'they stay'} across the middle` : `${across} stay${across === 1 ? 's' : ''} across the middle`] : []),
      ...(alone ? [alone === list.length ? 'no twin on the other side' : `${alone} ha${alone === 1 ? 's' : 've'} no twin and move${alone === 1 ? 's' : ''} alone`] : [])];
    return said.length ? ` · Symmetry: ${said.join(', ')}` : '';
  }
  const handles = {
    // (A slide whose step is open is a gesture too: the page draws it as one, and begins nothing else under it.)
    get interacting() { return !!drag || !!slide?.open; },
    get targets() { return owner === getSelected() ? points : []; },
    /** What Undo keeps of the choice: the points that move and their weights; and, where edges or faces are picked,
     * which, with theirs. */
    get selection(): { id: string; indices: number[]; weights: number[]; part?: CagePart; items?: number[]; itemWeights?: number[] } | null {
      if (!owner || !points.length) return null;
      // (Those chosen, not those a soft selection carries along: these are measured again when the choice is put back.)
      const moved = { id: owner.uuid, indices: firm().map(point => point.userData.cagePoint as number), weights: firm().map(point => (point.userData.selectionWeight ?? 1) as number) };
      return part === 'point' ? moved : { ...moved, part, items: [...items], itemWeights: [...itemWeights] };
    },
    /** A choice Undo kept, put back: its part picked again where it differs. */
    restore(kept: { indices: number[]; weights?: number[]; part?: CagePart; items?: number[]; itemWeights?: number[] }) {
      const object = getSelected();
      if (!object) return;
      setPart(kept.part && kept.items ? kept.part : 'point', false);
      if (part === 'point') pick(object, kept.indices, true, kept.weights); else pick(object, kept.items!, true, kept.itemWeights);
    },
    /** The tools (cage-tools.ts): one used, as its button or its key asks; the chosen edges' crease set; and the
     * buttons told what they may do now (the page's palette asks, as the selection or the scene changes). */
    useTool, setCrease: crease, slideTo,
    syncTools() { tools?.show?.(toolsState()); tellRows(); },
    get toolsState() { return toolsState(); },
    /** Points, edges or faces: what is picked (1, 2, 3; the Inspector). */
    get part() { return part; },
    setPart(next: CagePart) { setPart(next); },
    /** What is chosen of the part picked, by number, with its weight, as Box, Lasso and Paint take it. */
    get chosen() { const weights = chosenWeights(); return owner === getSelected() ? chosen().map((index, i) => ({ id: String(index), weight: weights[i] })) : []; },
    /** What a Box, a Lasso or Paint takes out of the choice (`hits`): with Symmetry the twins too, by which it would still be lit. */
    takenOut(hits: WeightedSelection[]): WeightedSelection[] { const object = getSelected(); return object && owner === object ? hits.flatMap(hit => bothOf(object, Number(hit.id)).map(item => ({ ...hit, id: String(item) }))) : hits; },
    /** Chooses of the part picked: points, edges or faces by their numbers (Box, Lasso, Paint). */
    select(list: number[], weights?: number[]) { const object = getSelected(); if (object) pick(object, list, true, weights); },
    /** A click on the view, on `clay` of `model`: the face clicked anywhere on it is chosen, or the edge clicked on its
     * line; Shift adds it, or takes it out. True where the click is these handles', and not one for the page, which
     * would choose the Cage whole (and with Shift, take it out of the choice: so not beside an edge or a point either). */
    pickOn(model: THREE.Object3D | null, clay: THREE.Vector3 | undefined, { clientX, clientY, shiftKey }: { clientX: number; clientY: number; shiftKey: boolean }): boolean {
      // (The end of a pull of the clay itself.)
      if (spent !== null) return true;
      const object = getSelected();
      if (!object || !isVisible() || (model ? model !== object || !clay : part !== 'edge')) return false;
      if (part === 'point') return shiftKey;
      if (gesture || drag || slide || !canEdit()) return true;
      // (Beside the form, on nothing at all, a click is on an edge of its outline where it is near the line.)
      const item = clay ? partUnder(object, clay, clientX, clientY) : edgeUnder(clientX, clientY);
      if (!clay && item! < 0) return false;
      const mine = owner === object ? [...items] : [], weights = owner === object ? [...itemWeights] : [];
      if (item === undefined || item < 0) return item === undefined || shiftKey;
      const had = shiftKey && (mine.includes(item) || twinIn(object, item, mine) >= 0);
      if (had) without(object, item, mine, weights);
      pick(object, !shiftKey ? [item] : had ? mine : [...mine, item], true, !shiftKey ? undefined : had ? weights : [...weights, 1]);
      redraw();
      return true;
    },
    /** Every point, edge or face, as picked. */
    selectAll() {
      const object = getSelected();
      if (object) pick(object, Array.from({ length: cagePartCount(object.userData.cage as CageRecord, part) }, (_, i) => i));
    },
    /** Points on surface: whether the points show on the surface (the default) or as the control cage. */
    get onSurface() { return onSurface; },
    setOnSurface(on: boolean) {
      if (onSurface === on) return;
      onSurface = on;
      // (A soft selection's weights go by where the points show: measured again there.)
      if (owner && soft.on && points.length && !gesture && !drag && !slide) rechoose();
      else if (owner && reseat(owner)) onMoved();
    },
    clearSelection(notify = true) { finish(true); pick(null, [], notify); },
    /** Chooses points, by their numbers: points are picked from then. */
    selectPoints(indices: number[], weights?: number[]) { const object = getSelected(); if (!object) return; setPart('point', false); pick(object, indices, true, weights); },
    /** The points Box, Lasso and Paint choose from: those shown (selection-modes.ts). */
    candidates() {
      const object = getSelected();
      if (!object) return [];
      return handlePlaces(object).flatMap(({ at, facing }, id) => at && facing ? [{ id: String(id), position: at }] : []);
    },
    applyTransforms: apply,
    beginTransform: begin,
    cancelTransform: cancel,
    endTransform: end,
    /** Soft selection (cage-soft.ts): its settings, how many points it carries along now, and its switches. */
    get soft(): SoftSettings & { carried: number } { return { ...soft, carried: owner === getSelected() ? softOf.size : 0 }; },
    /** Whether the gizmo's drag under way is a soft one. */
    get softened() { return !!gesture && soft.on && !gesture.pull; },
    /** The gizmo is pressed (tools.ts): `pull`, where Shift is held, and the faces chosen are then pulled by the gesture
     * that begins (true); nothing otherwise, or where no faces are chosen. */
    holdPull(pull: CagePullHeld | null): boolean { held = pull && tools && part === 'face' && items.length && owner && owner === getSelected() ? pull : null; if (held && held.way !== 'scale') openAhead(); return !!held; },
    setSoft(patch: Partial<SoftSettings> & { strength?: number }) { return setSoft(patch); },
    /** Symmetry (cage-symmetry.ts): how it stands for the Cage selected, and its switch. */
    get symmetry(): CageSymmetryState { return symmetryState() ?? { ...symmetry, part, twins: 0, of: 0 }; },
    setSymmetry(patch: Partial<{ on: boolean; axis: CageAxis }>) { const changed = setSymmetry(patch); if (changed) redraw(); return changed; },
    /** What the palette says of the points chosen: how many, and how many of those are pinned, which stay put. */
    get summary() {
      const object = getSelected(), chosen = owner && owner === object ? firm() : [];
      if (!chosen.length) return 'Whole cage';
      const pins = pinnedPoints(owner!.userData.cage as CageRecord), held = chosen.filter(point => pins.has(point.userData.cagePoint as number)).length;
      const more = softOf.size ? ` · soft: ${softOf.size} more point${softOf.size === 1 ? '' : 's'} move${softOf.size === 1 ? 's' : ''} with ${part === 'point' && chosen.length === 1 || part !== 'point' && items.length === 1 ? 'it' : 'them'}` : '';
      const both = twinWords(object!);
      if (part === 'point') return `${chosen.length} point${chosen.length === 1 ? '' : 's'} selected${held ? ` (${held} pinned, which stay${held === 1 ? 's' : ''} put)` : ''}${more}${both}`;
      return `${items.length} ${part}${items.length === 1 ? '' : 's'} selected${held ? ` (${held} of ${items.length === 1 ? 'its' : 'their'} points pinned, which stay${held === 1 ? 's' : ''} put)` : ''}${more}${both}`;
    },
    update() {
      const object = getSelected();
      if (drag && drag.object !== object) finish(true);
      if (owner && owner !== object) pick(null, []);
      overlay.hidden = !object || !isVisible();
      if (!object || overlay.hidden) { tellTint(); return; }
      object.updateWorldMatrix(true, false);
      // (The form: the cage as its Fields have moved it, which is what the handles, the lines and the faces show.)
      const record = cageForm(object), count = cagePartCount(record, part);
      // (Edges or faces chosen that the cage no longer has, its cells changed under them: let go.)
      if (owner === object && items.some(item => item >= count)) pick(object, []);
      // (A soft selection's weights go by where the points show: measured again once the cage or its grid has changed
      // and no gesture holds the points.)
      if (owner === object && soft.on && softFor && !gesture && !drag && !slide && (softFor.record !== cageForm(object) || softFor.built !== cageBuilt(object))) rechoose();
      if (owner === object && reseat(object)) onMoved();
      // (The Cage changed under the choice: which are its twins now, and how many the Inspector's row says there are.)
      if (owner === object && !gesture && !drag && !slide && mirrorNow(object) !== litBy) { remark(object); tellRows(); }
      const twins = owner === object ? twinsOf(object, items) : [];
      // (New cells pulled out whose first form has not come: the handles and lines stay as they were drawn last, and do
      // not fall back to the control cage for a moment.)
      if (gesture?.pull?.put && onSurface && cageBuilt(object)?.points.length !== 3 * record.verts.length) { tellTint(); return; }
      if (buttons.length < count) {
        while (buttons.length < count) buttons.push(makeButton(buttons.length));
        // (The new faces of a tool or a pull are chosen before they have handles.)
        if (owner === object) remark(object);
      }
      for (let i = count; i < buttons.length; i++) setProperty(buttons[i], 'hidden', true);
      const camera = getCamera(); camera.updateMatrixWorld();
      const rect = canvas.getBoundingClientRect(), bounds = canvas.parentElement!.getBoundingClientRect();
      const shown = handlePlaces(object), pinned = part === 'point' ? pinnedPoints(record) : new Set<number>();
      const projected = shown.map(({ at, facing }) => {
        if (!at) return { depth: 0, hidden: true, point: new THREE.Vector2() };
        const depth = at.clone().applyMatrix4(camera.matrixWorldInverse).z, p = at.clone().project(camera);
        return { depth, hidden: !facing || depth >= 0 || p.z < -1 || p.z > 1, point: new THREE.Vector2((p.x + 1) / 2 * rect.width, (1 - p.y) / 2 * rect.height) };
      });
      // The control cage, drawn between its points, with Points on surface off.
      const edges = onSurface && cageBuilt(object)?.points.some(Number.isFinite) ? [] : cageOuterEdges(record);
      while (lines.length < edges.length) {
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        wires.append(line); lines.push(line);
      }
      const controls = edges.length ? record.verts.map((_, id) => {
        const at = cagePointWorld(object, record, id), depth = at.clone().applyMatrix4(camera.matrixWorldInverse).z, p = at.project(camera);
        return { behind: depth >= 0, x: rect.left - bounds.left + (p.x + 1) / 2 * rect.width, y: rect.top - bounds.top + (1 - p.y) / 2 * rect.height };
      }) : [];
      lines.forEach((line, i) => {
        const edge = edges[i], a = edge && controls[edge[0]], b = edge && controls[edge[1]];
        const hidden = !a || !b || a.behind || b.behind;
        setAttribute(line, 'visibility', hidden ? 'hidden' : 'visible');
        if (hidden) return;
        setAttribute(line, 'x1', a.x.toFixed(1)); setAttribute(line, 'y1', a.y.toFixed(1));
        setAttribute(line, 'x2', b.x.toFixed(1)); setAttribute(line, 'y2', b.y.toFixed(1));
      });
      // Edges or faces picked: the outer edges drawn along the surface (the control cage's own lines stand for them
      // with Points on surface off), those chosen marked, and a chosen face filled.
      const laid = part === 'point' || edges.length ? undefined : laidParts(object), outer = cageOuterEdges(record);
      const marked = new Set(part === 'edge' ? items : []), other = new Set(part === 'edge' ? twins : []);
      lines.forEach((line, i) => {
        setAttribute(line, 'data-chosen', String(marked.has(i) && i < edges.length));
        setAttribute(line, 'data-twin', String(other.has(i) && i < edges.length));
        setAttribute(line, 'data-creased', String(i < edges.length && (record.creases[cagePartKey(edges[i])] ?? 0) > 0));
      });
      const screen = (at: THREE.Vector3) => {
        const behind = at.clone().applyMatrix4(camera.matrixWorldInverse).z >= 0, p = at.project(camera);
        return behind ? null : `${(rect.left - bounds.left + (p.x + 1) / 2 * rect.width).toFixed(1)},${(rect.top - bounds.top + (1 - p.y) / 2 * rect.height).toFixed(1)}`;
      };
      // (Each edge's places on the screen, lower point first: none for a place the surface lacks, one buried where
      // branches run together, or behind the view.)
      const placed = laid ? seat(object) : undefined, at = new THREE.Vector3();
      const along = laid ? outer.map((_, e) => Array.from({ length: laid.along }, (_, i) => {
        const from = 3 * (laid.along * e + i);
        return Number.isFinite(laid.edges[from]) ? screen(at.set(laid.edges[from], laid.edges[from + 1], laid.edges[from + 2]).applyMatrix4(object.matrixWorld)) : null;
      })) : [];
      const faces = laid ? placed! : undefined;
      while (curves.length < along.length) {
        const curve = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
        wires.append(curve); curves.push(curve);
      }
      curves.forEach((curve, e) => {
        // An edge is drawn where its handle stands: about its middle, as far each way as the surface has it.
        const row = along[e], middle = laid ? laid.along >> 1 : 0;
        const hidden = !row || !row[middle] || !placed!(laid!.edges, 3 * (laid!.along * e + middle), laid!.edgeNormals, 3 * e).facing;
        setAttribute(curve, 'visibility', hidden ? 'hidden' : 'visible');
        setAttribute(curve, 'data-chosen', String(!hidden && marked.has(e)));
        setAttribute(curve, 'data-twin', String(!hidden && other.has(e)));
        setAttribute(curve, 'data-creased', String(!hidden && (record.creases[cagePartKey(outer[e])] ?? 0) > 0));
        if (hidden) return;
        let first = middle, last = middle;
        while (first > 0 && row[first - 1]) first--;
        while (last < row.length - 1 && row[last + 1]) last++;
        setAttribute(curve, 'points', row.slice(first, last + 1).join(' '));
      });
      const filled = part === 'face' ? [...items, ...twins] : [], sides = cageFaceEdges(record), whole = filled.length ? cageBuilt(object)?.skin : undefined, eye = whole && eyeIn(object, camera);
      while (fills.length < filled.length) {
        const fill = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
        wires.prepend(fill); fills.push(fill);
      }
      fills.forEach((fill, i) => {
        const face = filled[i];
        let corners: (string | null)[] = [];
        if (face !== undefined && laid) {
          // (Around the face along its four edges on the surface, by the places the surface has of them, so that a
          // face beside a junction is filled as far as it shows. One whose middle faces away, as far as it is in sight: it
          // may have been chosen by its clay there.)
          const normal = laid.faceNormals.subarray(3 * face, 3 * face + 3);
          if (faces!(laid.faces, 3 * face, laid.faceNormals, 3 * face).facing) corners = sides[face].flatMap(({ edge, back }) => {
            const row = along[edge];
            return (back ? [...row].reverse() : row).slice(0, -1).filter(Boolean);
          });
          else if (eye && whole!.corners.length === 4 * count) corners = faceInSight(whole!, face, eye, normal).map(place => screen(at.fromArray(place).applyMatrix4(object.matrixWorld)));
        } else if (face !== undefined) corners = cagePartPoints(record, 'face', face).map(id => screen(cagePointWorld(object, record, id)));
        const hidden = corners.length < 3 || corners.includes(null);
        setAttribute(fill, 'visibility', hidden ? 'hidden' : 'visible');
        setAttribute(fill, 'data-twin', String(i >= items.length));
        if (!hidden) setAttribute(fill, 'points', corners.join(' '));
      });
      // An Inset under the hand: the lines it will cut, on the form.
      const cutting = gesture?.owner === object && gesture.pull?.way === 'scale' ? gesture.pull : null, skin = cutting?.amount ? cageBuilt(object)?.skin : undefined;
      const cut = skin && skin.corners.length === 4 * count ? insetLines(skin, [...items, ...twins], cutting!.amount).filter(({ face }) => projected[face] && !projected[face].hidden) : [];
      while (cuts.length < cut.length) {
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
        line.setAttribute('data-cut', 'true'); wires.append(line); cuts.push(line);
      }
      cuts.forEach((line, i) => {
        const row = cut[i]?.places.map(place => screen(at.fromArray(place).applyMatrix4(object.matrixWorld)));
        const hidden = !row || row.includes(null);
        setAttribute(line, 'visibility', hidden ? 'hidden' : 'visible');
        if (!hidden) setAttribute(line, 'points', row.join(' '));
      });
      // Nearest first, so each spot's handle is its front point (as a Lattice's).
      const dragged = drag?.button ? buttons.indexOf(drag.button) : -1;
      const moving = new Set(drag ? chosen() : []);
      const order = projected.map((_, i) => i).sort((a, b) => Number(b === dragged) - Number(a === dragged) || projected[b].depth - projected[a].depth);
      stacks = new Map();
      const cells = new Map<string, number[]>(), cell = (x: number, y: number) => `${x},${y}`, rank = new Map<number, number>();
      const near = (i: number) => {
        const { point } = projected[i], cx = Math.floor(point.x / 6), cy = Math.floor(point.y / 6);
        let found: number | undefined;
        for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) for (const f of cells.get(cell(x, y)) ?? []) {
          if (moving.has(f) === moving.has(i) && projected[f].point.distanceTo(point) < 6 && (found === undefined || rank.get(f)! < rank.get(found)!)) found = f;
        }
        return found;
      };
      for (const i of order) {
        const button = buttons[i], { hidden, point } = projected[i];
        const front = hidden || i === dragged ? undefined : near(i);
        if (front !== undefined) stacks.get(front)!.unshift(i);
        else if (!hidden) {
          stacks.set(i, [i]); rank.set(i, rank.size);
          const key = cell(Math.floor(point.x / 6), Math.floor(point.y / 6));
          const list = cells.get(key); if (list) list.push(i); else cells.set(key, [i]);
        }
        setProperty(button, 'hidden', hidden || front !== undefined);
        setProperty(button, 'disabled', drag ? drag.button !== button : !canEdit());
        setProperty(button.dataset, 'pinned', String(pinned.has(i)));
        if (button.hidden) continue;
        setProperty(button.style, 'left', `${rect.left - bounds.left + point.x}px`);
        setProperty(button.style, 'top', `${rect.top - bounds.top + point.y}px`);
        setProperty(button.dataset, 'dragging', String(drag?.button === button && drag.started));
      }
      const selected = new Set(chosen());
      for (let i = 0; i < count; i++) {
        const button = buttons[i], stack = stacks.get(i);
        if (stack && stack.length > 1) {
          setProperty(button.dataset, 'stack', String(stack.length));
          setAttribute(button, 'aria-label', `Cage ${part}s ${stack.map(index => index + 1).join(', ')}`);
          setAttribute(button, 'aria-pressed', String(stack.every(index => selected.has(index))));
        } else {
          if (button.dataset.stack !== undefined) delete button.dataset.stack;
          setAttribute(button, 'aria-label', `Cage ${part} ${i + 1}`);
          setAttribute(button, 'aria-pressed', String(selected.has(i)));
        }
      }
      tellTint();
    },
  };
  redraw = () => handles.update();
  return handles;
}
