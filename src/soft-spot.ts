import * as THREE from 'three';
import { boxHoldsPage } from './box-presses';
import { SOFT_FIELD_NAMES, softFieldJoined, softFieldMade, type SoftChange, type SoftFieldMade, type SoftKind } from './cage-fields';
import { SOFT_CURVES, SOFT_CURVE_NAMES, SOFT_REACH_SHARE, softReach, softReachDragged, type SoftCurve } from './cage-soft';
import { setAttribute, setProperty, setValue } from './dom-sync';
import type { FieldData } from './field';
import type { createSoftObjects } from './soft-objects';
import { createStrengthBox, setSoftStrength, softDragWay, softStrength, softStrengthDragged, strengthLook, strengthSaid, strengthWords } from './soft-strength';
import { createSoftRing } from './soft-ring';
import { SOFT_CURVE_INDEX, softStretches, softTint, type SoftTint } from './soft-tint';

// Soft selection on a shape with no parts of its own to choose (docs/soft-selection.md, stage 2): with Soft on, a
// press on the selected shape's surface chooses a spot there. The gizmo stands at the spot (it is a point's target,
// as a Cage's or a Lattice's are), and a move, turn or scale of it leaves an ordinary Field under the shape, its ball
// centred where the spot was and its radius the reach: the same Field Create adds by hand, bending the shape and all
// it holds. It is in the scene from the drag's first step, so the form follows the hand; Escape takes it out again.
// The next nudge of the same kind joins it, by the sums a Cage's soft Fields use (cage-fields.ts).
//
// Or in one go: a press on the selected shape's clay, dragged on, takes hold of it there and pulls it, and let go the
// Field stands (the owner's word of 29 December: "if you click drag on a normal sdf object, you get the whole effect
// and it leaves a field"). A press alone still only chooses the spot; a drag off the shape, or with a key held, still
// turns the view, and a second finger before the clay has moved makes it the view's pinch. The clay goes with the
// hand, or straight out along the surface's normal (Pull).
//
// Or whole shapes (Object, soft-objects.ts): the row's other way, and the only one where nothing chosen has clay to press. The
// switch, the reach (one for each way), the marks and the gradient are here; what is moved, and the Field, are there.

/** The clay under a press, and the way its surface faces there (its own Y). */
export type SoftPress = { object: THREE.Object3D; point: THREE.Vector3; way: THREE.Quaternion | null };
/** Where a Field takes hold; `flip`: how a move of the clay shown there is one of the clay taken hold of (a mirror's). */
export type SoftHold = { at: THREE.Vector3; way: THREE.Quaternion; flip?: THREE.Matrix3 };
/** How a dragged spot goes: with the hand, in the plane of the view; or along the surface's normal only. */
export type SoftPull = 'free' | 'normal';

export type SoftSpotOptions = {
  canvas: HTMLCanvasElement; getCamera: () => THREE.Camera;
  /** The one shape (or group of shapes) selected that a Field can bend, or nothing. */
  getSelected: () => THREE.Mesh | null;
  /** Several shapes chosen that a pull on one of them can take together, or nothing; and the taking: they are in one
   * group, which is selected, as part of the pull's own edit. `only`: those chosen, where it holds others too. */
  getCrowd?: () => THREE.Mesh[] | null; gather?: () => { said: string; only?: THREE.Mesh[] | null; undo: () => void } | { refused: string };
  /** How long its longest side is, in the world: the reach starts at a share of it. */
  sizeOf: (object: THREE.Mesh) => number;
  /** It and all beneath it: what a Field under it bends. */
  holds: (object: THREE.Mesh) => THREE.Mesh[];
  /** Where a Field takes hold of the clay shown at `at`, and which way its surface faces there: another place under a
   * Symmetry, which shows the clay of one side on both. Words instead where none would. */
  place?: (object: THREE.Mesh, at: THREE.Vector3, way: THREE.Quaternion, pressed: THREE.Mesh) => SoftHold | string;
  /** The clay drawn under a point of the page, for a press dragged on; and whether such a press is a plain one (not a
   * Box, a Lasso or a brush). */
  surfaceAt?: (x: number, y: number) => SoftPress | null; canPress?: () => boolean;
  /** A spot is about to be chosen: what else was chosen on the shape (a Polygon's points) is let go. */
  onTake?: () => void;
  /** Soft was switched on. */
  onOn?: () => void;
  /** Whether a press of B is not a command's of the owner's own (hotkeys.ts). */
  isKeyFree?: (event: KeyboardEvent) => boolean;
  /** Whole shapes (soft-objects.ts), and how long what is chosen is at its longest. */
  shapes?: ReturnType<typeof createSoftObjects>; spanOf?: (chosen: THREE.Mesh[]) => number;
  onStart: () => void; onChange: () => void; onEnd: () => void;
  setNavigation: (enabled: boolean) => void;
  canEdit: () => boolean; isVisible: () => boolean;
  /** The spot was chosen, let go or put elsewhere: the gizmo goes with it. */
  onSelectionChange: () => void;
  redraw: () => void; say: (words: string) => void;
  /** The Inspector's row (createSoftSpotView), told the settings, or nothing while no such shape is selected. */
  show?: (state: SoftSpotState | null) => void;
  fields: {
    /** A Field put under `owner`, not yet told of in the Scene list: it bends all that `owner` holds, or `only` these. */
    make: (owner: THREE.Mesh, made: SoftFieldMade, only: readonly THREE.Mesh[] | null) => THREE.Mesh;
    set: (field: THREE.Mesh, data: FieldData, matrix: THREE.Matrix4) => void;
    drop: (field: THREE.Mesh) => void;
    /** The gesture kept its Field: the Scene list shows it. */
    kept: () => void;
    /** Whether `field` is still the last Field under `owner`. */
    last: (field: THREE.Mesh, owner: THREE.Mesh) => boolean;
    /** Whether the display draws `owner`'s form as a mesh, for all that bends it. */
    tooMany?: (owner: THREE.Mesh) => boolean;
  };
};
/** The two ways: a spot on one shape's surface, whose clay bends (Volume); or whole shapes, each going its share (Object). */
export type SoftWay = 'volume' | 'object';
type SoftSpotPatch = { on?: boolean; reach?: number; way?: SoftWay; curve?: SoftCurve; field?: boolean; strength?: number; pull?: SoftPull };
export type SoftSpotState = { on: boolean; reach: number; chosen: boolean; way: SoftWay;
  /** Whether a spot can be pressed at all (not on a cutter alone, nor on a Cage); and whether several shapes are chosen. */
  spots: boolean; several: boolean; curve: SoftCurve; field: boolean; carried: number; pull: SoftPull };
