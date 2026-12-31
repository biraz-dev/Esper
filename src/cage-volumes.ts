import { Box3, Vector3, type Mesh } from 'three';
import type { CageBuilt } from './cage-build';
import { cageTriesAgain } from './cage-fetch';
import type { CageModel } from './cage-module';
import type { CageRecord } from './cage-record';
import type { CageEdit, CageEdited, CageSlide } from './cage-tools';
import { CAGE_MM_PER_UNIT, isCage } from './grid-shape';
import { cageForm } from './cage-fields';
import { CAGE_DETAIL_UNNAMED, CAGE_DRAG_DETAIL, cageDetailLevel, cageDetailOfFactor, type CageDetailId, type CageDetailLevel } from './volume-quality';

// Each Cage's grid on the page (docs/cage-in-esper.md): made by the cage helper
// from the Cage's record (cage-client.ts, cage-build.ts), and kept under the
// record's content, so that copies of a Cage, and a Cage undone to a record it
// had, share the grid made for it, and with it their display's textures (one
// converted-mesh slot of a drawn form's: grid-slots.ts). A new Cage takes no part in
// the scene until its grid has come, as a hidden shape takes none
// (object-visibility.ts). A Cage whose record has changed (its Junction
// blend, say) goes on showing the grid it had, under that grid's own key,
// until its new one comes; exports wait for the new one (cagesSettled). A Cage
// waits for the grid it asked for before it asks for another: changed again
// meanwhile, it asks for its newest record only, so nothing queues.
//
// A Cage's Detail (volume-quality.ts CAGE_DETAIL_LEVELS), kept on it beside its
// record (cage-record.ts setCageDetail), makes its grid finer: a grid is kept
// under its record's key and its level, so that two levels never mix, and
// Balanced's under the record's key alone, as before Cages had a Detail. A Cage
// whose level has changed shows the grid it had until the new one comes. An
// Undo, a Redo or an opened project makes each Cage anew (main.ts restoreScene),
// with its id but nothing shown: until its own grid comes, it shows the one a
// Cage of its id showed last, where that is still kept, as a Cage whose record
// has changed shows the grid it had, rather than going until its grid is made
// again. Past
// the limits after a drag (16.8 million samples, 512 a side), or where its
// level fails, the helper builds the finest level below that fits, and says so
// with the grid (CageBuilt `short`); the Cage keeps the level chosen, which
// comes back once a pose allows it. A level chosen in the Inspector is built
// as asked or not at all (cageDetailChanged): if it cannot be, the level is put
// back (setCageGridMaker's `back`), the grid it had still shown.
//
// A cage the engine refuses is refused for good: its reason is kept and said,
// and the Cage takes no part. Trouble in the helper (its engine not fetched,
// say: cage-requests.ts) is no fault of the cage's and is not kept: it is said,
// and the Cage, looked at again, asks again once a wait has passed, a second at
// first and twice as long each time it is in trouble again, to a minute. An
// export asks at once (cagesSettled).
//
// While a Cage's points are dragged (cage-handles.ts), the drag chain of the
// note's section 4: each pose is shown by the engine's quicker preview, made
// for the newest pose only, one at a time, at CAGE_DRAG_DETAIL (Balanced,
// whatever the Cage's own), shown by that Cage alone under a key of its own and
// kept by nobody (not among the grids above, nor by the browser:
// isCagePreviewKey); at release the last pose's settled grid is asked for, at
// the Cage's own level, the last preview shown until it comes.
//
// For Stats' Cages line (main-stats.ts cagesReadout), this file keeps what each
// Cage showed and did last, by its id (Undo makes its mesh afresh under the same
// id): the samples of the settled grid it showed last and the cage helper's time
// to make that grid, and its last drag's new forms drawn (cageDrawn), over the
// time the form on screen was behind the hand. And of the page: the Cage dragged
// last, and the memory the cage helper holds, as its last grid said.

/** How a grid is asked for (cage-requests.ts, cage-build.ts): at a level's factor; `exact`, at that level or not at
 * all (a level chosen in the Inspector), where otherwise a level past the limits, or one that fails, gives way to the
 * finest below that fits; `owner`, the Cage asking, whose settle not yet begun gives way to a newer pose of it. */
export type CageAsk = { factor: number; exact?: boolean; owner?: string };
/** What makes Cages' grids: the cage helper on the page (cage-client.ts), the helper's own work in tests. `tidy`: the
 * page's Cages have changed (cagesChanged), where the maker keeps something for them (cage-requests.ts). */
export type CageGridMaker = { build(model: CageModel, pixel?: number, ask?: CageAsk): Promise<CageBuilt> | CageBuilt; tidy?(): void;
  /** A cage after a structural edit (cage-tools.ts), where the maker has the lab's functions. */
  edit?(model: CageModel, edit: CageEdit): Promise<CageEdited | CageSlide> | CageEdited | CageSlide };
/** A Cage's grid as it is drawn, meshed and exported, and the key it is kept under (its record's and its level's). */
export type CageShown = { key: string; built: CageBuilt };
/** `used`: when it was last asked for, by a count (the least recently used make way first). */
type Entry = { built?: CageBuilt; failure?: string; coming?: Promise<CageBuilt>; used: number };
/** A level chosen in the Inspector that could not be made: `mesh` is to go back `from` the level it is at (`to`), for
 * `why`; `token`, the host's own, as it gave it (cageDetailChanged). Answered with the Cages whose levels went back, the
 * others chosen in the same step among them (without an answer: `mesh` alone). */
export type CageDetailPutBack = (back: { mesh: Mesh; from: CageDetailId; to: CageDetailId; why: string; token: unknown }) => readonly Mesh[] | void;

/** The most bytes of grids and triangles kept that no Cage shows (docs/cage-in-esper.md, section 4): a grid a Cage
 * shows is drawn from, and is kept whatever its size. 256 MiB, the plan's fallback from 128 for an Undo through ten
 * drags at Extra fine (stage 1c), which at 128 MiB found the grids of its last steps made way for: seven of the Rounded
 * box's 18.2 MiB grids were kept, and ten are now. */
const LIMIT = 256 * 1024 * 1024;
const entries = new Map<string, Entry>(), keys = new WeakMap<object, string>(), last = new WeakMap<Mesh, CageShown>();
let clock = 0, maker: CageGridMaker | undefined, told: (failure?: string, again?: boolean, preview?: boolean, nothingCame?: boolean, owner?: string) => void = () => {};
let putBack: CageDetailPutBack = () => {};
/** What is told as the page's Cages change (setCageGridMaker's `changed`, cagesChanged). */
let pageCagesChanged: () => void = () => {};
/** How many Cages' grids have come, been refused for good, or failed for the helper's trouble, and how often the page
 * was told to look again (cageGridsCame). */
let came = 0;
/** How many Cages' grids have come, been refused for good, or failed for the helper's trouble, this session, and how
 * often the page was told to look again (lookAgain). A Cage's
 * grid comes from the cage helper with nothing in the Cage's settings changing (after it is added, its Detail changed, or
 * its pose let go), so what is meshed from Cages looks again as this changes (progressive-sdf.ts): without it, an added
 * Cage was not meshed, with meshes drawn, until Undo then Redo made the scene's objects anew (track P's fault (b), 21
 * December); and one in the helper's trouble, meshed for a linked copy, was not meshed as it goes on being drawn. */
export const cageGridsCame = (): number => came;

/** A Cage's last drag, or the one under way, as Stats is told of it: the new forms drawn while the form on screen was
 * behind the hand, and for how many milliseconds it was (cageDrawn); and the cage helper's milliseconds for the poses
 * it answered, and how many it answered (some of them never drawn). */
