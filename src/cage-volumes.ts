import { Box3, Vector3, type Mesh } from 'three';
import type { CageBuilt } from './cage-build';
import type { CageModel } from './cage-module';
import type { CageRecord } from './cage-record';
import { CAGE_MM_PER_UNIT, isCage } from './grid-shape';

// Each Cage's grid on the page (docs/cage-in-esper.md): made by the cage helper
// from the Cage's record (cage-client.ts, cage-build.ts), and kept under the
// record's content, so that copies of a Cage, and a Cage undone to a record it
// had, share the grid made for it, and with it their display's textures (one
// converted-mesh slot of a drawn form's three). A new Cage takes no part in
// the scene until its grid has come, as a hidden shape takes none
// (object-visibility.ts). A Cage whose record has changed (its Junction
// blend, say) goes on showing the grid it had, under that grid's own key,
// until its new one comes; exports wait for the new one (cagesSettled). A Cage
// waits for the grid it asked for before it asks for another: changed again
// meanwhile, it asks for its newest record only, so nothing queues.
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
// for the newest pose only, one at a time, shown by that Cage alone under a key
// of its own and kept by nobody (not among the grids above, nor by the
// browser: isCagePreviewKey); at release the last pose's settled grid is asked
// for, the last preview shown until it comes.
//
// For Stats' Cages line (main-stats.ts cagesReadout), this file keeps what each
// Cage showed and did last, by its id (Undo makes its mesh afresh under the same
// id): the samples of the settled grid it showed last and the cage helper's time
// to make that grid, and its last drag's new forms drawn (cageDrawn), over the
// time the form on screen was behind the hand. And of the page: the Cage dragged
// last, and the memory the cage helper holds, as its last grid said.

/** What makes Cages' grids: the cage helper on the page (cage-client.ts), the helper's own work in tests. */
export type CageGridMaker = { build(model: CageModel, pixel?: number): Promise<CageBuilt> | CageBuilt };
/** A Cage's grid as it is drawn, meshed and exported, and the key it is kept under (its record's). */
export type CageShown = { key: string; built: CageBuilt };
/** `used`: when it was last asked for, by a count (the least recently used make way first). */
type Entry = { built?: CageBuilt; failure?: string; coming?: Promise<CageBuilt>; used: number };

/** The most bytes of grids and triangles kept (docs/cage-in-esper.md, section 4). */
const LIMIT = 128 * 1024 * 1024;
const entries = new Map<string, Entry>(), keys = new WeakMap<object, string>(), last = new WeakMap<Mesh, CageShown>();
let held = 0, clock = 0, maker: CageGridMaker | undefined, told: (failure?: string, again?: boolean) => void = () => {};

/** A Cage's last drag, or the one under way, as Stats is told of it: the new forms drawn while the form on screen was
 * behind the hand, and for how many milliseconds it was (cageDrawn); and the cage helper's milliseconds for the poses
 * it answered, and how many it answered (some of them never drawn). */
export type CageDragFigures = { forms: number; ms: number; helperMs: number; answered: number };
/** A drag's count, on the page's clock: the milliseconds the form on screen was behind the hand until it last caught
 * up (`behind`), since when it has been behind now (`owed`, none while it shows the hand's newest pose), and when the
 * last new form was drawn (`to`). */
type DragCount = Omit<CageDragFigures, 'ms'> & { behind: number; owed?: number; to?: number };
/** What each Cage showed and did last, for Stats, by its id: the samples of the settled grid it showed last and the
 * helper's milliseconds for that grid, and its last drag. Those of the FIGURES_KEPT Cages written to last are kept. */
const figures = new Map<string, { samples?: number; ms?: number; drag?: DragCount }>(), FIGURES_KEPT = 64;
/** The id of the Cage dragged last, and the bytes the cage helper's two memories held, as its last grid said. */
let draggedLast: string | undefined, helperMemory: CageBuilt['memory'] | undefined;

/** Where Cages' grids are made from now on (none: nowhere), and what is told when one comes, or could not be made:
 * why, and whether it is to be asked for again (`again`: the helper was in trouble, not the cage). */
export function setCageGridMaker(next: CageGridMaker | undefined, onChange: (failure?: string, again?: boolean) => void = () => {}) {
  maker = next; told = onChange; helperMemory = undefined;
}
/** Forgets every grid made, and what Stats is told of them (for tests). */
export function clearCageGrids() { entries.clear(); troubled.clear(); held = 0; figures.clear(); draggedLast = undefined; helperMemory = undefined; }

