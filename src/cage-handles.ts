import * as THREE from 'three';
import { setAttribute, setProperty } from './dom-sync';
import { boxHoldsPage } from './box-presses';
import { cageBuilt, endCageDrag, startCageDrag } from './cage-volumes';
import { cagePointWorld, movedCage, pinnedPoints, type CageGestureStart } from './cage-edit';
import type { CageRecord } from './cage-record';
import { CAGE_PARTS, cageFaceEdges, cageLinks, cageOuterEdges, cagePartCount, cagePartKey, cagePartPoints, cagePartsPoints, type CagePart } from './cage-parts';
import { SOFT_REACH_SHARE, softCore, softPoints, softReach, softReachDragged, type SoftCore, type SoftSettings } from './cage-soft';
import { SOFT_CURVE_INDEX, softPointsShown, softStretches, softTint, type SoftTint } from './soft-tint';
import { setSoftStrength, softDragWay, softStrength, softStrengthDragged, strengthLook, strengthSaid, strengthWords } from './soft-strength';
import { SOFT_FIELD_NAMES, cageBaseUnder, cageFieldsActing, cageFieldsOf, cageForm, previewCageField, softFieldJoined, softFieldMade, type CageField, type CageFieldPreview,
  softFieldFrame, softFieldsHold, type SoftKind } from './cage-fields';
import type { FieldData } from './field';
import { CAGE_TOOLS, cageRefusalWords, cageChosenAfter, cageCreased, cageCreaseOf, cageEditOf, cageSlid, cageSlideMerges, cageSlideWords, cageToolFor, cageToolRefusal, cageToolsOf,
  type CageEdit, type CageEdited, type CageRail, type CageSlide, type CageTool } from './cage-tools';