/** A spot as Undo keeps it. `only`: the shapes of the group that its pulls bend, where not all it holds. */
export type SoftSpotKept = { id: string; at: number[]; way: number[]; only?: string[] };

/** A Field's data as a shape's soft Field has it: without what was chosen, which only the joining of nudges needs,
 * and carried out in short steps, so that a long pull does not fold (field.ts fieldSteps). */
export function plainField(data: FieldData): FieldData {
  const { soft: _chosen, ...plain } = data;
  return { ...plain, flow: true };
}

/** How many of the world's units a pixel spans at `at`, in a view `height` pixels high. */
export function pixelAt(camera: THREE.Camera, at: THREE.Vector3, height: number): number {
  const view = camera as THREE.PerspectiveCamera & THREE.OrthographicCamera;
  view.updateMatrixWorld();
  const across = view.isPerspectiveCamera ? 2 * Math.max(1e-6, -at.clone().applyMatrix4(view.matrixWorldInverse).z) * Math.tan(THREE.MathUtils.degToRad(view.fov) / 2) / view.zoom
    : (view.top - view.bottom) / view.zoom;
  return Math.max(1e-9, across / Math.max(1, height));
}

const said = (reach: number) => reach >= 100 ? reach.toFixed(0) : reach >= 10 ? reach.toFixed(1) : reach.toFixed(2);