/** The name of an error that is the cage helper's trouble, not the cage's: kept by nobody, asked again. */
export const CAGE_HELPER_TROUBLE = 'CageHelperTrouble';
/** Trouble in the cage helper, said as `message` (cage-requests.ts). */
export const cageHelperTrouble = (message: string): Error => Object.assign(new Error(message), { name: CAGE_HELPER_TROUBLE });
/** The first wait before a Cage whose helper was in trouble asks again, and the longest, in milliseconds. */
const FIRST_WAIT = 1000, LONGEST_WAIT = 60_000;
/** For each key whose grid did not come for the helper's trouble: when it may be asked for again, and the wait. */
const troubled = new Map<string, { after: number; wait: number }>();

/** The key a Cage's grid is kept under: its record's content, by two hashes of its text, and its length. A record
 * is never changed in place, only replaced (cage-record.ts), so each is worked out once. */
export function cageKey(record: CageRecord): string {
  let key = keys.get(record);
  if (key) return key;
  const text = JSON.stringify(record);
  let a = 0x811c9dc5, b = 0x9747b28c;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619); b = Math.imul(b ^ c, 2246822507) ^ (b >>> 15);
  }
  key = `cage:${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}:${text.length}`;
  keys.set(record, key);
  return key;
}

const recordOf = (mesh: Mesh): CageRecord | undefined => isCage(mesh) ? mesh.userData.cage : undefined;
const bytesOf = (built: CageBuilt) => built.grid.byteLength + built.triangles.byteLength + (built.points?.byteLength ?? 0) + (built.normals?.byteLength ?? 0);
const reason = (error: unknown) => error instanceof Error ? error.message : String(error);
const isTrouble = (error: unknown) => error instanceof Error && error.name === CAGE_HELPER_TROUBLE;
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

/** Keeps `built` under `key`, the grids used longest ago making way while more than LIMIT bytes are kept. */
function keep(key: string, entry: Entry, built: CageBuilt) {
  entry.built = built; delete entry.coming; entry.used = ++clock; held += bytesOf(built);
  while (held > LIMIT) {
    let oldest: string | undefined;
    for (const [other, kept] of entries) if (other !== key && kept.built && (!oldest || kept.used < entries.get(oldest)!.used)) oldest = other;
    if (!oldest) break;
    held -= bytesOf(entries.get(oldest)!.built!); entries.delete(oldest);
  }
}

/** `record`'s grid: kept, coming, or asked for now. */
function requested(record: CageRecord): Promise<CageBuilt> {
  const key = cageKey(record), entry = entries.get(key);
  if (entry?.built) { entry.used = ++clock; return Promise.resolve(entry.built); }
  if (entry?.failure !== undefined) return Promise.reject(new Error(entry.failure));
  if (entry?.coming) return entry.coming;
  if (!maker) return Promise.reject(new Error('Nothing here builds a cage.'));
  const made: Entry = { used: ++clock }, from = maker;
  made.coming = (async () => from.build(structuredClone(record) as unknown as CageModel))().then(built => {
    if (entries.get(key) !== made) return built;
    troubled.delete(key); keep(key, made, built); heard(built); told();
    return built;
  }, error => {
    if (entries.get(key) !== made) throw error;
    if (isTrouble(error)) {
      // (Not kept: asked for again once the wait has passed, twice as long as the last. The helper is put away, and
      // what it held with it.)
      const wait = Math.min(LONGEST_WAIT, 2 * (troubled.get(key)?.wait ?? FIRST_WAIT / 2));
      troubled.set(key, { after: performance.now() + wait, wait });
      helperMemory = undefined;
      entries.delete(key); told(reason(error), true);
    } else { made.failure = reason(error); delete made.coming; told(made.failure); }
    throw error;
  });
  entries.set(key, made);
  return made.coming;
}

/** A drag of a Cage's points under way: the size of a pixel at its form (the lab's units) its previews are made
 * for, whether one is being made, the record of the last one asked for (made or refused), the last one shown, the key
 * of the last pose seen (the Cage's record's when the drag began), and what Stats is told of it, from its first pose on
 * (`posed`). */
type Drag = { pixel: number; busy: boolean; tried?: CageRecord; shown?: CageShown; seen?: string; count: DragCount; posed?: boolean };
const drags = new WeakMap<Mesh, Drag>();
/** The key of the settled grid each Cage asked for last: until it has come, the Cage asks for no other. */
const asked = new WeakMap<Mesh, string>();
/** Drag previews' keys: no other Cage shares one, and the browser keeps none of their textures (volume-textures.ts). */
const PREVIEW = 'cage-preview:';
export const isCagePreviewKey = (key: string): boolean => key.startsWith(PREVIEW);
/** The key of the drag preview of `record`, made for a pixel of `pixel`. */
const previewKey = (record: CageRecord, pixel: number) => `${PREVIEW}${cageKey(record)}:${pixel}`;

