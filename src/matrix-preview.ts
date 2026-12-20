import * as THREE from 'three';
import type { SDFDescriptor, SDFRunner } from './sdf-job';
import type { FormOutOfView, SDFMeshing } from './sdf';
import { MATRIX_RESULT, type MatrixArea, type MatrixArrangement, type MatrixDetail, type MatrixResult } from './matrix-job';
import { expandLabels } from './matrix-labels';
import { MATRIX_PALETTE, MOST_PIECES } from './matrix-pieces';
import { matrixLine, pieceLine } from './matrix-line';
import { layJoggle, seamRibbons, JOGGLE, type Joggle, type Seams } from './matrix-seams';
import { explodeOffsets, explodePlan, explodeSaid, patchTiles, EXPLODE, EXPLODE_CLEAR, type ExplodePlan } from './matrix-explode';
import { doubtWords, wallSaid, type MatrixWalls } from './matrix-wall';
import type { MatrixMade } from './matrix-make';
import { BLOCKS_NOT } from './matrix-blocks';
import { buttonSizes } from './matrix-backs';
import { motherOffsets, motherResplit, motherSaid, MOTHER_NOT, type MatrixMother } from './matrix-mother';
import { spareSaid, type MatrixSpare } from './matrix-spare';
import type { Removal } from './matrix-removal';
import { fillStrokes, hasPins, lockedOnly, pinsKey, pullsKey, seamsAway, snapPull, withoutPieces, MOST_PINS, MOST_SEAMS, MOST_STROKES, MOST_STROKE_POINTS, NO_PINS,
  acrossPull, type MatrixHold, type MatrixPins, type MatrixSeam, type MatrixStroke } from './matrix-pins';
import { carried, holds } from './matrix-hold';
import { handleAt, headOnScreen, hiddenByLabels, pullFromRay, type ArrowHandle } from './matrix-arrows';
import type { AnalysisShading, PiecesShading } from './surface-analysis';
import { MATRIX_LIVE_POINTS } from './surface-analysis';
import { boxHoldsPage } from './box-presses';

// Matrix's live preview, page side (docs/matrix-design.md, stage 1b): while
// it is on, every edit to the form is checked again on Matrix's own worker,
// a rough pass soon after the edit and a fine one after it. The display
// colours the surface by the piece that releases it (sdf-raymarch.ts,
// analysis 3), a line at the top of the view gives two blocks first and
// then the best found, a slider sets the most pieces allowed, and an
// arrow shows each piece's pull. Check A only: the line says so.
//
// Nothing runs while it is off, nor while the form stays the same. The
// worker answers every budget at once, so the slider needs no new check.

/** The form as a job describes it. */
export type MatrixForm = { objects: SDFDescriptor[]; settings: SDFMeshing };

export type MatrixPreviewOptions = {
  runner: SDFRunner;
  scene: THREE.Scene;
  invalidate(): void;
  /** How a material that may have been drawn is let go. The page's way keeps a shader program it is the last to
   * hold (program-keeper.ts): the arrows are made anew with every answer, and let go at once they had their two
   * programs compiled again each time. Let go at once if not given. */
  release?(material: THREE.Material): unknown;
  form(): MatrixForm | null;
  /** Where `form()` gives none, why, for the line: 'hidden' (the shapes that would make it are all hidden),
   * 'isolated' (one at least is only isolated out of view), what to say of Cages among them with no form (`said`:
   * "Cage 1's form is still being made", never that they are hidden: sdf.ts sdfFormOutOfView), or '' (there are none:
   * one is to be added; or one is on view, the form having come back since the line said there was none). '' if not
   * given. */
  outOfView?(): FormOutOfView;
  /** A cheap text that changes whenever the form does (read each frame). */
  signature(): string;
  /** Detail, as chosen on Matrix's bar (matrix-bar.ts): 'fine' asks the fine check for four times the points and
   * a grid twice as fine. Normal if not given. After a change the page calls `detailChanged()`. */
  detail?(): MatrixDetail;
  /** The Seams tick on Matrix's bar: the fine check works out where the seams between the pieces would stand, and
   * they are drawn as ribbons and counted in the line. Off if not given. After a change the page calls `seamsChanged()`. */
  seams?(): boolean;
  /** The joggle's sizes in millimetres, as set beside the Seams tick (land, pitch, height, relief). The guessed
   * sizes if not given. After a change the page calls `joggleChanged()`. */
  joggle?(): Joggle;
  /** The Explode slider on Matrix's bar, from 0 (at rest: nothing of the exploded view is drawn, asked for or
   * kept) to 1 (every piece that comes off is off). 0 if not given. After a change the page calls `explodeChanged()`. */
  explode?(): number;
  /** The Wall tick on Matrix's bar: with the Explode slider off its rest, the pieces that slide are drawn as shells
   * of plaster (matrix-wall.ts; docs/matrix-blocks.md, step 2). Off if not given. After a change the page calls
   * `wallChanged()`. */
  wall?(): boolean;
  /** The buttons' sizes in millimetres (across, deep), as set beside the Wall tick: for the backs of three pieces or
   * more (matrix-backs.ts; docs/matrix-blocks.md, step 4). 20 and 5 if not given. After a change the page calls
   * `buttonsChanged()`. */
  buttons?(): { across: number; deep: number };
  /** Make blocks, beside the Wall tick (matrix-bar.ts; docs/matrix-blocks.md, step 5): kept offered only while the
   * blocks or backs on show can be made (`makeState`), and named "Cancel" while they are being made. */
  makeButton?: HTMLButtonElement;
  /** The Mother tick on Matrix's bar, beside Wall: with the Wall tick on and the Explode slider off its rest, the
   * mother mould's two halves over the backs of three pieces or more (matrix-mother.ts; docs/matrix-mother.md, step
   * 1). Off if not given. After a change the page calls `wallChanged()`. */
  mother?(): boolean;
  /** The mould's size over the model's: fired ÷ (1 − shrinkage) for a model sized as fired, 1 for one sized wet
   * (Stats' size basis; docs/matrix-design.md, section 10). For the mother mould's size and its fit to the printer. 1
   * if not given. */
  mouldScale?(): number;
  /** Millimetres in the scene's units, and their name, for tolerances and the line. */
  millimetre(): number;
  units(): string;
  /** The shape nearest a point, by name, or null (for "on Nose"): asked once per area of a result. */
  nearest(point: THREE.Vector3): string | null;
  button: HTMLButtonElement;
  line: HTMLElement;
  /** Panels that may lie over the view (the sheets): the line keeps clear of an open one. */
  covers: HTMLElement[];
  /** The pulls the user has turned (the scene's: undone and saved with it),
   * and how a drag sets them: 'begin' before the first change of a drag
   * (an undo step opens), 'commit' at its end; no step while it moves. */
  pins(): MatrixPins;
  setPins(pins: MatrixPins, step?: 'begin' | 'commit'): void;
  /** Whether an arrow may be dragged now (no other tool or gesture is out). */
  canDrag(event: PointerEvent): boolean;
  /** Whether nothing else has a claim on Escape now (no tool out, no job to cancel, the form on show). */
  idle(): boolean;
  /** What stands at the top of the view and is measured by what it holds (the tool's bar): the line keeps clear of
   * its contents. */
  bars: HTMLElement[];
  camera(): THREE.Camera;
  canvas: HTMLCanvasElement;
  /** Forgets the turned pulls. */
  proposeButton: HTMLButtonElement;
  /** The pieces slider (2 to 12), its row, its readout and the button back to the fewest. */
  slider: HTMLInputElement;
  sliderRow: HTMLElement;
  sliderValue: HTMLOutputElement;
  fewestButton: HTMLButtonElement;
  /** A chip for each piece (twelve, in the pieces' order) and their row: a press singles the piece out, as a
   * click on its arrow's head does. */
  chips: HTMLButtonElement[];
  chipsRow: HTMLElement;
  /** Turns the view to look straight down the singled-out piece's pull, at the piece. */
  lookButton: HTMLButtonElement;
  lookAlong(pull: THREE.Vector3, centre: THREE.Vector3): void;
  /** Paint: its button (on while a drag over the form paints onto the singled-out piece), the brush's size (a
   * range, in hundredths of the form's size) with its row, and the point of the form's surface under a point of
   * the page, if any. */
  paintButton: HTMLButtonElement;
  /** Merge: the next piece picked joins the singled-out one. Lock: "Propose again" leaves the singled-out piece as it is. */
  mergeButton: HTMLButtonElement;
  lockButton: HTMLButtonElement;
  /** Best pull: asks once for the pull that best releases what the singled-out piece now holds; the pull then stays there. */
  bestButton: HTMLButtonElement;
  /** Seam: with this on, a drag over the form draws a seam no piece runs across; Shift and a drag over one removes it. */
  seamButton: HTMLButtonElement;
  /** Clears the paint and seams that no longer lie on the form (shown when there are any). */
  straysButton: HTMLButtonElement;
  /** The Scene-list shape under a place of the form, with where it stands (what is set there holds to it); null
   * if none can be told. And where a shape stands now, by its id; null if it is gone. */
  shapeAt?(point: THREE.Vector3): MatrixHold | null;
  place?(id: string): ArrayLike<number> | null;
  brush: HTMLInputElement;
  brushRow: HTMLElement;
  surfaceAt(x: number, y: number): THREE.Vector3 | null;
  /** Told how long a stroke took to follow the pointer, in ms, each time it does: finding the surface under it
   * reads the picture back from the graphics card, between frames, where the frame loop's script time does not
   * see it (the page counts it as its own work when frames come late: moving-resolution.ts createPageWork). */
  worked?(ms: number): void;
};

const COMFORTABLE = Math.sin(3 * Math.PI / 180);
/** A rough pass this long after the last edit; the fine one when the rough one is in. */
const SETTLE_MS = 250;
/** The most pins a Best pull round keeps as ones it was on with, the latest: as far back as Undo reaches with the
 * history at its usual length (a hundred steps). */
const MOST_SEEN = 100;

/** Why Matrix has nothing to check, in its line's words (`outOfView`'s answer). */
function unseenSaid(why: FormOutOfView): string {
  if (typeof why === 'object') return why.said;
  return why === 'hidden' ? 'the shapes that make the form are hidden (show them)'
    : why === 'isolated' ? 'the shapes that make the form are isolated out of view (Exit Isolate shows them)' : 'add a shape';
}