export function createSoftSpot(options: SoftSpotOptions) {
  const { canvas, getCamera, getSelected, sizeOf, holds, onStart, onChange, onEnd, setNavigation, canEdit, isVisible, onSelectionChange, redraw, say, show, fields, place, onTake, onOn, isKeyFree, shapes, spanOf, surfaceAt, canPress, gather } = options;
  const crowd = () => gather && options.getCrowd?.() || null;
  const overlay = document.createElement('div');
  overlay.className = 'soft-spot'; overlay.hidden = true;
  const wires = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  wires.setAttribute('class', 'cage-wires'); wires.setAttribute('aria-hidden', 'true');
  const ring = createSoftRing(wires);
  const button = document.createElement('button');
  button.type = 'button'; button.setAttribute('aria-label', 'Soft spot'); button.setAttribute('aria-pressed', 'true');
  button.title = 'The spot a soft move takes hold of · Drag to pull the clay · W/E/R with the gizmo · B held and dragged sets the reach, up and down the strength · Escape lets go of it';
  overlay.append(wires, button);
  canvas.parentElement!.append(overlay);

  let on = false, reach = 0;
  // The way asked for, and the one there is: whole shapes where nothing chosen has clay to press. Each has a reach of
  // its own.
  let asked: SoftWay = 'volume', wide = 0, curve: SoftCurve = 'smooth', leaves = true, pulls: SoftPull = 'free';
  const wayNow = (): SoftWay | null => {
    const count = shapes?.roots().length ?? 0;
    // (One that can take no spot, a cutter say, still has the row, to choose Object by.)
    return count && (asked === 'object' || count > 1 && !crowd()) ? 'object' : getSelected() || count ? 'volume' : null;
  };
  /** What B and the row are about: the shape a spot can be pressed on, or the first of those that move whole. */
  const subject = () => wayNow() === 'object' ? shapes!.roots()[0] : getSelected() ?? (shapes?.roots().length ? crowd()?.[0] ?? null : null);
  const reachNow = () => wayNow() === 'object' ? wide : reach;
  const setReach = (value: number) => { if (wayNow() === 'object') wide = value; else reach = value; };
  const tellShapes = () => shapes?.set({ on: on && wayNow() === 'object', reach: wide, curve, field: leaves });
  // The spot: the shape it is on, the shape's pose as it was chosen (moved by anything else, the spot is let go), all
  // that a Field there bends (`only`: these of what a group holds), and the target the gizmo moves, which stands where
  // the spot now shows.
  type Spot = { owner: THREE.Mesh; pose: THREE.Matrix4; only: THREE.Mesh[] | null; holds: THREE.Mesh[]; target: THREE.Mesh };
  let spot: Spot | null = null;
  // The group that a pull on several shapes took, while it stays selected, and the shapes that were chosen, where it holds
  // others too: those are not pulled (by their ids: Undo makes every shape anew).
  let aimed: { group: string; only: string[] } | null = null;
  // The Field the last nudge left, with all that must still be so for the next to join it. `data` is the Field's with
  // what was chosen in it (`soft`), which the joining reads; `plain` is what the Field itself was given.
  type Kept = { field: THREE.Mesh; target: THREE.Mesh; reach: number; data: FieldData; plain: FieldData; matrix: THREE.Matrix4; kind: SoftKind };
  let kept: Kept | null = null;
  type Gesture = { spot: Spot; at: THREE.Vector3; way: THREE.Quaternion; join: Kept | null; made: object; joined: object; field: THREE.Mesh | null; now: Omit<SoftFieldMade, 'kind'> & { kind: SoftKind } | null; cancelled: boolean };
  let gesture: Gesture | null = null;

  const wayOf = (target: THREE.Mesh) => new THREE.Quaternion().fromArray(target.userData.componentOrientation as number[]);
  function rest(target: THREE.Mesh, at: THREE.Vector3, way: THREE.Quaternion) {
    target.position.copy(at); target.quaternion.identity(); target.scale.setScalar(1); target.matrixAutoUpdate = true;
    target.userData.componentOrientation = way.toArray();
    target.updateMatrix(); target.updateMatrixWorld(true);
  }
  function tell() {
    if (on && !gesture && !shapes?.active) startReach();
    tellShapes();
    const way = wayNow();
    show?.(way ? { on, reach: reachNow(), chosen: !!spot && spot.owner === getSelected(), way, spots: !!getSelected() || !!crowd(), several: (shapes?.roots().length ?? 0) > 1, curve, field: leaves, carried: way === 'object' ? shapes!.marks().filter(mark => mark.share < 1).length : 0, pull: pulls } : null);
  }
  function choose(owner: THREE.Mesh | null, at?: THREE.Vector3, way?: THREE.Quaternion, notify = true) {
    const had = !!spot;
    kept = null;
    if (!owner || !at) spot = null;
    else {
      owner.updateWorldMatrix(true, false);
      const target = new THREE.Mesh();
      target.name = 'Soft spot'; target.userData = { softSpot: true, selectionWeight: 1 };
      rest(target, at, way ?? new THREE.Quaternion());
      const all = holds(owner), ids = aimed?.group === owner.uuid ? aimed.only : null, only = ids && all.filter(each => ids.includes(each.uuid));
      spot = { owner, pose: owner.matrixWorld.clone(), only: only?.length ? only : null, holds: only?.length ? [...new Set(only.flatMap(holds))] : all, target };
    }
    if (notify && (had || spot)) onSelectionChange();
    tell();
  }
  const startingReach = (object: THREE.Mesh | null) => { const size = object ? sizeOf(object) : 0; return size > 0 ? softReach(size * SOFT_REACH_SHARE) : 1; };
  // (Whole shapes: twice what is chosen is long, which takes in its nearest neighbours in most arrangements.)
  const startReach = () => {
    if (reachNow() > 0 || !subject()) return;
    if (wayNow() === 'object') { const size = spanOf?.(shapes!.roots()) ?? 0; wide = size > 0 ? softReach(2 * size) : 1; } else reach = startingReach(subject());
  };
  function set(patch: SoftSpotPatch) {
    const object = getSelected() ?? shapes?.roots()[0];
    if (!object || gesture || shapes?.active) return;
    if (patch.strength !== undefined) setSoftStrength(patch.strength);
    if (patch.way !== undefined && patch.way !== asked) { asked = patch.way; if (asked === 'object') choose(null); if (on) startReach(); }
    if (patch.curve !== undefined) curve = patch.curve;
    if (patch.field !== undefined) leaves = patch.field;
    if (patch.pull !== undefined) pulls = patch.pull;
    if (patch.reach !== undefined) setReach(softReach(patch.reach, reachNow()));
    if (patch.on !== undefined && patch.on !== on) {
      on = patch.on;
      if (on) startReach();
      if (!on) choose(null); else if (wayNow() === 'volume') onOn?.();
    }
    tellShapes();
    const whole = wayNow() === 'object', along = whole && on ? shapes!.marks().filter(mark => mark.share < 1).length : 0;
    say(!on ? 'Soft selection off · The gizmo moves the whole object'
      : whole ? `Soft selection · Reach ${said(wide)} mm${strengthSaid()} · ${along ? `${along} more shape${along === 1 ? '' : 's'} will go along, each by its share` : 'Nothing else stands within it'} · Move, turn or scale with the gizmo · B held and dragged sets the reach, up and down the strength`
      : !getSelected() && crowd() ? `Soft selection · Reach ${said(reach)} mm${strengthSaid()} · Drag on any of the shapes chosen to pull them together: a group takes them, and its Field holds it · Drag beside them, or with Alt held, to turn the view · Mode: Object moves them whole`
      : !getSelected() ? `Soft selection · ${object.name || 'This'} takes no soft spot · Mode: Object moves it with its neighbours`
      : spot ? `Soft selection · Reach ${said(reach)} mm${strengthSaid()} · Move, turn or scale the spot: a Field holds it · B held and dragged sets the reach, up and down the strength`
      : `Soft selection · Reach ${said(reach)} mm${strengthSaid()} · Drag on ${object.name || 'the object'}'s surface to pull it, or press a spot there · Drag beside it, or with Alt held, to turn the view · B switches it off`);
    tell(); redraw();
  }

  /** A press in the view: true where it chose a spot, so that nothing is selected by it. `surface` finds the clay
   * under it (not a guide in front, as the ring of a Field left before). */
  function pick(surface: () => SoftPress | null): boolean {
    // (The end of a pull that came back to where it began.)
    if (pulled !== null) return true;
    const object = getSelected();
    if (!on || !object || gesture || wayNow() !== 'volume' || !canEdit()) return false;
    const hit = surface();
    if (!hit || !holds(object).includes(hit.object as THREE.Mesh)) return false;
    take(object, hit);
    return true;
  }
  /** Takes hold of the clay under a press: how, or nothing where no Field would (it says why). */
  function take(object: THREE.Mesh, hit: SoftPress): SoftHold | null {
    // (Its own Y stands out from the surface: with Axes at Object, the gizmo's green arrow pulls straight out.)
    const way = hit.way ?? new THREE.Quaternion(), held: SoftHold | string = place ? place(object, hit.point, way, hit.object as THREE.Mesh) : { at: hit.point, way };
    if (typeof held === 'string') { say(held); return null; }
    // (Pressed on a shape of the group that was not among those chosen for it: all it holds is meant.)
    if (aimed?.group === object.uuid && !holds(object).some(each => aimed!.only.includes(each.uuid) && holds(each).includes(hit.object as THREE.Mesh))) aimed = null;
    onTake?.();
    choose(object, held.at, held.way);
    say(`Soft selection · Reach ${said(reach)} mm${strengthSaid()} · Move, turn or scale the spot: a Field under ${object.name || 'the object'} holds it · B held and dragged sets the reach, up and down the strength · Escape lets go of it`);
    redraw();
    return held;
  }

  // ---- A gesture on the spot, by the gizmo, the Inspector's boxes or a drag of the spot itself ----
  function begin() {
    if (!spot || gesture || spot.owner !== getSelected()) return;
    const { target, owner } = spot, way = wayOf(target);
    rest(target, target.position.clone(), way);
    const join = kept && kept.target === target && kept.reach === reach && kept.field.userData.field === kept.plain && kept.field.matrixWorld.equals(kept.matrix)
      && fields.last(kept.field, owner) ? kept : null;
    gesture = { spot, at: target.position.clone(), way, join, made: {}, joined: {}, field: null, now: null, cancelled: false };
  }
  function apply() {
    // (After Escape the page lays the target out once more and then ends the gesture: nothing is made of that.)
    if (!gesture || gesture.cancelled) return;
    const { target, owner } = gesture.spot, { join } = gesture;
    // (A scale along a slanted axis is held as a matrix alone, which its position, turn and scale cannot say.)
    if (target.matrixAutoUpdate) target.updateMatrix();
    const linear = new THREE.Matrix3().setFromMatrix4(target.matrix), change: SoftChange = { linear, travel: target.position.clone().sub(gesture.at.clone().applyMatrix3(linear)) };
    const idle = linear.elements.every((value, i) => value === (i % 4 === 0 ? 1 : 0)) && !(change.travel.lengthSq() > 0);
    const joined = join && !idle ? softFieldJoined(join.matrix, join.data, change, gesture.joined, join.kind) : null;
    const core = [...gesture.at.toArray(), ...gesture.at.toArray(), 1];
    const made = idle || joined ? null : softFieldMade(change, core, gesture.at, reach, 'smooth', gesture.made);
    if (join) {
      // The Field to join, as this nudge leaves it; or as it was, where the nudge is one it cannot take.
      const next = joined ?? join;
      fields.set(join.field, joined ? plainField(joined.data) : join.plain, next.matrix);
    }
    gesture.now = joined ? { ...joined, kind: join!.kind } : made;
    if (made) {
      if (gesture.field) fields.set(gesture.field, plainField(made.data), made.matrix);
      else gesture.field = fields.make(owner, { ...made, data: plainField(made.data) }, gesture.spot.only);
    } else if (gesture.field) { fields.drop(gesture.field); gesture.field = null; }
  }
  /** Puts all back as it was before the gesture. */
  function cancel() {
    if (!gesture) return;
    const { join, field, spot: held, at, way } = gesture;
    gesture.cancelled = true; gesture.now = null;
    if (field) { fields.drop(field); gesture.field = null; }
    if (join) fields.set(join.field, join.plain, join.matrix);
    rest(held.target, at, way);
  }
  function end() {
    if (!gesture) return;
    const { spot: held, now, join, field, way, cancelled } = gesture;
    gesture = null;
    if (cancelled) return;
    // (The spot stands where the hand left it, turned as it was turned, ready for the next nudge.)
    // (A scale turns nothing, whatever its matrix, taken apart, says.)
    const turned = now?.kind === 'scale' ? way : held.target.quaternion.clone().multiply(way).normalize();
    rest(held.target, held.target.position.clone(), turned);
    const of = field ?? (now && join ? join.field : null);
    if (!of || !now) return;
    of.updateWorldMatrix(true, false);
    kept = { field: of, target: held.target, reach, data: now.data, plain: of.userData.field as FieldData, matrix: of.matrixWorld.clone(), kind: now.kind };
    fields.kept();
    const name = of.name || SOFT_FIELD_NAMES[now.kind];
    // (That it is drawn as a mesh comes first: a narrow window cuts the end of the line.)
    say(field && fields.tooMany?.(held.owner) ? `${name} · This form is bent in more ways than the graphics card draws: it shows as a mesh, coarser and without the gradient · Bake SDF makes it one shape again, to go on from${together ? ` · ${together}` : ''}`
      : field && together ? `${name} · ${together}`
      : field ? `${name} · A Field under ${held.owner.name || 'the object'} holds this · Select it in the Scene list to change, hide or delete it`
      : `${of.name || 'Field'} · This nudge joined it · Select it in the Scene list to change, hide or delete it`);
  }

  // ---- The spot dragged, by its button or by the clay itself ----
  const raycaster = new THREE.Raycaster(), pointer = new THREE.Vector2();
  // `along`: how far a pointer's place has pulled the clay, in the world, since the press.
  let drag: { id: number; along: (event: PointerEvent) => THREE.Vector3 | null; at: THREE.Vector3; x: number; y: number; started: boolean } | null = null;
  // A press on the clay that may yet be dragged on (`armed`), and the pointer whose press became a pull, until it is
  // let go: what is left of its way is nobody else's (the view's, after Escape).
  // (Several chosen go into one group as the pull begins.)
  let armed: { event: PointerEvent; chosen: THREE.Mesh[]; hit: SoftPress } | null = null, pulled: number | null = null;
  let gathered: { said: string; undo: () => void } | null = null, together = '';
  function ray(event: PointerEvent) {
    const rect = canvas.getBoundingClientRect(), camera = getCamera();
    pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, 1 - (event.clientY - rect.top) / rect.height * 2);
    camera.updateMatrixWorld(); raycaster.setFromCamera(pointer, camera);
    return raycaster.ray;
  }
  /** What a drag from `event`, on clay that shows at `shown` and faces `way` there, does with the pointer. */
  function pulling(event: PointerEvent, shown: THREE.Vector3, way: THREE.Quaternion, flip?: THREE.Matrix3): ((event: PointerEvent) => THREE.Vector3 | null) | null {
    const camera = getCamera(), done = (move: THREE.Vector3) => flip ? move.applyMatrix3(flip) : move;
    if (pulls === 'normal') {
      // By the hand's way along the normal as the view shows it at the press, at the scale it has there: so the clay
      // stays under the hand, and a line that runs away from the eye cannot carry it off. Seen aslant it goes no more
      // than twice as far as the hand; where the surface looks at the eye, or away from it, the normal has no way
      // across the screen, and up is out.
      const out = new THREE.Vector3(0, 1, 0).applyQuaternion(way).normalize(), rect = canvas.getBoundingClientRect(), pixel = pixelAt(camera, shown, rect.height);
      const onScreen = (at: THREE.Vector3) => { const p = at.project(camera); return new THREE.Vector2(p.x * rect.width / 2, -p.y * rect.height / 2); };
      const seen = onScreen(shown.clone().addScaledVector(out, pixel)).sub(onScreen(shown.clone())), share = seen.length(), { clientX: x, clientY: y } = event;
      if (share < .34) seen.set(0, -1); else seen.divideScalar(share);
      const scale = pixel / Math.min(1, Math.max(.5, share < .34 ? 1 : share));
      return now => done(out.clone().multiplyScalar(((now.clientX - x) * seen.x + (now.clientY - y) * seen.y) * scale));
    }
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), shown), from = ray(event).intersectPlane(plane, new THREE.Vector3());
    return from && (now => { const hit = ray(now).intersectPlane(plane, new THREE.Vector3()); return hit && done(hit.sub(from)); });
  }
  function finish(cancelled: boolean) {
    armed = null;
    if (!drag) return;
    const { id, started } = drag, taken = gathered; drag = null; gathered = null;
    if (cancelled && started) cancel();
    if (button.hasPointerCapture(id)) button.releasePointerCapture(id);
    setNavigation(true);
    // (A pull that comes to nothing leaves the shapes as they were chosen, in no new group.)
    const idle = taken && !gesture?.now;
    if (started) onChange();
    if (idle) taken.undo(); else together = taken?.said ?? '';
    if (started) onEnd();
    together = '';
    if (idle) say('Soft selection · Nothing pulled · The shapes are as they were');
  }
  button.onpointerdown = event => {
    if (!spot || drag || softKey || event.button !== 0 || !event.isPrimary || !canEdit()) return;
    event.preventDefault(); event.stopPropagation();
    canvas.focus({ preventScroll: true });
    const at = spot.target.position.clone(), along = pulling(event, at, wayOf(spot.target));
    if (!along) return;
    setNavigation(false);
    drag = { id: event.pointerId, along, at, x: event.clientX, y: event.clientY, started: false };
    button.setPointerCapture(event.pointerId);
  };
  // (On its way up: the view's own end of the press asks `pick` first, and must still find it a pull. A mouse is the
  // same pointer ever after, and its moves are the page's again.)
  for (const type of ['pointerup', 'pointercancel'] as const) window.addEventListener(type, event => { if (event.pointerId === pulled) pulled = null; });
  button.onlostpointercapture = () => finish(true);
  // (On its way up, once the gizmo has had the press: one on a handle of it is not the clay's.)
  window.addEventListener('pointerdown', event => {
    armed = null;
    const object = getSelected(), chosen = object ? [object] : crowd();
    if (!on || !chosen || drag || gesture || softKey || !surfaceAt || event.target !== canvas || event.button !== 0 || !event.isPrimary || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey
      || wayNow() !== 'volume' || !canEdit() || !isVisible() || !(canPress?.() ?? true)) return;
    const hit = surfaceAt(event.clientX, event.clientY);
    if (hit && chosen.some(each => holds(each).includes(hit.object as THREE.Mesh))) armed = { event, chosen, hit };
  });
  /** The press on the clay has gone far enough to be a drag: the spot is chosen where it began, and goes with it. */
  function pull() {
    const { event, chosen, hit } = armed!, now = getSelected();
    armed = null;
    const still = now ? [now] : crowd();
    if (still?.length !== chosen.length || still.some((each, i) => each !== chosen[i]) || gesture || !canEdit()) return;
    if (!now) {
      // (Asked of the shape pressed, and before there is a group: one made for nothing is no name to say.)
      const pressed = hit.object as THREE.Mesh, held = place?.(pressed, hit.point, hit.way ?? new THREE.Quaternion(), pressed);
      const taken = typeof held === 'string' ? { refused: held } : gather!();
      if ('refused' in taken) { pulled = event.pointerId; say(taken.refused === held ? held : `Soft selection · ${taken.refused}`); return; }
      gathered = taken; aimed = null;
      const group = getSelected();
      if (group && taken.only) aimed = { group: group.uuid, only: taken.only.map(each => each.uuid) };
    }
    const object = getSelected();
    if (!object) { gathered?.undo(); gathered = null; return; }
    // (Its shape, and so the clay under the press, may have been moved since by a key.)
    const held = take(object, hit), along = held && pulling(event, hit.point, hit.way ?? new THREE.Quaternion(), held.flip);
    pulled = event.pointerId;
    if (!along || !spot) { gathered?.undo(); gathered = null; return; }
    setNavigation(false);
    drag = { id: event.pointerId, along, at: spot.target.position.clone(), x: event.clientX, y: event.clientY, started: false };
  }
  window.addEventListener('pointerdown', event => { if (event.isPrimary) pulled = null; }, true);
  window.addEventListener('pointermove', event => {
    if (armed && event.pointerId === armed.event.pointerId) {
      // (Held from the view until it is known which it is: a click's own tremble turns nothing.)
      if (event.buttons === 0) armed = null;
      else if (Math.hypot(event.clientX - armed.event.clientX, event.clientY - armed.event.clientY) <= 4) { event.stopPropagation(); return; }
      else pull();
    }
    if (event.buttons === 0 && event.pointerId === pulled && !drag) pulled = null;
    if (!drag && event.pointerId === pulled) { event.preventDefault(); event.stopPropagation(); return; }
    if (!drag || event.pointerId !== drag.id || !spot) return;
    event.preventDefault(); event.stopPropagation();
    if (!drag.started) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) <= 4) return;
      drag.started = true; onStart();
    }
    const move = drag.along(event);
    if (!move) return;
    spot.target.position.copy(drag.at).addScaledVector(move, softStrength());
    apply(); onChange();
  }, { capture: true, passive: false });
  window.addEventListener('pointerup', event => {
    if (event.pointerId === armed?.event.pointerId) armed = null;
    if (event.pointerId !== drag?.id) return;
    // (One that began on the clay goes on to the view, which counts the pointers that are down.)
    if (event.pointerId !== pulled) { event.preventDefault(); event.stopPropagation(); }
    finish(false);
  }, true);
  window.addEventListener('pointercancel', event => { if (event.pointerId === armed?.event.pointerId) armed = null; if (event.pointerId === drag?.id) finish(true); }, true);

  // ---- B: pressed and let go, Soft on or off; held with a drag sideways in the view, the reach ----
  let softKey: { dragged: boolean } | null = null, reaching: { id: number; x: number; y: number; way: 'reach' | 'strength' | null; strength: number; reach: number; perPixel: number } | null = null;
  const typing = (event: Event) => !!(event.target as HTMLElement).closest?.('input, select, textarea, dialog, [contenteditable="true"]');
  function endReach() { if (!reaching) return; reaching = null; setNavigation(true); tell(); redraw(); }
  window.addEventListener('pointerdown', event => {
    const object = subject(), target = event.target as Node | null;
    if (!softKey || reaching || !object || event.button !== 0 || !event.isPrimary || gesture || drag || !canEdit() || !isVisible() || !(target === canvas || target && overlay.contains(target))) return;
    event.preventDefault(); event.stopImmediatePropagation();
    softKey.dragged = true;
    if (!on) set({ on: true });
    reaching = { id: event.pointerId, x: event.clientX, y: event.clientY, way: null, strength: softStrength(), reach: reachNow(), perPixel: pixelAt(getCamera(), heart() ?? new THREE.Vector3().setFromMatrixPosition(object.matrixWorld), canvas.getBoundingClientRect().height) };
    setNavigation(false); redraw();
  }, true);
  window.addEventListener('pointermove', event => {
    if (!reaching || event.pointerId !== reaching.id) return;
    // (Its button let go where the page did not hear of it: the reach is set, and follows the pointer no further.)
    if (event.buttons === 0) { endReach(); return; }
    event.preventDefault(); event.stopImmediatePropagation();
    reaching.way ??= softDragWay(event.clientX - reaching.x, event.clientY - reaching.y);
    if (!reaching.way) return;
    if (reaching.way === 'strength') { setSoftStrength(softStrengthDragged(reaching.strength, reaching.y - event.clientY)); say(strengthWords()); tell(); redraw(); return; }
    setReach(softReachDragged(reaching.reach, event.clientX - reaching.x, reaching.perPixel));
    say(`Soft selection · Reach ${said(reachNow())} mm${strengthSaid()}`);
    tell(); redraw();
  }, true);
  for (const type of ['pointerup', 'pointercancel'] as const) window.addEventListener(type, event => { if (reaching && event.pointerId === reaching.id) { event.stopImmediatePropagation(); endReach(); } }, true);
  window.addEventListener('blur', () => { finish(true); softKey = null; endReach(); });
  window.addEventListener('keydown', event => {
    if (drag) { event.preventDefault(); event.stopImmediatePropagation(); if (event.key === 'Escape') finish(true); return; }
    if (typing(event) || boxHoldsPage() || !subject() || !isVisible() || !canEdit()) return;
    if ((event.key === 'b' || event.key === 'B') && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && (isKeyFree?.(event) ?? true)) {
      // (While such a shape is selected B is soft selection's, ahead of the Mood Board's, as on a Cage.)
      event.preventDefault(); event.stopImmediatePropagation();
      if (!event.repeat && !softKey) softKey = { dragged: false };
    } else if (event.key === 'Escape' && spot && !gesture) {
      event.preventDefault(); event.stopImmediatePropagation(); choose(null); redraw();
    }
  }, true);
  window.addEventListener('keyup', event => {
    if (!softKey || !(event.key === 'b' || event.key === 'B')) return;
    const tapped = !softKey.dragged;
    softKey = null; endReach();
    if (tapped && !boxHoldsPage() && subject() && canEdit() && isVisible()) set({ on: !on });
  }, true);

  // ---- Whole shapes: a mark at the pivot of each that goes along, by its share, and where the reach's ring stands ----
  const marks: SVGCircleElement[] = [];
  function heart(): THREE.Vector3 | null {
    if (spot) return spot.target.position;
    const chosen = wayNow() === 'object' ? shapes!.marks().filter(mark => mark.share === 1) : [];
    return chosen.length ? chosen.reduce((sum, mark) => sum.add(mark.at), new THREE.Vector3()).divideScalar(chosen.length) : null;
  }
  /** Draws the marks; whether there are any. */
  function showMarks(shown: boolean): boolean {
    const now = shown && on && wayNow() === 'object' ? shapes!.marks() : [], camera = getCamera();
    camera.updateMatrixWorld();
    const rect = canvas.getBoundingClientRect(), bounds = canvas.parentElement!.getBoundingClientRect();
    while (marks.length < now.length) { const mark = document.createElementNS('http://www.w3.org/2000/svg', 'circle'); mark.setAttribute('class', 'soft-mark'); mark.setAttribute('r', '5'); wires.append(mark); marks.push(mark); }
    marks.forEach((mark, i) => {
      const at = now[i]?.at.clone().project(camera), seen = !!at && at.z >= -1 && at.z <= 1;
      setProperty(mark.style, 'display', seen ? '' : 'none');
      if (!seen) return;
      setAttribute(mark, 'cx', String(rect.left - bounds.left + (at.x + 1) / 2 * rect.width)); setAttribute(mark, 'cy', String(rect.top - bounds.top + (1 - at.y) / 2 * rect.height));
      setAttribute(mark, 'data-share', now[i].share.toFixed(3)); mark.style.setProperty('--selection-weight', now[i].share.toFixed(3));
    });
    return now.length > 0;
  }

  return {
    get interacting() { return !!drag || !!reaching; },
    /** Whether the gizmo's drag under way is a soft one: of the spot, or of whole shapes. */
    get softened() { return !!gesture || !!shapes?.softens; },
    get targets() { return spot && spot.owner === getSelected() ? [spot.target] : []; },
    get selection(): SoftSpotKept | null {
      return spot ? { id: spot.owner.uuid, at: spot.target.position.toArray(), way: wayOf(spot.target).toArray(), ...aimed?.group === spot.owner.uuid ? { only: [...aimed.only] } : {} } : null;
    },
    /** The spot as Undo kept it, on the shape as it is now, bending what it bent. */
    restore(was: SoftSpotKept) {
      const object = getSelected();
      if (!on || !object || object.uuid !== was.id) return;
      aimed = was.only ? { group: was.id, only: [...was.only] } : null;
      choose(object, new THREE.Vector3().fromArray(was.at), new THREE.Quaternion().fromArray(was.way));
    },
    clearSelection(notify = true) { finish(true); if (spot) choose(null, undefined, undefined, notify); },
    set, pick, sync: tell,
    beginTransform() { if (wayNow() === 'object') { tellShapes(); shapes!.begin(); } else begin(); },
    applyTransforms() { shapes?.apply(); apply(); }, cancelTransform() { shapes?.cancel(); cancel(); }, endTransform() { shapes?.end(); end(); },
    /** The gradient about the spot, for the display (soft-tint.ts), or nothing. */
    get tint(): SoftTint | null {
      if (on && wayNow() === 'object') {
        const now = shapes!.marks(), shares = shapes!.shown(now);
        return now.length ? { object: now[0].shape, stretches: new Float32Array(0), reach: wide, curve: 0, shares, look: strengthLook() } : null;
      }
      if (!on || !spot || spot.owner !== getSelected()) return null;
      const at = spot.target.position.toArray();
      return { object: spot.owner, holds: spot.holds, stretches: softStretches([{ a: at, b: at, weight: 1 }]), reach, curve: SOFT_CURVE_INDEX.smooth, look: strengthLook() };
    },
    update() {
      const object = getSelected();
      if (aimed && aimed.group !== object?.uuid) aimed = null;
      // (The shape was moved by something else, or another is selected: the spot is no longer on its surface.)
      if (spot && !gesture && !drag) { spot.owner.updateWorldMatrix(true, false); if (spot.owner !== object || !spot.owner.matrixWorld.equals(spot.pose)) choose(null); }
      // (Off, it asks nothing of the scene at a frame.)
      if (!on && !reaching && !spot) { showMarks(false); setProperty(overlay, 'hidden', true); return; }
      tellShapes();
      const at = spot?.target.position, camera = getCamera(), whole = showMarks(isVisible()), about = subject();
      camera.updateMatrixWorld();
      const middle = at ?? (reaching || whole ? heart() ?? (about ? new THREE.Vector3().setFromMatrixPosition(about.matrixWorld) : null) : null), p = middle?.clone().project(camera);
      setProperty(overlay, 'hidden', !about || !p || !isVisible());
      if (overlay.hidden || !p) return;
      const rect = canvas.getBoundingClientRect(), bounds = canvas.parentElement!.getBoundingClientRect();
      const x = rect.left - bounds.left + (p.x + 1) / 2 * rect.width, y = rect.top - bounds.top + (1 - p.y) / 2 * rect.height;
      setProperty(button, 'hidden', !at || p.z < -1 || p.z > 1);
      setProperty(button.style, 'left', `${x}px`); setProperty(button.style, 'top', `${y}px`);
      setProperty(button.dataset, 'dragging', String(!!drag?.started));
      // The reach as a ring: while it is being set, and where the display lays no gradient on the clay (a mesh, or a
      // form drawn as one).
      const ringed = !!reaching || whole || !!at && (softTint.shown === 'off' || softTint.shown === 'unavailable');
      // (Its inside, the strength, only while B is held: it would stand in the way of the clay.)
      if (ringed) ring.show(x, y, reachNow() / (reaching?.perPixel ?? pixelAt(camera, middle!, rect.height)), reaching ? softStrength() : null, wayNow() === 'object' ? curve : 'smooth'); else ring.hide();
    },
  };
}