import { CAGE_MM_PER_UNIT, isCage } from './grid-shape';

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
// the surface while edges or faces are picked, those chosen in the accent colour, a chosen face filled.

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
   * along (cageSlide). `step`: one Undo step around `change`. `say`: the footer. `show`: the tools' buttons
   * (cage-tools-view.ts), told what they may do now, or nothing while no edges or faces are picked. */
  tools?: {
    edit: (record: CageRecord, edit: Exclude<CageEdit, { kind: 'slide' }>) => Promise<CageEdited>;
    slide?: (record: CageRecord, edges: number[][]) => Promise<CageSlide>;
    step: (change: () => void) => void;
    /** Whether an edit is open (a slider held, a value being scrubbed): a step now would close it early. */
    editing?: () => boolean;
    say: (words: string) => void;
    show?: (state: CageToolsState | null) => void;
    /** Soft selection's row (cage-soft-view.ts), told its settings, or nothing while no Cage's points show. */
    showSoft?: (state: (SoftSettings & { carried: number }) | null) => void;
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
  // `softHeart`: the stretches of what is chosen that the weights were measured from (their ends are chosen points).
  // The display tints the clay by the same measure (soft-tint.ts): `tell` hands it the stretches where the chosen
  // points' targets now are, so the gradient follows a drag, and asks the page for a frame when they have changed.
  let softHeart: SoftCore[] = [];
  function tellTint() {
    // (A soft Field that is selected shows its own reach on its Cage: the page says so, cage-fields.ts.)
    const field = tools?.fieldTint?.() ?? null;
    // (Nothing asked and nothing held: nothing to do, at every frame of every Cage shown.)
    if (!soft.on && !softTint.tint && !field) return;
    const object = getSelected(), on = soft.on && !!owner && owner === object && softHeart.length > 0 && !overlay.hidden;
    const at = new Map<number, THREE.Vector3>();
    if (on) for (const point of firm()) at.set(point.userData.cagePoint as number, point.position);
    // (A side that two chosen faces share is one stretch, at the heavier weight: the display holds only so many.)
    const once = new Map<string, SoftCore>();
    if (on) for (const stretch of softHeart) {
      const key = `${Math.min(stretch.a, stretch.b)} ${Math.max(stretch.a, stretch.b)}`, had = once.get(key);
      if (!had || had.weight < stretch.weight) once.set(key, stretch);
    }
    const stretches = on ? softStretches([...once.values()].flatMap(({ a, b, weight }) => at.has(a) && at.has(b) ? [{ a: at.get(a)!.toArray(), b: at.get(b)!.toArray(), weight }] : [])) : null;
    // (Along the cage a pixel's weight is that of the cage's points about it: those that move where their targets are.)
    const shown = on && soft.along ? places(object!) : [], moving = new Map(points.map(point => [point.userData.cagePoint as number, point]));
    const spots = on && soft.along ? softPointsShown((object!.userData.cage as CageRecord).verts.map((_, id) => {
      const point = moving.get(id);
      return { at: (point?.position ?? targetPlace(object!, id, shown)).toArray(), weight: point ? point.userData.selectionWeight as number ?? 1 : 0 };
    }), cageLinks(object!.userData.cage as CageRecord), softReach(soft.reach), soft.curve) : undefined;
    const alike = (one: Float32Array | undefined, other: Float32Array | undefined) => one === other || !!one && !!other && one.length === other.length && one.every((value, i) => value === other[i]);
    const was = softTint.tint, now = spots ? { object: object!, stretches: new Float32Array(0), reach: softReach(soft.reach), curve: SOFT_CURVE_INDEX[soft.curve], points: spots, look: strengthLook() } : stretches?.length ? { object: object!, stretches, reach: softReach(soft.reach), curve: SOFT_CURVE_INDEX[soft.curve], look: strengthLook() } : field;
    const same = !was || !now ? was === now : was.object === now.object && was.reach === now.reach && was.curve === now.curve && was.look === now.look
      && alike(was.points, now.points) && was.stretches.length === now.stretches.length && was.stretches.every((value, i) => value === now.stretches[i])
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
  type Left = { preview: CageFieldPreview; kind: SoftKind | null };
  let gesture: (CageGestureStart & { owner: THREE.Mesh; base: CageRecord; fields: CageField[]; core: number[]; ends: number[]; centre: THREE.Vector3; made: object; joined: object;
    join: Kept | null; left: Left | null; cancelled: boolean }) | null = null;
  // The Field the last soft move left, and all that must still be as it was for the next nudge to join it (the
  // owner's rule: the same selection, reach and falloff, the same kind of move, nothing else done in between).
  type Kept = { field: THREE.Mesh; owner: THREE.Mesh; base: CageRecord; chosen: string; reach: number; curve: string; data: FieldData; matrix: THREE.Matrix4; kind: SoftKind };
  let kept: Kept | null = null;
  const chosenKey = () => `${part}:${chosen().join(',')}:${chosenWeights().join(',')}`;
  const leavesField = () => soft.on && soft.field !== false && !!tools?.fields;
  const raycaster = new THREE.Raycaster(), pointer = new THREE.Vector2();
  let redraw = () => {};
  type Drag = { object: THREE.Mesh; id: number; button: HTMLButtonElement; plane: THREE.Plane; start: THREE.Vector3; positions: THREE.Vector3[];
    x: number; y: number; started: boolean };
  let drag: Drag | null = null;
  // Points on one spot share the nearest one's handle (as a Lattice's do): keyed by that handle's point.
  let stacks = new Map<number, number[]>();
  // (A handle for each point, edge and face, made as first shown: those of the part picked show.)
  const pools: Record<CagePart, HTMLButtonElement[]> = { point: [], edge: [], face: [] };
  let buttons = pools.point;
  const lines: SVGLineElement[] = [], curves: SVGPolylineElement[] = [], fills: SVGPolygonElement[] = [];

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
    const picked = chosen(), weights_ = chosenWeights(), active = picked[picked.length - 1];
    const weighed = new Map(picked.map((index, i) => [index, weights_[i]]));
    // (A handle that is carried along is tinted by its weight: a point's own, an edge's or a face's the mean of its
    // points', those chosen counting whole.)
    const whole = new Set(ids), record = object?.userData.cage as CageRecord | undefined;
    const carriedAt = (index: number) => {
      if (!softOf.size || !record || weighed.has(index)) return 0;
      const of = cagePartPoints(record, part, index);
      return of.length ? of.reduce((sum, id) => sum + (whole.has(id) ? 1 : softOf.get(id) ?? 0), 0) / of.length : 0;
    };
    buttons.forEach((button, index) => {
      const carried = carriedAt(index);
      setAttribute(button, 'aria-pressed', String(weighed.has(index)));
      setProperty(button.dataset, 'active', String(index === active));
      setProperty(button.dataset, 'soft', String(carried > 0));
      button.style.setProperty('--selection-weight', String(weighed.get(index) ?? carried));
    });
    overlay.dataset.selectedPoints = String(points.length - softOf.size);
    overlay.dataset.softPoints = String(softOf.size);
    overlay.dataset.selectedParts = String(picked.length);
    if (notify) onSelectionChange();
  }
  /** Chooses `list` of the part picked: points themselves, or edges or faces, whose points then move (each point's
   * weight the most any of its parts has). */
  function pick(object: THREE.Mesh | null, list: number[], notify = true, weights?: number[]) {
    if (part === 'point' || !object) { choose(object, object ? list : [], notify, weights); return; }
    const record = object.userData.cage as CageRecord, count = cagePartCount(record, part);
    items = [...new Set(list)].filter(item => Number.isInteger(item) && item >= 0 && item < count);
    itemWeights = items.map(item => weights?.[list.indexOf(item)] ?? 1);
    const moved = cagePartsPoints(record, part, items, itemWeights);
    choose(object, moved.ids, notify, moved.weights);
  }
  /** The choice made again as it stands: the points a soft selection carries along are measured afresh. */
  function rechoose(notify = true) {
    if (!owner) return;
    const weights = chosenWeights();
    if (part === 'point') choose(owner, chosen(), notify, weights); else pick(owner, [...items], notify, weights);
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
      if (stronger) { tools?.say(strengthWords()); tools?.showSoft?.({ ...soft, carried: owner === getSelected() ? softOf.size : 0 }); redraw(); }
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
    tools?.showSoft?.({ ...soft, carried: owner === getSelected() ? softOf.size : 0 });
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
    const object = owner;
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
    gesture = { owner: object, record, base, fields: cageFieldsActing(object).fields, core, ends, centre, made: {}, joined: {}, join, left: null, cancelled: false, handles: points.map(point => {
      const id = point.userData.cagePoint as number;
      return { id, handle: point.position.clone(), point: cagePointWorld(object, record, id), weight: THREE.MathUtils.clamp(point.userData.selectionWeight ?? 1, 0, 1), soft: isSoft(point) };
    }) };
    const rect = canvas.getBoundingClientRect();
    startCageDrag(object, cagePreviewPixel(object, getCamera(), rect.width, rect.height));
  }
  function apply() {
    // (After Escape the page lays the points out once more, back where they began, and then ends the gesture:
    // nothing is made of that. A turn's memory would read the unturned points as the whole turn nearest it.)
    if (!gesture || gesture.cancelled || gesture.owner !== owner || !owner) return;
    const linear = (point: THREE.Mesh) => { if (point.matrixAutoUpdate) point.updateMatrix(); return new THREE.Matrix3().setFromMatrix4(point.matrix); };
    // (The form the hand asks for: the gesture began from the form, so this is where each point should show.)
    const next = movedCage(owner, gesture, points.map(point => ({ at: point.position, linear: linear(point) })));
    // A soft move kept as a Field: the Cage's own record stays, and the Field, shown before it is kept, makes the form.
    const left = leavesField() ? leaving() : null;
    previewCageField(owner, left?.preview ?? null);
    gesture.left = left;
    // Else the points themselves move: under Fields, each to the place that then shows where the hand put it.
    const moved = left || next === gesture.record ? gesture.base : !gesture.fields.length ? next
      : cageBaseUnder(gesture.base, gesture.fields, new Map(next.verts.flatMap((place, id) => place !== gesture!.record.verts[id] ? [[id, place] as [number, [number, number, number]]] : [])));
    if (moved !== owner.userData.cage) owner.userData.cage = moved;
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
    previewCageField(gesture.owner, null); gesture.left = null; gesture.cancelled = true;
    gesture.owner.userData.cage = gesture.base;
    if (!owner || gesture.owner !== owner) return;
    gesture.handles.forEach(({ handle }, i) => {
      const point = points[i];
      if (!point) return;
      point.position.copy(handle); point.quaternion.identity(); point.scale.setScalar(1); point.matrixAutoUpdate = true; point.updateMatrix();
    });
  }
  function end() {
    // (A soft Field moved elsewhere on its Cage takes hold of the points there.)
    if (fieldDrag) { softFieldsHold(fieldDrag); endCageDrag(fieldDrag); fieldDrag = null; }
    if (!gesture) return;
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
    if (!drag) return;
    const current = drag; drag = null;
    if (cancelled && current.started) cancel();
    if (current.button.hasPointerCapture(current.id)) current.button.releasePointerCapture(current.id);
    setNavigation(true);
    if (current.started) { onChange(); onEnd(); }
  }
  function makeButton(index: number) {
    const button = document.createElement('button'), made = part;
    button.type = 'button';
    button.dataset[made === 'point' ? 'cagePoint' : made === 'edge' ? 'cageEdge' : 'cageFace'] = String(index);
    button.setAttribute('aria-label', `Cage ${made} ${index + 1}`);
    button.setAttribute('aria-pressed', 'false');
    button.title = `Click to select · Shift-click to toggle · W/E/R moves, scales and turns selected ${made}s · Drag to move in the view plane`;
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
      const stack = stacks.get(index) ?? [index], all = stack.every(i => indices.includes(i));
      if (event.shiftKey) {
        for (const i of stack) {
          const previous = indices.indexOf(i);
          if (all) { indices.splice(previous, 1); weights.splice(previous, 1); }
          else if (previous < 0) { indices.push(i); weights.push(1); }
        }
        pick(object, indices, true, weights);
        return;
      }
      // Grabbing an already selected point moves the whole point selection.
      if (!all) pick(object, stack);
      setNavigation(false);
      const anchor = part === 'point' ? targetPlace(object, index) : handlePlaces(object)[index]?.at ?? targetPlace(object, cagePartPoints(object.userData.cage as CageRecord, part, index)[0]);
      const normal = getCamera().getWorldDirection(new THREE.Vector3());
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, anchor);
      const start = ray(event).intersectPlane(plane, new THREE.Vector3());
      if (!start) { setNavigation(true); return; }
      drag = { object, id: event.pointerId, button, plane, start, positions: points.map(point => point.position.clone()),
        x: event.clientX, y: event.clientY, started: false };
      button.setPointerCapture(event.pointerId);
    };
    button.onlostpointercapture = () => { if (drag?.button === button) finish(true); };
    overlay.append(button);
    return button;
  }
  window.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    event.preventDefault(); event.stopPropagation();
    if (!drag.started) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) <= 4) return;
      // (The page's beginTransform: the Undo step, and this editor's own begin.)
      onStart(); drag.started = true;
      begin();
    }
    const hit = ray(event).intersectPlane(drag.plane, new THREE.Vector3());
    if (!hit) return;
    const delta = hit.sub(drag.start).multiplyScalar(soft.on ? softStrength() : 1);
    points.forEach((point, i) => { point.position.copy(drag!.positions[i]).addScaledVector(delta, point.userData.selectionWeight ?? 1); point.updateMatrix(); });
    apply(); onChange();
  }, { capture: true, passive: false });
  window.addEventListener('pointerup', event => {
    if (event.pointerId !== drag?.id) return;
    event.preventDefault(); event.stopPropagation(); finish(false);
  }, true);
  window.addEventListener('pointercancel', event => { if (event.pointerId === drag?.id) finish(true); }, true);
  window.addEventListener('blur', () => finish(true));
  // B, as Maya's: pressed and let go, it switches soft selection; held while the pointer is dragged sideways in the
  // view, it sets the reach, a ring round what is chosen showing how far.
  let softKey: { dragged: boolean } | null = null;
  let reaching: { id: number; x: number; y: number; way: 'reach' | 'strength' | null; strength: number; reach: number; perPixel: number } | null = null;
  const isSoftKey = (event: KeyboardEvent) => (event.key === 'b' || event.key === 'B') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
  const ring = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  ring.setAttribute('class', 'cage-soft-ring'); ring.style.display = 'none';
  wires.append(ring);
  function showRing() {
    const chosen = firm(), object = owner;
    if (!reaching || !object || !chosen.length) { ring.style.display = 'none'; return; }
    const camera = getCamera(), rect = canvas.getBoundingClientRect(), bounds = canvas.parentElement!.getBoundingClientRect(), middle = new THREE.Vector3();
    camera.updateMatrixWorld();
    for (const point of chosen) middle.add(point.position);
    const p = middle.divideScalar(chosen.length).project(camera);
    // (Placed as the handles are: by the canvas, within the view that holds it.)
    ring.setAttribute('cx', String(rect.left - bounds.left + (p.x + 1) / 2 * rect.width)); ring.setAttribute('cy', String(rect.top - bounds.top + (1 - p.y) / 2 * rect.height));
    ring.setAttribute('r', String(Math.max(1, soft.reach / reaching.perPixel)));
    ring.style.display = '';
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
    ring.style.display = 'none';
    setNavigation(true);
    // (Now the gizmo is told of the points that move, and the Inspector's row of the reach.)
    rechoose();
    tools?.showSoft?.({ ...soft, carried: owner === getSelected() ? softOf.size : 0 });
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
      tools?.showSoft?.({ ...soft, carried: softOf.size }); redraw();
      return;
    }
    soft = { ...soft, reach: softReachDragged(reaching.reach, event.clientX - reaching.x, reaching.perPixel) };
    rechoose(false); showRing();
    tools?.say(`Soft selection · Reach ${softSaid(soft.reach)} mm${strengthSaid()} · ${softOf.size} more point${softOf.size === 1 ? '' : 's'} within it`);
    tools?.showSoft?.({ ...soft, carried: softOf.size });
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
  /** What the tools' buttons may do now (CageToolsState), or nothing while no edges or faces are picked. */
  function toolsState(): CageToolsState | null {
    const object = getSelected();
    if (!tools || !object || part === 'point') return null;
    const record = object.userData.cage as CageRecord, mine = owner === object ? items : [], busy = !canEdit() || !isVisible();
    return { part, chosen: mine.length, ...(part === 'edge' && cageCreaseOf(record, mine) !== undefined ? { crease: cageCreaseOf(record, mine) } : {}),
      tools: cageToolsOf(part).map(tool => {
        const refusal = cageToolRefusal(tool, part, mine.length) ?? (working || slide ? 'A tool is at work' : busy ? 'Finish the active operation first' : undefined);
        return refusal ? { tool, refusal } : { tool };
      }), working,
      // (A slide under way is not refused by the work it makes itself.)
      ...(part === 'edge' && tools.slide ? { slide: { sliding: !!slide, ...(slide ? (working ? { refusal: 'A tool is at work' } : {}) : slideRefusal(mine.length, busy) ? { refusal: slideRefusal(mine.length, busy) } : {}) } } : {}) };
  }
  /** Creases the chosen edges by `weight` (0 to 1), in one Undo step. */
  function crease(weight: number) {
    const object = getSelected();
    if (!tools || !object || object !== owner || part !== 'edge' || working || slide || !canEdit() || tools.editing?.()) return;
    const record = object.userData.cage as CageRecord, next = cageCreased(record, items, weight);
    if (next === record) return;
    tools.step(() => { object.userData.cage = next; });
    const now = cageCreaseOf(next, items) ?? 0;
    tools.say(`Crease · ${items.length} edge${items.length === 1 ? '' : 's'} at ${Number(now.toFixed(2))}${now ? '' : ', smooth again'}`);
  }
  /** Uses `tool` on what is chosen. Crease turns the chosen edges crisp, or smooth again where all are crisp. The
   * others are asked of the cage helper: when the cage comes back it takes the Cage's place in one Undo step and its
   * new faces or edges are chosen, unless the Cage has changed meanwhile, when nothing is done and the footer says so. */
  function useTool(tool: CageTool) {
    const object = getSelected();
    if (!tools || !object) return;
    const { name } = CAGE_TOOLS[tool];
    if (working || slide) { tools.say(`${name} · Another tool is still at work`); return; }
    const mine = owner === object ? items : [];
    const refusal = !canEdit() || tools.editing?.() ? 'Finish the active operation first' : cageToolRefusal(tool, part, mine.length);
    if (refusal) { tools.say(refusal); return; }
    const record = object.userData.cage as CageRecord;
    if (tool === 'crease') { crease(cageCreaseOf(record, mine) === 1 ? 0 : 1); return; }
    // (What is asked, worked out before anything is marked as at work.)
    const asked = cageEditOf(record, tool, mine);
    working = true;
    tools.say(`${name} · Working`);
    tools.edit(record, asked).then(edited => {
      working = false;
      // Another shape is selected by now, or this one was made anew (Undo, a project opened): nothing is done, and
      // nothing said over what the footer says of that.
      if (getSelected() !== object) { /* dropped */ }
      else if (object.userData.cage !== record) tools.say(`${name} · The Cage changed meanwhile, so nothing was done · Try again`);
      else if (gesture || drag || !canEdit() || tools.editing?.()) tools.say(`${name} · The page was busy when the new cage came, so nothing was done · Try again`);
      else {
        tools.step(() => {
          object.userData.cage = edited.model;
          softFieldsHold(object, record);
          if (part !== edited.part) setPart(edited.part, false);
          pick(object, cageChosenAfter(edited.model, edited), true);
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
   * and, once the helper has answered, the rails and the edges that slide. `open`: its Undo step is open, as a drag's is. `let`: the slider was
   * let go before the rails came. */
  type Slide = { object: THREE.Mesh; record: CageRecord; percent: number; rails?: CageRail[]; edges?: number[][]; open?: true; let?: true; shown?: CageRecord };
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
      const record = object.userData.cage as CageRecord, edges = cageOuterEdges(record), asked = items.map(item => [...edges[item]]);
      const mine: Slide = { object, record, percent, ...(done ? { let: true as const } : {}) };
      slide = mine;
      tools.say('Slide · Working');
      tools.slide(record, asked).then(planned => {
        if (slide !== mine) return;
        // (Another shape selected, the Cage changed or the page busy since: nothing is done.)
        if (!slideHolds() || gesture || drag || !canEdit() || tools.editing?.()) {
          slideOver(getSelected() === mine.object ? 'Slide · The Cage changed or the page was busy meanwhile, so nothing was done · Try again' : undefined);
          return;
        }
        mine.rails = planned.rails; mine.edges = planned.edges;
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
    tools?.say(cageSlideMerges(slide.percent) ? 'Slide · Let go here to merge the loop into the one it has reached'
      : `Slide · ${signed(slide.percent)} of the way to the next loop · Drag to either end to merge the two`);
  }
  /** The slider was let go: the loop stays, or is merged into the next. */
  function slideEnd() {
    const mine = slide;
    if (!mine?.rails || !mine.edges || !tools) return;
    const count = mine.edges.length, loop = `${count} edge${count === 1 ? '' : 's'}`;
    if (!cageSlideMerges(mine.percent)) {
      slidTo(mine.percent);
      slideOver(mine.percent ? `Slide · ${loop} slid ${signed(mine.percent)} of the way to the next loop · Ctrl+Z undoes` : 'Slide · The loop is back where it was');
      return;
    }
    slidTo(mine.percent);
    working = true;
    tools.say('Slide · Merging the loop into the one it has reached');
    // (The edges the helper planned for, whatever is chosen by now.)
    tools.edit(mine.record, { kind: 'merge', edges: mine.edges.map(edge => [...edge]), side: mine.percent > 0 ? 1 : -1 }).then(edited => {
      working = false;
      if (slide !== mine) return;
      // (The Cage is no longer the slide's: the merged cage is not put in its place, and the pose is taken back.)
      if (!slideHolds()) { slideOver(undefined, true); return; }
      mine.object.userData.cage = edited.model;
      softFieldsHold(mine.object, mine.record);
      pick(mine.object, cageChosenAfter(edited.model, edited), true);
      onChange();
      const fewer = mine.record.verts.length - edited.model.verts.length;
      slideOver(`Slide · The loop was merged into the one it reached: ${fewer} point${fewer === 1 ? '' : 's'} fewer, the form as it was · Ctrl+Z undoes`);
    }, error => {
      working = false;
      if (slide !== mine) return;
      slideOver(`Slide · ${cageSlideWords(error instanceof Error ? error.message : String(error))} · The loop is back where it was`, true);
    });
    tools.show?.(toolsState());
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
      if (part === 'point') choose(object, kept.indices, true, kept.weights); else pick(object, kept.items!, true, kept.itemWeights);
    },
    /** The tools (cage-tools.ts): one used, as its button or its key asks; the chosen edges' crease set; and the
     * buttons told what they may do now (the page's palette asks, as the selection or the scene changes). */
    useTool, setCrease: crease, slideTo,
    syncTools() { tools?.show?.(toolsState()); tools?.showSoft?.(getSelected() ? { ...soft, carried: owner === getSelected() ? softOf.size : 0 } : null); },
    get toolsState() { return toolsState(); },
    /** Points, edges or faces: what is picked (1, 2, 3; the Inspector). */
    get part() { return part; },
    setPart(next: CagePart) { setPart(next); },
    /** What is chosen of the part picked, by number, with its weight, as Box, Lasso and Paint take it. */
    get chosen() { const weights = chosenWeights(); return owner === getSelected() ? chosen().map((index, i) => ({ id: String(index), weight: weights[i] })) : []; },
    /** Chooses of the part picked: points, edges or faces by their numbers (Box, Lasso, Paint). */
    select(list: number[], weights?: number[]) { const object = getSelected(); if (object) pick(object, list, true, weights); },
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
    selectPoints(indices: number[], weights?: number[]) { const object = getSelected(); if (!object) return; setPart('point', false); choose(object, indices, true, weights); },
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
    get softened() { return !!gesture && soft.on; },
    setSoft(patch: Partial<SoftSettings> & { strength?: number }) { return setSoft(patch); },
    /** What the palette says of the points chosen: how many, and how many of those are pinned, which stay put. */
    get summary() {
      const object = getSelected(), chosen = owner && owner === object ? firm() : [];
      if (!chosen.length) return 'Whole cage';
      const pins = pinnedPoints(owner!.userData.cage as CageRecord), held = chosen.filter(point => pins.has(point.userData.cagePoint as number)).length;
      const more = softOf.size ? ` · soft: ${softOf.size} more point${softOf.size === 1 ? '' : 's'} move${softOf.size === 1 ? 's' : ''} with ${part === 'point' && chosen.length === 1 || part !== 'point' && items.length === 1 ? 'it' : 'them'}` : '';
      if (part === 'point') return `${chosen.length} point${chosen.length === 1 ? '' : 's'} selected${held ? ` (${held} pinned, which stay${held === 1 ? 's' : ''} put)` : ''}${more}`;
      return `${items.length} ${part}${items.length === 1 ? '' : 's'} selected${held ? ` (${held} of ${items.length === 1 ? 'its' : 'their'} points pinned, which stay${held === 1 ? 's' : ''} put)` : ''}${more}`;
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
      while (buttons.length < count) buttons.push(makeButton(buttons.length));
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
      const marked = new Set(part === 'edge' ? items : []);
      lines.forEach((line, i) => {
        setAttribute(line, 'data-chosen', String(marked.has(i) && i < edges.length));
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
        setAttribute(curve, 'data-creased', String(!hidden && (record.creases[cagePartKey(outer[e])] ?? 0) > 0));
        if (hidden) return;
        let first = middle, last = middle;
        while (first > 0 && row[first - 1]) first--;
        while (last < row.length - 1 && row[last + 1]) last++;
        setAttribute(curve, 'points', row.slice(first, last + 1).join(' '));
      });
      const filled = part === 'face' ? items : [], sides = cageFaceEdges(record);
      while (fills.length < filled.length) {
        const fill = document.createElementNS('http://www.w3.org/2000/svg', 'polygon');
        wires.prepend(fill); fills.push(fill);
      }
      fills.forEach((fill, i) => {
        const face = filled[i];
        let corners: (string | null)[] = [];
        if (face !== undefined && laid) {
          // (Around the face along its four edges on the surface, by the places the surface has of them, so that a
          // face beside a junction is filled as far as it shows; not drawn where it faces away.)
          if (faces!(laid.faces, 3 * face, laid.faceNormals, 3 * face).facing) corners = sides[face].flatMap(({ edge, back }) => {
            const row = along[edge];
            return (back ? [...row].reverse() : row).slice(0, -1).filter(Boolean);
          });
        } else if (face !== undefined) corners = cagePartPoints(record, 'face', face).map(id => screen(cagePointWorld(object, record, id)));
        const hidden = corners.length < 3 || corners.includes(null);
        setAttribute(fill, 'visibility', hidden ? 'hidden' : 'visible');
        if (!hidden) setAttribute(fill, 'points', corners.join(' '));
      });
      // Nearest first, so each spot's handle is its front point (as a Lattice's).
      const dragged = drag ? buttons.indexOf(drag.button) : -1;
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