export type CageDragFigures = { forms: number; ms: number; helperMs: number; answered: number };
/** A drag's count, on the page's clock: the milliseconds the form on screen was behind the hand until it last caught
 * up (`behind`), since when it has been behind now (`owed`, none while it shows the hand's newest pose), and when the
 * last new form was drawn (`to`). */
type DragCount = Omit<CageDragFigures, 'ms'> & { behind: number; owed?: number; to?: number };
/** What each Cage showed and did last, for Stats, by its id: the samples of the settled grid it showed last, the
 * helper's milliseconds for that grid and the factor of the level it was made at, and its last drag. Those of the
 * FIGURES_KEPT Cages written to last are kept. */
const figures = new Map<string, { samples?: number; ms?: number; factor?: number; drag?: DragCount }>(), FIGURES_KEPT = 64;
/** The id of the Cage dragged last, and the bytes the cage helper's two memories held, as its last grid said. */
let draggedLast: string | undefined, helperMemory: CageBuilt['memory'] | undefined;

/** Where Cages' grids are made from now on (none: nowhere), and what is told when one comes, or could not be made:
 * why, and whether it is to be asked for again (`again`: the helper was in trouble, not the cage; `owner`, then: the id
 * of the Cage that asked, where one did, cageShown). `preview`: what came is a drag's preview, shown while the points
 * are dragged, not a grid made for good. `nothingCame`: nothing came, the page is only to be drawn again (lookAgain).
 * And what puts back a level chosen in the Inspector that could not be made
 * (`back`), and the page's timer (`later`), which wakes a Cage in the helper's trouble at the end of its wait (none
 * given, as in the Node tests: none woken). And what is told as the page's Cages change (`changed`, cagesChanged): the
 * page's footer, whose words on the helper's trouble go with the Cages they speak of (cage-fetch.ts cageTeller). */
export function setCageGridMaker(next: CageGridMaker | undefined, onChange: (failure?: string, again?: boolean, preview?: boolean, nothingCame?: boolean, owner?: string) => void = () => {},
  back: CageDetailPutBack = () => {}, later?: (run: () => void, ms: number) => () => void, changed: () => void = () => {}) {
  maker = next; told = onChange; putBack = back; helperMemory = undefined; wake = later; pageCagesChanged = changed; calmAll();
}
/** Forgets every grid made, and what Stats is told of them (for tests). */
export function clearCageGrids() {
  entries.clear(); troubled.clear(); showing.clear(); shownById.clear(); figures.clear(); draggedLast = undefined; helperMemory = undefined;
  calmAll(); holds.clear();
}

/** The name of an error that is the cage helper's trouble, not the cage's: kept by nobody, asked again. */
export const CAGE_HELPER_TROUBLE = 'CageHelperTrouble';
/** Trouble in the cage helper, said as `message` (cage-requests.ts). */
export const cageHelperTrouble = (message: string): Error => Object.assign(new Error(message), { name: CAGE_HELPER_TROUBLE });
const inTrouble = (error: unknown) => error instanceof Error && error.name === CAGE_HELPER_TROUBLE;
/** The name of the error a settle not yet begun is dropped with, overtaken by a newer pose of its own Cage
 * (cage-requests.ts): no fault of anyone's, kept by nobody, and asked for again when it is wanted. */
export const CAGE_OVERTAKEN = 'CageOvertaken';
export const cageOvertaken = (): Error => Object.assign(new Error('A newer pose of this Cage came first.'), { name: CAGE_OVERTAKEN });
const overtaken = (error: unknown) => error instanceof Error && error.name === CAGE_OVERTAKEN;
/** The name of the error a level chosen in the Inspector is refused with, its grid not made (requested, `exact`), in the
 * helper's own words: the level is put back (cageShown), and an export waiting takes the Cage at the level it goes back
 * to (cagesSettled). */
const CAGE_LEVEL_REFUSED = 'CageLevelRefused';
const refusedLevel = (error: unknown) => error instanceof Error && error.name === CAGE_LEVEL_REFUSED;

/** What makes Cages' grids, itself made by `load` when the first grid is asked for: the Cage's code is fetched then, not
 * as the page opens (main.ts; docs/cage-in-esper.md, stage 1c). Until it has come, a Cage is still being made, as
 * while the helper makes its grid, and waited for alike; two Cages asking at once share the one fetch. Could it not be
 * made (its code not fetched: Esper updated since the page opened, say), that is the helper's trouble, said as
 * `words(error)` (worked out, it may be, by reading the page afresh: cage-fetch.ts cageCodeFailed), and not kept: the
 * grid is asked for again after the wait such trouble earns (`requested`), and `load` is tried again. A grid the maker
 * itself refuses stays the cage's refusal, as without the wait for the code. */
export function lazyCageGridMaker(load: () => Promise<CageGridMaker>, words: (error: unknown) => string | Promise<string>): CageGridMaker {
  let made: Promise<CageGridMaker> | undefined;
  // (The words are worked out before the code may be fetched again: Cages that ask meanwhile share them, and the fetch.)
  const coming = () => made ??= load().catch(async error => {
    const said = await Promise.resolve().then(() => words(error)).catch(() => reason(error));
    made = undefined; throw cageHelperTrouble(said);
  });
  return {
    build: (...asked) => coming().then(maker => maker.build(...asked)),
    // (An edit is asked of a Cage on show, whose grid has come: the code is here, or is fetched as for a grid.)
    edit: (...asked) => coming().then(maker => { if (!maker.edit) throw new Error('The Cage\'s tools are not here.'); return maker.edit(...asked); }),
    // (Only where the code has come, or is coming: it is never fetched for this.)
    tidy: () => { made?.then(maker => maker.tidy?.(), () => {}); },
  };
}
/** The page's Cages have changed: a Detail chosen (cageDetailChanged), a Cage deleted, or the scene's objects made anew
 * by Undo, Redo, an opened project or a new scene (main.ts). The cage helper, grown too large, is let go at the next
 * quiet moment where no Cage is at Extra fine (none started in its place where no Cage is left): such a change may ask
 * it for nothing, the grids wanted being kept, so no settle would come to begin that moment (cage-requests.ts). And the
 * page is told (setCageGridMaker's `changed`): what its footer says of the helper's trouble goes once it is true of no
 * Cage of the scene. */
export function cagesChanged() { maker?.tidy?.(); pageCagesChanged(); }
/** `record` after a structural edit (cage-tools.ts), asked of the cage helper: the lab's own Extrude, Inset or Loop cut.
 * Refused in the lab's words where it refuses, and in the helper's where the helper is in trouble. */
export async function cageEdited(record: CageRecord, edit: Exclude<CageEdit, { kind: 'slide' }>): Promise<CageEdited> {
  if (!maker?.edit) throw new Error('The Cage\'s tools are not here.');
  const edited = await maker.edit(structuredClone(record) as unknown as CageModel, edit);
  if (!('model' in edited)) throw new Error('The Cage\'s tools gave no cage back.');
  return edited;
}
/** The rails the loop through `edges` of `record` slides along, and the edges of that loop (cage-tools.ts, Slide):
 * asked of the cage helper once, as a slide begins; with `twins` (Symmetry, every point's twin) its twin's too. Refused
 * as an edit is. */