/** A drag of `mesh`'s points begins: until it ends, each new pose of it is shown by the engine's quicker preview
 * (cage-build.ts), made for a pixel of `pixel` lab units at its form. */
export function startCageDrag(mesh: Mesh, pixel: number) {
  const record = recordOf(mesh);
  drags.set(mesh, { pixel: pixel > 0 && Number.isFinite(pixel) ? pixel : 0.01, busy: false, seen: record && cageKey(record),
    count: { forms: 0, behind: 0, helperMs: 0, answered: 0 } });
}
/** The drag ends: its last pose's settled grid is asked for, the last preview shown until it comes. A preview still
 * coming is dropped as it comes. */
export function endCageDrag(mesh: Mesh) {
  if (drags.delete(mesh)) cageShown(mesh);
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
/** Whether the grid `mesh` shows (cageShown) is that of the hand's newest pose, its record's: its settled grid, or the
 * drag's preview of it. */
function showsNewest(mesh: Mesh, drag: Drag) {
  const record = recordOf(mesh), shown = last.get(mesh)?.key;
  return !!record && shown !== undefined && (shown === cageKey(record) || shown === previewKey(record, drag.pixel));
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
  // (Whether the drag goes on; if so, its newest pose asked for, where it is not this one.)
  const onward = () => {
    drag.busy = false;
    if (drags.get(mesh) !== drag) return false;
    const now = recordOf(mesh);
    if (now && now !== record && !entries.get(cageKey(now))?.built) preview(mesh, now, drag);
    return true;
  };
  (async () => from.build(structuredClone(record) as unknown as CageModel, drag.pixel))().then(built => {
    if (drags.get(mesh) !== drag) { drag.busy = false; return; }
    drag.shown = { key: previewKey(record, drag.pixel), built };
    last.set(mesh, drag.shown);
    drag.count.helperMs += msOf(built); drag.count.answered++; heard(built);
    if (onward()) told();
  // (A pose the engine refuses shows nothing new: the last stays, and the settled grid says why, if it is refused too.
  // Nor will the screen show it, so if the hand has made none since, the form on screen is behind it no longer. A
  // helper in trouble is put away, and what it held with it.)
  }, error => {
    if (isTrouble(error)) helperMemory = undefined;
    if (onward() && !drag.busy) caughtUp(drag.count);
  });
}

/** Whether the settled grid `mesh` asked for last has come (or could not be made, or was made way for): until then it
 * asks for no other. */
function answered(mesh: Mesh): boolean {
  const key = asked.get(mesh), entry = key === undefined ? undefined : entries.get(key);
  return !entry || !!entry.built || entry.failure !== undefined;
}

/** The grid a Cage is drawn, meshed and exported from, and its key: its record's, once it has come; until then, the
 * one it showed before its record changed (while its points are dragged, its newest preview). None for a new Cage
 * whose grid has not come, or for a Cage whose grid could not be made. Its own grid is asked for, if nobody has
 * asked, once the one it asked for before has come. */
export function cageShown(mesh: Mesh): CageShown | undefined {
  const record = recordOf(mesh);
  if (!record) return undefined;
  const key = cageKey(record), before = last.get(mesh), drag = drags.get(mesh);
  // (A pose the hand made, while the Cage's points are dragged: the screen is behind the hand from now, if it was not
  // already, until it shows the newest pose (cageDrawn). The first makes the drag the Cage's last, and the Cage the one
  // dragged last, for Stats: a gizmo or the Scale slider pressed and let go without moving begins and ends a drag of no
  // pose, which is none.)
  if (drag && key !== drag.seen) {
    drag.seen = key; drag.count.owed ??= performance.now();
    if (!drag.posed) { drag.posed = true; figuresOf(mesh).drag = drag.count; draggedLast = mesh.uuid; }
  }
  let entry = entries.get(key);
  // (Made way for, and still shown by this Cage: kept again, not made again.)
  if (!entry && before?.key === key) { entries.set(key, entry = { used: ++clock }); keep(key, entry, before.built); }
  if (entry?.built) {
    entry.used = ++clock;
    if (before?.key === key && before.built === entry.built) return before;
    const now = { key, built: entry.built }, kept = figuresOf(mesh);
    last.set(mesh, now);
    kept.samples = samplesOf(entry.built); kept.ms = msOf(entry.built);
    return now;
  }
  if (drag) {
    if (!drag.busy && drag.tried !== record) preview(mesh, record, drag);
    return before;
  }
  if (!entry && maker && answered(mesh) && !(performance.now() < (troubled.get(key)?.after ?? 0))) {
    asked.set(mesh, key);
    requested(record).catch(() => { /* Told, and the Cage takes no part. */ });
  }
  return entries.get(key)?.failure === undefined ? before : undefined;
}

/** The grid a Cage shows (cageShown), if any. */
export const cageBuilt = (mesh: Mesh): CageBuilt | undefined => cageShown(mesh)?.built;

/** Whether `mesh` is a Cage with no grid to show: it takes no part yet (or, its grid not made, at all). */
export const cageWaiting = (mesh: Mesh): boolean => isCage(mesh) && !cageShown(mesh);

/** Why `mesh`'s grid could not be made, where the cage engine refused its record: kept for good, until the record
 * changes. None while its grid is coming or has come, nor while it waits to be asked for again after the helper's
 * trouble, which is no fault of the cage's. */
export function cageFailure(mesh: Mesh): string | undefined {
  const record = recordOf(mesh);
  return record ? entries.get(cageKey(record))?.failure : undefined;
}

/** Whether the cage helper could not make `mesh`'s grid when it was last asked, for its own trouble (not the cage's),
 * and the grid has not come since: asked for again after a wait, it may not come then either, so nobody is promised it
 * in a moment. */
export function cageTroubled(mesh: Mesh): boolean {
  const record = recordOf(mesh);
  if (!record) return false;
  const key = cageKey(record), entry = entries.get(key);
  return troubled.has(key) && !entry?.built && entry?.failure === undefined;
}

/** Whether `mesh`'s own grid, its record's, is still to come: neither made nor refused (while the cage helper could not
 * make it just now, too). A Cage whose points have moved shows its last grid meanwhile (cageShown), but an export waits
 * for its new one (cagesSettled). */
export function cageAwaited(mesh: Mesh): boolean {
  const record = recordOf(mesh);
  if (!record) return false;
  const entry = entries.get(cageKey(record));
  return !entry?.built && entry?.failure === undefined;
}

/** A Cage's extent in its own frame, in millimetres: the box of the surface it shows (empty while it has none). */
export function cageBounds(mesh: Mesh): Box3 {
  const bounds = cageBuilt(mesh)?.bounds;
  return bounds ? new Box3(new Vector3(bounds[0], bounds[1], bounds[2]), new Vector3(bounds[3], bounds[4], bounds[5])) : new Box3();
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
 * grid coming, or its points dragged; none while it shows nothing) and the helper's milliseconds for that grid, its
 * last drag or the one under way, and why its form could not be made. */
export function cageReport() {
  return {
    draggedLast,
    helperBytes: helperMemory && helperMemory.engine + helperMemory.geometry,
    of(mesh: Mesh) {
      const record = recordOf(mesh), entry = record && entries.get(cageKey(record)), own = entry?.built, kept = figures.get(mesh.uuid);
      // (The figures kept are of the settled grid it showed last: said only while it still shows that grid, its points
      // dragged or its record's own grid coming. One whose own grid could not be made takes no part, nor does one made
      // afresh, a project opened again say, until its own grid has come: the line says so instead.)
      const showing = !own && last.has(mesh) && (drags.has(mesh) || entry?.failure === undefined);
      const settled = own ? { samples: samplesOf(own), ms: msOf(own) } : showing ? kept : undefined, count = kept?.drag;
      // (A drag let go, or read, while the form on screen was behind the hand: counted to its last new form.)
      const drag: CageDragFigures | undefined = count && { forms: count.forms, helperMs: count.helperMs, answered: count.answered,
        ms: count.behind + (count.owed !== undefined && count.to !== undefined && count.to > count.owed ? count.to - count.owed : 0) };
      return { samples: settled?.samples, ms: settled?.ms, drag, dragging: drags.has(mesh), failure: cageFailure(mesh) };
    },
  };
}

/** Every Cage among `meshes` with its own grid, as an export needs them: those coming waited for, those not asked
 * for asked for. One whose grid could not be made takes no part, as a hidden shape takes none: why is returned. */
export async function cagesSettled(meshes: readonly Mesh[]): Promise<string[]> {
  const records = [...new Set(meshes.flatMap(mesh => recordOf(mesh) ?? []))];
  const settled = await Promise.allSettled(records.map(requested));
  return settled.flatMap(result => result.status === 'rejected' ? [reason(result.reason)] : []);
}