export function createMatrixPreview(options: MatrixPreviewOptions) {
  let enabled = false, available = true;
  // (Why the GPU display is off for the rest of the session, where it stood down: main.ts standDown.)
  let unavailableWhy: string | undefined;
  // Make blocks (docs/matrix-blocks.md, step 5): the press under way, if any (the signature of the form and pulls it
  // was asked for, and the pieces made of all so far).
  // Each press has its number (`press`): what an older press still says, or how it ends, never touches a newer one.
  let making: { signature: string; done: number; total: number; press: number; lugs: boolean; spare: boolean } | null = null, presses = 0;
  /** Why the last press was stopped by the page itself ('' if it was not): the form or a pull changed under it. */
  let madeStale = '';
  let result: MatrixResult | null = null, shownSignature = '', wantedSignature = '';
  // The numbers of pieces a check of the solid pieces was asked for since the last new answer, and the wait before one is asked (checkSolids).
  const solidsAsked = new Set<number>();
  let solidsTimer: ReturnType<typeof setTimeout> | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null, running: 'rough' | 'fine' | null = null, failure: string | null = null;
  let texture: THREE.Data3DTexture | null = null, empty = false, shownArrangement = -1;
  /** With nothing to check (`empty`): why, in the line's words, as it last said it (`outOfView`, unseenSaid). */
  let unseen = unseenSaid('');
  // What the texture's bytes now hold: the arrangement written out into them (`written`), and, where it came
  // packed, the cells it was written to (every other cell is then empty: the next arrangement of the same answer
  // writes only those cells, over it).
  let held: MatrixArrangement | null = null, laid: Int32Array | null = null;
  /** The most pieces you allow, or null for the fewest found that leave nothing trapped. */
  let budget: number | null = null;
  // The shape each area lies on, found once per result (not each time the line is written).
  let names = new Map<MatrixArea, string | null>(), results = 0;
  // What the last rough and fine checks took (Stats).
  const took: Partial<Record<'rough' | 'fine', { ms: number; helpers: number; points: number; detail?: 'fine' }>> = {};
  const arrows = new THREE.Group();
  arrows.name = 'Matrix pulls';
  arrows.userData.helper = true;
  options.scene.add(arrows);
  const shading: AnalysisShading = { mode: 3, direction: new THREE.Vector3(0, 0, 1), threshold: 0 };
  // The arrows that can be dragged, and the drag under way: the part its
  // pull plays (0 and 1 the two blocks, 2 + n the user's n-th piece pull),
  // where it turns about, and the pins as they were (Escape gives them back).
  type Arrow = ArrowHandle & { arrow: THREE.ArrowHelper; ring: THREE.Mesh | null; colour: number };
  let handles: Arrow[] = [], arrowLength = 0;
  // The press or drag under way. Until it has `moved` far enough to turn the pull it shows nowhere: `turning()` is
  // the drag once it has. `taken`: the one of Matrix's own arrows it took up (as it was). `form`: the form's signature while it lasts.
  // `full`: it moved far enough to turn one of Matrix's own pulls, with no room for another pull of the user's.
  let drag: { pointer: number; role: number; handle: Arrow; taken: Taken | null; centre: THREE.Vector3; reach: number; colour: number; before: MatrixPins;
    moved: boolean; x: number; y: number; form: string; full?: true } | null = null;
  /** One of Matrix's own pieces taken up as the user's: the part it then plays, and the pull and place it had. */
  type Taken = { role: number; pull: THREE.Vector3; centre: THREE.Vector3 };
  const turning = () => drag && drag.moved ? drag : null;
  // One of Matrix's own arrows just taken up, until an answer asked for after that comes back: the answers before
  // it know nothing of the new pull, and show its piece as Matrix's still. `serial` counts the arrows taken up;
  // `knows` is that count when the answer shown was asked for.
  let fresh: { role: number; serial: number; pull: THREE.Vector3; centre: THREE.Vector3; colour: number } | null = null;
  let serial = 0, knows = 0;
  // The pins as last set here or heard of: when they change from outside (an undo), what moved is worked out from these.
  // (And Best pull's rounds that are on note them, as pins an Undo or Redo may bring back: those that begin or end an
  // undo step, and those set between strokes and drags, not each move of one. See `best`.)
  let lastPins = options.pins();
  const setPins = (pins: MatrixPins, step?: 'begin' | 'commit') => { options.setPins(pins, step); lastPins = options.pins(); if (step || (!stroke && !turning())) noted(); };
  // A pull of the user's removed (a piece merged away, Propose again with pieces locked, an undo of either): the
  // pulls after it play the part before, and the answers asked for before that still number them the old way.
  // Each is put right as it arrives; the one on screen at once.
  let reroled: { serial: number; map: (role: number) => number }[] = [];
  // Merge: on while the next piece picked (a chip, or an arrow's head) is to join the singled-out one.
  let merging = false;
  /** Why the last press of Merge or Lock did nothing, said in the line until the next thing is done. */
  let notice = '';
  // The other way about: a take-up just given back (Escape), until an answer asked for after that comes back. The
  // answers before it still show the piece as the user's.
  let returned: (Taken & { serial: number }) | null = null;
  // Best pull: a pull stays where it is put while its piece is painted onto (the owner's decision of 2026-11-20),
  // and this button asks for it to be aimed once. The pull follows its paint for one round of checks: `armed`
  // until the fine one has answered, when it stays where that left it. `role` is the part the pull plays, `moved`
  // whether a check turned it, and `key` the pins as the press left them (a Redo of the press asks again).
  // (One for each pull pressed for: a press for another piece before a round is over has a round of its own, and both
  // end with the same fine answer; a press again for the same pull goes on from its round. `at` is the part the pull
  // played at the press, for a Redo of a press whose pull an Undo took away; `role` is -1 while the pins have no such
  // pull. `seen`: the pins the round has been on with (by pullsKey), each with the part its pull played in them, so
  // that an Undo or Redo back to one of them turns it on again. `followed`: the pull followed its paint before Best
  // pull was first pressed for it, as one from a project saved before 20 November may, so that press made no undo step.)
  let best: { role: number; at: number; key: string; armed: boolean; moved: boolean; seen: Map<string, number>; followed?: true }[] = [];
  /** The pins as they now are, noted by each of these rounds that is on (the latest kept, as many as MOST_SEEN). */
  function noted(rounds = best) {
    let key: string | null = null;
    for (const round of rounds) {
      if (!round.armed || round.role < 2) continue;
      key ??= pullsKey(lastPins);
      round.seen.delete(key); round.seen.set(key, round.role);
      if (round.seen.size > MOST_SEEN) round.seen.delete(round.seen.keys().next().value!);
    }
  }
  const sight = new THREE.Raycaster();
  // Paint: on while a drag over the form gives the surface under the brush to the singled-out piece. Paint only
  // adds: with Shift the stroke begins a new pull of the user's; Ctrl and a click on another piece makes that the
  // one painted for (so surface is given back by painting it for its neighbour). A stroke under way: the piece it
  // paints for (-1: a stroke rubbing out, as older projects may hold), whether it took up one of Matrix's
  // own pieces as the user's, the pins as they were (Escape gives them back), the strokes before it, its points.
  let painting = false;
  let stroke: { pointer: number; role: number; taken: Taken | null; before: MatrixPins; base: MatrixStroke[]; points: number[]; radius: number; last: THREE.Vector3;
    form: string; seam?: { base: MatrixSeam[]; erase: boolean }; hold: MatrixHold | null; was?: SoloPiece | null } | null = null;
  // Seam: on while a drag over the form draws a seam (Shift: removes the seams it passes over). A seam under way
  // is a stroke too, of a pen in place of the brush: `seam` on it holds the seams before it.
  let seaming = false;
  // The seams as the last answer took them, drawn on the form as dark cords; and the one being drawn, as a thin
  // line seen through the form until the next answer has it.
  const seamLines = new THREE.Group(), seamMaterial = new THREE.MeshBasicMaterial({ color: 0x14161a });
  seamLines.name = 'Matrix seams';
  options.scene.add(seamLines);
  const trace = new THREE.Line(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x14161a, depthTest: false, transparent: true }));
  trace.name = 'Matrix seam being drawn'; trace.visible = false; trace.raycast = () => {}; trace.userData.helper = true; trace.frustumCulled = false; trace.renderOrder = 10;
  options.scene.add(trace);
  // The paint and seams the answer shown found adrift (no longer on the form, as after an edit): their points, as
  // orange dots seen through the form, until they are cleared or the form is back under them.
  const strays = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ color: 0xe8813a, size: 7, sizeAttenuation: false, depthTest: false, transparent: true }));
  strays.name = 'Matrix stray marks'; strays.visible = false; strays.raycast = () => {}; strays.userData.helper = true; strays.frustumCulled = false; strays.renderOrder = 11;
  options.scene.add(strays);
  let straysOf: MatrixResult | null = null;
  // The seams between the pieces, as ribbons standing off the form (docs/matrix-seams.md, step 1): one mesh of thin
  // see-through faces, slate where a seam has its draft and red where it has none, hidden by the form where the
  // form is in front (as the brush is). Built only with the Seams tick on, when the answer shown or the piece that
  // is out changes; nothing is done for them each frame.
  const ribbons = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: .35, side: THREE.DoubleSide, depthWrite: false }));
  ribbons.name = 'Matrix seam ribbons'; ribbons.visible = false; ribbons.raycast = () => {}; ribbons.userData.helper = true; ribbons.frustumCulled = false;
  options.scene.add(ribbons);
  let ribbonsOf: Seams | null = null, ribbonsPiece = -1, ribbonsSized = '', seamsAsked = false;
  const seamsOn = () => options.seams?.() === true;
  // The joggle's sizes as each answer's seams were last laid with them. The check lays the waves with the sizes it
  // was asked with; when a size is changed on the bar they are laid again here, from what the check kept for
  // every place (its draft to spare): a pass along the places, no new check.
  const laidWith = new WeakMap<Seams, string>();
  const joggleNow = (): Joggle => options.joggle?.() ?? JOGGLE;
  /** The joggle's sizes in the scene's units, for the answer on show. */
  function joggleSized(): Joggle {
    const sizes = joggleNow(), unit = result?.seamUnit ?? (result?.seamWall ?? 25) / 25;
    return { land: sizes.land * unit, pitch: sizes.pitch * unit, height: sizes.height * unit, relief: sizes.relief * unit };
  }
  /** The seams with their joggle laid by the sizes as they are now. */
  function jogged(seams: Seams): Seams {
    const sizes = joggleNow(), key = `${sizes.land}:${sizes.pitch}:${sizes.height}`;
    if (laidWith.get(seams) !== key) { layJoggle(seams, joggleSized(), result?.seamWall ?? extent() / 8); laidWith.set(seams, key); }
    return seams;
  }
  /** The ribbons of the arrangement shown, or of the piece that is out: shown with the tick on and a fine answer
   * of the form and pulls as they are. While a pull stands turned from that answer, or paint or an edit waits for
   * its check, the border on show has moved on and the ribbons would stand on the old one: they are put away
   * until the fine answer lands. */
  function showRibbons() {
    // (Nor while the exploded view is on show: each piece's seams are then drawn with it, where it has slid to.)
    const wanted = enabled && available && seamsOn() && !!result && result.pass === 'fine' && wantedSignature === shownSignature && !turning() && !stroke && !exploded.visible;
    const arrangement = wanted ? shown() : null, seams = arrangement?.seams, visible = !!seams;
    if (seams) {
      const picked = soloIn(arrangement), sizes = joggleNow(), sized = `${sizes.land}:${sizes.pitch}:${sizes.height}`;
      if (ribbonsOf !== seams || ribbonsPiece !== picked || ribbonsSized !== sized) {
        // (Out to the plaster wall; a fin with none beside it, half a fin's usual distance to either side. With
        // the land's band and the joggle's waves.)
        const built = seamRibbons(jogged(seams), result!.seamWall ?? extent() / 8, result!.spacing * 1.5, picked, undefined, undefined, joggleSized());
        ribbonsSized = sized;
        ribbons.geometry.dispose();
        ribbons.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(built.positions, 3)).setAttribute('color', new THREE.BufferAttribute(built.colours, 3));
        ribbonsOf = seams; ribbonsPiece = picked;
        ribbons.userData.faces = built.faces;
        // (How many of those faces carry waves, counted by their corners that stand off the plain face: for tests.)
        ribbons.userData.waved = seams.wave ? seams.wave.reduce((sum, value) => sum + (value !== 0 ? 1 : 0), 0) : 0;
      }
    }
    // (How many faces the ribbons on show have, or nothing while none are shown: for tests.)
    options.line.dataset.ribbons = visible ? String(ribbons.userData.faces ?? 0) : '';
    options.line.dataset.waved = visible ? String(ribbons.userData.waved ?? 0) : '';
    if (ribbons.visible !== visible) { ribbons.visible = visible; options.invalidate(); }
  }
  // The exploded view (docs/matrix-blocks.md, step 1): each piece's patch of the surface as a mesh of small flat
  // tiles, one for each of the check's points, and with the Seams tick on its own seams' ribbons, all moved along
  // the piece's pull by the Explode slider, in the order the check of the solid pieces found (matrix-explode.ts).
  // The form itself stays where it is, drawn as ever: it stands for the cast the pieces come off. Built when the
  // slider first leaves its rest on a settled fine answer, and again only when that answer, its check of the
  // solid pieces, the seams or the piece that is out change; a move of the slider only sets where each mesh
  // stands. At rest the meshes are given up, and nothing is done for them.
  const exploded = new THREE.Group(), tileMaterial = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
  exploded.name = 'Matrix exploded pieces'; exploded.visible = false; exploded.userData.helper = true;
  options.scene.add(exploded);
  const explodeNow = () => { const amount = Number(options.explode?.()); return amount > 0 ? Math.min(1, amount) : 0; };
  let plan: ExplodePlan | null = null, planOf: MatrixArrangement | null = null, planFor: Removal | undefined;
  let tiles: (THREE.Mesh | null)[] = [], tilesOf: Uint8Array | null = null, tilesStates = '', tileCount = 0;
  let pieceRibbons: (THREE.Mesh | null)[] = [], pieceRibbonsOf: Seams | null = null, pieceRibbonsKey = '';
  let explodeWaiting: '' | 'check' | 'patches' = '', patchesAsked = false, explodeMs = 0, tilesBuilt = 0;
  // The wall (docs/matrix-blocks.md, step 2): with the Wall tick on, each piece that slides gains its shell, its
  // back and sides as the worker built them (matrix-wall.ts), placed with its tiles. Nothing of it otherwise.
  const wallOn = () => options.wall?.() === true;
  let shells: (THREE.Mesh | null)[] = [], shellsOf: MatrixWalls | null = null, shellTriangles = 0;
  /** The wall of the arrangement on show, while the Wall tick and the slider ask for it. */
  const wallsShown = (arrangement: MatrixArrangement | null | undefined) => wallOn() && explodeNow() > 0 ? arrangement?.walls : undefined;
  /** The names of the places the line gives for a wall, asked once each. */
  const wallNames = new WeakMap<MatrixWalls, Map<string, string | null>>();
  /** The arrangements the fine check was asked once more for, for their shells. */
  let wallsAsked = new WeakSet<MatrixArrangement>();
  /** The buttons' sizes as they are made (matrix-backs.ts `buttonSizes`), as one key; and the sizes the fine check was
   * last asked for the wall with. Backs made at other sizes than those set now are stale: asked for again, once. */
  const buttonsKey = (sizes: { across: number; deep: number }) => `${Math.round(sizes.across * 1000)}:${Math.round(sizes.deep * 1000)}`;
  const buttonsNow = () => buttonSizes(options.buttons?.());
  let buttonsAsked = '';
  const buttonsWanted = () => { const sizes = buttonsNow(); buttonsAsked = buttonsKey(sizes); return sizes; };
  /** The joggle's sizes as one key; the sizes each wall was built with (they lay the land and waves on its seam sides,
   * and set a block's back off the form, which the thin-wall judgement reads); and the sizes the fine check was last
   * asked for the wall with. A wall built at other sizes than those set now is stale: asked for again, once. */
  const joggleKey = (sizes: Joggle) => `${sizes.land}:${sizes.pitch}:${sizes.height}:${sizes.relief}`;
  const wallsJoggle = new WeakMap<MatrixWalls, string>();
  let joggleAsked = '';
  const joggleWanted = () => { const sizes = joggleNow(); joggleAsked = joggleKey(sizes); return sizes; };
  /** Whether a wall was built at other joggle sizes than those set now (`asked`: and none was asked at these since). */
  const joggleStale = (walls: MatrixWalls | undefined, asked = true) => {
    const made = walls ? wallsJoggle.get(walls) : undefined, now = joggleKey(joggleNow());
    return made !== undefined && made !== now && (!asked || joggleAsked !== now);
  };
  // The mother mould (docs/matrix-mother.md, step 1): with the Mother tick on as well as Wall, its two halves over the
  // backs, placed here as the worker built them. Whether the fine check was last asked for it: a wall that came
  // without it while the tick is on (it was ticked while that check ran) is asked for again, once.
  const motherOn = () => wallOn() && options.mother?.() === true;
  let motherAskedLast = false, motherScaleAsked = NaN, mothers: THREE.Mesh[] = [], mothersOf: MatrixMother | null = null, motherTriangles = 0;
  const mouldScaleNow = () => options.mouldScale?.() ?? 1;
  const motherWanted = () => { motherAskedLast = motherOn(); if (motherAskedLast) motherScaleAsked = mouldScaleNow(); return motherAskedLast; };
  /** Where the answer needs no check, it is given here, with nothing asked: two pieces need none (their blocks clamp
   * on their own), and where the backs were refused there is none. */
  const motherHere = (walls: MatrixWalls | undefined) => {
    if (!walls || walls.mother) return;
    if (walls.blocks || walls.shells.length < 3) walls.mother = { made: false, why: MOTHER_NOT.two };
    else if (walls.backs && !walls.backs.made) walls.mother = { made: false, why: MOTHER_NOT.backs };
  };
  /** A wall of blocks or backs that came without the pour opening's spare (docs/matrix-mother.md, step 3: worked out
   * only with the Mother tick, pick 29): for two pieces too, it is asked for once more with it. */
  const spareMissing = (walls: MatrixWalls | undefined) => !!walls && !walls.spare && (!!walls.blocks?.made || !!walls.backs?.made);
  /** Backs laid out for the Mother tick, with the pour opening's spare: their buttons were kept clear of it. Without
   * the tick the buttons are the wall's alone (pick 30), so such backs are not what Make blocks would make. (Two blocks
   * are the same either way, their lugs and spare only drawn with the tick: they are kept.) */
  const spareBacks = (walls: MatrixWalls | undefined) => !!walls?.spare && !!walls.backs?.made;
  /** Such backs on show with the Mother tick off, where the last check was asked with it (one under way when the tick
   * went): asked for again, without it, once. */
  const spareStale = (walls: MatrixWalls | undefined) => !motherOn() && motherAskedLast && spareBacks(walls);
  const motherStale = (walls: MatrixWalls | undefined) => {
    if (!motherOn() || !walls) return false;
    motherHere(walls);
    // (Step 4, pick 46: halves split for the printer at another mould's size than Stats gives now, which a check asked
    // before the size basis changed brings, are asked for once more at this size.)
    const scale = mouldScaleNow();
    return ((!walls.mother || spareMissing(walls)) && !motherAskedLast) || (motherResplit(walls.mother, scale) && motherScaleAsked !== scale);
  };
  function clearMother() {
    for (const mesh of mothers) { exploded.remove(mesh); mesh.geometry.dispose(); }
    mothers = []; mothersOf = null; motherTriangles = 0;
    clearLugs();
  }
  // The two blocks' clamp lugs (docs/matrix-mother.md, step 2, picks 19 and 20): they come with the blocks, and are
  // placed with each block's shell only while the Mother tick is on.
  let lugMeshes: (THREE.Mesh | null)[] = [], lugsOf: MatrixWalls['lugs'] | null = null;
  function clearLugs() {
    for (const mesh of lugMeshes) if (mesh) { exploded.remove(mesh); mesh.geometry.dispose(); }
    lugMeshes = []; lugsOf = null;
    clearSpares();
  }
  // The pour opening's spare (docs/matrix-mother.md, step 3, pick 29): it comes with the blocks or the backs, and is
  // placed with each piece's shell only while the Mother tick is on; the shells are then drawn carved (the triangles the
  // worker moved to each shell's end are left undrawn).
  let spareMeshes: (THREE.Mesh | null)[] = [], sparesOf: MatrixSpare | null = null;
  function clearSpares() {
    for (const mesh of spareMeshes) if (mesh) { exploded.remove(mesh); mesh.geometry.dispose(); }
    spareMeshes = []; sparesOf = null;
  }
  const backsStale = (walls: MatrixWalls | undefined) => {
    if (!options.buttons || !walls?.backs?.made) return false;
    const unit = walls.unit > 0 ? walls.unit : 1, now = buttonsKey(buttonsNow());
    return buttonsKey({ across: walls.backs.across / unit, deep: walls.backs.deep / unit }) !== now && buttonsAsked !== now;
  };
  function clearShells() {
    for (const mesh of shells) if (mesh) { exploded.remove(mesh); mesh.geometry.dispose(); }
    shells = []; shellsOf = null; shellTriangles = 0;
    clearMother();
  }
  function clearExploded() {
    for (const mesh of [...tiles, ...pieceRibbons]) if (mesh) { exploded.remove(mesh); mesh.geometry.dispose(); }
    clearShells();
    tiles = []; pieceRibbons = []; tilesOf = null; tilesStates = ''; pieceRibbonsOf = null; pieceRibbonsKey = ''; tileCount = 0;
    plan = null; planOf = null; planFor = undefined;
  }
  /** The exploded view of the arrangement shown: shown with the slider off its rest and a settled fine answer
   * whose solid pieces are checked. While a pull stands turned, or paint or an edit waits for its check, it is
   * put away, as the ribbons are, and the line says what it waits for. */
  function showExploded() {
    const amount = explodeNow(), data = options.line.dataset;
    const arrangement = amount > 0 && enabled && available && !!result && result.pass === 'fine' && wantedSignature === shownSignature && !turning() && !stroke ? shown() : null;
    let visible = false;
    explodeWaiting = amount > 0 && !arrangement ? 'check' : '';
    if (!arrangement || !result) {
      // At rest, or with Matrix off, everything of it is given up: the meshes, and the points and pieces the
      // answer on show carries for them (half a megabyte at Detail: Normal, two at Fine); the next use asks the
      // fine check for them again. While only put away (a pull turned, a stroke, an edit waiting for its check)
      // what was built is kept: if the answer it was built from still stands afterwards, nothing is built again.
      if (!(amount > 0) || !enabled) {
        clearExploded();
        if (result?.patches) { delete result.patches; for (const each of result.arrangements) delete each.body; }
        // (And the shells: a few megabytes at Detail: Normal, four times that at Fine.)
        if (result) for (const each of result.arrangements) { delete each.walls; wallsAsked.delete(each); }
        if (!running) patchesAsked = false;
      }
    } else {
      // (With two pieces shown as chamfered blocks, the order is the blocks' own: their outsides were checked too.)
      const removal = wallsShown(arrangement)?.removal ?? arrangement.removal;
      if (planOf !== arrangement || planFor !== removal || !plan) {
        plan = explodePlan(removal, arrangement.pieces, arrangement.shapes.map(shape => shape.depth), extent());
        planOf = arrangement; planFor = removal;
      }
      const points = result.patches, body = arrangement.body;
      // (With the Wall tick on and the shells still on their way, the pieces are shown as skins meanwhile, and the
      // line says the wall is being fetched.)
      if (plan.answer !== 'unchecked' && !(points && body)) explodeWaiting = 'patches';
      else if (plan.answer !== 'unchecked' && points && body) {
        const started = performance.now();
        let built = false;
        // (Built again only for other points or pieces, or pieces shown another way: not for an answer that
        // carries the same ones over, nor after a drag that was given up.)
        // (With the wall shown, a piece whose shell is in doubt is striped pale on its cavity face too.)
        const walls = wallsShown(arrangement), tileState = walls ? Uint8Array.from(plan.state, (state, k) => state === EXPLODE.slides && walls.why[k] ? EXPLODE.doubt : state) : plan.state;
        const states = tileState.join(',');
        if (tilesOf !== body || tilesStates !== states) {
          for (const mesh of tiles) if (mesh) { exploded.remove(mesh); mesh.geometry.dispose(); }
          // (A tile a whole spacing to each side: the points are not evenly apart, and smaller tiles leave gaps.)
          const half = result.spacing, colours = Array.from({ length: arrangement.pieces }, (_, k) => new THREE.Color(MATRIX_PALETTE[k % MATRIX_PALETTE.length]).toArray());
          tileCount = 0;
          tiles = patchTiles(points, body, arrangement.pieces, half, colours, tileState).map((patch, k) => {
            tileCount += patch.tiles;
            if (!patch.tiles) return null;
            const mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(patch.positions, 3)).setAttribute('color', new THREE.BufferAttribute(patch.colours, 3, true)), tileMaterial);
            mesh.name = `Matrix piece ${k + 1}, exploded`; mesh.raycast = () => {}; mesh.userData.helper = true; mesh.frustumCulled = false;
            exploded.add(mesh);
            return mesh;
          });
          tilesOf = body; tilesStates = states; built = true; tilesBuilt++;
        }
        // Each piece's own seams go with it (so a seam is drawn twice, once on either piece: each has its side
        // of it). With a piece out, only that piece's, as at rest.
        const seams = seamsOn() ? arrangement.seams ?? null : null, picked = soloIn(arrangement), sizes = joggleNow(), key = seams ? `${picked}:${sizes.land}:${sizes.pitch}:${sizes.height}` : '';
        if (pieceRibbonsOf !== seams || pieceRibbonsKey !== key) {
          for (const mesh of pieceRibbons) if (mesh) { exploded.remove(mesh); mesh.geometry.dispose(); }
          pieceRibbons = !seams ? [] : Array.from({ length: arrangement.pieces }, (_, k) => {
            if (picked >= 0 && picked !== k) return null;
            const made = seamRibbons(jogged(seams), result!.seamWall ?? extent() / 8, result!.spacing * 1.5, k, undefined, undefined, joggleSized());
            if (!made.faces) return null;
            const mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(made.positions, 3)).setAttribute('color', new THREE.BufferAttribute(made.colours, 3)), ribbons.material);
            mesh.name = `Matrix piece ${k + 1}'s seams, exploded`; mesh.raycast = () => {}; mesh.userData.helper = true; mesh.frustumCulled = false;
            exploded.add(mesh);
            return mesh;
          });
          pieceRibbonsOf = seams; pieceRibbonsKey = key; built = true;
        }
        // The shells, as the worker built them: only placed here.
        if (shellsOf !== (walls ?? null)) {
          clearShells();
          if (walls) {
            shells = walls.shells.map((shell, k) => {
              if (!shell || !shell.triangles) return null;
              shellTriangles += shell.triangles;
              const mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(shell.positions, 3)).setAttribute('color', new THREE.BufferAttribute(shell.colours, 3, true)), tileMaterial);
              mesh.name = `Matrix piece ${k + 1}'s wall, exploded`; mesh.raycast = () => {}; mesh.userData.helper = true; mesh.frustumCulled = false;
              exploded.add(mesh);
              return mesh;
            });
            shellsOf = walls; built = true;
          }
        }
        // The mother mould's halves, as the worker built them: only placed here.
        if (motherOn()) motherHere(walls);
        const mother = walls && motherOn() && walls.mother?.made ? walls.mother : null;
        if (mothersOf !== mother) {
          clearMother();
          if (mother) {
            mothers = mother.halves.map((half, n) => {
              motherTriangles += half.triangles;
              const mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(half.positions, 3)).setAttribute('color', new THREE.BufferAttribute(half.colours, 3, true)), tileMaterial);
              mesh.name = `Matrix mother mould, ${n === 0 ? 'upper' : 'lower'} half, exploded`; mesh.raycast = () => {}; mesh.userData.helper = true; mesh.frustumCulled = false;
              exploded.add(mesh);
              return mesh;
            });
            mothersOf = mother; built = true;
          }
        }
        // The blocks' clamp lugs, with the Mother tick on: only placed here, with their blocks.
        const lugsShown = walls && motherOn() && walls.lugs ? walls.lugs : null;
        if (lugsOf !== lugsShown) {
          clearLugs();
          if (lugsShown) {
            lugMeshes = lugsShown.shells.map((shell, k) => {
              if (!shell || !shell.triangles) return null;
              const mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(shell.positions, 3)).setAttribute('color', new THREE.BufferAttribute(shell.colours, 3, true)), tileMaterial);
              mesh.name = `Matrix piece ${k + 1}'s clamp lugs, exploded`; mesh.raycast = () => {}; mesh.userData.helper = true; mesh.frustumCulled = false;
              exploded.add(mesh);
              return mesh;
            });
            lugsOf = lugsShown; built = true;
          }
        }
        // The spare's shares, with the Mother tick on: only placed here, with their pieces; the shells drawn carved.
        const spareShown = walls && motherOn() && walls.spare?.carved ? walls.spare : null;
        if (sparesOf !== spareShown) {
          clearSpares();
          if (spareShown) {
            spareMeshes = spareShown.shells.map((shell, k) => {
              if (!shell || !shell.triangles) return null;
              const mesh = new THREE.Mesh(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(shell.positions, 3)).setAttribute('color', new THREE.BufferAttribute(shell.colours, 3, true)), tileMaterial);
              mesh.name = `Matrix piece ${k + 1}'s share of the spare, exploded`; mesh.raycast = () => {}; mesh.userData.helper = true; mesh.frustumCulled = false;
              exploded.add(mesh);
              return mesh;
            });
            sparesOf = spareShown; built = true;
          }
        }
        shells.forEach((mesh, k) => {
          const shell = walls?.shells[k];
          if (mesh && shell) mesh.geometry.setDrawRange(0, (shell.triangles - (spareShown?.cut[k] ?? 0)) * 3);
        });
        // (With the mother mould shown, it comes off first, in a turn of its own, along its lift and against it; then
        // the pieces in theirs. Until then the pieces stand assembled with their backs under it.)
        const shares = mother ? motherOffsets(amount, plan.turns) : null;
        if (mother && shares) mother.halves.forEach((half, n) => {
          const d = (half.depth + extent() * EXPLODE_CLEAR) * shares.mother * (n === 0 ? 1 : -1), axis = [0, 0, 0];
          axis[mother.lift] = d;
          mothers[n]?.position.set(axis[0], axis[1], axis[2]);
        });
        // Where each piece stands now: along its pull, as far as the slider and its turn put it. A piece still on
        // the form is the form's own picture there (its tiles are not drawn over it), unless it is one that
        // stays: those are drawn, striped, a little off the form.
        const offsets = explodeOffsets(plan, shares ? shares.pieces : amount);
        let moved = 0;
        for (let k = 0; k < arrangement.pieces; k++) {
          const o = k * 3, d = offsets[k], stays = plan.turn[k] < 0;
          if (d > 0) moved++;
          for (const mesh of [tiles[k], pieceRibbons[k], shells[k], lugMeshes[k], spareMeshes[k]]) mesh?.position.set(arrangement.pulls[o] * d, arrangement.pulls[o + 1] * d, arrangement.pulls[o + 2] * d);
          if (tiles[k]) tiles[k]!.visible = d > 0 || stays;
          // (A shell only once its piece has left the form: on it, it would close over the form. With the mother mould
          // shown, the backs stand assembled under it from the start.)
          if (shells[k]) shells[k]!.visible = d > 0 || !!mother;
          if (lugMeshes[k]) lugMeshes[k]!.visible = d > 0;
          if (spareMeshes[k]) spareMeshes[k]!.visible = d > 0 || !!mother;
        }
        if (built) explodeMs = performance.now() - started;
        visible = true;
        // (What is on show: how many pieces have left the form, how far each has gone, the tiles in all and what
        // building them took: for tests and for measuring.)
        data.exploded = String(moved); data.explodeOffsets = Array.from(offsets, value => Number(value.toFixed(3))).join(',');
        data.explodeTiles = String(tileCount); data.explodeMs = explodeMs.toFixed(2);
        // (The shells' triangles, which pieces have one, and why each is striped: for tests and for measuring.)
        // (As drawn: with the Mother tick, without the triangles carved away for the spare.)
        data.wallTriangles = walls ? String(shellTriangles - (spareShown ? spareShown.cut.reduce((sum, cut, k) => sum + (shells[k] ? cut : 0), 0) : 0)) : ''; data.wallShells = walls ? walls.shells.map(shell => shell ? 1 : 0).join(',') : '';
        data.wallWhy = walls ? Array.from(walls.why).join(',') : ''; data.wallMs = walls ? Object.entries(walls.timings).map(([step, ms]) => `${step} ${Math.round(ms)}`).join(', ') : '';
        // (Whether two pieces are shown as chamfered blocks: 'made', or why not; '' for shells of three pieces or more.)
        data.wallBlocks = walls?.blocks ? (walls.blocks.made ? 'made' : walls.blocks.why === BLOCKS_NOT.pulls ? 'pulls' : 'seam') : '';
        // (Whether three pieces or more are shown with their backs: the mother mould's lift (the scene's axis) and
        // each piece's buttons, as "1:2,2,0"; '' otherwise.)
        data.wallBacks = walls?.backs ? (walls.backs.made ? `${walls.backs.lift}:${walls.backs.buttons.join(',')}` : 'size') : '';
        // (The mother mould with its tick on: its two halves' triangles, and how far each has gone along its lift; or
        // why there is none ('two', 'backs'). '' otherwise.)
        const motherShown = walls && motherOn() ? walls.mother : undefined;
        data.mother = !motherShown ? '' : motherShown.made ? motherShown.halves.map(half => half.triangles).join(',') : motherShown.why === MOTHER_NOT.two ? 'two' : 'backs';
        data.motherOffset = mother && shares ? shares.mother.toFixed(3) : '';
        // (The keys and clamp lugs shown with the Mother tick on: "keys:lugs" for the mother mould, ":lugs" for the
        // blocks' own; '' otherwise.)
        data.motherLugs = mother ? `${mother.keys.length / 3}:${mother.lugs.length / 8}` : lugsShown ? `:${lugsShown.placed}` : '';
        // (The spare shown with the Mother tick on: the pieces it is carved into, its triangles, and the high points the
        // filling and draining check found, as "1,2,3:1300:0"; '' otherwise.)
        data.spare = spareShown ? `${spareShown.pieces.map(k => k + 1).join(',')}:${spareShown.shells.reduce((sum, shell) => sum + (shell?.triangles ?? 0), 0)}:${spareShown.pockets.length / 4}` : '';
      }
      // (The order the pieces come off in, and how each is shown: for tests.)
      data.explodeOrder = plan.order.join(','); data.explodeStates = Array.from(plan.state).join(',');
    }
    if (!visible) { data.exploded = ''; data.explodeOffsets = ''; data.explodeTiles = ''; data.wallTriangles = ''; data.wallShells = ''; data.wallWhy = ''; data.wallMs = ''; data.wallBlocks = ''; data.wallBacks = ''; data.mother = ''; data.motherOffset = ''; data.motherLugs = ''; data.spare = ''; }
    if (!arrangement || !plan) { data.explodeOrder = ''; data.explodeStates = ''; }
    // (How many times the tiles have been built: for tests.)
    data.explodeBuilt = String(tilesBuilt);
    if (exploded.visible !== visible) { exploded.visible = visible; options.invalidate(); }
  }
  /** A fine check under way is given up (an edit, a drag or a stroke has begun). Whatever it was asked once more
   * for (the seams, the exploded view's patches) has then not been fetched: forgotten here, so that it is asked
   * for again when things have settled, and the line is not left saying it is on its way. */
  function giveUpFine() { options.runner.abandon?.('matrix'); running = null; seamsAsked = false; patchesAsked = false; wallsAsked = new WeakSet(); }
  /** With the Explode slider off its rest and a settled fine answer that carries no patches (it was asked for
   * before the slider moved): the fine check once more, for them. Whether it was asked. */
  function checkPatches(): boolean {
    if (!(explodeNow() > 0) || !enabled || !available || turning() || stroke || timer || running || !result || result.pass !== 'fine' || wantedSignature !== shownSignature || signatureNow() !== shownSignature) return false;
    // (With the Wall tick on, also for the shells of an arrangement checked as solids that has none, as one whose
    // check was carried over from before the tick: once for each, so a check that brings none is not asked for again.)
    // (Backs made at other buttons' sizes than those set now, as after a size changed while the check ran: asked again.)
    const arrangement = shown(), patched = !!(result.patches && arrangement?.body), walled = !wallOn() || !arrangement?.removal || (!!arrangement.walls && !backsStale(arrangement.walls) && !motherStale(arrangement.walls) && !spareStale(arrangement.walls) && !joggleStale(arrangement.walls)) || wallsAsked.has(arrangement);
    if (patched ? walled : patchesAsked) return false;
    patchesAsked = true; if (wallOn() && arrangement) wallsAsked.add(arrangement); void run('fine');
    return true;
  }
  /** With the Seams tick on and a settled fine answer that has no seams (it was asked for before the tick): the
   * fine check once more, for them. Whether it was asked. */
  function checkSeams(): boolean {
    if (!seamsOn() || seamsAsked || !enabled || !available || turning() || stroke || timer || running || !result || result.pass !== 'fine' || wantedSignature !== shownSignature || signatureNow() !== shownSignature || shown()?.seams) return false;
    seamsAsked = true; void run('fine');
    return true;
  }
  /** What the answer shown found adrift, if it is an answer of the pins as they are; else nothing. */
  function adrift(): { paint: number[]; seams: number[] } {
    const pins = options.pins(), found = result?.adrift;
    // (As they are this moment: an undo changes the pins before the next frame asks for their check.)
    if (!found || !available || signatureNow() !== shownSignature || found.of[0] !== (pins.paint?.length ?? 0) || found.of[1] !== (pins.seams?.length ?? 0)) return { paint: [], seams: [] };
    return found;
  }
  /** What is adrift, in words; '' when nothing is. */
  function strayWords(): string {
    // (Nothing is said of them: they go by themselves once the form has settled.)
    const { paint, seams } = { paint: [] as number[], seams: [] as number[] };
    if (!paint.length && !seams.length) return '';
    const parts = [paint.length ? `${paint.length} stroke${paint.length === 1 ? '' : 's'} of paint` : '', seams.length ? `${seams.length} seam${seams.length === 1 ? '' : 's'}` : ''].filter(Boolean);
    return `${parts.join(' and ')} no longer ${paint.length + seams.length === 1 ? 'lies' : 'lie'} on the form (the orange dots): Clear stray marks removes ${paint.length + seams.length === 1 ? 'it' : 'them'}`;
  }
  function showStrays() {
    const { paint, seams } = adrift(), pins = options.pins(), any = paint.length + seams.length > 0;
    if (any && straysOf !== result) {
      const points = [...paint.flatMap(n => pins.paint?.[n]?.points ?? []), ...seams.flatMap(n => pins.seams?.[n]?.points ?? [])];
      strays.geometry.dispose();
      strays.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
      straysOf = result;
    }
    if (!any) straysOf = null;
    const visible = any && enabled && available;
    if (strays.visible !== visible) { strays.visible = visible; options.invalidate(); }
  }
  let seamsDrawn: MatrixResult | null = null;
  // (Each cord by its line's own numbers: an answer that takes a seam as the last one did keeps its cord.)
  let cords = new Map<string, THREE.Mesh>();
  /** The form's longest side, as the answer shown has it. */
  const extent = () => result ? result.extent || Math.max(...result.dims) * result.cell : 0;
  function clearSeams() {
    for (const cord of cords.values()) cord.geometry.dispose();
    cords = new Map(); seamLines.clear(); seamsDrawn = null;
  }
  /** The seams of the answer shown, as cords lying on the form. */
  function drawSeams() {
    if (seamsDrawn === result) return;
    seamsDrawn = result;
    const next = new Map<string, THREE.Mesh>(), thick = extent() * .004;
    for (const line of result?.seams ?? []) {
      if (line.length < 6) continue;
      let a = 2166136261, b = 5381;
      for (const v of line) { const n = Math.round(v * 1e5) | 0; a = Math.imul(a ^ n, 16777619); b = (Math.imul(b, 33) + n) | 0; }
      const key = `${line.length}:${a >>> 0}:${b >>> 0}:${thick.toPrecision(4)}`;
      let cord = cords.get(key);
      if (cord) cords.delete(key);
      else {
        const points = Array.from({ length: line.length / 3 }, (_, n) => new THREE.Vector3(line[n * 3], line[n * 3 + 1], line[n * 3 + 2]));
        cord = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points, false, 'catmullrom', 0), Math.min(600, points.length * 2), thick, 5, false), seamMaterial);
        cord.raycast = () => {}; cord.userData.helper = true;
        seamLines.add(cord);
      }
      next.set(key, cord);
    }
    // (What is left belongs to seams gone, or taken otherwise.)
    for (const cord of cords.values()) { seamLines.remove(cord); cord.geometry.dispose(); }
    cords = next;
    // (How many cords were made anew this time: for tests.)
    options.line.dataset.cords = String(seamLines.children.length);
  }
  // The brush, shown on the form: a ball of the brush's reach, so what it holds of the surface is what a stroke takes.
  const brush = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), new THREE.MeshBasicMaterial({ transparent: true, opacity: .45, depthWrite: false }));
  brush.name = 'Matrix brush'; brush.visible = false; brush.raycast = () => {}; brush.userData.helper = true;
  options.scene.add(brush);
  /** The brush's reach: the slider's hundredths of the form's longest side (the same under a rough answer and a
   * fine one, so strokes made at one setting are of one size). */
  const reach = () => result ? Number((extent() * Math.max(1, Math.min(12, Number(options.brush.value) || 4)) / 100).toPrecision(4)) : 0;
  // The piece singled out (the others fade), remembered by what an answer keeps of it: the part its pull plays, or,
  // for one of Matrix's own, its pull and where its arrow stood. Found again in each arrangement shown.
  type SoloPiece = { role: number; pull: THREE.Vector3; centre: THREE.Vector3 };
  let solo: SoloPiece | null = null;
  /** The singled-out piece's number in an arrangement, or -1. */
  function soloIn(arrangement: MatrixArrangement | null): number {
    if (!solo || !arrangement) return -1;
    let best = -1, nearest = Infinity;
    for (let k = 0; k < arrangement.pieces; k++) {
      const o = k * 3;
      if (arrangement.roles[k] !== solo.role) continue;
      if (solo.role < 0 && arrangement.pulls[o] * solo.pull.x + arrangement.pulls[o + 1] * solo.pull.y + arrangement.pulls[o + 2] * solo.pull.z < .9999) continue;
      const d = (arrangement.centres[o] - solo.centre.x) ** 2 + (arrangement.centres[o + 1] - solo.centre.y) ** 2 + (arrangement.centres[o + 2] - solo.centre.z) ** 2;
      if (d < nearest) { nearest = d; best = k; }
    }
    // (One of Matrix's own is known only by its pull and its place: another piece of the same pull, far from where
    // this one stood, is not it.)
    if (best >= 0 && solo.role < 0 && result && nearest > .0225 * new THREE.Vector3(...result.dims).multiplyScalar(result.cell).lengthSq()) best = -1;
    // (Just taken up as the user's: an answer from before that still shows it as Matrix's own.)
    if (best < 0 && fresh && fresh.role === solo.role) return standIn(arrangement);
    // (Just given back: an answer from before that still shows it as the user's.)
    if (best < 0 && returned && knows < returned.serial && solo.role < 0 && solo.pull.equals(returned.pull) && solo.centre.equals(returned.centre)) return arrangement.roles.indexOf(returned.role);
    return best;
  }
  const AXIS = new THREE.Vector3(0, 0, 1);
  /** A press must move this many pixels before it turns a pull: less is a click, which singles the piece out.
   * A finger wanders more than a mouse. */
  const slop = (event: PointerEvent) => event.pointerType === 'touch' ? 9 : event.pointerType === 'pen' ? 5 : 3;
  const GREY = 0x9a9a9a;
  /** Whether fine checks are asked for at Detail: Fine. */
  const finer = () => options.detail?.() === 'fine';
  /** A text that changes whenever the form does, or the Detail it is checked at (an answer at Normal is not the
   * answer at Fine: the check is done again). */
  const formNow = () => finer() ? `${options.signature()}#fine` : options.signature();
  /** A text that changes whenever the form or the turned pulls do. */
  const signatureNow = () => `${formNow()}#${pullsKey(options.pins())}`;
  /** A role's pull as the pins have it (newer than any answer shown), or null where the user has set none. */
  const pinned = (role: number): THREE.Vector3 | null => {
    const pins = options.pins();
    if (role === 0 || role === 1) return pins.parting ? new THREE.Vector3(...pins.parting).multiplyScalar(role ? -1 : 1) : null;
    const pin = role >= 2 ? pins.pieces[role - 2] : undefined;
    return pin ? new THREE.Vector3(...pin.direction) : null;
  };
  /** The piece that stands for a freshly taken pull in an answer from before it was taken: Matrix's own piece of
   * that pull, the nearest to where the arrow stood. -1 once an answer knows of the pull, or if there is none. */
  function standIn(arrangement: MatrixArrangement): number {
    if (!fresh || knows >= fresh.serial) return -1;
    let best = -1, nearest = Infinity;
    for (let k = 0; k < arrangement.pieces; k++) {
      const o = k * 3;
      if (arrangement.roles[k] !== -1 || arrangement.pulls[o] * fresh.pull.x + arrangement.pulls[o + 1] * fresh.pull.y + arrangement.pulls[o + 2] * fresh.pull.z < .9999) continue;
      const d = (arrangement.centres[o] - fresh.centre.x) ** 2 + (arrangement.centres[o + 1] - fresh.centre.y) ** 2 + (arrangement.centres[o + 2] - fresh.centre.z) ** 2;
      if (d < nearest) { nearest = d; best = k; }
    }
    return best;
  }

  /** The budget in force: yours, or the fewest found, or the most allowed. */
  const effective = () => budget ?? result?.fewest ?? MOST_PIECES;
  const shown = (): MatrixArrangement | null => result ? result.arrangements[result.byBudget[effective()]] ?? result.arrangements[0] : null;

  /** The least room beside the tool's bar in which the line is still put there, in pixels. */
  const LINE_ROOM = 360;
  // The line sits at the top of the view, in the middle of what an open
  // panel leaves of it. Measured only when a panel or the view changes.
  function place() {
    if (!enabled || !options.line.parentElement) return;
    const view = options.line.parentElement.getBoundingClientRect();
    // (A bar that only holds things covers what its contents do: its own box is the whole top of the view.)
    const held = options.bars.filter(bar => !bar.hidden).flatMap(bar => Array.from(bar.children));
    const between = (parts: Element[]) => {
      let lo = view.left, hi = view.right;
      for (const part of parts) {
        const r = part.getBoundingClientRect();
        // (One that starts below the line's place, or lies outside the view, covers nothing of it.)
        if (!r.width || r.top > view.top + 90 || r.bottom < view.top || r.right <= lo || r.left >= hi) continue;
        if (r.left - lo >= hi - r.right) hi = Math.max(lo, r.left); else lo = Math.min(hi, r.right);
      }
      return [lo, hi];
    };
    const covers = options.covers.filter(cover => !cover.hidden);
    let [lo, hi] = between([...covers, ...held]), top = '';
    // Where the bar leaves too little room beside it for the line to be read (the Matrix bar is long), the line
    // goes under the bar instead, in the middle of what the panels leave.
    if (hi - lo < LINE_ROOM) {
      let foot = view.top;
      for (const part of held) { const r = part.getBoundingClientRect(); if (r.width && r.top <= view.top + 90 && r.bottom > foot) foot = r.bottom; }
      [lo, hi] = between(covers);
      top = `${Math.round(foot - view.top + 8)}px`;
    }
    options.line.style.top = top;
    options.line.style.left = `${(lo + hi) / 2 - view.left}px`;
    options.line.style.maxWidth = `${Math.max(140, Math.min(860, hi - lo - 24))}px`;
  }
  // Measured at most once a frame, however many changes ask for it.
  let placing = false;
  const placeSoon = () => {
    if (typeof requestAnimationFrame !== 'function') { place(); return; }
    if (placing) return;
    placing = true;
    requestAnimationFrame(() => { placing = false; place(); });
  };
  const watching = typeof MutationObserver === 'function' ? new MutationObserver(placeSoon) : null;
  const resizing = typeof ResizeObserver === 'function' ? new ResizeObserver(placeSoon) : null;
  function watch(on: boolean) {
    watching?.disconnect(); resizing?.disconnect();
    if (!on) return;
    // A sheet opens and closes; the view cube only comes and goes (its turning is inside it, and not watched: its
    // box stays put); a bar's contents come and go with the tool.
    for (const cover of options.covers) {
      watching?.observe(cover, { attributes: true, attributeFilter: cover.tagName === 'DIALOG' ? ['open', 'hidden', 'style'] : ['hidden'] });
      resizing?.observe(cover);
    }
    for (const bar of options.bars) { watching?.observe(bar, { attributes: true, attributeFilter: ['hidden', 'style', 'class'], childList: true, subtree: true }); resizing?.observe(bar); }
    if (options.line.parentElement) resizing?.observe(options.line.parentElement);
    place();
  }

  function sync() {
    options.button.setAttribute('aria-pressed', String(enabled));
    options.button.textContent = `Matrix: ${enabled ? 'on' : 'off'}`;
    arrows.visible = enabled && available && !!result;
    options.line.hidden = !enabled;
    options.sliderRow.hidden = !enabled;
    const value = String(effective());
    if (options.slider.value !== value) options.slider.value = value;
    options.sliderValue.textContent = budget === null ? `fewest${result?.fewest ? ` (${shown()?.pieces})` : ''}` : `up to ${budget}`;
    options.fewestButton.hidden = budget === null;
    options.proposeButton.hidden = !enabled || !hasPins(options.pins());
    const arrangement = enabled && available ? shown() : null, picked = soloIn(arrangement);
    options.chipsRow.hidden = !arrangement;
    const locks = options.pins().locked ?? [], lockedPiece = (k: number) => !!arrangement && k < arrangement.pieces && locks.includes(roleShown(arrangement, k));
    options.chips.forEach((chip, k) => {
      chip.hidden = !arrangement || k >= arrangement.pieces;
      chip.setAttribute('aria-pressed', String(k === picked));
      chip.dataset.locked = lockedPiece(k) ? 'true' : '';
    });
    if (picked < 0) merging = false;
    options.mergeButton.hidden = picked < 0 || (arrangement?.pieces ?? 0) < 3;
    options.mergeButton.setAttribute('aria-pressed', String(merging));
    options.lockButton.hidden = picked < 0;
    options.lockButton.setAttribute('aria-pressed', String(picked >= 0 && lockedPiece(picked)));
    // (Not for the two blocks, whose pulls are the parting's and no pull of their own; nor for a locked piece, which keeps its pull.)
    const part = picked >= 0 ? roleShown(arrangement!, picked) : -1;
    options.bestButton.hidden = picked < 0 || part === 0 || part === 1 || lockedPiece(picked);
    options.line.dataset.merge = merging ? 'on' : '';
    options.seamButton.hidden = !arrangement;
    options.seamButton.setAttribute('aria-pressed', String(seaming));
    seamLines.visible = enabled && available && !!result;
    showExploded();
    showRibbons();
    // (Whether the pen is out, the seams kept, and those the answer shown took: for tests.)
    options.line.dataset.seam = seaming ? 'on' : '';
    options.line.dataset.seams = String(options.pins().seams?.length ?? 0);
    options.line.dataset.seamlines = String(result?.seams?.length ?? 0);
    // Paint and seams adrift: shown, counted for tests, and the button that clears them.
    const loose = adrift();
    // (Never shown, nor the dots: a fine answer that finds marks off the form takes them away, see take().)
    options.straysButton.hidden = true;
    options.line.dataset.strays = `${loose.paint.length},${loose.seams.length}`;
    if (strays.visible) { strays.visible = false; options.invalidate(); }
    options.line.dataset.locked = locks.join(',');
    options.lookButton.hidden = picked < 0;
    options.paintButton.hidden = picked < 0 && !pending();
    options.paintButton.setAttribute('aria-pressed', String(painting));
    options.brushRow.hidden = (picked < 0 && !pending()) || !painting;
    // (Whether the brush is out, and how many strokes are kept: for tests.)
    options.line.dataset.paint = painting ? 'on' : '';
    options.line.dataset.strokes = String(options.pins().paint?.length ?? 0);
    if (enabled) options.line.textContent = lineText();
    // (The form or a pull changed while the blocks were made: they would not be the blocks on show. The worker is told
    // to drop them at once, so the check of the edit does not wait behind them.)
    if (making && signatureNow() !== making.signature) { madeStale = 'the form changed while the blocks were made'; options.runner.abandon?.('matrix-make'); making = null; }
    syncMake();
  }

  /** The line, and after it what the exploded view shows or waits for, while its slider is off its rest. */
  function lineText(): string {
    const text = plainLine();
    if (!(explodeNow() > 0 && available && result && !empty && !(failure && !running))) return text;
    const exploding = `${text} · ${explodeSaid(plan, explodeWaiting)}`;
    // (And the wall, with its tick on, once the pieces are checked: what it is, and where it cannot be had.)
    if (!wallOn() || !plan || plan.answer === 'unchecked') return exploding;
    const walls = explodeWaiting ? undefined : wallsShown(shown());
    let names = walls ? wallNames.get(walls) : undefined;
    if (walls && !names) wallNames.set(walls, names = new Map());
    // (And the mother mould, with its tick on, once the wall has come: what it is, its size and whether it fits.)
    if (motherOn()) motherHere(walls);
    const scale = options.mouldScale?.() ?? 1, mother = walls && motherOn() ? ` · ${motherSaid(walls.mother, scale, walls.mother ? '' : 'mother', walls.lugs)}` : '';
    const near = (at: [number, number, number]) => {
      const key = at.join(',');
      if (!names!.has(key)) names!.set(key, options.nearest(new THREE.Vector3(...at)));
      return names!.get(key) ?? null;
    };
    // (And the pour opening, with the Mother tick, where the wall brought it: docs/matrix-mother.md, step 3.)
    const pour = walls?.spare && motherOn() ? ` · ${spareSaid(walls.spare, near)}` : '';
    return `${exploding} · ${wallSaid(walls, explodeWaiting === 'check' ? 'check' : walls ? '' : 'walls', near)}${mother}${pour}`;
  }
  function plainLine(): string {
    if (!available) return unavailableWhy ? `Matrix colours the form on the GPU display, off for this session (${unavailableWhy}): reload the page to try it again`
      : 'Matrix colours the form on the GPU display: turn Draw meshes off in Settings';
    if (failure && !running) return `Matrix · ${failure}`;
    // (Not "add a shape" where the form's shapes are only out of view: see observe(), which says it again if why changes.
    // While a check is due, the form has changed since it was found to be none and may be back: the line keeps its
    // words until the check is begun, a moment later, rather than say for that moment what may no longer be so.)
    if (empty) { if (!timer) unseen = unseenSaid(options.outOfView?.() ?? ''); return `Matrix · nothing to check: ${unseen}`; }
    if (!result) return 'Matrix · working out the pieces…';
    // (The joggle laid by the sizes as they are, before its seams are counted.)
    if (seamsOn() && shown()?.seams) jogged(shown()!.seams!);
    const picked = soloIn(shown());
    if (picked >= 0) {
      // (With the brush out and no room left for a stroke, a press would only turn the view: said, not left to be found out.)
      const full = painting && (options.pins().paint?.length ?? 0) >= MOST_STROKES, arrangement = shown()!;
      const locked = !!options.pins().locked?.includes(roleShown(arrangement, picked));
      const more = notice || (merging ? 'Merge: click the piece that is to join this one (its chip, or its arrow)'
        : seaming ? 'Seam: drag over the form to draw one · Shift and drag over a seam removes it' : full ? 'no room for more paint: Propose again clears it' : '') || strayWords();
      return `${pieceLine(result, arrangement, picked, options.units(), wantedSignature !== shownSignature || running !== null, locked, roleShown(arrangement, picked),
        !!options.pins().pieces[roleShown(arrangement, picked) - 2]?.follows, seamsOn())}${more ? ` · ${more}` : ''}`;
    }
    const named = (area: MatrixArea) => {
      if (!names.has(area)) names.set(area, options.nearest(new THREE.Vector3(...area.centre)));
      return names.get(area) ?? null;
    };
    const more = notice || (seaming ? 'Seam: drag over the form to draw one · Shift and drag over a seam removes it' : '') || strayWords();
    return `${matrixLine(result, shown()!, budget, options.units(), named, wantedSignature !== shownSignature || running !== null, seamsOn(), wallsShown(shown())?.removal)}${more ? ` · ${more}` : ''}`;
  }

  const release = (material: THREE.Material) => { if (options.release) options.release(material); else material.dispose(); };
  function clearArrows() {
    for (const child of arrows.children) {
      // (An arrow's line and cone are three's own, shared by every arrow: only its materials are this one's.)
      if (child instanceof THREE.ArrowHelper) { release(child.line.material as THREE.Material); release(child.cone.material as THREE.Material); }
      else if (child instanceof THREE.Mesh) { child.geometry.dispose(); release(child.material as THREE.Material); }
    }
    arrows.clear(); handles = [];
  }
  /** Turns an arrow where it stands (a drag's every move: nothing is rebuilt). */
  function point(handle: Arrow, direction: THREE.Vector3) {
    handle.direction.copy(direction);
    handle.arrow.position.copy(handle.centre).addScaledVector(direction, arrowLength * .25);
    handle.arrow.setDirection(direction);
    if (handle.ring) { handle.ring.position.copy(handle.arrow.position).addScaledVector(direction, arrowLength * .75); handle.ring.quaternion.setFromUnitVectors(AXIS, direction); }
  }
  /** The collar under the head of an arrow whose pull the user set: where the eye and the pointer already are. */
  function collar(handle: Arrow) {
    if (handle.ring) return;
    const ring = new THREE.Mesh(new THREE.TorusGeometry(arrowLength * .19, arrowLength * .022, 8, 32), new THREE.MeshBasicMaterial({ color: handle.colour }));
    ring.raycast = () => {}; ring.userData.helper = true;
    handle.ring = ring; arrows.add(ring);
    point(handle, handle.direction);
  }

  // An arrow for each piece, turning about its piece's middle; a collar on
  // one whose pull the user set; a grey one, where it was set, for a pull of
  // theirs that takes no surface now. The one being turned stays where the
  // drag began. Every arrow points as the pins have it.
  function placeArrows(arrangement: MatrixArrangement) {
    clearArrows();
    if (!result) return;
    arrowLength = new THREE.Vector3(...result.dims).multiplyScalar(result.cell).length() * .22;
    const pins = options.pins(), parted = result.parted || !!pins.parting, held = turning(), stand = standIn(arrangement);
    const add = (role: number, piece: number, centre: THREE.Vector3, direction: THREE.Vector3, colour: number) => {
      const arrow = new THREE.ArrowHelper(direction, centre.clone().addScaledVector(direction, arrowLength * .25), arrowLength, colour, arrowLength * .25, arrowLength * .12);
      arrow.traverse(object => { object.raycast = () => {}; object.userData.helper = true; });
      arrows.add(arrow);
      const handle: Arrow = { role, piece, centre: centre.clone(), direction: direction.clone(), reach: arrowLength * 1.25, head: arrowLength * .25, arrow, ring: null, colour };
      if (role >= 2 || (role >= 0 && parted)) collar(handle);
      handles.push(handle);
    };
    const drawn = new Set<number>();
    for (let k = 0; k < arrangement.pieces; k++) {
      // (The freshly taken pull's own arrow, below, stands for the piece an older answer still shows as Matrix's.)
      if (k === stand) continue;
      const role = arrangement.roles[k], mine = !!held && role >= 0 && held.role === role && !drawn.has(role);
      const direction = pinned(role) ?? new THREE.Vector3(...arrangement.pulls.slice(k * 3, k * 3 + 3)).normalize();
      if (role >= 0) drawn.add(role);
      add(role, k, mine ? held!.centre : new THREE.Vector3(...arrangement.centres.slice(k * 3, k * 3 + 3)), direction, new THREE.Color(MATRIX_PALETTE[Math.min(k, MATRIX_PALETTE.length - 1)]).getHex());
    }
    // The user's pulls with no piece in this arrangement: grey where they were set; the one just taken up or being
    // turned in its piece's colour, where the drag began.
    pins.pieces.forEach((pin, n) => {
      const role = 2 + n;
      if (drawn.has(role)) return;
      const taken = fresh?.role === role ? fresh : null, mine = held?.role === role ? held : null;
      add(role, taken ? stand : -1, mine?.centre ?? taken?.centre ?? new THREE.Vector3(...pin.anchor), new THREE.Vector3(...pin.direction), taken?.colour ?? mine?.colour ?? GREY);
    });
    // The arrows were placed anew under a press not yet moved: the pressed one is found again, or the press is let go.
    if (drag && !drag.moved) {
      const pressed = drag;
      let again: Arrow | null = null, nearest = Infinity;
      for (const handle of handles) {
        if (handle.role !== pressed.role || (pressed.role < 0 && handle.direction.dot(pressed.handle.direction) < .9999)) continue;
        const d = handle.centre.distanceToSquared(pressed.centre);
        if (d < nearest) { nearest = d; again = handle; }
      }
      if (again) { pressed.handle = again; pressed.centre = again.centre.clone(); pressed.reach = again.reach; pressed.colour = again.colour; }
      else letGo();
    }
    fadeArrows(soloIn(arrangement));
    describeArrows();
  }
  /** With a piece singled out, the other pieces' arrows fade as their colours do. */
  function fadeArrows(picked: number) {
    for (const handle of handles) {
      const opacity = picked < 0 || handle.piece === picked ? 1 : .22;
      const materials = [handle.arrow.line.material, handle.arrow.cone.material, handle.ring?.material].filter(Boolean) as THREE.Material[];
      for (const material of materials) {
        // (Turning transparency on or off needs the material made anew on the card; the opacity alone does not.)
        if (material.transparent !== opacity < 1) { material.transparent = opacity < 1; material.needsUpdate = true; }
        material.opacity = opacity;
      }
    }
  }
  /** Singles a piece of the arrangement shown out, or with the one already out (or -1) brings them all back.
   * No labels are sent again: the display is told the piece, and the arrows and the line follow. */
  function pick(piece: number) {
    const arrangement = shown();
    if (!arrangement) return;
    // (With Merge on, another piece picked joins the one singled out; the same one, or none, leaves Merge.)
    if (merging && piece >= 0 && piece < arrangement.pieces && soloIn(arrangement) >= 0 && piece !== soloIn(arrangement)) { merge(piece); return; }
    merging = false; notice = '';
    const o = piece * 3;
    solo = piece < 0 || piece >= arrangement.pieces || piece === soloIn(arrangement) ? null : {
      // (An arrow just taken up, in an answer from before that: already the user's.)
      role: roleShown(arrangement, piece),
      pull: new THREE.Vector3(...arrangement.pulls.slice(o, o + 3)).normalize(), centre: new THREE.Vector3(...arrangement.centres.slice(o, o + 3)) };
    showSolo();
  }
  /** Lets the singled-out piece go, wherever it is shown. */
  function forget() { if (solo || (shading.pieces && shading.pieces.solo >= 0)) { solo = null; showSolo(); } }
  /** A take-up given back (the drag or the stroke cancelled, whether or not an answer knew of it yet): the piece
   * singled out with it is Matrix's own again, known by the pull and the place it had. */
  function giveBack(taken: Taken) {
    if (solo && solo.role === taken.role) solo = { role: -1, pull: taken.pull.clone(), centre: taken.centre.clone() };
    // (No answer knew of it: none shows it as the user's, and there is nothing to wait out.)
    returned = fresh && knows < fresh.serial ? null : { ...taken, serial: ++serial };
    fresh = null;
  }
  /** The pins were set from outside (an undo): a singled-out piece whose pull they no longer have is Matrix's own
   * again, if it still stands where it did. */
  function givenBack() {
    if (!solo || solo.role < 2 || solo.role - 2 < options.pins().pieces.length) return;
    solo = fresh && solo.role === fresh.role ? { role: -1, pull: fresh.pull.clone(), centre: fresh.centre.clone() } : { ...solo, role: -1 };
  }
  /** The singled-out piece is a pull just begun with the brush that no answer shows yet. */
  const pending = () => !!solo && !!fresh && solo.role === fresh.role && knows < fresh.serial;
  /** The piece of an arrangement at a point of the surface (the label of its cell, or of a cell beside it), or -1. */
  function pieceAt(arrangement: MatrixArrangement, at: THREE.Vector3): number {
    if (!result) return -1;
    const [w, h, d] = result.dims, cell = (c: number, k: number) => Math.floor((c - result!.origin[k]) / result!.cell);
    const x = cell(at.x, 0), y = cell(at.y, 1), z = cell(at.z, 2), grid = gridOf(arrangement);
    for (let reach = 0; reach <= 1; reach++) for (let dz = -reach; dz <= reach; dz++) for (let dy = -reach; dy <= reach; dy++) for (let dx = -reach; dx <= reach; dx++) {
      const u = x + dx, v = y + dy, t = z + dz;
      if (u < 0 || v < 0 || t < 0 || u >= w || v >= h || t >= d) continue;
      const label = grid[u + w * (v + h * t)];
      if (label !== 255) return Math.min(label & 15, arrangement.pieces - 1);
    }
    return -1;
  }
  function showSolo() {
    const picked = soloIn(shown());
    if (picked < 0 && !pending()) { painting = false; if (!seaming) brush.visible = false; }
    if (shading.pieces) shading.pieces.solo = picked;
    fadeArrows(picked);
    // (The piece singled out: for tests.)
    options.line.dataset.solo = picked < 0 ? '' : String(picked);
    sync(); options.invalidate();
  }
  /** The press or drag is over, as far as the pointer goes. */
  function letGo() {
    if (!drag) return;
    const pointer = drag.pointer;
    drag = null;
    canvas.style.cursor = '';
    try { canvas.releasePointerCapture(pointer); } catch { /* It was not held. */ }
  }
  /** Where the heads are on screen, with their roles: for tests. As the view stood when they were placed. */
  function describeArrows() {
    const canvas = options.canvas, camera = options.camera();
    camera.updateMatrixWorld();
    options.line.dataset.handles = JSON.stringify(handles.map(handle => {
      const on = headOnScreen(handle, camera, canvas.clientWidth, canvas.clientHeight);
      return { role: handle.role, piece: handle.piece, x: on ? Math.round((on.tip.x + on.base.x) / 2) : null, y: on ? Math.round((on.tip.y + on.base.y) / 2) : null,
        pull: handle.direction.toArray().map(v => Math.round(v * 1000) / 1000), marked: !!handle.ring };
    }));
    options.line.dataset.pins = String((options.pins().parting ? 1 : 0) + options.pins().pieces.length);
  }

  /** The display's texture with an arrangement's labels written out in it, and its bytes.
   *
   * One texture, its contents replaced, while the grid keeps its size (a slider move, mostly). Three times the
   * grid's depth: the labels in the first third; in the second the bytes the border is drawn from (matrix-job.ts,
   * edgesOn), which the display reads blended between cells (the labels it reads one by one); and in the last
   * the piece across the border for each cell.
   *
   * The worker sends each arrangement's labels packed (matrix-labels.ts), and the page keeps them so: only the
   * one shown is ever written out whole, here, into the texture's own bytes. A move of the slider writes the cells
   * that carry a label (about a tenth of them at Detail: Fine) and makes no new buffer. */
  function written(arrangement: MatrixArrangement): Uint8Array {
    const [w, h, d] = result!.dims, cells = w * h * d, image = texture?.image as { width: number; height: number; depth: number; data: Uint8Array } | undefined;
    if (!(texture && image && image.width === w && image.height === h && image.depth === 3 * d)) {
      texture?.dispose();
      texture = new THREE.Data3DTexture(new Uint8Array(3 * cells), w, h, 3 * d);
      texture.format = THREE.RedFormat; texture.type = THREE.UnsignedByteType;
      texture.minFilter = texture.magFilter = THREE.LinearFilter; texture.unpackAlignment = 1;
      held = null; laid = null;
    }
    const data = (texture.image as { data: Uint8Array }).data;
    if (held === arrangement) return data;
    const packed = arrangement.packed, at = result!.cells;
    if (packed && at && packed.labels.length === at.length) { expandLabels(at, packed, data, laid === at ? held?.packed : null); laid = at; }
    else {
      // An answer with its labels whole, as a test may give.
      laid = null;
      if (arrangement.grid) data.set(arrangement.grid); else data.fill(255, 0, cells);
      // (One without the border's bytes: every border the plain way.)
      if (arrangement.edge?.length === 2 * cells) data.set(arrangement.edge, cells); else { data.fill(1, cells, 2 * cells); data.fill(255, 2 * cells); }
    }
    held = arrangement;
    texture.needsUpdate = true;
    return data;
  }
  /** An arrangement's labels whole, one byte a cell (x fastest): its own, or the texture's with it written out. (It
   * is asked of the arrangement shown, which the texture holds already.) */
  const gridOf = (arrangement: MatrixArrangement): Uint8Array => arrangement.grid ?? written(arrangement).subarray(0, result!.dims[0] * result!.dims[1] * result!.dims[2]);

  /** Shows the arrangement for the budget in force (after a result, or a move of the slider). */
  function show() {
    const arrangement = shown();
    if (!result || !arrangement) return;
    const index = result.arrangements.indexOf(arrangement);
    if (index === shownArrangement && texture) return;
    shownArrangement = index;
    written(arrangement);
    if (!texture) return;
    // (Pulls the user set tint their pieces' low draft as the pins have them, ahead of the check: also the piece an
    // older answer still shows as Matrix's, for a pull just taken up.)
    const stand = standIn(arrangement);
    shading.pieces = { grid: texture, origin: new THREE.Vector3(...result.origin), cell: result.cell, dims: new THREE.Vector3(...result.dims),
      pulls: Array.from({ length: arrangement.pieces }, (_, k) => pinned(k === stand ? fresh!.role : arrangement.roles[k])
        ?? new THREE.Vector3(...arrangement.pulls.slice(k * 3, k * 3 + 3))),
      // (And the pulls this answer is of: a pull turned since moves its borders at every pixel, ahead of the next answer.)
      answered: Array.from({ length: arrangement.pieces }, (_, k) => new THREE.Vector3(...arrangement.pulls.slice(k * 3, k * 3 + 3))),
      comfortable: COMFORTABLE, stale: wantedSignature !== shownSignature, solo: soloIn(arrangement), live: liveShading(),
      ...(result.allowance && result.allowance > 0 ? { allowance: result.allowance } : {}) } satisfies PiecesShading;
    // (A singled-out piece this arrangement no longer has is let go; a rough answer between two fine ones keeps it
    // if the piece is still there.)
    // (Nor one just begun with the brush, which no answer knows yet.)
    if (solo && shading.pieces.solo < 0 && !pending()) { solo = null; if (painting) { painting = false; brush.visible = false; } }
    // (Where the piece stands now: it is found again from there. Not from an answer that shows a take-up since given back.)
    else if (solo && !(solo.role < 0 && arrangement.roles[shading.pieces.solo] !== -1)) solo.centre.fromArray(arrangement.centres, shading.pieces.solo * 3);
    options.line.dataset.solo = shading.pieces.solo < 0 ? '' : String(shading.pieces.solo);
    placeArrows(arrangement);
    drawSeams();
    // (The pieces shown, and the fewest found: for tests.)
    options.line.dataset.pieces = String(arrangement.pieces);
    options.line.dataset.fewest = String(result.fewest ?? '');
  }

  /** Shows an answer. It gives back the form and pulls the answer stands for: those it was asked with, or the pins
   * as they are now where it changed them in a way that leaves it their answer still (see Best pull, below). */
  function take(next: MatrixResult, signature: string, asked: number): string {
    // (Asked for before a pull was removed: its parts are numbered as they were then.)
    for (const change of reroled) if (asked < change.serial) for (const arrangement of next.arrangements) arrangement.roles = arrangement.roles.map(change.map);
    reroled = reroled.filter(change => asked < change.serial);
    // A fine answer of what the last fine answer was of (asked again for the solid pieces of another number of
    // pieces): the arrangements are the same ones, and those already checked as solids keep their answers.
    if (next.pass === 'fine' && result?.pass === 'fine' && shownSignature === signature && result.detail === next.detail && result.arrangements.length === next.arrangements.length) {
      // (The very same pieces: as many, with the same pulls and the same parts, in the same order.)
      const same = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.prototype.every.call(a, (value: number, n: number) => value === b[n]);
      next.arrangements.forEach((arrangement, n) => { const had = result!.arrangements[n]; if (had.pieces !== arrangement.pieces || !same(had.pulls, arrangement.pulls) || !same(had.roles, arrangement.roles)) return; if (!arrangement.removal && had.removal) arrangement.removal = had.removal;
        // (And their seams, where this answer was asked for without them: they are the same pieces' seams.)
        if (!arrangement.seams && had.seams) { arrangement.seams = had.seams; next.seamWall ??= result!.seamWall; next.seamUnit ??= result!.seamUnit; }
        // (And their patches for the exploded view: the same points, piece for piece.)
        // (Only while the slider is off its rest: at rest they are not kept.)
        if (explodeNow() > 0 && !arrangement.body && had.body && !next.patches && result!.patches && next.points === result!.points) arrangement.body = had.body;
        // (And their shells, while the wall is asked for: built from the same check of the solid pieces.)
        if (explodeNow() > 0 && wallOn() && !arrangement.walls && had.walls && arrangement.removal === had.removal) arrangement.walls = had.walls; });
      if (!next.patches && result.patches && next.points === result.points && next.arrangements.some(arrangement => arrangement.body)) next.patches = result.patches;
    } else { solidsAsked.clear(); seamsAsked = false; patchesAsked = false; }
    result = next; shownSignature = signature; failure = null; names = new Map(); shownArrangement = -1;
    knows = asked;
    // A pull that follows its paint, chosen again by this check: the pins keep the choice (no undo step: it belongs
    // to the stroke that asked for it), so the arrow shows it and the next check starts from it. For an answer of
    // the pins as they are, which is then an answer of those pins still, and nothing is checked again for it; and
    // while a stroke is being painted, for any answer (it is of the stroke a moment ago: the pull turns as you paint).
    // (Only pulls from projects saved before 20 November 2026 follow their paint so; and the one Best pull was
    // pressed for, which no stroke turns: it is aimed by the checks of the paint as it lies.)
    const current = signature === signatureNow(), aimed = best.filter(round => round.armed).map(round => round.role - 2);
    let stands = signature;
    if (next.pulled?.length && !drag && (current || stroke)) {
      const pins = options.pins(), pieces = pins.pieces.map((pin, n) => {
        const chosen = pin.follows && !(stroke && aimed.includes(n)) ? next.pulled.find(pulled => pulled.pin === n) : undefined;
        return chosen ? { ...pin, direction: [...chosen.direction] as [number, number, number] } : pin;
      });
      if (pieces.some((pin, n) => pin !== pins.pieces[n])) {
        const settled = current && wantedSignature === signature;
        for (const round of best) if (round.armed && pieces[round.role - 2] !== pins.pieces[round.role - 2]) round.moved = true;
        setPins({ ...pins, pieces });
        if (current) shownSignature = signatureNow();
        if (settled) wantedSignature = shownSignature;
      }
    }
    // Best pull's one round is over with the fine answer of the pins as they are: the pull stays where the checks
    // left it and follows its paint no more (no undo step: it belongs to the press, whose Undo gives the old pull
    // back). The rough answers before it only turn the arrow on the way: the fine one tests more pulls.
    // (Turned by hand or locked meanwhile: the pull is where the user put it, and nothing is left to do.)
    for (const round of best) if (round.armed && !options.pins().pieces[round.role - 2]?.follows) round.armed = false;
    const ending = best.filter(round => round.armed);
    if (ending.length && current && next.pass === 'fine' && !drag && !stroke) {
      // (An answer that turned the pull is checked again, as any is. One that left it alone is the answer of
      // these pins too, with nothing to check again; said in the line, so the press is not left unanswered.)
      const pins = options.pins(), settled = wantedSignature === shownSignature, turned = shownSignature !== signature;
      setPins({ ...pins, pieces: pins.pieces.map((pin, n) => { if (!ending.some(round => round.role - 2 === n)) return pin; const { follows: _follows, ...rest } = pin; return rest; }) });
      shownSignature = signatureNow();
      if (settled) wantedSignature = shownSignature;
      if (!turned) stands = shownSignature;
      if (ending.some(round => !round.moved && solo?.role === round.role)) notice = 'no better pull found for this piece';
      for (const round of ending) round.armed = false;
    }
    if (fresh && knows >= fresh.serial) fresh = null;
    if (returned && knows >= returned.serial) returned = null;
    // (How many results have been shown, and the last pass: for tests.)
    options.line.dataset.results = String(++results); options.line.dataset.pass = next.pass;
    options.line.dataset.ms = String(Math.round(next.ms)); options.line.dataset.helpers = String(next.helpers);
    options.line.dataset.timings = Object.entries(next.timings).map(([step, ms]) => `${step} ${Math.round(ms)}`).join(', ');
    took[next.pass] = { ms: next.ms, helpers: next.helpers, points: next.points, detail: next.detail };
    // (A fine answer of the pins as they are has the paint in it: nothing is left to draw ahead of it.)
    if (next.pass === 'fine' && stands === signatureNow() && !stroke) unanswered = [];
    show();
    // Marks the form is no longer under (an edit took the surface away from them) go by themselves, once a fine
    // answer of the pins as they are says so: at the next frame at rest (see observe()).
    sweep = next.pass === 'fine' && stands === signatureNow() && !!withoutStrays();
    return stands;
  }
  /** A fine answer found marks off the form: they are taken away at the next frame at rest. */
  let sweep = false;

  /** Nothing to check: what was shown goes, and a pass still running is stopped. (Best pull's rounds stay: they are
   * the pins', which are as they were, and end with the fine answer once there is a form to check again.) */
  function clear() {
    options.runner.cancel?.('matrix');
    result = null; shownSignature = ''; failure = null; running = null; names = new Map(); shownArrangement = -1;
    unanswered = [];
    if (solidsTimer) { clearTimeout(solidsTimer); solidsTimer = null; }
    texture?.dispose(); texture = null; held = null; laid = null; delete shading.pieces; clearArrows(); fresh = null; returned = null; solo = null; merging = false; seaming = false; notice = ''; reroled = [];
    clearSeams(); trace.visible = false; strays.visible = false; straysOf = null;
    ribbons.visible = false; ribbons.geometry.dispose(); ribbons.geometry = new THREE.BufferGeometry(); ribbonsOf = null; seamsAsked = false; options.line.dataset.ribbons = ''; options.line.dataset.waved = '';
    options.line.dataset.solo = '';
    clearExploded(); exploded.visible = false; patchesAsked = false; wallsAsked = new WeakSet(); explodeWaiting = '';
    for (const name of ['exploded', 'explodeOffsets', 'explodeTiles', 'explodeOrder', 'explodeStates', 'wallTriangles', 'wallShells', 'wallWhy', 'wallMs', 'wallBlocks', 'wallBacks', 'mother', 'motherOffset', 'motherLugs']) options.line.dataset[name] = '';
  }

  async function run(pass: 'rough' | 'fine') {
    if (!enabled) return;
    const form = options.form();
    empty = !form || !form.objects.length;
    if (!form || empty) { clear(); sync(); options.invalidate(); return; }
    running = pass; sync();
    const signature = signatureNow(), pins = options.pins(), asked = serial, jogged = joggleKey(joggleNow());
    try {
      const buffers = await options.runner.run({ objects: form.objects, settings: form.settings, indexed: false, quality: 'export',
        // A rough pass supersedes a fine one still running (sdf-worker-queue.ts).
        ...(pass === 'rough' ? { interactive: 1 } : {}),
        // (Detail goes with the fine pass alone: the rough one is the same at either.)
        // (And the pieces as solids of plaster, of the arrangement shown: docs/matrix-check-b.md. Not in a rough pass.)
        matrix: { pass, millimetre: options.millimetre(), ...(hasPins(pins) ? { pins } : {}), ...(pass === 'fine' && finer() ? { detail: 'fine' as const } : {}),
          ...(pass === 'fine' ? { solids: true, ...(budget !== null ? { shown: budget } : {}) } : {}),
          // (And where the seams would stand, only with the Seams tick on: docs/matrix-seams.md, step 1.)
          ...(pass === 'fine' && seamsOn() ? { seams: true, joggle: joggleNow() } : {}),
          // (And the pieces' patches, only while the Explode slider is off its rest: docs/matrix-blocks.md, step 1.)
          ...(pass === 'fine' && explodeNow() > 0 ? { patches: true, ...(wallOn() ? { walls: true, joggle: joggleWanted(), ...(options.buttons ? { buttons: buttonsWanted() } : {}), ...(motherWanted() ? { mother: true, motherScale: mouldScaleNow() } : {}) } : {}) } : {}) } }, 'matrix');
      const found = buffers.find(buffer => buffer.id === MATRIX_RESULT)?.matrix;
      if (!found) throw new Error('the worker returned no result');
      if (!enabled || empty) return;
      // (The joggle's sizes each wall came built with.)
      for (const each of found.arrangements) if (each.walls && !wallsJoggle.has(each.walls)) wallsJoggle.set(each.walls, jogged);
      const stands = take(found, signature, asked);
      running = null;
      // The form or a pull has moved on meanwhile: again, unless the pause after an edit is still being waited out
      // (while an arrow is turned, rough passes follow one another). Otherwise fine after rough, once no arrow is being turned.
      if (wantedSignature !== stands) { if (!timer) void run('rough'); }
      else if (pass === 'rough' && !turning() && !stroke) void run('fine');
      // (A number of pieces chosen while this check ran was not the one it checked as solids.)
      // (Or the Seams tick was put on while it ran: once more, for the seams.)
      // (Or the Explode slider was moved while it ran: once more, for the patches.)
      else if (pass === 'fine' && !checkSeams() && !checkPatches()) checkSolids();
      // (A press of Lock, Merge or Best pull told to wait for this check: it is in, and nothing more is being checked,
      // so the line no longer says to wait. The press did nothing: pressed now, it goes through.)
      if (notice === WAIT && result?.pass === 'fine' && wantedSignature === shownSignature && !running) notice = '';
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return;
      running = null; failure = error instanceof Error ? error.message.replace(/^Matrix: /, '') : String(error);
      // (A check asked for the seams that failed has not been made: the next settled answer may ask again.)
      seamsAsked = false; patchesAsked = false; wallsAsked = new WeakSet();
    } finally {
      if (shading.pieces) shading.pieces.stale = wantedSignature !== shownSignature;
      sync(); options.invalidate();
    }
  }

  // The pieces as solids are checked for the arrangement shown when the check is made. Another number of pieces
  // chosen afterwards is checked a moment later, once for each: the same check again, asked for that one.
  function checkSolids() {
    if (solidsTimer) clearTimeout(solidsTimer);
    solidsTimer = setTimeout(() => {
      solidsTimer = null;
      const at = effective();
      if (!enabled || !result || result.pass !== 'fine' || running || wantedSignature !== shownSignature || signatureNow() !== shownSignature || stroke || drag) return;
      // (Checked already: with the slider off its rest and the Wall tick on, its shells may still be wanted.)
      if (shown()?.removal || solidsAsked.has(at)) { checkPatches(); return; }
      solidsAsked.add(at); void run('fine');
    }, 700);
  }
  // The slider: yours once moved; Fewest gives it back to the search.
  options.slider.addEventListener('input', () => {
    const value = Math.round(Number(options.slider.value));
    budget = Number.isFinite(value) ? Math.max(2, Math.min(MOST_PIECES, value)) : null;
    show(); sync(); options.invalidate(); checkSolids();
  });
  options.fewestButton.addEventListener('click', () => { budget = null; show(); sync(); options.invalidate(); checkSolids(); });

  // Dragging an arrow's head turns its pull (docs/matrix-design.md, stage 2).
  // The pins change with every move; rough checks follow one another while
  // it lasts, and the fine one comes when it is let go.
  const canvas = options.canvas;
  const local = (event: PointerEvent) => { const r = canvas.getBoundingClientRect(); return { x: event.clientX - r.left, y: event.clientY - r.top, width: r.width, height: r.height }; };
  /** The arrow whose head is under the pointer and in sight: not one the form hides (a press there is the form's). */
  const under = (event: PointerEvent): Arrow | null => {
    const arrangement = shown();
    if (!enabled || !available || !result || !arrangement || !handles.length) return null;
    const at = local(event), camera = options.camera(), found = result;
    camera.updateMatrixWorld();
    const eye = camera.getWorldPosition(new THREE.Vector3()), back = camera.getWorldDirection(new THREE.Vector3()).negate();
    const reach = new THREE.Vector3(...found.dims).multiplyScalar(found.cell).length() * 2, grid = gridOf(arrangement);
    // In sight if any of its tip, middle and base is: a head half behind the form's edge can still be taken.
    return handleAt(handles, at.x, at.y, camera, at.width, at.height, handle => [0, .5, 1].some(along => {
      const point = handle.centre.clone().addScaledVector(handle.direction, handle.reach - handle.head * along);
      // (A view without perspective looks along one direction from everywhere.)
      const from = (camera as THREE.OrthographicCamera).isOrthographicCamera ? point.clone().addScaledVector(back, reach) : eye;
      return !hiddenByLabels(grid, found.origin, found.cell, found.dims, from, point, 3 * found.cell);
    }));
  };
  /** The part a piece of an arrangement plays, as the pins now have it: a pull just taken up is the user's already,
   * in an answer from before that. */
  const roleShown = (arrangement: MatrixArrangement, piece: number) => fresh && piece === standIn(arrangement) ? fresh.role : arrangement.roles[piece];
  /** The pins with a role's pull set to a direction. */
  function turned(pins: MatrixPins, role: number, direction: THREE.Vector3): MatrixPins {
    const d = direction.toArray() as [number, number, number];
    if (role === 0) return { ...pins, parting: d };
    if (role === 1) return { ...pins, parting: [-d[0], -d[1], -d[2]] };
    // (Turned by hand, a pull no longer follows its paint.)
    return { ...pins, pieces: pins.pieces.map((pin, n) => { if (n !== role - 2) return pin; const { follows: _follows, ...rest } = pin; return { ...rest, direction: d }; }) };
  }
  /** Whether the display moves the borders with a turned pull by itself: the labels on show are a fine answer's, with the pulls it was of. */
  const bordersFollow = (form: string) => result?.pass === 'fine' && !!shading.pieces?.answered && shownSignature.startsWith(`${form}#`);
  /** The pulls as a drag now has them: the arrows and the low-draft tint turned where they stand (nothing rebuilt,
   * no labels sent again), and a rough check as soon as the worker is free. */
  function follow() {
    const held = turning();
    if (!held) return;
    for (const handle of handles) {
      // (Either of the two blocks' arrows turns both.)
      if (handle.role !== held.role && !(held.role < 2 && (handle.role === 0 || handle.role === 1))) continue;
      const direction = pinned(handle.role);
      if (!direction) continue;
      collar(handle); point(handle, direction);
      if (handle.piece >= 0 && shading.pieces?.pulls[handle.piece]) shading.pieces.pulls[handle.piece].copy(direction);
    }
    // (The form cannot change while an arrow is held: only the pulls' part of the signature is worked out again.)
    wantedSignature = `${held.form}#${pullsKey(options.pins())}`;
    if (timer) { clearTimeout(timer); timer = null; }
    if (running === 'fine') { giveUpFine(); solidsAsked.clear(); }
    if (shading.pieces) shading.pieces.stale = wantedSignature !== shownSignature;
    // (With a fine answer's labels on show the display moves the borders itself as the pull turns, at every pixel:
    // a rough answer's coarser borders would only jump in between. The fine check follows when the arrow is let go.)
    if (!running && !bordersFollow(held.form)) void run('rough');
    // (No check to say so: the line and the bar are brought up to date here, as a check's start would.)
    else if (!running) { sync(); describeArrows(); }
    // (The ribbons stood on the border as it was: put away until the fine answer.)
    showRibbons();
    options.invalidate();
  }
  /** Ends a drag: its pulls kept (one undo step) or given back as they were. */
  function endDrag(keep: boolean, click = false, joining = false) {
    if (!drag) return;
    const ended = drag;
    letGo();
    // (A press let go without a move has changed nothing, and checks nothing: a click on a head singles its piece out.)
    if (!ended.moved) {
      // A click on an arrow singles its piece out; with Shift, and another piece out already, it joins that one
      // (as Merge and a pick do).
      const piece = ended.handle.piece, out = soloIn(shown());
      // (Not with the brush or the pen out: there Shift is theirs.)
      // (A drag that found no room for another pull of the user's: why its arrow did not turn is still said after the
      // click, unless Merge has the click, as it does for a piece other than the one out: then what the merge says stands.)
      if (click && piece >= 0) {
        if (joining && !painting && !seaming && out >= 0 && out !== piece) merge(piece);
        else { const merges = merging && piece < (shown()?.pieces ?? 0) && out >= 0 && out !== piece; pick(piece); if (ended.full && !merges) { notice = NO_ROOM; sync(); } }
      }
      return;
    }
    if (!keep) { setPins(ended.before); if (ended.taken) giveBack(ended.taken); }
    setPins(options.pins(), 'commit');
    if (timer) { clearTimeout(timer); timer = null; }
    wantedSignature = signatureNow();
    if (!keep) { shownArrangement = -1; show(); } else describeArrows();
    if (shading.pieces) shading.pieces.stale = wantedSignature !== shownSignature;
    // The rough check first if the last answer is of an older pull, then the fine one (run() goes on to it).
    // (Straight to the fine one where the display has been moving a fine answer's borders with the pull: see follow().)
    if (!running && (wantedSignature !== shownSignature || result?.pass !== 'fine')) void run(wantedSignature !== shownSignature && !(keep && bordersFollow(ended.form)) ? 'rough' : 'fine');
    // (A check of the solid pieces given up when the drag began is asked for again where the drag changed nothing;
    // and so is one that was fetching the seams, or the exploded view's patches.)
    if (!keep && !checkSeams() && !checkPatches()) checkSolids();
    sync(); options.invalidate();
  }
  /** The parts the user's pulls play have changed: the answer on screen and those still to come from before the
   * change are numbered the new way, and so are the singled-out piece and a pull just taken up. */
  function rerole(map: (role: number) => number) {
    if (result) for (const arrangement of result.arrangements) arrangement.roles = arrangement.roles.map(map);
    reroled.push({ serial: ++serial, map });
    if (solo && solo.role >= 2) solo = { ...solo, role: map(solo.role) };
    if (fresh) { const role = map(fresh.role); fresh = role < 0 ? null : { ...fresh, role }; }
    // (A round whose pull is gone is over; it is kept, unarmed, for a Redo of its press, or an Undo back to pins it was
    // on with: see pinsChanged.)
    for (const round of best) { const role = map(round.role); if (role < 2) { round.role = -1; round.armed = false; } else round.role = role; }
    returned = null;
  }
  /** The pins changed from outside (an undo): which of the earlier pulls is which now, by the place each arrow
   * stood when set (and its direction, where two stood in one place). A pull that is gone is Matrix's own again in
   * the answers from before; nothing to do when every pull is where it was. */
  function renumbered(before: MatrixPins, after: MatrixPins) {
    const used = new Set<number>(), same = (a: readonly number[], b: readonly number[]) => a.every((v, k) => v === b[k]);
    // (A pull that holds to a shape is known by its place on that shape: an undo of the shape's move brings back
    // the pull where it stood before, which is the same pull.)
    type Pin = MatrixPins['pieces'][number];
    const onShape = (pin: Pin) => pin.hold ? new THREE.Vector3(...pin.anchor).applyMatrix4(new THREE.Matrix4().fromArray(pin.hold.at).invert()) : null;
    const local = (pins: MatrixPins) => pins.pieces.map(onShape), was = local(before), now = local(after);
    const alike = (n: number, m: number, exact: boolean) => {
      const p = before.pieces[n], q = after.pieces[m], a = was[n], b = now[m];
      if (a && b && p.hold!.on === q.hold!.on) return a.distanceTo(b) <= 1e-6 * Math.max(1, a.length());
      return same(q.anchor, p.anchor) && (!exact || same(q.direction, p.direction));
    };
    const table = before.pieces.map(() => -1);
    for (const exact of [true, false]) before.pieces.forEach((_, n) => {
      if (table[n] >= 0) return;
      const found = after.pieces.findIndex((_, m) => !used.has(m) && alike(n, m, exact));
      if (found >= 0) { used.add(found); table[n] = found; }
    });
    if (table.every((found, n) => found === n)) return;
    rerole(role => role < 2 ? role : (table[role - 2] ?? -1) >= 0 ? table[role - 2] + 2 : -1);
  }
  /** Pulls of the user's were removed here (a merge, Propose again): the others move down, and the removed ones are
   * Matrix's own in the answers from before. */
  function removed(roles: number[]) {
    if (!roles.length) return;
    const gone = new Set(roles);
    rerole(role => role < 2 ? role : gone.has(role) ? -1 : role - roles.filter(other => other < role).length);
    // (Best pull's rounds noted the pins just set with the parts as they were before: in them, the parts are the
    // new ones, and a pull that went plays none.)
    const now = pullsKey(lastPins);
    for (const round of best) if (round.seen.has(now)) { if (round.role >= 2) round.seen.set(now, round.role); else round.seen.delete(now); }
  }
  /** The pins were changed by a button: shown at once, and checked again (rough, then fine). */
  function changed() {
    if (timer) { clearTimeout(timer); timer = null; }
    wantedSignature = signatureNow();
    shownArrangement = -1; show();
    if (shading.pieces) shading.pieces.stale = wantedSignature !== shownSignature;
    if (running === 'fine') giveUpFine();
    if (!running) void run('rough');
    sync(); options.invalidate();
  }
  /** A whole piece's paint, holding to a shape as a stroke of the brush does: to the shape the piece's own pull
   * holds to, or for a block (whose parting holds to nothing) to the shape under each stroke's first place. */
  const heldFill = (strokes: MatrixStroke[], pins: MatrixPins, role: number): MatrixStroke[] => strokes.map(stroke => {
    const hold = (role >= 2 ? pins.pieces[role - 2]?.hold : undefined) ?? options.shapeAt?.(new THREE.Vector3(stroke.points[0], stroke.points[1], stroke.points[2])) ?? null;
    return hold ? { ...stroke, hold } : stroke;
  });
  /** The labels the display has for the arrangement shown: what a whole piece's paint is worked out from. */
  const labels = (arrangement: MatrixArrangement) => ({ grid: gridOf(arrangement), dims: result!.dims, origin: result!.origin, cell: result!.cell });
  /** Merges a piece into the singled-out one: all its surface is painted onto that piece, and its own pull, if
   * the user set one, is forgotten. One undo step. */
  function merge(from: number) {
    // (An arrow or the brush still held, by another finger: finished first, as its own undo step.)
    endDrag(true); endStroke(true);
    const arrangement = shown(), into = soloIn(arrangement), before = options.pins();
    merging = false; notice = '';
    if (!arrangement || !result || into < 0 || from === into || from < 0 || from >= arrangement.pieces) { sync(); return; }
    const leaving = roleShown(arrangement, from);
    // (The two blocks are always there. The other way about works: single the block out, and merge the piece into it.)
    if (leaving === 0 || leaving === 1) { notice = 'one of the two blocks cannot be merged away: single it out and merge the other piece into it'; sync(); return; }
    const refusal = unready(arrangement, into, before);
    if (refusal) { notice = refusal; sync(); return; }
    const was = { fresh, solo: solo ? { ...solo } : null };
    const claimed = claim(arrangement, into, before);
    const strokes = claimed ? heldFill(fillStrokes(labels(arrangement), from, claimed.role, false), claimed.pins, claimed.role) : [];
    if (!claimed || !strokes.length || (claimed.pins.paint?.length ?? 0) + strokes.length > MOST_STROKES) {
      // (Nothing is changed: a take-up made for it is put back.)
      fresh = was.fresh; solo = was.solo;
      notice = !claimed ? WAIT : strokes.length ? FULL : 'nothing of that piece to merge';
      shownArrangement = -1; show(); sync(); return;
    }
    const painted: MatrixPins = { ...claimed.pins, paint: [...(claimed.pins.paint ?? []), ...strokes] };
    const pins = leaving >= 2 ? withoutPieces(painted, [leaving], claimed.role) : painted;
    setPins(before, 'begin'); setPins(pins); setPins(pins, 'commit');
    if (leaving >= 2) removed([leaving]);
    changed();
  }
  const WAIT = 'one moment: the pieces are still being checked', FULL = 'no room for more paint: Propose again clears it';
  /** Why one of Matrix's own pieces cannot be taken up as the user's: there are as many pulls of the user's as are kept. */
  const NO_ROOM = 'no room for another pull of your own';
  /** Why a whole piece's paint cannot be worked out just now, or ''. It is read from the labels on screen: only a
   * fine answer's are close enough to the surface, and only an answer of the pins as they are numbers the pieces
   * as the pins do. */
  function unready(arrangement: MatrixArrangement, piece: number, pins: MatrixPins): string {
    if (!result || result.pass !== 'fine' || wantedSignature !== shownSignature || running) return WAIT;
    const role = roleShown(arrangement, piece);
    if (role >= 2 && role - 2 >= pins.pieces.length) return WAIT;
    return role < 0 && pins.pieces.length >= MOST_PINS ? 'no room for another pull of your own' : '';
  }
  /** Locks the singled-out piece, or lets it go. Locked, it is the user's, its surface as it stands is painted
   * onto it (short of its border, so it takes nothing from its neighbours), and "Propose again" leaves it be. */
  function toggleLock() {
    const arrangement = shown(), picked = soloIn(arrangement), before = options.pins();
    notice = '';
    if (!arrangement || !result || picked < 0) return;
    const shownRole = roleShown(arrangement, picked);
    if (shownRole >= 0 && before.locked?.includes(shownRole)) {
      // Unlocked: its pull and its paint stay as they are (nothing to check again), until Propose again.
      const { locked, ...rest } = before, left = locked!.filter(role => role !== shownRole);
      const pins: MatrixPins = left.length ? { ...rest, locked: left } : rest;
      setPins(before, 'begin'); setPins(pins); setPins(pins, 'commit');
      sync(); options.invalidate();
      return;
    }
    const refusal = unready(arrangement, picked, before);
    if (refusal) { notice = refusal; sync(); return; }
    const was = { fresh, solo: solo ? { ...solo } : null };
    const taking = claim(arrangement, picked, before);
    // A locked piece keeps its pull: one that was following its paint stays as it is shown now.
    const claimed = taking && taking.role >= 2 && taking.pins.pieces[taking.role - 2]?.follows ? { ...taking, pins: { ...taking.pins, pieces: taking.pins.pieces.map((pin, n) => {
      if (n !== taking.role - 2) return pin;
      const { follows: _follows, ...rest } = pin;
      return { ...rest, direction: new THREE.Vector3(...arrangement.pulls.slice(picked * 3, picked * 3 + 3)).normalize().toArray() as [number, number, number] };
    }) } } : taking;
    // (Locked again after being let go: the paint it was given then is not laid on twice.)
    const had = new Set((before.paint ?? []).map(stroke => `${stroke.role}:${stroke.radius}:${stroke.points.join(',')}`));
    const strokes = claimed ? heldFill(fillStrokes(labels(arrangement), picked, claimed.role, true).filter(stroke => !had.has(`${stroke.role}:${stroke.radius}:${stroke.points.join(',')}`)), claimed.pins, claimed.role) : [];
    if (!claimed || (claimed.pins.paint?.length ?? 0) + strokes.length > MOST_STROKES) {
      fresh = was.fresh; solo = was.solo;
      notice = claimed ? FULL : WAIT;
      shownArrangement = -1; show(); sync(); return;
    }
    const pins: MatrixPins = { ...claimed.pins, ...(strokes.length ? { paint: [...(claimed.pins.paint ?? []), ...strokes] } : {}),
      locked: [...new Set([...(claimed.pins.locked ?? []), claimed.role])].sort((a, b) => a - b) };
    setPins(before, 'begin'); setPins(pins); setPins(pins, 'commit');
    changed();
  }
  /** Best pull: the singled-out piece's pull is chosen once more for what the piece now holds, and then stays
   * where it is put. One of Matrix's own pieces is taken up as the user's first. One undo step, which gives the
   * old pull back. (The checks choose it as they do for a pull that follows its paint: see take().) */
  function bestPull() {
    const arrangement = shown(), picked = soloIn(arrangement), before = options.pins();
    notice = '';
    if (!arrangement || !result || picked < 0) return;
    const shownRole = roleShown(arrangement, picked);
    // (The two blocks have no pull of their own to aim, and a locked piece keeps its pull: the button is not shown for them.)
    if (shownRole === 0 || shownRole === 1 || before.locked?.includes(shownRole)) return;
    const claimed = claim(arrangement, picked, before);
    if (!claimed) { notice = shownRole < 0 && before.pieces.length >= MOST_PINS ? 'no room for another pull of your own' : WAIT; sync(); return; }
    const pins: MatrixPins = { ...claimed.pins, pieces: claimed.pins.pieces.map((pin, n) => n === claimed.role - 2 && !pin.follows ? { ...pin, follows: true as const } : pin) };
    // (A pull from an older project that follows its paint already: nothing to undo, and the round ends it the same.)
    const unchanged = pullsKey(pins) === pullsKey(before);
    if (!unchanged) { setPins(before, 'begin'); setPins(pins); setPins(pins, 'commit'); }
    // (Pressed again for a pull that has had a round: the new round goes on from it, with the pins it was on with.
    // Whether the pull followed its paint before Best pull was first pressed for it is that press's to say: pressed
    // again while its round is on, or after an Undo back to a moment of it, the pull follows because of Best pull, and
    // the press changes nothing.)
    const prior = best.find(round => round.role === claimed.role), followed = prior ? !!prior.followed : unchanged;
    const round = { role: claimed.role, at: claimed.role, key: pullsKey(pins), armed: true, moved: false, seen: new Map(prior?.seen), ...(followed ? { followed: true as const } : {}) };
    best = [...best.filter(other => other.role !== claimed.role), round];
    noted([round]);
    changed();
  }
  // Paint. A stroke gives the surface within the brush's reach of its points to the singled-out piece; with Shift
  // it gives painted surface back. The pins change with every stretch of it, rough checks follow one another,
  // and the fine one comes when it is let go: one undo step a stroke.
  /** The pins with the stroke under way as their last. */
  const stroked = (pins: MatrixPins): MatrixPins => {
    if (!stroke) return pins;
    const hold = stroke.hold ? { hold: stroke.hold } : {};
    if (!stroke.seam) return { ...pins, paint: [...stroke.base, { role: stroke.role, radius: stroke.radius, points: [...stroke.points], ...hold }] };
    // (A seam is two points at least; one being removed leaves those before it, less the ones passed over.)
    const seams = !stroke.seam.erase && stroke.points.length >= 6 ? [...stroke.seam.base, { points: [...stroke.points], ...hold }] : stroke.seam.base;
    const { seams: _before, ...rest } = pins;
    const next: MatrixPins = seams.length ? { ...rest, seams } : rest;
    return hasPins(next) ? next : NO_PINS;
  };
  /** The pen's step: a seam's points are about this far apart (and Shift removes the seams within twice this of the pointer). */
  const penStep = () => Number((extent() * .012).toPrecision(4));
  /** Begins a seam at a point of the surface; with Shift, begins removing the seams the pointer passes over. */
  function beginSeam(event: PointerEvent, at: THREE.Vector3): boolean {
    const before = options.pins(), step = penStep(), erase = event.shiftKey, kept = before.seams ?? [];
    if (!result || !(step > 0)) return false;
    notice = '';
    // (Nothing drawn: nothing to remove. No room for another: said, and the press is the view's.)
    if (erase && !kept.length) return false;
    if (!erase && kept.length >= MOST_SEAMS) { notice = 'no room for more seams: Shift and drag over one removes it'; sync(); return false; }
    setPins(before, 'begin');
    stroke = { pointer: event.pointerId, role: -1, taken: null, before, base: before.paint ?? [], points: at.toArray(), radius: step, last: at.clone(), form: formNow(), hold: erase ? null : options.shapeAt?.(at) ?? null,
      seam: { base: erase ? seamsAway(kept, at.toArray(), at.toArray(), step * 2) : kept, erase } };
    try { canvas.setPointerCapture(event.pointerId); } catch { /* The window still hears the moves. */ }
    // (Nothing to check until the seam has a second point, or one has been removed.)
    if (erase && stroke.seam!.base.length !== kept.length) { setPins(stroked(before)); strokeFollows(); }
    return true;
  }
  /** The seam being drawn, as a thin line seen through the form (the cord on the form follows with the next answer). */
  function showTrace() {
    const drawing = !!stroke?.seam && !stroke.seam.erase && stroke.points.length >= 6;
    if (drawing) { trace.geometry.dispose(); trace.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(stroke!.points, 3)); }
    if (trace.visible !== drawing) { trace.visible = drawing; options.invalidate(); }
  }
  /** The piece of an arrangement made one that paint can be given to: the part it plays, and the pins that make
   * it so. One of the user's is that already; a block has the parting pinned as it stands; one of Matrix's own
   * becomes the user's, with the pull it has, as when its arrow is taken up. Null if it cannot be. */
  function claim(arrangement: MatrixArrangement, picked: number, before: MatrixPins): { pins: MatrixPins; role: number; taken: Taken | null } | null {
    // (A pull just taken up, in an answer from before that, is already the user's: as in pick().)
    let pins = before, role = roleShown(arrangement, picked), taken: Taken | null = null;
    // (An answer from before an undo can still show a pull the pins no longer have: nothing to paint for until the next.)
    if (role >= 2 && role - 2 >= before.pieces.length) return null;
    const pull = (k: number) => new THREE.Vector3(...arrangement.pulls.slice(k * 3, k * 3 + 3)).normalize();
    if (role === 0 || role === 1) {
      // The two blocks are told apart by the parting: painted for, it is pinned as it stands (the second block's pull is its opposite).
      if (!pins.parting) pins = { ...pins, parting: pull(picked).multiplyScalar(role ? -1 : 1).toArray() as [number, number, number] };
    } else if (role < 0) {
      if (pins.pieces.length >= MOST_PINS) return null;
      const handle = handles.find(h => h.piece === picked), o = picked * 3;
      const centre = new THREE.Vector3(...arrangement.centres.slice(o, o + 3)), direction = handle?.direction.clone() ?? pull(picked);
      const singled = soloIn(arrangement) === picked;
      fresh = { role: 2 + pins.pieces.length, serial: ++serial, pull: direction.clone(), centre, colour: handle?.colour ?? GREY };
      if (solo && singled) solo.role = fresh.role;
      if (handle) { handle.role = fresh.role; collar(handle); }
      role = fresh.role; taken = { role, pull: direction.clone(), centre: centre.clone() };
      const hold = options.shapeAt?.(centre);
      // (Its pull stays as it is while it is painted onto: Best pull aims it, or its arrow is turned by hand.)
      pins = { ...pins, pieces: [...pins.pieces, { direction: direction.toArray() as [number, number, number], anchor: centre.toArray() as [number, number, number], ...(hold ? { hold } : {}) }] };
    }
    return { pins, role, taken };
  }
  /** A new pull of the user's, begun where the brush is (Shift and a stroke): it starts from the pull of the piece
   * under the brush, a hair off it so that it is no piece's already, and stays there while it is painted for.
   * It is the piece singled out from now, so the strokes after it add to it. Null if there is no room for it. */
  function begun(arrangement: MatrixArrangement, at: THREE.Vector3, before: MatrixPins): { pins: MatrixPins; role: number; taken: Taken | null } | null {
    if (before.pieces.length >= MOST_PINS) { notice = 'no room for another pull of yours: Propose again clears them'; sync(); return null; }
    const under = pieceAt(arrangement, at), o = Math.max(0, under) * 3;
    const along = new THREE.Vector3(...arrangement.pulls.slice(o, o + 3)).normalize(), { right } = acrossPull(along.toArray() as [number, number, number]);
    // (Each a different hair off, so that two pulls begun on one piece are two directions, not one.)
    const direction = along.clone().addScaledVector(new THREE.Vector3(...right), .02 + .004 * before.pieces.length).normalize(), role = 2 + before.pieces.length, hold = options.shapeAt?.(at);
    fresh = { role, serial: ++serial, pull: direction.clone(), centre: at.clone(), colour: GREY };
    solo = { role, pull: direction.clone(), centre: at.clone() };
    return { role, taken: { role, pull: direction.clone(), centre: at.clone() },
      pins: { ...before, pieces: [...before.pieces, { direction: direction.toArray() as [number, number, number], anchor: at.toArray() as [number, number, number], ...(hold ? { hold } : {}), begun: true as const }] } };
  }
  /** Begins a stroke at a point of the surface, if the singled-out piece can be painted for. */
  function beginStroke(event: PointerEvent, at: THREE.Vector3): boolean {
    const arrangement = shown(), picked = soloIn(arrangement), before = options.pins(), radius = reach(), was = solo;
    // (No room for another stroke: nothing is begun, and nothing taken up for it.)
    if (!arrangement || (picked < 0 && !event.shiftKey) || !(radius > 0) || (before.paint?.length ?? 0) >= MOST_STROKES) return false;
    const claimed = event.shiftKey ? begun(arrangement, at, before) : claim(arrangement, picked, before);
    // (One of Matrix's own pieces, with no room for another pull of the user's: the press is the view's, and the
    // line says why, as Shift and a stroke does.)
    if (!claimed) { if (!event.shiftKey && roleShown(arrangement, picked) < 0 && before.pieces.length >= MOST_PINS) { notice = NO_ROOM; sync(); } return false; }
    const { pins, role, taken } = claimed;
    notice = '';
    setPins(before, 'begin');
    // (What is painted holds to the shape under the stroke's first place: moved, the shape takes it along.)
    strokeScreen = { pointer: event.pointerId, x: event.clientX, y: event.clientY };
    stroke = { pointer: event.pointerId, role, taken, before, base: before.paint ?? [], points: at.toArray(), radius, last: at.clone(), form: formNow(),
      hold: options.shapeAt?.(at) ?? null, ...(event.shiftKey ? { was } : {}) };
    setPins(stroked(pins));
    try { canvas.setPointerCapture(event.pointerId); } catch { /* The window still hears the moves. */ }
    strokeFollows();
    return true;
  }
  /** The stroke reaches a new point of the surface. */
  function extendStroke(at: THREE.Vector3) {
    if (!stroke) return;
    if (stroke.seam?.erase) {
      // (Removing: every seam the pointer comes near goes.)
      const left = seamsAway(stroke.seam.base, stroke.last.toArray(), at.toArray(), stroke.radius * 2);
      stroke.last.copy(at);
      if (left.length === stroke.seam.base.length) return;
      stroke.seam.base = left;
      setPins(stroked(options.pins()));
      strokeFollows();
      return;
    }
    const gap = at.distanceTo(stroke.last);
    // (A seam's points stand a pen's step apart; and it is as long as it may be once it holds so many.)
    if (gap < stroke.radius * (stroke.seam ? 1 : .4)) return;
    if (stroke.seam && stroke.points.length >= MOST_STROKE_POINTS * 3) return;
    // A quick move leaves its points far apart: the stretch between is filled in, so the stroke is one band and
    // not a row of dabs. (Not a leap, as over an edge to surface far behind it.)
    const from = stroke.last.clone(), steps = gap <= stroke.radius * 4 ? Math.ceil(gap / (stroke.radius * .8)) : 1;
    for (let n = 1; n <= steps; n++) {
      // (A long stroke is kept as several, while there is room: each holds so many points.)
      if (stroke.points.length >= MOST_STROKE_POINTS * 3) {
        if (stroke.seam || stroke.base.length + 1 >= MOST_STROKES) break;
        stroke.base = [...stroke.base, { role: stroke.role, radius: stroke.radius, points: stroke.points, ...(stroke.hold ? { hold: stroke.hold } : {}) }]; stroke.points = [];
      }
      stroke.last.lerpVectors(from, at, n / steps);
      stroke.points.push(stroke.last.x, stroke.last.y, stroke.last.z);
    }
    setPins(stroked(options.pins()));
    showTrace();
    strokeFollows();
  }
  // Paint drawn at once, ahead of the check: the stroke under the brush, and the strokes just ended that no fine
  // answer has taken in yet. The display colours the surface under them itself, with a clean edge, and red where
  // the surface turns from the piece's pull; the check's answer then has little left to change.
  // (`of`: the stroke one was kept as part of, as the pins hold it, endStroke: found in them as that, it is drawn as it was laid.)
  type Unanswered = { role: number; radius: number; points: number[]; of?: Unanswered };
  let unanswered: Unanswered[] = [];
  const same = (a: Unanswered, b: MatrixStroke) => a.role === b.role && a.radius === b.radius && a.points.length === b.points.length
    && a.points[0] === b.points[0] && a.points[1] === b.points[1] && a.points[2] === b.points[2] && a.points[a.points.length - 1] === b.points[b.points.length - 1];
  /** Whether a stroke of the pins is a stroke drawn ahead of the check, or the one it was kept as part of. */
  const holding = (b: MatrixStroke, a: Unanswered) => same(a, b) || (!!a.of && same(a.of, b));
  function liveShading(): PiecesShading['live'] {
    // (A stroke the pins no longer hold, as after Undo, a project opened or Propose again, is no paint of theirs.)
    const held = options.pins().paint ?? [];
    unanswered = unanswered.filter(each => held.some(stroke => holding(stroke, each)));
    const strokes = [...unanswered, ...(stroke && !stroke.seam && stroke.role >= 0 ? [{ role: stroke.role, radius: stroke.radius, points: stroke.points }] : [])];
    const arrangement = shown();
    if (!strokes.length || !arrangement) return undefined;
    const role = strokes[strokes.length - 1].role, mine = strokes.filter(each => each.role === role);
    // Every point, with whether a band may run to it from the one before (not to a stroke's first, nor across a
    // leap, where the stroke's own points stand further apart than the brush fills: there the paint is two dabs).
    const all: { x: number; y: number; z: number; radius: number; apart: boolean }[] = [];
    for (const each of mine) {
      const gap2 = (each.radius * 1.2) ** 2;
      for (let n = 0; n < each.points.length; n += 3) {
        const leap = n > 0 && (each.points[n] - each.points[n - 3]) ** 2 + (each.points[n + 1] - each.points[n - 2]) ** 2 + (each.points[n + 2] - each.points[n - 1]) ** 2 > gap2;
        all.push({ x: each.points[n], y: each.points[n + 1], z: each.points[n + 2], radius: each.radius, apart: n === 0 || leap });
      }
    }
    // As many as the display takes, evenly, counted back from the newest: the band always reaches the brush.
    const step = Math.max(1, Math.ceil(all.length / MATRIX_LIVE_POINTS)), kept: number[] = [];
    for (let n = all.length - 1; n >= 0 && kept.length < MATRIX_LIVE_POINTS; n -= step) kept.unshift(n);
    const points: number[] = [];
    for (let k = 0; k < kept.length; k++) {
      let apart = k === 0;
      for (let n = (k ? kept[k - 1] : -1) + 1; n <= kept[k] && !apart; n++) apart = all[n].apart;
      const at = all[kept[k]];
      points.push(at.x, at.y, at.z, apart ? -at.radius : at.radius);
    }
    let piece = -1;
    for (let k = 0; k < arrangement.pieces; k++) if (roleShown(arrangement, k) === role) { piece = k; break; }
    return { points, piece };
  }
  /** A rough check of the paint as it now stands, as soon as the worker is free. */
  function strokeFollows() {
    if (!stroke) return;
    wantedSignature = `${stroke.form}#${pullsKey(options.pins())}`;
    if (timer) { clearTimeout(timer); timer = null; }
    if (running === 'fine') giveUpFine();
    if (shading.pieces) { shading.pieces.stale = wantedSignature !== shownSignature; shading.pieces.live = liveShading(); }
    if (!running) void run('rough');
    // (The panel is as it was: only the count of strokes, for tests.)
    options.line.dataset.strokes = String(options.pins().paint?.length ?? 0);
    options.invalidate();
  }
  /** The stroke follows the pointer once a frame, however many moves the frame brings: finding the surface under
   * it reads the picture back from the graphics card. */
  let trailing: PointerEvent | null = null, trailFrame = false;
  /** Where on the screen the stroke last was (for the pointer that draws it), and the most places between two
   * moves that the surface is looked for (each reads the picture back). */
  let strokeScreen: { pointer: number; x: number; y: number } | null = null;
  const MOST_FILL_READS = 6;
  function trail(event: PointerEvent | null) {
    if (event) trailing = event;
    const follow = () => {
      trailFrame = false;
      const now = trailing;
      trailing = null;
      if (!now || !stroke) return;
      // (Timed, for the page: see `worked`.)
      const began = performance.now();
      try { followed(now); } finally { options.worked?.(performance.now() - began); }
    };
    const followed = (now: PointerEvent) => {
      if (!stroke) return;
      const at = options.surfaceAt(now.clientX, now.clientY);
      // A quick move leaves the brush far from where it last was: more than a straight stretch between the two
      // points may fill (extendStroke fills only a short one, so paint cannot jump an edge to surface behind it).
      // The pointer's path on the screen is walked instead, the surface found under a few places along it, so a
      // fast stroke is one band over the surface it passed, and still stops at an edge it truly leapt.
      const from = strokeScreen?.pointer === stroke.pointer ? strokeScreen : null;
      if (at && from && !stroke.seam && at.distanceTo(stroke.last) > stroke.radius * 4) {
        const steps = Math.min(MOST_FILL_READS, Math.ceil(at.distanceTo(stroke.last) / (stroke.radius * 2)));
        for (let n = 1; n < steps && stroke; n++) {
          const between = options.surfaceAt(from.x + (now.clientX - from.x) * n / steps, from.y + (now.clientY - from.y) * n / steps);
          if (between) extendStroke(between);
        }
      }
      if (at && stroke) extendStroke(at);
      if (stroke) strokeScreen = { pointer: stroke.pointer, x: now.clientX, y: now.clientY };
      showBrush(now, at);
    };
    // (Called with nothing: what is waiting is taken now, as before the stroke ends.)
    if (!event || typeof requestAnimationFrame !== 'function') follow();
    else if (!trailFrame) { trailFrame = true; requestAnimationFrame(follow); }
  }
  /** Ends a stroke: kept (one undo step) or given back. */
  function endStroke(keep: boolean) {
    if (!stroke) return;
    // (The last move, if it still waits for its frame, is part of a stroke that is kept.)
    if (keep) trail(null);
    trailing = null;
    const ended = stroke;
    stroke = null;
    try { canvas.releasePointerCapture(ended.pointer); } catch { /* It was not held. */ }
    showTrace();
    if (keep && !ended.seam && ended.role >= 0 && ended.points.length) unanswered = [...unanswered.slice(-3), { role: ended.role, radius: ended.radius, points: ended.points }];
    if (shading.pieces) shading.pieces.live = liveShading();
    if (!keep) { setPins(ended.before); if (ended.taken) giveBack(ended.taken); if ('was' in ended) { solo = ended.was ?? null; showSolo(); } }
    else if (!ended.seam) {
      // A stroke that goes on from the one before it (the same piece, the same brush, nothing between) is kept
      // as part of it while it has room: many dabs do not use up the strokes there is room for.
      const pins = options.pins(), paint = pins.paint ?? [], last = paint[paint.length - 1], earlier = paint[paint.length - 2];
      const together = (a?: MatrixHold, b?: MatrixHold) => (!a && !b) || (!!a && !!b && a.on === b.on && a.at.every((v, k) => v === b.at[k]));
      if (last && earlier && ended.base.length && earlier.role === last.role && earlier.radius === last.radius && together(earlier.hold, last.hold)
        && earlier.points.length + last.points.length <= MOST_STROKE_POINTS * 3) {
        const joined = { ...last, points: [...earlier.points, ...last.points] };
        setPins({ ...pins, paint: [...paint.slice(0, -2), joined] });
        // (The paint drawn ahead of the check is found in the pins as the one stroke they now hold, and goes on drawn as
        // it was laid: as two, neither would be found in them, and both would go undrawn until the fine answer. A stroke
        // a fine answer has taken in already is not drawn again with it.)
        const into: Unanswered = { role: joined.role, radius: joined.radius, points: joined.points };
        unanswered = unanswered.map(each => each.points === ended.points || holding(earlier, each) ? { ...each, of: into } : each);
      }
    }
    setPins(options.pins(), 'commit');
    if (timer) { clearTimeout(timer); timer = null; }
    wantedSignature = signatureNow();
    if (!keep) { shownArrangement = -1; show(); }
    if (shading.pieces) shading.pieces.stale = wantedSignature !== shownSignature;
    if (!running && (wantedSignature !== shownSignature || result?.pass !== 'fine')) void run(wantedSignature !== shownSignature ? 'rough' : 'fine');
    // (A stroke given up that left the fine answer on show: a check it stopped, which was fetching the seams or
    // the exploded view's patches, is asked for again.)
    if (!keep && !checkSeams()) checkPatches();
    sync(); options.invalidate();
  }
  /** The brush where the pointer is over the form, in the piece's colour (white with Shift, for a new pull); away where it is not. */
  function showBrush(event: PointerEvent, at: THREE.Vector3 | null) {
    const picked = soloIn(shown()), was = brush.visible, pen = stroke ? !!stroke.seam : seaming;
    brush.visible = !!at && (pen || picked >= 0 || pending());
    if (at && brush.visible) {
      // (The pen: a small dark ball where the seam is drawn; grey and twice the size where seams are removed.)
      const removing = pen && (stroke ? !!stroke.seam?.erase : event.shiftKey);
      brush.position.copy(at); brush.scale.setScalar(pen ? penStep() * (removing ? 2 : 1) : stroke?.radius ?? reach());
      (brush.material as THREE.MeshBasicMaterial).color.set(pen ? (removing ? '#9a9a9a' : '#14161a')
        : (stroke ? 'was' in stroke : event.shiftKey) || picked < 0 ? '#f2f2f2' : MATRIX_PALETTE[Math.min(picked, MATRIX_PALETTE.length - 1)]);
    }
    if (brush.visible || was) options.invalidate();
  }
  let hovering: { event: PointerEvent; head: boolean } | null = null;
  function hover(event: PointerEvent, head: boolean) {
    const waiting = !!hovering;
    hovering = { event, head };
    if (waiting) return;
    const look = () => {
      const now = hovering;
      hovering = null;
      if (!now || stroke || drag || !(painting || seaming)) return;
      showBrush(now.event, now.head || !enabled || !available ? null : options.surfaceAt(now.event.clientX, now.event.clientY));
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(look); else look();
  }
  const onDown = (event: PointerEvent) => {
    // (While an arrow is held, another press on the view is no one's: a second finger must not start turning the view.)
    if (drag || stroke) { if (event.target === canvas) { event.preventDefault(); event.stopPropagation(); } return; }
    // (A finger that lands while another is down, as a pinch's second does, is the view's.)
    if (event.target !== canvas || event.button !== 0 || event.altKey || !event.isPrimary) return;
    if (event.ctrlKey || event.metaKey) {
      // With the brush out, Ctrl (or Cmd) and a click on another piece makes that the piece painted for. (With Shift
      // as well it is the cut tools' own hold.)
      if (!painting || event.shiftKey || !enabled || !available || !options.canDrag(event)) return;
      const arrangement = shown(), at = arrangement && options.surfaceAt(event.clientX, event.clientY), piece = arrangement && at ? pieceAt(arrangement, at) : -1;
      if (piece < 0) return;
      event.preventDefault(); event.stopPropagation();
      if (piece !== soloIn(arrangement)) { pick(piece); painting = true; sync(); showBrush(event, at); }
      return;
    }
    const handle = under(event);
    // With the brush out, a press on the form (not on an arrow's head) paints; one off the form turns the view.
    if (!handle && (painting || seaming) && enabled && available && options.canDrag(event)) {
      const at = options.surfaceAt(event.clientX, event.clientY);
      if (at && (seaming ? beginSeam(event, at) : beginStroke(event, at))) { event.preventDefault(); event.stopPropagation(); showBrush(event, at); }
      return;
    }
    if (!handle || !options.canDrag(event)) return;
    event.preventDefault(); event.stopPropagation();
    drag = { pointer: event.pointerId, role: handle.role, handle, taken: null, centre: handle.centre.clone(), reach: handle.reach, colour: handle.colour,
      before: options.pins(), moved: false, x: event.clientX, y: event.clientY, form: '' };
    canvas.style.cursor = 'grabbing';
    try { canvas.setPointerCapture(event.pointerId); } catch { /* The window still hears the moves. */ }
  };
  const onMove = (event: PointerEvent) => {
    if (stroke) {
      if (event.pointerId !== stroke.pointer) return;
      event.preventDefault(); event.stopPropagation();
      if (event.pointerType === 'mouse' && !event.buttons) { endStroke(true); return; }
      trail(event);
      return;
    }
    if (!drag) {
      // Over an arrow's head, the pointer says it can be taken.
      if (event.target === canvas && !event.buttons) {
        const head = enabled && under(event) && options.canDrag(event);
        if (head) canvas.style.cursor = 'grab';
        else if (canvas.style.cursor === 'grab') canvas.style.cursor = '';
        // With the brush out, it shows where it would paint (not over an arrow's head, which is the arrow's):
        // looked for once a frame, however many moves the frame brings.
        if (painting || seaming) hover(event, !!head);
      } else if (brush.visible && event.target !== canvas) { brush.visible = false; options.invalidate(); }
      return;
    }
    if (event.pointerId !== drag.pointer) return;
    event.preventDefault(); event.stopPropagation();
    // (A mouse with no button down: its release was missed, as when the window lost the pointer.)
    if (event.pointerType === 'mouse' && !event.buttons) { endDrag(true); return; }
    if (!drag.moved) {
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < slop(event)) return;
      // (No room for another of the user's pulls: one of Matrix's own stays put, and the press ends as a click. Said
      // in the line, once, not left to be found out; but not while Merge waits for its piece, which the click may be:
      // the line goes on saying what Merge waits for, and endDrag says why once the click has not gone to Merge.)
      if (drag.role < 0 && options.pins().pieces.length >= MOST_PINS) { if (!drag.full) { drag.full = true; if (!merging) { notice = NO_ROOM; sync(); } } return; }
      // The drag has begun: an undo step opens, and one of Matrix's own arrows becomes the user's.
      drag.moved = true; drag.form = formNow();
      const pins = options.pins(), handle = drag.handle;
      setPins(pins, 'begin');
      if (drag.role < 0) {
        fresh = { role: 2 + pins.pieces.length, serial: ++serial, pull: handle.direction.clone(), centre: drag.centre.clone(), colour: drag.colour };
        // (Singled out, it stays so as the user's.)
        if (solo && soloIn(shown()) === handle.piece) solo.role = fresh.role;
        drag.role = handle.role = fresh.role; drag.taken = { role: fresh.role, pull: handle.direction.clone(), centre: drag.centre.clone() };
        const hold = options.shapeAt?.(drag.centre);
        setPins({ ...pins, pieces: [...pins.pieces, { direction: handle.direction.toArray() as [number, number, number], anchor: drag.centre.toArray() as [number, number, number], ...(hold ? { hold } : {}) }] });
      }
      sync();
    }
    const at = local(event);
    sight.setFromCamera(new THREE.Vector2(at.x / at.width * 2 - 1, 1 - at.y / at.height * 2), options.camera());
    let direction = pullFromRay(sight.ray, drag.centre, drag.reach);
    if (event.shiftKey) direction = new THREE.Vector3(...snapPull(direction.toArray() as [number, number, number]));
    setPins(turned(options.pins(), drag.role, direction));
    follow();
  };
  const onUp = (event: PointerEvent) => {
    if (stroke) {
      if (event.pointerId !== stroke.pointer) return;
      event.preventDefault(); event.stopPropagation();
      endStroke(event.type !== 'pointercancel');
      return;
    }
    if (!drag || event.pointerId !== drag.pointer) return;
    event.preventDefault(); event.stopPropagation();
    // (A release keeps the pull; a press the system took away gives it back.)
    endDrag(event.type !== 'pointercancel', event.type === 'pointerup', event.shiftKey);
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || (!drag && !stroke)) return;
    event.preventDefault(); event.stopPropagation();
    endDrag(false); endStroke(false);
  };
  // With a piece singled out, Escape in the view brings the others back: heard last (not at capture), and only
  // when nothing else took the key or has a claim on it (a tool out, a job to cancel, a panel that closes on it).
  // (Not while a box that holds the page is open, the rename box or Hotkeys: that Escape is the box's, which it closes,
  // though the focus has fallen from the box to the page, as it does when Hotkeys redraws its rows.)
  const onEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || !enabled || !available || (!solo && !seaming) || drag || stroke || !options.idle()) return;
    const tag = (event.target as HTMLElement | null)?.tagName;
    if (event.target !== canvas && tag !== 'BODY' || boxHoldsPage()) return;
    event.preventDefault();
    // (Merge waiting for its piece: Escape leaves Merge first.)
    if (merging) { merging = false; sync(); return; }
    // (The pen out: Escape puts it away first.)
    if (seaming) { seaming = false; brush.visible = false; sync(); options.invalidate(); return; }
    pick(-1);
  };
  window.addEventListener('keydown', onEscape);
  // A chip singles its piece out, as a click on the piece's arrow does; Look along pull turns the view to it.
  options.chips.forEach((chip, k) => {
    chip.style.background = MATRIX_PALETTE[Math.min(k, MATRIX_PALETTE.length - 1)];
    chip.addEventListener('click', () => { pick(k); });
  });
  // Paint: the brush out or away; its size.
  options.paintButton.addEventListener('click', () => {
    if (soloIn(shown()) < 0) return;
    painting = !painting; merging = false; seaming = false; notice = '';
    if (!painting) brush.visible = false;
    sync(); options.invalidate();
  });
  options.brush.addEventListener('input', () => { if (brush.visible) { brush.scale.setScalar(reach()); options.invalidate(); } });
  // Merge waits for the piece that is to join; Lock is done at once.
  options.mergeButton.addEventListener('click', () => {
    if (soloIn(shown()) < 0) return;
    endDrag(true); endStroke(true);
    merging = !merging; notice = '';
    if (merging) { painting = false; seaming = false; brush.visible = false; }
    sync(); options.invalidate();
  });
  options.lockButton.addEventListener('click', () => { endDrag(true); endStroke(true); merging = false; toggleLock(); });
  options.bestButton.addEventListener('click', () => { endDrag(true); endStroke(true); merging = false; bestPull(); });
  // Clear stray marks: the paint and seams that no longer lie on the form go (one undo step).
  /** The pins without the paint and seams found adrift, or null if nothing is. */
  function withoutStrays(): MatrixPins | null {
    const { paint, seams } = adrift(), before = options.pins();
    if (!paint.length && !seams.length) return null;
    const strokes = (before.paint ?? []).filter((_, n) => !paint.includes(n)), lines = (before.seams ?? []).filter((_, n) => !seams.includes(n));
    // (Rubbing-out strokes with nothing before them say nothing.)
    while (strokes.length && strokes[0].role < 0) strokes.shift();
    const { paint: _paint, seams: _seams, ...rest } = before;
    const kept: MatrixPins = { ...rest, ...(strokes.length ? { paint: strokes } : {}), ...(lines.length ? { seams: lines } : {}) };
    return hasPins(kept) ? kept : NO_PINS;
  }
  // (The button is no longer shown: marks off the form go by themselves, see take(). Kept for a page that still has it.)
  options.straysButton.addEventListener('click', () => {
    endDrag(true); endStroke(true);
    const pins = withoutStrays();
    if (!pins) return;
    setPins(options.pins(), 'begin'); setPins(pins); setPins(pins, 'commit');
    notice = '';
    changed();
  });
  // Seam: the pen out or away.
  options.seamButton.addEventListener('click', () => {
    if (!shown()) return;
    endDrag(true); endStroke(true);
    seaming = !seaming; painting = false; merging = false; notice = '';
    brush.visible = false;
    sync(); options.invalidate();
  });
  options.lookButton.addEventListener('click', () => {
    const arrangement = shown(), picked = soloIn(arrangement);
    if (!arrangement || picked < 0) return;
    const handle = handles.find(h => h.piece === picked), o = picked * 3;
    options.lookAlong((handle?.direction ?? new THREE.Vector3(...arrangement.pulls.slice(o, o + 3))).clone().normalize(), new THREE.Vector3(...arrangement.centres.slice(o, o + 3)));
    describeArrows(); options.invalidate();
  });
  // (The window left mid-drag: no release will come.)
  const onBlur = () => { endDrag(false); endStroke(false); };
  // (The pointer taken away without a release, as a touch can be: the pull stays as it was last turned.)
  const onLost = (event: PointerEvent) => {
    if (drag && event.pointerId === drag.pointer) endDrag(true);
    if (stroke && event.pointerId === stroke.pointer) endStroke(true);
  };
  canvas.addEventListener('lostpointercapture', onLost);
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('pointermove', onMove, true);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onUp, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('blur', onBlur);
  // Propose again: the turned pulls are forgotten (one undo step), and Matrix chooses afresh.
  options.proposeButton.addEventListener('click', () => {
    // (An arrow or the brush still held, by another finger: finished first, as its own undo step.)
    endDrag(true); endStroke(true);
    const before = options.pins(), kept = lockedOnly(before);
    if (!hasPins(before) || pinsKey(kept) === pinsKey(before)) return;
    setPins(before, 'begin'); setPins(kept); setPins(kept, 'commit');
    merging = false; notice = '';
    // (The loose pulls go: Matrix's own again in the answers from before. A locked one just taken up stays fresh.)
    const locks = before.locked ?? [], loose = before.pieces.map((_, n) => n + 2).filter(role => !locks.includes(role));
    if (loose.length) removed(loose); else { fresh = null; returned = null; }
    shownArrangement = -1; show();
    sync(); options.invalidate();
  });

  /** Whether the blocks or backs on show can be made now; if not, why not, in words. Made only from a settled fine
   * answer whose wall is on show: blocks or backs laid out, every piece sliding off (none stuck, none waiting). */
  function makeState(): { ready: true; kind: 'blocks' | 'backs'; pieces: number; doubt: { piece: number; words: string }[]; key: string } | { ready: false; why: string } {
    if (making) return { ready: false, why: 'the blocks are being made' };
    if (!enabled || !available) return { ready: false, why: 'Matrix is off' };
    if (!wallOn() || !(explodeNow() > 0)) return { ready: false, why: 'tick Wall and move Explode to the right first, to see what will be made' };
    if (!result || result.pass !== 'fine' || running || wantedSignature !== shownSignature || turning() || stroke || failure) return { ready: false, why: 'it waits for the fine check' };
    const arrangement = shown(), walls = wallsShown(arrangement);
    // (Nor a wall laid out otherwise than one asked for now would be: the backs for the Mother tick with it off, or
    // another joggle.)
    if (!arrangement || !walls || backsStale(walls) || (!motherOn() && spareBacks(walls)) || joggleStale(walls, false)) return { ready: false, why: 'it waits for the wall' };
    if (walls.blocks && !walls.blocks.made) return { ready: false, why: 'the two pieces are shells, not blocks' };
    if (walls.backs && !walls.backs.made) return { ready: false, why: 'the form is too large for backs' };
    if (!walls.blocks && !walls.backs) return { ready: false, why: 'there are no blocks or backs on show' };
    const stays = walls.shells.findIndex(shell => !shell);
    if (stays >= 0) return { ready: false, why: `piece ${stays + 1} stays on the form` };
    const doubt: { piece: number; words: string }[] = [];
    for (let k = 0; k < walls.shells.length; k++) if (walls.why[k]) doubt.push({ piece: k, words: doubtWords(walls.why[k]) });
    return { ready: true, kind: walls.blocks ? 'blocks' : 'backs', pieces: arrangement.pieces, doubt, key: `${shownSignature}#${effective()}#${buttonsKey(buttonsNow())}` };
  }
  /** For Make blocks' set with the mother mould's halves (docs/matrix-mother.md, step 5): `cut`, the mother mould they
   * were kept from, made at `scale` (the mould's size at the press). What has changed since that would make them other
   * than the halves on show, in words: the Mother tick unticked, or Stats' size basis changed where the halves would be
   * cut otherwise at the size it gives now (`motherResplit`: in sections, or no longer on the bed). '' where nothing
   * has, and for a set without halves (`cut` null). A size change that cuts nothing otherwise is no reason: the set is
   * kept at the press's size, as cut and checked (pick 51, changed on review). */
  function halvesStale(cut: MatrixMother | null | undefined, scale: number): string {
    if (!cut) return '';
    if (!motherOn()) return 'the Mother tick was unticked';
    const now = mouldScaleNow();
    return Math.abs(now - scale) > 1e-9 && motherResplit(cut, now) ? 'Stats\' size basis changed' : '';
  }
  /** What Make blocks' set is made as, beyond the form and the pulls: the pieces on show (which of the answer's
   * arrangements the pieces slider gives, and how many pieces it has: a move of the slider that shows the same ones is
   * no change), the buttons' and the joggle's sizes, and the Wall and Mother ticks, as at the press. */
  type MadeAs = { kind: 'blocks' | 'backs'; shown: string; buttons: string; joggle: string; wall: boolean; mother: boolean };
  const madeAsNow = (kind: MadeAs['kind']): MadeAs => ({ kind, shown: result ? `${result.arrangements.indexOf(shown()!)}:${shown()?.pieces ?? 0}` : '', buttons: buttonsKey(buttonsNow()), joggle: joggleKey(joggleNow()), wall: wallOn(), mother: motherOn() });
  /** What has changed since a set was pressed for (`madeAsNow` then) that the blocks on show now would be made
   * otherwise for, in words ("the pieces changed"), or '' where nothing has. */
  function madeUnlike(as: MadeAs): string {
    const now = madeAsNow(as.kind);
    if (now.wall !== as.wall) return 'the Wall tick changed';
    if (now.mother !== as.mother) return 'the Mother tick changed';
    if (now.shown !== as.shown) return 'the pieces changed';
    if (as.kind === 'backs' && now.buttons !== as.buttons) return 'the buttons\' sizes changed';
    if (now.joggle !== as.joggle) return 'the joggle\'s sizes changed';
    return '';
  }
  function syncMake() {
    const button = options.makeButton;
    if (!button) return;
    const state = makeState();
    // (Kept while the blocks are being made, reading Cancel, though Wall be unticked meanwhile.)
    button.hidden = !wallOn() && !making;
    button.textContent = making ? 'Cancel' : 'Make blocks';
    button.disabled = !making && !state.ready;
    button.title = making ? `Making the blocks (${making.done} of ${making.total} made): press to stop; nothing is added`
      : state.ready ? `Makes each ${state.kind === 'blocks' ? `block${motherOn() ? ' (with its clamp lugs and its share of the pour opening\'s spare, as Mother shows them)' : ''}` : `piece with its back${motherOn() ? ' (and its share of the pour opening\'s spare, as Mother shows it), and each half of the mother mould (each section of it),' : ''}`} a solid of its own in the Scene list, at the mould's size, closed and checked for printing; the form stays as it is. One Undo takes them away`
        : `Make blocks: ${state.why}`;
    options.line.dataset.make = making ? `making:${making.done}/${making.total}` : state.ready ? 'ready' : '';
  }

  return {
    get enabled() { return enabled; },
    /** Make blocks: whether the blocks or backs on show can be made now (`ready`, with the pieces in doubt and why),
     * or why not. */
    makeState,
    /** Whether the blocks are being made. */
    get making() { return !!making; },
    /** Makes the blocks or backs on show as kept solids, on Matrix's worker: the same fine check as the one on show,
     * asked once more with Make blocks (matrix-make.ts). `progress` is told the pieces made of all. Resolves with
     * what was made (or why nothing was), with each piece's pull and the mould's size over the model's at the press
     * (with the Mother tick, pieces with backs bring the mother mould's halves, cut for the printer at that size);
     * rejects as an AbortError if it was cancelled or the form changed meanwhile. */
    async make(progress?: (done: number, total: number) => void): Promise<{ made: MatrixMade; pulls: number[]; pieces: number; signature: string; scale: number; cut: MatrixMother | null; as: MadeAs }> {
      const state = makeState(), form = options.form();
      if (!state.ready) throw new Error(state.why);
      if (!form) throw new Error('there is no form');
      const signature = shownSignature, pins = options.pins(), asked = shown()!, press = ++presses;
      // (Whether two blocks are made with their clamp lugs, and either kind with the pour opening's spare carved in, is
      // fixed at the press, as the Mother tick then stands.)
      const lugs = state.kind === 'blocks' && motherOn(), spare = motherOn();
      // (And, for pieces with backs, the mother mould's halves kept with them, split at the mould's size Stats gives now:
      // docs/matrix-mother.md, step 5.)
      const mother = state.kind === 'backs' && spare, scale = mouldScaleNow(), as = madeAsNow(state.kind);
      making = { signature, done: 0, total: state.pieces, press, lugs, spare }; madeStale = ''; sync();
      const mine = () => making?.press === press;
      try {
        const buffers = await options.runner.run({ objects: form.objects, settings: form.settings, indexed: false, quality: 'export',
          matrix: { pass: 'fine', millimetre: options.millimetre(), ...(hasPins(pins) ? { pins } : {}), ...(finer() ? { detail: 'fine' as const } : {}),
            solids: true, ...(budget !== null ? { shown: budget } : {}), ...(seamsOn() ? { seams: true } : {}),
            patches: true, walls: true, joggle: joggleNow(), ...(options.buttons ? { buttons: buttonSizes(options.buttons()) } : {}), make: true, ...(lugs ? { lugs: true } : {}), ...(spare ? { spare: true } : {}), ...(mother ? { mother: true, motherScale: scale } : {}) } }, 'matrix-make',
        // (Only while this press is the one under way: a word from a press already stopped is let go.)
        (done, total) => { if (!mine()) return; making!.done = done; making!.total = total; syncMake(); progress?.(done, total); });
        if (!mine()) throw Object.assign(new Error(madeStale || 'Make blocks was stopped'), { name: 'AbortError' });
        const found = buffers.find(buffer => buffer.id === MATRIX_RESULT)?.matrix;
        if (!found?.made) throw new Error('the worker returned no blocks');
        // (The form or a pull changed while they were made: they would not be the blocks on show.)
        if (signatureNow() !== signature || !enabled) throw Object.assign(new Error('the form changed while the blocks were made'), { name: 'AbortError' });
        // (The Wall tick, the pieces slider, or the buttons' or the joggle's sizes changed meanwhile: they would not be the
        // blocks on show either. A change of the Mother tick is said below, with what it changes.)
        const unlike = madeUnlike(as);
        if (unlike && unlike !== 'the Mother tick changed') throw Object.assign(new Error(`${unlike} while the blocks were made`), { name: 'AbortError' });
        // (The Mother tick changed meanwhile: they would not be the blocks on show, with or without their lugs.)
        if (spare !== motherOn()) throw new Error(`the Mother tick changed while the blocks were made, so they are ${spare ? 'with' : 'without'} ${state.kind === 'blocks' ? 'their clamp lugs and ' : ''}the pour opening's spare${state.kind === 'backs' ? ' and the mother mould\'s halves' : ''}, unlike the ${state.kind === 'blocks' ? 'blocks' : 'pieces'} on show: press again`);
        const checked = found.arrangements.find(each => each.walls) ?? null;
        if (!checked || checked.pieces !== asked.pieces || checked.pulls.some((value, n) => Math.abs(value - asked.pulls[n]) > 1e-6)) throw new Error('the check came out otherwise this time: press again');
        // (Stats' size basis changed meanwhile: refused only where the halves kept would be cut otherwise at the size it
        // gives now; otherwise the set is kept at the press's size, the size they were cut and checked for (pick 51).)
        const cut = 'refused' in found.made || !found.made.mother || !('sections' in found.made.mother) ? null : checked.walls?.mother ?? null;
        const recut = halvesStale(cut, scale);
        if (recut) throw new Error(`${recut} while the blocks were made, so the mother mould's halves were cut for the printer at the other size: press again`);
        return { made: found.made, pulls: checked.pulls.slice(), pieces: checked.pieces, signature, scale, cut, as };
      } catch (error) {
        // (Stopped by the page because the form changed: said as that, not as a press of Cancel.)
        if (error instanceof Error && error.name === 'AbortError' && madeStale && !error.message.includes('changed')) throw Object.assign(new Error(madeStale), { name: 'AbortError' });
        throw error;
      } finally { if (mine()) { making = null; sync(); } }
    },
    /** Whether the answer the blocks were made from (`make`'s `signature`) is still the one on show: the form and the
     * pulls as they were. */
    stillShows(signature: string) { return enabled && signatureNow() === signature; },
    /** For a set made (`make`'s `as`): what changed since the press beyond the form and the pulls that the blocks on show
     * would now be made otherwise for, in words ("the pieces changed", "the Wall tick changed"), or ''. */
    madeUnlike,
    /** For a set with the mother mould's halves (`make`'s `cut`, made at `scale`): what changed since that keeps them
     * from being added, in words ("the Mother tick was unticked", "Stats' size basis changed"), or ''. */
    halvesStale,
    /** Stops Make blocks under way: nothing is added. */
    cancelMake() { if (making) { madeStale = ''; options.runner.abandon?.('matrix-make'); making = null; sync(); } },
    /** Whether the GPU display draws the form (Matrix colours only that), and why not where it is off for the session. */
    setAvailable(on: boolean, why?: string) {
      if (available !== on) { available = on; unavailableWhy = why; if (!on) { endDrag(false); endStroke(false); brush.visible = false; } sync(); }
      else if (unavailableWhy !== why) { unavailableWhy = why; sync(); }
    },
    setEnabled(on: boolean) {
      enabled = on; watch(on);
      if (!on) {
        endDrag(false); endStroke(false); fresh = null; forget();
        // (The brush and the pen are put away with it.)
        painting = false; seaming = false; merging = false; brush.visible = false;
        if (canvas.style.cursor === 'grab') canvas.style.cursor = '';
        if (timer) clearTimeout(timer);
        timer = null; options.runner.cancel?.('matrix'); options.runner.dispose?.(); running = null; wantedSignature = '';
      }
      sync(); options.invalidate();
    },
    /** Called each frame the scene is drawn: schedules a rough pass after an edit. */
    observe() {
      // (Not while the GPU display is off: nothing would show what it found.)
      // (Nor while an arrow is turned: the drag asks for its own checks, and the form cannot change under it.)
      if (!enabled || !available || turning() || stroke) return;
      // What was set on a shape that has since been moved, turned or scaled goes with it (no undo step of its
      // own: it belongs to the edit that moved the shape, and is done again if that edit is redone).
      // (Once the edit is let go: nothing shows the paint moving while a shape is dragged, and the checks wait for the release too.)
      // (A pull that went with its shape: the pulls after it move down one, on screen at once and in the answers still
      // to come, as after a merge; so the piece singled out, a pull just taken up and Best pull's stay the ones they were.)
      if (options.place && holds(options.pins()) && options.idle()) {
        const pins = options.pins(), gone: number[] = [], now = carried(pins, options.place, gone);
        if (now !== pins) { setPins(now); if (gone.length) { removed(gone); shownArrangement = -1; show(); } }
      }
      // Marks a fine answer found off the form go, with nothing being drawn: no undo step of their own (an Undo of
      // the edit that left them brings the form back, and its marks with it). The form is checked again without them.
      if (sweep && !stroke && !drag && options.idle()) { sweep = false; const pins = withoutStrays(); if (pins) { setPins(pins); changed(); return; } }
      const signature = signatureNow();
      // (Nothing to check still, but why has changed since the line said it, as when shapes isolated out of view are
      // hidden as well, or deleted: the form is none either way, so nothing is checked, and the line is said again.)
      // (Compared in words: a Cage's words change while the form stays none, as when the cage helper falls into trouble.)
      if (signature === wantedSignature) { if (empty && unseenSaid(options.outOfView?.() ?? '') !== unseen) sync(); return; }
      wantedSignature = signature;
      if (shading.pieces) shading.pieces.stale = signature !== shownSignature;
      // An edit has begun: a fine check of the form as it was is given up at
      // once, so its worker and helpers leave the cores to the editing.
      if (running === 'fine') giveUpFine();
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; void run('rough'); }, result ? SETTLE_MS : 0);
      sync();
    },
    /** Detail was changed on the bar: the fine check is done again at the new fineness, straight away. (No rough
     * check first: it is the same at either Detail, and would only swap the picture for a coarser one on the way.
     * The picture on show stays, marked as being updated, until the new answer lands. With an edit still waiting
     * for its own checks, or nothing shown yet, those checks ask for the new Detail when their turn comes.) */
    detailChanged() {
      if (!enabled || !available || turning() || stroke || timer || !result || wantedSignature !== shownSignature) return;
      const signature = signatureNow();
      if (signature === wantedSignature) return;
      wantedSignature = signature;
      if (shading.pieces) shading.pieces.stale = true;
      if (running === 'fine') giveUpFine();
      if (!running) void run('fine');
      sync(); options.invalidate();
    },
    /** The Seams tick was changed on the bar. Ticked: the ribbons of the answer on show appear at once if it has
     * them; if not, the fine check is done once more for them (the picture stays meanwhile), or the checks already
     * waiting bring them. Unticked: the ribbons go, and nothing more is worked out for them. */
    seamsChanged() {
      if (!enabled) return;
      checkSeams();
      sync(); options.invalidate();
    },
    /** A size of the joggle was changed on the bar: the waves of the answer on show are laid again and its
     * ribbons drawn again, at once; no check is asked for. With the Wall tick on and walls on show, those walls were
     * built with the old sizes (the land and waves on their seam sides, a block's back set off by them): given up and
     * the fine check asked once more for them, at the new sizes, as a change of the buttons' sizes does. */
    joggleChanged() {
      if (!enabled) return;
      if (result && wallOn() && explodeNow() > 0) {
        let dropped = false;
        for (const each of result.arrangements) if (each.walls && joggleStale(each.walls, false)) { delete each.walls; wallsAsked.delete(each); dropped = true; }
        if (dropped) { clearShells(); checkPatches(); }
      }
      sync(); options.invalidate();
    },
    /** The Explode slider was moved on the bar. Off its rest: the pieces of the answer on show slide to where it
     * puts them, at once if the answer carries their patches; if not, the fine check is done once more for them
     * (the picture stays meanwhile, and the line says so). Back at rest: the patches are put away and given up. */
    explodeChanged() {
      if (!enabled) return;
      checkPatches();
      sync(); options.invalidate();
    },
    /** What the model's size stands for was changed in Stats (fired or wet): the line, which says the mother mould's
     * size at the mould's size, is said again. With the Mother tick on, a mother mould whose halves were cut into
     * sections for the printer at the other size, or would no longer lie on its bed at this one (docs/matrix-mother.md,
     * step 4, picks 17 and 46), is asked for again at this size (the whole fine check once more, as the Mother tick
     * does); otherwise nothing is asked. */
    sizeChanged() {
      if (!enabled) return;
      if (result && motherOn()) {
        const scale = mouldScaleNow();
        let dropped = false;
        for (const each of result.arrangements) if (motherResplit(each.walls?.mother, scale)) { delete each.walls; wallsAsked.delete(each); dropped = true; }
        if (dropped) checkPatches();
      }
      sync(); options.invalidate();
    },
    /** The Wall tick was changed on the bar. On, with the slider off its rest: the shells of the answer on show
     * appear if it carries them; if not, the fine check is done once more for them. Off: the shells go and are
     * given up, and the pieces are skins again. */
    wallChanged() {
      if (!enabled) return;
      if (!wallOn() && result) { for (const each of result.arrangements) { delete each.walls; wallsAsked.delete(each); } clearShells(); }
      // (The Mother tick, beside Wall, calls here too. Ticked: where the answer needs no check (two pieces, backs
      // refused) it is given at once; a wall on show without the halves is asked for again with them (the worker keeps
      // nothing of a check, so the whole fine check runs once more), as is one still on its way. Unticked: the halves
      // are put away; backs laid out for it (their buttons kept clear of the pour opening) are given up and asked for
      // again without it, the buttons then the wall's alone (pick 30), as Make blocks would make them. Two blocks are
      // the same either way: their wall is kept, so ticking again asks nothing.)
      else if (result && motherOn()) for (const each of result.arrangements) {
        motherHere(each.walls);
        if (each.walls && (!each.walls.mother || spareMissing(each.walls))) { delete each.walls; wallsAsked.delete(each); }
      }
      else if (result) {
        clearMother();
        let dropped = false;
        for (const each of result.arrangements) if (spareBacks(each.walls)) { delete each.walls; wallsAsked.delete(each); dropped = true; }
        if (dropped) clearShells();
      }
      checkPatches();
      sync(); options.invalidate();
    },
    /** A size of the buttons was changed beside the Wall tick. Backs on show (three pieces or more) are given up and
     * the fine check is asked once more for them, at the new size; nothing else changes. */
    buttonsChanged() {
      if (!enabled || !result) return;
      let dropped = false;
      for (const each of result.arrangements) if (each.walls?.backs) { delete each.walls; wallsAsked.delete(each); dropped = true; }
      if (dropped) clearShells();
      checkPatches();
      sync(); options.invalidate();
    },
    /** The turned pulls were set from outside (an undo, or a project opened): shown and checked again. */
    pinsChanged(opened = false) {
      letGo(); stroke = null; trailing = null; returned = null; merging = false; notice = '';
      showTrace();
      // (Another project: the pen is put away.)
      if (opened) { seaming = false; brush.visible = false; }
      // (Another project's pulls are as they were saved.)
      if (opened) best = [];
      // (An undo that brings back or takes away a pull among the others: which is which now.)
      const before = lastPins;
      lastPins = options.pins();
      if (!opened) renumbered(before, lastPins);
      // Best pull: an Undo of the press leaves nothing to aim; a Redo of it asks again, as the press did. An Undo of
      // something done while a round was on, which leaves its pull following its paint, leaves the round on: it ends
      // with the fine answer, as it would have. (Pins the round was on with: its pull plays the part it played in
      // them, though an Undo or a Propose again took it away meanwhile. A pull that followed its paint before Best pull
      // was first pressed for it: following after an Undo, it may be as the project had it, and goes on so. Its round
      // is on again only with pins it was on with, the press's own among them.)
      const now = pullsKey(lastPins);
      for (const round of best) {
        const was = round.armed, again = now === round.key, played = again ? round.at : round.seen.get(now);
        if (played !== undefined) round.role = played;
        round.armed = (played !== undefined || !round.followed) && round.role >= 2 && !!lastPins.pieces[round.role - 2]?.follows;
        if (round.armed && (again || !was)) round.moved = false;
      }
      noted();
      // (An undo that leaves a pull just taken up in place, as of one dab of several, leaves it fresh: no answer knows of it yet.)
      if (opened || !fresh || fresh.role - 2 >= options.pins().pieces.length) { givenBack(); fresh = null; }
      // (Another project: its pieces are not this one's.)
      if (opened) forget();
      shownArrangement = -1; show(); sync(); options.invalidate();
    },
    /** Whether an arrow is being dragged. */
    get dragging() { return !!drag || !!stroke; },
    /** For Stats while it is on: what the last checks took, or null. */
    readout(): string | null {
      if (!enabled) return null;
      const one = (pass: 'rough' | 'fine') => {
        const t = took[pass];
        return t ? `${pass} ${(t.ms / 1000).toFixed(2)} s${t.helpers ? ` with ${t.helpers} helper${t.helpers === 1 ? '' : 's'}` : ''} (${t.points.toLocaleString('en-GB')} points${t.detail === 'fine' ? ', Detail: Fine' : ''})` : '';
      };
      // ("checking…" while a check is due or under way: none is made with the GPU display off, nor after one failed.)
      return [one('rough'), one('fine')].filter(Boolean).join(' · ') || (running !== null || timer !== null ? 'checking…' : null);
    },
    /** What the display draws while it is on, or null. */
    shading(): AnalysisShading | null { return enabled && available && shading.pieces ? shading : null; },
    dispose() {
      window.removeEventListener('pointerdown', onDown, true); window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true); window.removeEventListener('pointercancel', onUp, true); window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onBlur); canvas.removeEventListener('lostpointercapture', onLost); window.removeEventListener('keydown', onEscape);
      watch(false); if (timer) clearTimeout(timer); options.runner.dispose?.(); texture?.dispose(); clearArrows(); options.scene.remove(arrows);
      options.scene.remove(brush); brush.geometry.dispose(); (brush.material as THREE.Material).dispose();
      options.scene.remove(strays); strays.geometry.dispose(); (strays.material as THREE.Material).dispose();
      clearExploded(); options.scene.remove(exploded); tileMaterial.dispose();
      options.scene.remove(ribbons); ribbons.geometry.dispose(); (ribbons.material as THREE.Material).dispose();
      clearSeams(); options.scene.remove(seamLines); seamMaterial.dispose(); options.scene.remove(trace); trace.geometry.dispose(); (trace.material as THREE.Material).dispose();
    },
  };
}