export async function cageSlide(record: CageRecord, edges: number[][], twins?: number[]): Promise<CageSlide> {
  if (!maker?.edit) throw new Error('The Cage\'s tools are not here.');
  const planned = await maker.edit(structuredClone(record) as unknown as CageModel, { kind: 'slide', edges, ...(twins ? { twins } : {}) });
  if (!('rails' in planned)) throw new Error('The Cage\'s tools gave no rails back.');
  return planned;
}
/** The first wait before a Cage whose helper was in trouble asks again, and the longest, in milliseconds. */
const FIRST_WAIT = 1000, LONGEST_WAIT = 60_000;
/** For each key whose grid did not come for the helper's trouble: when it may be asked for again, the wait, and what the
 * trouble was, last. */
const troubled = new Map<string, { after: number; wait: number; why: string }>();
/** The page's timer (setCageGridMaker's `later`), and for each key in the helper's trouble the wake under way, to be
 * called off. */
let wake: ((run: () => void, ms: number) => () => void) | undefined;
const wakes = new Map<string, () => void>();
/** Calls off the wake under way for `key`, where there is one. */
function calm(key: string) { wakes.get(key)?.(); wakes.delete(key); }
function calmAll() { for (const off of wakes.values()) off(); wakes.clear(); }
/** The page told with nothing come, only to be drawn again (main.ts), so that its Cages look again: at the end of a
 * Cage's wait in the helper's trouble, as the network comes back, or once a level chosen in the Inspector has been
 * refused and put back (cageShown). No
 * form came, so nothing said of the helper's trouble is taken back (cage-fetch.ts cageTeller): told as a form that
 * came, with no Cage left in that trouble (the one in it deleted, say), the page said the helper had made its form after
 * all (the helper verifier of 22 December). Counted, so that the meshing looks again too (cageGridsCame): a Cage that
 * nothing else looks at, hidden with a linked copy of it on show, or drawn as a mesh and not selected, never tried again
 * by itself, though its words promised it (the last look at pull request #14, 24 December). */
function lookAgain() { came++; told(undefined, false, false, true); }
/** At the end of `key`'s wait, in `ms`, one redraw (lookAgain), in which a Cage still in the helper's trouble, looked
 * at, asks for its grid again: so a Cage tries again by itself, though nothing else on the page changes (the final
 * review of 22 December, walk finding 2). One timer for each wait, none while nothing is in trouble. A timer run a
 * moment before the page's clock says the wait is over waits that moment. */
function wakeAt(key: string, ms: number) {
  calm(key);
  if (!wake) return;
  wakes.set(key, wake(() => {
    wakes.delete(key);
    const after = troubled.get(key)?.after;
    if (after === undefined) return;
    const left = after - performance.now();
    if (left > 0) wakeAt(key, left); else lookAgain();
  }, ms));
}
/** The network is back (main.ts, the window's 'online'): every Cage waiting out the helper's trouble may ask again at
 * once, in one redraw (lookAgain), its wake called off. Its trouble is kept, and so is what is said of it, until its
 * grid comes; nothing happens where nothing waits. */
export function cagesOnline() {
  const now = performance.now();
  let waiting = false;
  for (const entry of troubled.values()) if (entry.after > now) { entry.after = now; waiting = true; }
  if (!waiting) return;
  calmAll(); lookAgain();
}

/** The key a Cage's record is known by: its content, by two hashes of its text, and its length. A record is never
 * changed in place, only replaced (cage-record.ts), so each is worked out once. */
