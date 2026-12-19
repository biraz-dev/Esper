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
// until its new one comes; exports wait for the new one (cagesSettled).

/** What makes Cages' grids: the cage helper on the page (cage-client.ts), the helper's own work in tests. */
export type CageGridMaker = { build(model: CageModel, pixel?: number): Promise<CageBuilt> | CageBuilt };
/** A Cage's grid as it is drawn, meshed and exported, and the key it is kept under (its record's). */
export type CageShown = { key: string; built: CageBuilt };
/** `used`: when it was last asked for, by a count (the least recently used make way first). */
type Entry = { built?: CageBuilt; failure?: string; coming?: Promise<CageBuilt>; used: number };

/** The most bytes of grids and triangles kept. */
const LIMIT = 256 * 1024 * 1024;
const entries = new Map<string, Entry>(), keys = new WeakMap<object, string>(), last = new WeakMap<Mesh, CageShown>();
let held = 0, clock = 0, maker: CageGridMaker | undefined, told: (failure?: string) => void = () => {};

/** Where Cages' grids are made from now on (none: nowhere), and what is told when one comes, or could not be made. */
export function setCageGridMaker(next: CageGridMaker | undefined, onChange: (failure?: string) => void = () => {}) {
  maker = next; told = onChange;
}
/** Forgets every grid made (for tests). */
export function clearCageGrids() { entries.clear(); held = 0; }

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
const bytesOf = (built: CageBuilt) => built.grid.byteLength + built.triangles.byteLength;
const reason = (error: unknown) => error instanceof Error ? error.message : String(error);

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
    keep(key, made, built); told();
    return built;
  }, error => {
    if (entries.get(key) === made) { made.failure = reason(error); delete made.coming; told(made.failure); }
    throw error;
  });
  entries.set(key, made);
  return made.coming;
}

/** The grid a Cage is drawn, meshed and exported from, and its key: its record's, once it has come; until then, the
 * one it showed before its record changed. None for a new Cage whose grid has not come, or for a Cage whose grid
 * could not be made. Its own grid is asked for, if nobody has asked. */
export function cageShown(mesh: Mesh): CageShown | undefined {
  const record = recordOf(mesh);
  if (!record) return undefined;
  const key = cageKey(record), before = last.get(mesh);
  let entry = entries.get(key);
  // (Made way for, and still shown by this Cage: kept again, not made again.)
  if (!entry && before?.key === key) { entries.set(key, entry = { used: ++clock }); keep(key, entry, before.built); }
  if (entry?.built) {
    entry.used = ++clock;
    if (before?.key === key && before.built === entry.built) return before;
    const now = { key, built: entry.built };
    last.set(mesh, now);
    return now;
  }
  if (!entry && maker) requested(record).catch(() => { /* Told, and the Cage takes no part. */ });
  return entries.get(key)?.failure === undefined ? before : undefined;
}

/** The grid a Cage shows (cageShown), if any. */
export const cageBuilt = (mesh: Mesh): CageBuilt | undefined => cageShown(mesh)?.built;

/** Whether `mesh` is a Cage with no grid to show: it takes no part yet (or, its grid not made, at all). */
export const cageWaiting = (mesh: Mesh): boolean => isCage(mesh) && !cageShown(mesh);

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

/** Every Cage among `meshes` with its own grid, as an export needs them: those coming waited for, those not asked
 * for asked for. One whose grid could not be made takes no part, as a hidden shape takes none: why is returned. */
export async function cagesSettled(meshes: readonly Mesh[]): Promise<string[]> {
  const records = [...new Set(meshes.flatMap(mesh => recordOf(mesh) ?? []))];
  const settled = await Promise.allSettled(records.map(requested));
  return settled.flatMap(result => result.status === 'rejected' ? [reason(result.reason)] : []);
}