/** The Inspector's row for it (`#spot-soft`, src/index.html.in): a tick and the reach. */
export function createSoftSpotView(root: ParentNode, set: (patch: SoftSpotPatch) => void, done: () => void = () => {}) {
  const row = root.querySelector<HTMLElement>('#spot-soft'), on = root.querySelector<HTMLInputElement>('#spot-soft-on');
  const reach = root.querySelector<HTMLInputElement>('#spot-soft-reach'), hint = root.querySelector<HTMLElement>('#spot-soft-hint');
  if (!row || !on || !reach) return () => {};
  const way = root.querySelector<HTMLSelectElement>('#spot-soft-way'), curve = root.querySelector<HTMLSelectElement>('#spot-soft-curve'), leaves = root.querySelector<HTMLSelectElement>('#spot-soft-leaves'), pull = root.querySelector<HTMLSelectElement>('#spot-soft-pull');
  if (pull) pull.onchange = () => { set({ pull: pull.value as SoftPull }); done(); };
  if (curve && !curve.options.length) for (const name of SOFT_CURVES) curve.add(new Option(SOFT_CURVE_NAMES[name], name));
  if (way) way.onchange = () => { set({ way: way.value as SoftWay }); done(); };
  if (curve) curve.onchange = () => { set({ curve: curve.value as SoftCurve }); done(); };
  if (leaves) leaves.onchange = () => { set({ field: leaves.value === 'field' }); done(); };
  const showStrength = createStrengthBox(root, '#spot-soft-strength', strength => set({ strength, on: true }), done);
  on.onchange = () => { set({ on: on.checked }); done(); };
  reach.onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); done(); } };
  reach.onchange = () => { const value = Number(reach.value); if (Number.isFinite(value) && value > 0) set({ reach: value, on: true }); };
  return (state: SoftSpotState | null) => {
    setProperty(row, 'hidden', !state);
    if (!state) return;
    setProperty(on, 'checked', state.on); showStrength();
    // (A reach being typed is left alone.)
    if ((root as Document).activeElement !== reach) setValue(reach, state.reach > 0 ? String(Number(state.reach.toPrecision(4))) : '');
    if (way) { setValue(way, state.way); setProperty(way, 'disabled', state.several && !state.spots); }
    for (const [select, value] of [[curve, state.curve], [leaves, state.field ? 'field' : 'shapes']] as const) if (select) { setProperty(select.parentElement!, 'hidden', state.way !== 'object'); setValue(select, value); }
    if (pull) { setProperty(pull.parentElement!, 'hidden', state.way === 'object' || !state.spots); setValue(pull, state.pull); }
    if (hint) setProperty(hint, 'textContent', !state.on ? '' : state.way === 'object' ? `${state.carried} more shape${state.carried === 1 ? ' goes' : 's go'} along` : !state.spots ? 'This takes no soft spot · Object moves it with its neighbours' : state.chosen ? 'A move leaves a Field' : 'Drag on the surface to pull it');
  };
}