export function cageKey(record: CageRecord): string {
  let key = keys.get(record);
  if (key) return key;
  // The lab's stored surface (`detail`, and `frozen`), which an Inset or a Loop cut leaves with the cage, runs to
  // hundreds of kilobytes, and a drag makes a new record at every pose that shares both with the last (cage-edit.ts
  // movedCage): each is hashed once, and a pose hashes only the rest. A record with neither has the key it always had.
  const { detail, frozen, ...rest } = record, stored = [detail, frozen].map(part => part === undefined ? '' : storedKey(part));
  key = `cage:${textKey(JSON.stringify(detail === undefined && frozen === undefined ? record : rest))}${stored.some(Boolean) ? `:${stored.join('/')}` : ''}`;
  keys.set(record, key);
  return key;
}
/** Two hashes of a text, and its length. */
function textKey(text: string): string {
  let a = 0x811c9dc5, b = 0x9747b28c;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619); b = Math.imul(b ^ c, 2246822507) ^ (b >>> 15);
  }
  return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}:${text.length}`;
}
/** The key of a stored part of a record (its `detail`, its `frozen`), by its content: worked out once an object, as
 * these are never changed in place either. */
function storedKey(part: object): string {
  let key = keys.get(part);
  if (!key) { key = textKey(JSON.stringify(part)); keys.set(part, key); }
  return key;
}
/** The key a Cage's grid at `level` is kept under: at Balanced its record's alone, as before Cages had a Detail. */
export const cageGridKey = (record: CageRecord, level: CageDetailLevel): string =>
  level.id === CAGE_DETAIL_UNNAMED ? cageKey(record) : `${cageKey(record)}:${level.id}`;

// (The record a Cage's form is made from: its own, with the moves of the soft Fields under it: cage-fields.ts.)
const recordOf = (mesh: Mesh): CageRecord | undefined => isCage(mesh) ? cageForm(mesh) : undefined;
/** A Cage's Detail (cage-record.ts cageDetailOf, which this module cannot reach without a loop of imports). */
const levelOf = (mesh: Mesh): CageDetailLevel => cageDetailLevel(mesh.userData.cageDetail);
const bytesOf = (built: CageBuilt) => built.grid.byteLength + built.triangles.byteLength + (built.points?.byteLength ?? 0) + (built.normals?.byteLength ?? 0)
  + (built.parts ? built.parts.edges.byteLength + built.parts.edgeNormals.byteLength + built.parts.faces.byteLength + built.parts.faceNormals.byteLength : 0)
  + (built.skin ? built.skin.at.byteLength + built.skin.charts.byteLength + built.skin.corners.byteLength : 0);
const reason = (error: unknown) => error instanceof Error ? error.message : String(error);
/** The samples of `built`'s grid, and the cage helper's milliseconds for it, in all (none where a helper did not say). */
const samplesOf = (built: CageBuilt) => built.dims ? built.dims[0] * built.dims[1] * built.dims[2] : undefined;
const msOf = (built: CageBuilt) => built.ms ? Object.values(built.ms).reduce((sum, ms) => sum + ms, 0) : 0;
/** What Stats keeps of `mesh`, to be written to: kept as written last. */
function figuresOf(mesh: Mesh) {
  const kept = figures.get(mesh.uuid) ?? {};
  figures.delete(mesh.uuid); figures.set(mesh.uuid, kept);
  if (figures.size > FIGURES_KEPT) figures.delete(figures.keys().next().value!);
  return kept;
}
/** The helper's memory, as a grid it made says (one used: shown, or kept). */
function heard(built: CageBuilt) { if (built.memory) helperMemory = built.memory; }
/** The cage helper was put away, for its trouble or for a fresh one in its place (cage-requests.ts), and what it held
 * with it: nothing is said of its memory until another has made a grid. */
export function cageHelperGone() { helperMemory = undefined; }

/** For each kept grid's key, the Cages that showed it (cageShown): one a Cage still shows is neither counted against
 * LIMIT nor made way for. (Weakly: a Cage gone from the scene, and so from memory, shows nothing.) */
const showing = new Map<string, Set<WeakRef<Mesh>>>();
/** For each Cage, by its id, the key of the settled grid a mesh of it showed last: keys only, the grids themselves kept
 * or made way for as any other (standIn). */
const shownById = new Map<string, string>();
/** `mesh` shows `now`. */
function show(mesh: Mesh, now: CageShown): CageShown {
  const before = last.get(mesh);
  last.set(mesh, now);
  if (!isCagePreviewKey(now.key)) shownById.set(mesh.uuid, now.key);
  // (A drag's previews are kept by nobody: nothing to count.)
  if (before?.key !== now.key && !isCagePreviewKey(now.key)) {
    let refs = showing.get(now.key);
    if (!refs) showing.set(now.key, refs = new Set());
    refs.add(new WeakRef(mesh));
  }
  return now;
}
/** Whether some Cage still shows the grid kept under `key`. */
function shown(key: string): boolean {
  const refs = showing.get(key);
  if (!refs) return false;
  for (const ref of refs) {
    const mesh = ref.deref();
    if (mesh && last.get(mesh)?.key === key) return true;
    refs.delete(ref);
  }
  showing.delete(key);
  return false;
}

/** Keeps `built` under `key`, the grids no Cage shows that were used longest ago making way while those hold more
 * than LIMIT bytes. */
function keep(key: string, entry: Entry, built: CageBuilt) {
  entry.built = built; delete entry.coming; entry.used = ++clock;
  const unshown = [...entries].filter(([other, kept]) => other !== key && kept.built && !shown(other));
  let held = (shown(key) ? 0 : bytesOf(built)) + unshown.reduce((sum, [, kept]) => sum + bytesOf(kept.built!), 0);
  unshown.sort(([, a], [, b]) => a.used - b.used);
  for (const [other, kept] of unshown) {
    if (held <= LIMIT) break;
    held -= bytesOf(kept.built!); entries.delete(other); showing.delete(other);
  }
}

/** `record`'s grid at `level`: kept, coming, or asked for now (`ask`, how: CageAsk). A settle dropped for a newer pose
 * of its Cage leaves nothing kept, and is asked for again when it is wanted; so does a level chosen in the Inspector
 * that could not be made (refused as CAGE_LEVEL_REFUSED), once it is put back (cageShown), and it is tried again if
 * chosen again. */
function requested(record: CageRecord, level: CageDetailLevel, ask: Omit<CageAsk, 'factor'> = {}): Promise<CageBuilt> {
  const key = cageGridKey(record, level), entry = entries.get(key);
  if (entry?.built) { entry.used = ++clock; return Promise.resolve(entry.built); }
  if (entry?.failure !== undefined) return Promise.reject(new Error(entry.failure));
  if (entry?.coming) return entry.coming;
  if (!maker) return Promise.reject(new Error('Nothing here builds a cage.'));
  const made: Entry = { used: ++clock }, from = maker;
  made.coming = (async () => from.build(structuredClone(record) as unknown as CageModel, 0, { factor: level.factor, ...ask }))().then(built => {
    if (entries.get(key) !== made) return built;
    troubled.delete(key); calm(key); keep(key, made, built); heard(built); came++; told();
    return built;
  }, error => {
    if (entries.get(key) !== made) throw error;
    if (overtaken(error)) entries.delete(key);
    else if (inTrouble(error)) {
      // (Not kept: asked for again once the wait has passed, twice as long as the last. The helper is put away, and
      // what it held with it.)
      const wait = Math.min(LONGEST_WAIT, 2 * (troubled.get(key)?.wait ?? FIRST_WAIT / 2));
      troubled.set(key, { after: performance.now() + wait, wait, why: reason(error) });
      helperMemory = undefined;
      entries.delete(key); came++; told(reason(error), true, false, false, ask.owner);
      // (Woken at the wait's end to try again, where the words said promise it.)
      if (cageTriesAgain(reason(error))) wakeAt(key, wait);
    } else if (ask.exact) {
      // (Left as it is, still coming for whoever looks, and the page is not told from here: whoever asked exactly puts
      // the level back first, then lets this go and has the page look again, cageShown. Told from here, the page looked
      // while the choice still stood, and asked a second time, exactly, for the level that had just been refused. And
      // let go of here, it would be asked for once more, as for any settle, by whatever looked at the Cage before its
      // level is back.)
      throw Object.assign(new Error(reason(error)), { name: CAGE_LEVEL_REFUSED });
    } else { made.failure = reason(error); delete made.coming; came++; told(made.failure); }
    throw error;
  });
  entries.set(key, made);
  return made.coming;
}

type Choice = { from: CageDetailId; to: CageDetailId; token: unknown };
/** Levels chosen in the Inspector whose grids have not come: the level each Cage was at (`from`), the one chosen
 * (`to`) and the host's token. Kept for the Cage itself; the page's meshing's copy of it is asked about by the Cage it
 * stands for (cageShown). */
const changing = new WeakMap<Mesh, Choice>();
/** For a grid asked for exactly and still coming: every Cage its level was chosen for, with that choice, as each looked
 * for it. Cages of one form, a Cage and its duplicate, share a grid, asked for once, and so its refusal: the level goes
 * back for each whose choice still stands (cageShown). */
const choices = new WeakMap<Promise<CageBuilt>, Map<Mesh, Choice>>();
/** Why each Cage's level last went back: why the level chosen for it, or for another in the same step, was not made. */
const wentBack = new WeakMap<Mesh, string>();
/** `mesh`'s level has just been chosen in the Inspector, from `from` (`token`: the host's own, handed back to `back`,
 * setCageGridMaker): its grid at the new level is asked for exactly, the grid it had shown meanwhile. If that grid
 * cannot be made, the level is put back; once it has come, the change stands. */
export function cageDetailChanged(mesh: Mesh, from: CageDetailId, token?: unknown) {
  const level = levelOf(mesh), to = level.id, record = recordOf(mesh);
  if (to === from) changing.delete(mesh); else changing.set(mesh, { from, to, token });
  // (A grid kept under the level chosen may have been built at the level below, a project opened short of memory, say:
  // chosen on purpose, the level is tried afresh, exactly, unless a Cage shows that grid.)
  const key = record && cageGridKey(record, level), kept = key ? entries.get(key)?.built : undefined;
  if (to !== from && key && kept?.short && kept.factor < level.factor && !shown(key)) entries.delete(key);
  cagesChanged();
}

/** A drag of a Cage's points under way: the size of a pixel at its form (the lab's units) its previews are made
 * for, whether one is being made, the record of the last one asked for (made or refused), the last one shown, the key
 * of the last pose seen (the Cage's record's when the drag began), and what Stats is told of it, from its first pose on
 * (`posed`). */
type Drag = { pixel: number; busy: boolean; tried?: CageRecord; shown?: CageShown; seen?: string; count: DragCount; posed?: boolean };
const drags = new WeakMap<Mesh, Drag>();
/** The copies the page's meshing makes of Cages (progressive-sdf.ts, cageCopied), each with the Cage it copies: while
 * that Cage's points are dragged, a copy is shown what the Cage shows, its drag's newest preview, rather than asking for
 * each pose's settled grid at the Cage's own level (cageShown), and so it is in the helper's trouble; and a level just
 * chosen for that Cage in the Inspector is asked for by its copy as by the Cage, exactly. Weakly, as what each Cage or
 * copy showed is kept by it: never by its id, which a Cage made anew by Undo or an opened project shares, and is shown
 * its own. */
const copies = new WeakMap<Mesh, Mesh>();
/** `copy` is the page's meshing's copy of the Cage `original` (progressive-sdf.ts), given its id and its settings. */
export function cageCopied(copy: Mesh, original: Mesh) { copies.set(copy, original); }
/** The key of the settled grid each Cage asked for last: until it has come, the Cage asks for no other. */
const asked = new WeakMap<Mesh, string>();
/** Drag previews' keys: no other Cage shares one, and the browser keeps none of their textures (volume-textures.ts). */
const PREVIEW = 'cage-preview:';
export const isCagePreviewKey = (key: string): boolean => key.startsWith(PREVIEW);
/** The level a drag's previews are made at: CAGE_DRAG_DETAIL, or the Cage's own where that names none. */
const dragLevel = (mesh: Mesh): CageDetailLevel => CAGE_DRAG_DETAIL ? cageDetailLevel(CAGE_DRAG_DETAIL) : levelOf(mesh);
/** The key of the drag preview of `record` at `level`, made for a pixel of `pixel`. */
const previewKey = (record: CageRecord, level: CageDetailLevel, pixel: number) => `${PREVIEW}${cageGridKey(record, level)}:${pixel}`;

/** A drag of `mesh`'s points begins: until it ends, each new pose of it is shown by the engine's quicker preview
 * (cage-build.ts), made for a pixel of `pixel` lab units at its form. A level chosen in the Inspector whose grid has not
 * come is let go of (cageDetailChanged): the pose let go is settled as any drag's is, at the finest level that fits, the
 * level kept and what was built said, rather than made exactly or the level put back, during the drag or after it. */
export function startCageDrag(mesh: Mesh, pixel: number) {
  const record = recordOf(mesh);
  drags.set(mesh, { pixel: pixel > 0 && Number.isFinite(pixel) ? pixel : 0.01, busy: false, seen: record && cageKey(record),
    count: { forms: 0, behind: 0, helperMs: 0, answered: 0 } });
  changing.delete(mesh);
}
/** The drag ends: its last pose's settled grid is asked for, the last preview shown until it comes. A preview still
 * coming is dropped as it comes. */
export function endCageDrag(mesh: Mesh) {
  if (!drags.delete(mesh)) return;
  cageShown(mesh);
  // (Let go at a pose whose form is kept, a Cage may be in the helper's trouble no more: the footer looks.)
  cagesChanged();
}
/** Whether `mesh`'s points are being dragged. */
export const cageDragging = (mesh: Mesh): boolean => drags.has(mesh);

/** A number for each set of textures a Cage was drawn from, and the number of those each Cage was drawn from last. */
const drawnAs = new WeakMap<object, number>(), drawnLast = new WeakMap<Mesh, number>();
let drawnCount = 0;
/** The GPU display drew `mesh` from `textures` in the frame just drawn (main.ts): `own`, the textures of the grid the
 * Cage shows now (cageShown), or else others standing in while those are made. Textures it was not drawn from the last
 * time are a new form on the screen.
 *
 * While its points are dragged, Stats is told how fast the form on screen follows the hand: the new forms drawn (where
 * the picture changes, not where the helper answers: poses answered while the textures of another were being made are
 * never drawn), over the time the form was behind the hand. That time runs from a pose the hand made while the screen
 * showed every pose before it (cageShown sees it), through any forms of poses the hand has since passed, to the screen
 * showing the hand's newest pose from its own textures. The rest is left out, so that pauses, or a slow hand, leave the
 * figure as it is; so are forms drawn anew while nothing the hand made was waiting (the same pose's textures made again
 * for a wider reach, say). */
export function cageDrawn(mesh: Mesh, textures: object, own: boolean) {
  let number = drawnAs.get(textures);
  if (number === undefined) drawnAs.set(textures, number = ++drawnCount);
  const fresh = drawnLast.get(mesh) !== number;
  drawnLast.set(mesh, number);
  const drag = drags.get(mesh);
  if (drag?.count.owed === undefined) return;
  const now = performance.now();
  if (fresh) { drag.count.forms++; drag.count.to = now; }
  if (own && showsNewest(mesh, drag)) caughtUp(drag.count, fresh ? now : undefined);
}
/** Whether the grid `mesh` shows (cageShown) is that of the hand's newest pose, its record's: its settled grid at its
 * level, or the drag's preview of it, at the drag's. */
function showsNewest(mesh: Mesh, drag: Drag) {
  const record = recordOf(mesh), shown = last.get(mesh)?.key;
  return !!record && shown !== undefined && (shown === cageGridKey(record, levelOf(mesh)) || shown === previewKey(record, dragLevel(mesh), drag.pixel));
}
/** Whether `mesh`'s points are being dragged and it shows the hand's newest pose (showsNewest). The page's meshing asks
 * at every look: where meshes are drawn it takes the newest pose's preview up as it comes, so that a point held still
 * is meshed from the pose it is held at (progressive-sdf.ts update). */
export function cageShowsNewest(mesh: Mesh): boolean {
  const drag = drags.get(mesh);
  return !!drag && showsNewest(mesh, drag);
}
/** The form on screen is behind the hand no longer: the time it was, up to `at` (by default its last new form, so that
 * the time after it, which drew nothing, is left out), is counted. */
function caughtUp(count: DragCount, at = count.to) {
  if (count.owed !== undefined && at !== undefined && at > count.owed) count.behind += at - count.owed;
  delete count.owed;
}

/** Asks the helper for the preview of `record`, `mesh`'s pose, while its drag lasts. As it comes it is shown, and the
 * Cage's newest pose, if the Cage has moved on since, is asked for at once. */
function preview(mesh: Mesh, record: CageRecord, drag: Drag) {
  const from = maker;
  if (!from) return;
  drag.busy = true; drag.tried = record;
  const level = dragLevel(mesh);
  // (Whether the drag goes on; if so, its newest pose asked for, where it is not this one.)
  const onward = () => {
    drag.busy = false;
    if (drags.get(mesh) !== drag) return false;
    const now = recordOf(mesh);
    if (now && now !== record && !entries.get(cageGridKey(now, levelOf(mesh)))?.built) preview(mesh, now, drag);
    return true;
  };
  (async () => from.build(structuredClone(record) as unknown as CageModel, drag.pixel, { factor: level.factor, owner: mesh.uuid }))().then(built => {
    if (drags.get(mesh) !== drag) { drag.busy = false; return; }
    drag.shown = show(mesh, { key: previewKey(record, level, drag.pixel), built });
    drag.count.helperMs += msOf(built); drag.count.answered++; heard(built);
    if (onward()) told(undefined, false, true);
  // (A pose the engine refuses shows nothing new: the last stays, and the settled grid says why, if it is refused too.
  // Nor will the screen show it, so if the hand has made none since, the form on screen is behind it no longer. A
  // helper in trouble is put away, and what it held with it.)
  }, error => {
    if (inTrouble(error)) helperMemory = undefined;
    if (onward() && !drag.busy) caughtUp(drag.count);
  });
}

/** Whether the settled grid `mesh` asked for last has come (or could not be made, or was made way for): until then it
 * asks for no other. */
function answered(mesh: Mesh): boolean {
  const key = asked.get(mesh), entry = key === undefined ? undefined : entries.get(key);
  return !entry || !!entry.built || entry.failure !== undefined;
}

/** The entry of the grid kept under `key`, where there is one; and where it was made way for while `mesh` still shows
 * it (not counted then, but after), it is kept again, not made again. */
function keptAgain(mesh: Mesh, key: string): Entry | undefined {
  const before = last.get(mesh);
  if (entries.has(key) || before?.key !== key) return entries.get(key);
  const entry: Entry = { used: ++clock };
  entries.set(key, entry); keep(key, entry, before.built);
  return entry;
}

/** What `mesh`, made anew by an Undo, a Redo or an opened project and showing nothing yet, shows while its own grid
 * (under `own`) comes: the grid a Cage of its id showed last, where that is another and still kept. */
function standIn(mesh: Mesh, own: string): CageShown | undefined {
  const key = shownById.get(mesh.uuid), entry = key === undefined || key === own ? undefined : entries.get(key);
  if (!entry?.built) return undefined;
  entry.used = ++clock;
  return show(mesh, { key: key!, built: entry.built });
}

/** What each Cage held by holdCageGrids showed as it was first held (none: nothing), and how many hold it. */
const holds = new Map<Mesh, { shown: CageShown | undefined; count: number }>();

/** Holds what each Cage among `meshes` shows now (cageShown) until the function returned is called: meanwhile it is
 * drawn, meshed and exported from that grid, whatever comes (a retry after the helper's trouble lands; nothing is asked
 * for it). An operation meshed in several jobs (a Slice's two pieces, an export's parts, Make Panels' pieces) holds its
 * Cages so that every job takes the same grid of each: each job read the grid shown as it began, and a grid that came
 * between a Slice's two jobs gave pieces of two poses (the final review of 22 December). Held after the operation's wait
 * for the Cages' forms, and only the Cages it waited for: a hidden Cage's grid is never asked for. Held twice, a Cage
 * keeps what the first hold took. Let go, a Cage that would now show another grid (one came meanwhile, told then and
 * drawn as the one held) is told again, so the page draws it. */
export function holdCageGrids(meshes: readonly Mesh[]): () => void {
  const cages = [...new Set(meshes)].filter(mesh => recordOf(mesh));
  for (const mesh of cages) {
    const hold = holds.get(mesh);
    if (hold) hold.count++; else holds.set(mesh, { shown: cageShown(mesh), count: 1 });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    let changed = false;
    for (const mesh of cages) {
      const hold = holds.get(mesh);
      if (!hold || --hold.count > 0) continue;
      holds.delete(mesh);
      const now = cageShown(mesh);
      if (now?.key !== hold.shown?.key || now?.built !== hold.shown?.built) changed = true;
    }
    if (changed) told();
  };
}

/** The grid a Cage is drawn, meshed and exported from, and its key: its record's at its level, once it has come;
 * until then, the one it showed before its record or its level changed (while its points are dragged, its newest
 * preview), or for a Cage made anew by an Undo, the one a Cage of its id showed last (standIn). None for a new Cage
 * whose grid has not come, or for a Cage whose grid could not be made. Its own grid is asked for, if nobody has asked,
 * once the one it asked for before has come. While an operation holds it (holdCageGrids), what it showed then. */
export function cageShown(mesh: Mesh): CageShown | undefined {
  const hold = holds.get(mesh);
  if (hold) return hold.shown;
  const record = recordOf(mesh);
  if (!record) return undefined;
  // (The page's meshing's copy of a Cage being dragged: shown what the Cage shows, the Cage looked at for it, so that its
  // newest pose's preview is asked for though only the copy is looked at, as with meshes drawn.)
  const original = copies.get(mesh);
  if (original && drags.has(original)) { const now = cageShown(original); return now && show(mesh, now); }
  const level = levelOf(mesh), key = cageGridKey(record, level), before = last.get(mesh), drag = drags.get(mesh);
  // (A pose the hand made, while the Cage's points are dragged: the screen is behind the hand from now, if it was not
  // already, until it shows the newest pose (cageDrawn). The first makes the drag the Cage's last, and the Cage the one
  // dragged last, for Stats: a gizmo or the Scale slider pressed and let go without moving begins and ends a drag of no
  // pose, which is none. A pose is its record, whatever the Cage's level.)
  const pose = cageKey(record);
  if (drag && pose !== drag.seen) {
    drag.seen = pose; drag.count.owed ??= performance.now();
    if (!drag.posed) { drag.posed = true; figuresOf(mesh).drag = drag.count; draggedLast = mesh.uuid; }
  }
  // (A level chosen in the Inspector is recorded for the Cage itself, cageDetailChanged. The page's meshing's copy of it,
  // which the page's update looks at before anything looks at the Cage, asks as the Cage would: looked up for the copy,
  // no choice was found, and the level was asked for as any other, built at the level below and never put back.)
  const chosenFor = original ?? mesh;
  const entry = keptAgain(mesh, key), change = changing.get(chosenFor);
  // (What the Cage wants now: of the meshing's copy, which can have been taken before the Cage changed.)
  const wants = original && recordOf(original) ? cageGridKey(recordOf(original)!, levelOf(original)) : key;
  if (entry?.built) {
    entry.used = ++clock;
    if (change?.to === level.id) changing.delete(chosenFor);
    if (before?.key === key && before.built === entry.built) return before;
    // (What the meshing's copy shows is on screen, and its Cage shows it too. A Cage hidden, a linked copy of it on show,
    // is looked at by nothing else; and one changed again while the meshing was at work, its newest form still to come,
    // had not seen this one. Each went on showing what it had shown last, and its copies went back to that, in the
    // helper's trouble or as the meshing made them anew. Not where it no longer showed what its copy did: it is ahead of
    // the copy then, dragged on since the copy was taken.)
    if (original && wants === key) cageShown(original);
    else if (original && last.get(original)?.key === before?.key) show(original, { key, built: entry.built });
    const kept = figuresOf(mesh);
    kept.samples = samplesOf(entry.built); kept.ms = msOf(entry.built); kept.factor = entry.built.factor;
    return show(mesh, { key, built: entry.built });
  }
  if (drag) {
    if (!drag.busy && drag.tried !== record) preview(mesh, record, drag);
    return before;
  }
  // (The meshing's copy of a Cage that has changed since it was taken, its work on the scene before still under way: the
  // grid of what the Cage was is wanted by nobody any more, and is not asked for. A level just put back was asked for so
  // once more, as any settle, and built at the level below under the key of the level refused.)
  const passed = wants !== key;
  const exact = change?.to === level.id;
  // (Coming already, chosen for another Cage of this form: refused, it goes back for this one too. Chosen again for a
  // Cage among them, it is the last choice now: kept in its first place, it was taken back too late, by an edit of its
  // own that left a step more in the undo history.)
  const chosen = exact && !passed && entry?.coming ? choices.get(entry.coming) : undefined;
  if (chosen && chosen.get(chosenFor) !== change) { chosen.delete(chosenFor); chosen.set(chosenFor, change!); }
  if (!entry && maker && !passed && answered(mesh) && !(performance.now() < (troubled.get(key)?.after ?? 0))) {
    asked.set(mesh, key);
    const coming = requested(record, level, { ...(exact ? { exact } : {}), owner: mesh.uuid }), refused = entries.get(key);
    if (exact) choices.set(coming, new Map([[chosenFor, change]]));
    coming.catch(error => {
      // (A level chosen in the Inspector that could not be made is put back, the grid it had shown all along; any
      // other failure is told, and the Cage takes no part.)
      if (!exact || overtaken(error) || inTrouble(error)) return;
      // (The grid refused is let go of only once the level is put back, requested: until then nothing asks for it.)
      try {
        // (The last chosen first, so that each choice is the last step still as it is taken back. One chosen in the same
        // step as another has gone back with it.)
        for (const [cage, choice] of [...choices.get(coming)!].reverse()) if (changing.get(cage) === choice) {
          changing.delete(cage);
          if (levelOf(cage).id !== choice.to) continue;
          const why = reason(error), back = putBack({ mesh: cage, ...choice, why });
          for (const one of back ?? [cage]) wentBack.set(one, why);
        }
      } finally { if (refusedLevel(error) && entries.get(key) === refused) entries.delete(key); }
      // (Only now is the page to look again: the level is put back, or the choice was let go of meanwhile, by a drag
      // begun, and the level is asked for as any other.)
      lookAgain();
    });
  }
  if (entries.get(key)?.failure !== undefined) return undefined;
  // (In the helper's trouble the meshing's copy shows what the Cage goes on showing. The usual display meshes nothing
  // while points are dragged, so its copy had seen none of the drag's previews and showed the form from before the drag,
  // which a command then read, saying that the Cage was "taken as drawn".)
  if (original && !passed && troubled.has(key)) { const now = cageShown(original); return now && show(mesh, now); }
  // (The meshing makes its copies anew as the scene's list changes. One that has shown nothing yet shows what its Cage
  // shows: a Cage just let go of was shown by a linked copy, or as a mesh, in its form from before the drag again.)
  const beside = !before && original && last.get(original);
  return before ?? (beside ? show(mesh, beside) : standIn(mesh, key));
}

/** The grid a Cage shows (cageShown), if any. */
export const cageBuilt = (mesh: Mesh): CageBuilt | undefined => cageShown(mesh)?.built;

/** Whether `mesh` is a Cage with no grid to show: it takes no part yet (or, its grid not made, at all). */
export const cageWaiting = (mesh: Mesh): boolean => isCage(mesh) && !cageShown(mesh);
/** Whether `mesh` is a Cage that may have no grid to show (cageWaiting): its own has not come, or an operation holds it
 * (holdCageGrids), perhaps from before it came. Its grid is not asked for: looked at before any linked copy is followed
 * to the Cages that have none, which takes long in a scene of thousands of copies. */
export const cageMayWait = (mesh: Mesh): boolean => isCage(mesh) && (holds.has(mesh) || !cageOwnGrid(mesh));

/** The key and the kept entry of `mesh`'s own grid: its record's, at its level. */
function own(mesh: Mesh): { key: string; entry?: Entry } | undefined {
  const record = recordOf(mesh);
  if (!record) return undefined;
  const key = cageGridKey(record, levelOf(mesh));
  return { key, entry: entries.get(key) };
}

/** `mesh`'s own grid, its record's at its level, where it has come; nothing is asked for (the Inspector reads a hidden
 * Cage's so, cage-detail.ts: it takes no part, so nothing is made for it). */
export function cageOwnGrid(mesh: Mesh): CageBuilt | undefined {
  const mine = own(mesh), before = last.get(mesh);
  return mine?.entry?.built ?? (mine && before?.key === mine.key ? before.built : undefined);
}

/** Why `mesh`'s grid could not be made, where the cage engine refused its record: kept for good, until the record
 * changes. None while its grid is coming or has come, nor while it waits to be asked for again after the helper's
 * trouble, which is no fault of the cage's. */
export function cageFailure(mesh: Mesh): string | undefined {
  return own(mesh)?.entry?.failure;
}

/** Whether the cage helper could not make `mesh`'s grid when it was last asked, for its own trouble (not the cage's),
 * and the grid has not come since: asked for again after a wait, it may not come then either, so nobody is promised it
 * in a moment. */
export function cageTroubled(mesh: Mesh): boolean {
  const mine = own(mesh);
  return !!mine && troubled.has(mine.key) && !mine.entry?.built && mine.entry?.failure === undefined;
}

/** Whether `mesh`'s own grid, its record's at its level, is still to come: neither made nor refused (while the cage
 * helper could not make it just now, too). A Cage whose points have moved, or whose level has changed, shows its last
 * grid meanwhile (cageShown), but an export waits for its new one (cagesSettled). */
export function cageAwaited(mesh: Mesh): boolean {
  const mine = own(mesh);
  return !!mine && !mine.entry?.built && mine.entry?.failure === undefined;
}

/** A Cage's extent in its own frame, in millimetres: the box of the surface it shows (empty while it has none). */
export function cageBounds(mesh: Mesh): Box3 {
  const bounds = cageBuilt(mesh)?.bounds;
  return bounds ? new Box3(new Vector3(bounds[0], bounds[1], bounds[2]), new Vector3(bounds[3], bounds[4], bounds[5])) : new Box3();
}

/** How far past the box of its control points a Cage's surface may reach, as a share of that box's longest side. Over
 * the eleven cages and the 300 random poses of the census, the furthest was 10.8% at the fineness Cages are built at
 * today, and 11.3% built twice as fine (docs/cage-in-esper.md, stage 1c; scripts/cage-guess-box.test.mjs holds the
 * surfaces to it). Too wide only stops a cut that could have gone ahead; too narrow would let one through unseen. */
export const CAGE_GUESS_MARGIN = 0.25;

/** A Cage's extent in its own frame, in millimetres, known before its grid has come: the box of its control points,
 * grown on every side by CAGE_GUESS_MARGIN of its longest side, which holds the surface its grid gives (cageBounds).
 * What a cut reaches of a Cage still being made is judged by it (main-tools.ts), and what a bake's fillet with it may
 * grow to (main-bake.ts): a cut or a fillet that does not reach it cannot reach the Cage once it comes. Empty for an
 * object that is no Cage, or one with no points. */
export function cageGuessBounds(mesh: Mesh): Box3 {
  const bounds = new Box3(), point = new Vector3();
  for (const [x, y, z] of recordOf(mesh)?.verts ?? []) bounds.expandByPoint(point.set(x, y, z).multiplyScalar(CAGE_MM_PER_UNIT));
  if (bounds.isEmpty()) return bounds;
  const size = bounds.getSize(point);
  return bounds.expandByScalar(CAGE_GUESS_MARGIN * Math.max(size.x, size.y, size.z));
}

/** How far below its own origin a Cage reaches, in millimetres (in its own frame, before its scale): its surface's
 * lowest once its grid has come; until then its points' lowest, near that and not above it. (Draw on surface, Base.) */
export function cageBottom(mesh: Mesh): number {
  const bounds = cageBounds(mesh), points = recordOf(mesh)?.verts ?? [];
  if (!bounds.isEmpty()) return bounds.min.y;
  return points.length ? Math.min(...points.map(point => point[1])) * CAGE_MM_PER_UNIT : 0;
}

/** What Stats' Cages line says (main-stats.ts cagesReadout), read only: the id of the Cage dragged last; the bytes the
 * cage helper holds, as its last grid said (none until one has, nor once the helper was in trouble and put away); and
 * of a Cage: the samples of the settled grid it shows (or showed last, while it still shows that grid: its record's
 * grid at its level coming, or its points dragged; none while it shows nothing) and the helper's milliseconds for that
 * grid, the level that grid was made at (`level`: below the Cage's own where it was made coarser for its limits, or
 * the grid of a level just chosen has not come) and the Cage's own (`chosen`), its last drag or the one under way, and
 * why its form could not be made. */
export function cageReport() {
  return {
    draggedLast,
    helperBytes: helperMemory && helperMemory.engine + helperMemory.geometry,
    of(mesh: Mesh) {
      const entry = own(mesh)?.entry, made = entry?.built, kept = figures.get(mesh.uuid), chosen = levelOf(mesh);
      // (The figures kept are of the settled grid it showed last: said only while it still shows that grid, its points
      // dragged or its record's own grid coming, or, made afresh by an Undo or an opened project, while that grid stands
      // in for its own (standIn). One whose own grid could not be made takes no part, nor does one made afresh with
      // nothing of its id's kept to stand in, until its own grid has come: the line says so instead.)
      const showing = !made && last.has(mesh) && (drags.has(mesh) || entry?.failure === undefined);
      const settled = made ? { samples: samplesOf(made), ms: msOf(made), factor: made.factor } : showing ? kept : undefined, count = kept?.drag;
      // (The level the grid says it was made at, cage-build.ts; the Cage's own where a grid does not say.)
      const level = settled && (settled.factor === undefined ? undefined : cageDetailOfFactor(settled.factor)) || chosen;
      // (A drag let go, or read, while the form on screen was behind the hand: counted to its last new form.)
      const drag: CageDragFigures | undefined = count && { forms: count.forms, helperMs: count.helperMs, answered: count.answered,
        ms: count.behind + (count.owed !== undefined && count.to !== undefined && count.to > count.owed ? count.to - count.owed : 0) };
      return { samples: settled?.samples, ms: settled?.ms, level, chosen, drag, dragging: drags.has(mesh), failure: cageFailure(mesh) };
    },
  };
}

/** A Cage an export, a bake or a command left out, or took as drawn, or at another level than the one chosen for it: its
 * name, and why its form could not be made. `drawn`: its newest form could not be made, but it is still drawn from a grid
 * it showed before (an older pose, another level, or for one made anew by an Undo the grid standing in for its own:
 * cageShown), and so it takes part as drawn, and is written so. `back`: the level chosen for it in the Inspector, or for
 * it and others in one step, could not be made (`chosen`, by its label), and it takes part at the level it went back to
 * (`now`); the reason is that of the one that could not be made, waited for or not. */
export type CageLeftOut = { name: string; reason: string; drawn?: true; back?: { chosen: string; now: string } };
/** `mesh` as answered for where its level has gone back, `chosen` to `now` (CageLeftOut `back`). */
const goneBack = (mesh: Mesh, chosen: CageDetailLevel, now: CageDetailLevel): CageLeftOut =>
  ({ name: mesh.name, reason: wentBack.get(mesh) ?? '', back: { chosen: chosen.label, now: now.label } });

/** Every Cage among `meshes` with its own grid, at its own level, as an export needs them: those coming waited for,
 * those not asked for asked for (a grid a Cage still shows taken as it is, not made again), each grid once (the copies
 * of a Cage, and the pieces of a sliced one, share their record's at a level: cageGridKey). One whose grid could not be
 * made takes no part, as a hidden shape takes none: each such Cage is answered for, by its name, with why (its pieces
 * each once, though built once). One still drawn from a grid it showed before (the cage helper could not make its new
 * pose's just now) takes part as drawn, and is answered for so (`drawn`): it was said to be left out, though the file held
 * it as drawn (stage 1c's fourth round). A level chosen in the Inspector whose grid is still coming is waited for; where
 * that grid cannot be made, the level is put back (cageShown), and the Cage is taken at the level it goes back to, with
 * the grid it showed meanwhile: it takes part, and is answered for so (`back`), as is every other whose level went back
 * with it. It was not named: with none of them selected the footer alone said that the level went back, the command's own
 * next line took that away at once, and nothing told that the file held the Cage at another level than the one chosen
 * (the review of the joined branch, 24 December). Every one whose level went back is waited for at the level it went back
 * to: with its blend changed since the level was chosen, its grid there was still to come, and it was taken as it stood
 * before that change, and said to be taken at that level (the review of those mends, the same day). */
export async function cagesSettled(meshes: readonly Mesh[]): Promise<CageLeftOut[]> {
  const cages = [...new Set(meshes)].filter(mesh => recordOf(mesh));
  const answers = new Map<string, Promise<{ why: string; refused: boolean } | undefined>>();
  // (Why `record`'s grid at `level` could not be made, if it could not, asked for once for every Cage that needs it. A
  // Cage's settle dropped for a newer pose of it is asked for again: an export's own, asked for no Cage, never is.)
  const answer = (record: CageRecord, level: CageDetailLevel) => {
    const key = cageGridKey(record, level);
    let answered = answers.get(key);
    if (!answered) answers.set(key, answered = requested(record, level).catch(error => overtaken(error) ? requested(record, level) : Promise.reject(error))
      .then(() => undefined, error => ({ why: reason(error), refused: refusedLevel(error) })));
    return answered;
  };
  // (Each Cage as it is asked for, and the level it goes back to if the level chosen for it in the Inspector cannot be
  // made: put back while the export waits, main.ts putCageDetailBack.)
  const wanted = cages.map(mesh => {
    const record = recordOf(mesh)!, level = levelOf(mesh), change = changing.get(mesh);
    keptAgain(mesh, cageGridKey(record, level));
    return { mesh, record, level, answered: answer(record, level), back: change?.to === level.id ? cageDetailLevel(change.from) : undefined };
  });
  // (`waited`: the levels it was waited for at, the one it is taken at last.)
  const ended: { mesh: Mesh; record: CageRecord; waited: CageDetailLevel[]; failed?: string }[] = [];
  for (const { mesh, record, level, answered, back } of wanted) {
    const waited = [level];
    let failed = await answered;
    if (failed?.refused) {
      // (Refused as it was chosen, exactly, for this Cage: the level goes back. For another of the same form alone, a
      // duplicate's: this one's grid is asked for as any other, and built at the level below where it must be.)
      if (back) waited.push(back); else answers.delete(cageGridKey(record, level));
      keptAgain(mesh, cageGridKey(record, back ?? level)); failed = await answer(record, back ?? level);
    }
    ended.push({ mesh, record, waited, failed: failed?.why });
  }
  // (A choice made for several is one step, taken back whole: a Cage whose own grid came at the level chosen goes back
  // with the one whose could not be made, waited for here or not. Looked at until none is at a level not waited for: one
  // may go back while another is waited for.)
  const moved = () => ended.find(({ mesh, waited }) => !waited.some(level => level.id === levelOf(mesh).id));
  for (let cage = moved(); cage; cage = moved()) {
    const now = levelOf(cage.mesh);
    cage.waited.push(now); keptAgain(cage.mesh, cageGridKey(cage.record, now));
    cage.failed = (await answer(cage.record, now))?.why;
  }
  return ended.flatMap(({ mesh, waited, failed }): CageLeftOut[] => {
    // (What it is drawn from now is what the export writes of it: volume-source.ts reads the same.)
    if (failed !== undefined) return [cageShown(mesh) ? { name: mesh.name, reason: failed, drawn: true } : { name: mesh.name, reason: failed }];
    return waited.length === 1 ? [] : [goneBack(mesh, waited[0], waited[waited.length - 1])];
  });
}

/** What is to be said of `cages`, those a command reads, asked as it runs, its wait for them (cagesSettled) long over: the
 * display meshes for it first, 43 s of it seen, and meanwhile a level can still go back (another Cage's, chosen in the
 * same step, refused: one the command does not read) and the cage helper, asked again, can still make a form. The
 * command reads each Cage as it is drawn then, so each is answered for as it stands then, against the level it was at as
 * this was called: one whose newest form the helper could not make, and has not made since, as taken as drawn; one whose
 * level went back, as taken at the level it has now. Not one with no form to show, which takes no part, nor one whose
 * grid at the level it went back to is still to come: what it shows, and the command reads, is its grid at the level
 * chosen. (The review of the joined branch's mends, 24 December: the first was said though the form had come, the second
 * was not said.) */
export function cagesTaken(cages: readonly Mesh[]): () => CageLeftOut[] {
  const before = cages.map(mesh => ({ mesh, chosen: levelOf(mesh) }));
  return () => before.flatMap(({ mesh, chosen }): CageLeftOut[] => {
    if (!cageShown(mesh)) return [];
    const now = levelOf(mesh), awaited = cageAwaited(mesh);
    // (In trouble at the level it was at, too, where that has gone back since: nobody has asked for it at this one yet.)
    const trouble = awaited && (troubled.get(own(mesh)!.key) ?? troubled.get(cageGridKey(recordOf(mesh)!, chosen)));
    if (trouble) return [{ name: mesh.name, reason: trouble.why, drawn: true }];
    return now.id === chosen.id || awaited ? [] : [goneBack(mesh, chosen, now)];
  });
}
