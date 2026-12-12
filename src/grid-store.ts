import type { SDFBuffer } from './sdf-buffers';
import type { SDFJob } from './sdf-job';
import { normalizeVolumeSettings, type VolumeSettings, type VolumeSource } from './volume-types';

// Converted meshes' grids, kept in this browser (IndexedDB) by the geometry
// worker. Converting a mesh takes from a fifth of a second to several
// seconds, and a project stores its meshes, not their grids: every project
// opened, every recovery restored, converted each To SDF object again. A grid
// is the same bytes for the same triangles, voxel, band and kernel, so one
// made once is read back instead.
//
// Whatever goes wrong here is a miss: the mesh is converted as before. The
// store never fails a job, never keeps one waiting past its deadline, and
// never hands back a grid that today's kernel would not have made (its key
// holds the kernel's own digest, and what is read is checked against the
// request before it is used).

const DATABASE = 'esper-grids', BYTES = 'bytes', FACTS = 'facts';
/** The record layout: in every key, so another layout's records are never read. */
const FORMAT = 1;
/** The most it keeps, whatever the browser allows, and what it leaves free
 * of the browser's allowance for the recovery copies. */
const MOST = 512 * 1024 * 1024, RESERVE = 256 * 1024 * 1024;
/** How long a read may take before the job goes on without it. */
const READ_MS = 250;

type Fact = { size: number; used: number };
export type GridStore = {
  /** The grid kept under `key`, or nothing (not kept, unreadable, or too slow). */
  get(key: string): Promise<Uint8Array | undefined>;
  /** Keeps a copy of `bytes`, taken before this returns (the caller may
   * transfer its array at once); whether it was kept. */
  put(key: string, bytes: Uint8Array): Promise<boolean>;
  remove(key: string): Promise<void>;
  /** No longer used this session (it could not be opened, or answered too slowly twice). */
  readonly off: boolean;
};
export type GridStoreOptions = {
  factory?: IDBFactory; now?: () => number;
  /** The browser's allowance and what is used of it, where it says. */
  estimate?: () => Promise<{ quota?: number; usage?: number }>;
  readMs?: number;
};

const settled = <T>(request: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error ?? new Error('The request failed.'));
});
const finished = (transaction: IDBTransaction) => new Promise<void>((resolve, reject) => {
  transaction.oncomplete = () => resolve();
  transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error('The transaction was aborted.'));
});

export function createGridStore(options: GridStoreOptions = {}): GridStore {
  const factory = options.factory ?? (globalThis as { indexedDB?: IDBFactory }).indexedDB, now = options.now ?? Date.now;
  const estimate = options.estimate ?? (() => navigator.storage.estimate());
  let off = !factory, slow = 0, database: Promise<IDBDatabase> | undefined, budget: Promise<number> | undefined;
  function open() {
    return database ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory!.open(DATABASE, 1);
      request.onupgradeneeded = () => { request.result.createObjectStore(BYTES); request.result.createObjectStore(FACTS); };
      request.onsuccess = () => {
        const db = request.result;
        // (One made empty by something else has nowhere to keep them.)
        if (!db.objectStoreNames.contains(BYTES) || !db.objectStoreNames.contains(FACTS)) { db.close(); reject(new Error('The store has no place for grids.')); return; }
        // Another page forgetting them all (Settings) must not wait on this one.
        db.onversionchange = () => { db.close(); off = true; };
        resolve(db);
      };
      request.onerror = request.onblocked = () => reject(request.error ?? new Error('The store could not be opened.'));
    }).catch(error => { off = true; throw error; });
  }
  // What it may hold: within the browser's allowance, a fifth of it at most,
  // and never the room the recovery copies need.
  const allowed = () => budget ??= estimate().then(({ quota, usage }) => quota === undefined ? MOST
    : Math.max(0, Math.min(MOST, quota / 5, quota - (usage ?? 0) - RESERVE)), () => MOST);
  async function facts(db: IDBDatabase): Promise<[string, Fact][]> {
    const store = db.transaction(FACTS, 'readonly').objectStore(FACTS);
    const [keys, values] = await Promise.all([settled(store.getAllKeys()), settled(store.getAll())]);
    return keys.map((key, i) => [String(key), values[i] as Fact]);
  }
  async function drop(db: IDBDatabase, keys: string[]) {
    if (!keys.length) return;
    const transaction = db.transaction([BYTES, FACTS], 'readwrite');
    for (const key of keys) { transaction.objectStore(BYTES).delete(key); transaction.objectStore(FACTS).delete(key); }
    await finished(transaction);
  }
  async function write(db: IDBDatabase, key: string, copy: ArrayBuffer) {
    const transaction = db.transaction([BYTES, FACTS], 'readwrite');
    transaction.objectStore(BYTES).put(copy, key);
    transaction.objectStore(FACTS).put({ size: copy.byteLength, used: now() } satisfies Fact, key);
    await finished(transaction);
  }
  async function read(key: string): Promise<Uint8Array | undefined> {
    const db = await open(), transaction = db.transaction([BYTES, FACTS], 'readonly');
    const [bytes, fact] = await Promise.all([settled(transaction.objectStore(BYTES).get(key)), settled(transaction.objectStore(FACTS).get(key))]) as [ArrayBuffer | undefined, Fact | undefined];
    if (!bytes && !fact) return undefined;
    // Half a record, or one cut short: forgotten.
    if (!(bytes instanceof ArrayBuffer) || !fact || bytes.byteLength !== fact.size) { void drop(db, [key]).catch(() => {}); return undefined; }
    // (Noted as used, for what goes first when room is short; nothing waits on it.)
    try { db.transaction(FACTS, 'readwrite').objectStore(FACTS).put({ size: fact.size, used: now() } satisfies Fact, key); } catch { /* A miss next time at worst. */ }
    return new Uint8Array(bytes);
  }
  return {
    get off() { return off; },
    async get(key) {
      if (off) return undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const late = new Promise<'late'>(resolve => { timer = setTimeout(() => resolve('late'), options.readMs ?? READ_MS); });
        const result = await Promise.race([read(key), late]);
        if (result === 'late') { if (++slow >= 2) off = true; return undefined; }
        return result;
      } catch { return undefined; }
      finally { clearTimeout(timer); }
    },
    put(key, bytes) {
      if (off) return Promise.resolve(false);
      // Its own bytes only (a view's buffer may hold more), before anything is awaited.
      let copy: ArrayBuffer;
      try { copy = bytes.slice().buffer as ArrayBuffer; } catch { return Promise.resolve(false); }
      return (async () => {
        const db = await open(), most = await allowed();
        if (copy.byteLength > most) return false;
        // The least recently used make way, and are gone before the new one is written.
        const kept = (await facts(db)).filter(([other]) => other !== key).sort((a, b) => a[1].used - b[1].used);
        let total = kept.reduce((sum, [, fact]) => sum + fact.size, 0);
        const out: string[] = [];
        while (kept.length && total + copy.byteLength > most) { const [other, fact] = kept.shift()!; out.push(other); total -= fact.size; }
        await drop(db, out);
        try { await write(db, key, copy); return true; } catch {
          // The browser had less room than it said: half of what is kept goes, once.
          await drop(db, kept.slice(0, Math.ceil(kept.length / 2)).map(([other]) => other));
          await write(db, key, copy); return true;
        }
      })().catch(() => false);
    },
    async remove(key) {
      if (off) return;
      try { await drop(await open(), [key]); } catch { /* Nothing to forget. */ }
    },
  };
}

/** Forgets every grid kept in this browser (workers holding the store let go of it). */
export function forgetGrids(factory: IDBFactory | undefined = (globalThis as { indexedDB?: IDBFactory }).indexedDB) {
  try { factory?.deleteDatabase(DATABASE); } catch { /* Nothing kept. */ }
}

const hex = (buffer: ArrayBuffer) => Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
/** The SHA-256 of `bytes`; null where the page may not hash (plain http that is not this machine). */
export async function contentDigest(bytes: ArrayBufferView | ArrayBuffer): Promise<string | null> {
  const subtle = (globalThis as { crypto?: Crypto }).crypto?.subtle;
  if (!subtle) return null;
  try { return hex(await subtle.digest('SHA-256', bytes as BufferSource)); } catch { return null; }
}

/** What a grid is the same for: its triangles (their digest), the voxel as
 * the kernel reads it (a float32), the band, whether shells nest, and the
 * kernel that makes it. Not the RAM allowance, the viewport or export
 * quality, or anything of the object: those change no byte of it. (A grid
 * read back may be one today's allowance would refuse to make: harmless.) */
export function gridKey(positions: string, settings: Partial<VolumeSettings>, kernel: string): string {
  const { voxelSize, bandVoxels, nested } = normalizeVolumeSettings(settings);
  const voxel = new Uint32Array(new Float32Array([voxelSize]).buffer)[0].toString(16);
  return `${positions}:${voxel}:${bandVoxels}:${nested ? 'n' : 'x'}:${kernel}:${FORMAT}`;
}

/** Whether `grid` is the one a conversion of `source` at `settings` makes, as
 * far as its header tells (`meta`: the kernel's reading of it, which throws
 * for what is no grid): its voxel, its band, and a box that holds the
 * triangles. The kernel alone takes another mesh's grid without a word. */
function fits(grid: Uint8Array, source: Float32Array, settings: Partial<VolumeSettings>, meta: (grid: Uint8Array) => number[]): boolean {
  try {
    const { voxelSize, bandVoxels } = normalizeVolumeSettings(settings), voxel = Math.fround(voxelSize), values = meta(grid);
    if (values[6] !== voxel || Math.abs(values[7] - voxel * bandVoxels) > 1e-5 * voxel * bandVoxels) return false;
    const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < source.length; i++) { const axis = i % 3, value = source[i]; if (value < low[axis]) low[axis] = value; if (value > high[axis]) high[axis] = value; }
    return [0, 1, 2].every(axis => values[axis] <= low[axis] + voxel && values[axis + 3] >= high[axis] - voxel);
  } catch { return false; }
}

type Sourced = { settings: VolumeSettings; source: VolumeSource };
const volumesOf = (job: SDFJob) => [...job.objects, ...(job.cut ? [job.cut.cutter] : [])].flatMap(object => object.volume ? [object.volume as Sourced] : []);
// A source's triangles are hashed once: the worker keeps the same array from job to job (kept-sources.ts).
const digests = new WeakMap<Float32Array, Promise<string | null>>();
const digestOf = (positions: Float32Array) => {
  let digest = digests.get(positions);
  if (!digest) digests.set(positions, digest = contentDigest(positions));
  return digest;
};

/** What `storedGrids` found for a job: each source's key in the store (by
 * its page key and settings), and the grids it read from there. */
export type GridLookup = { keys: Map<Sourced, string>; read: Set<Uint8Array> };

/** Before a job runs: each converted mesh it holds without its grid (the
 * page keeps few) is given the one kept in the store, where there is one
 * and it fits; the job then converts nothing for it. `kernel`: the digest of
 * the kernel's module. A warm-up converts nothing worth a read. */
export async function storedGrids(job: SDFJob, store: GridStore, kernel: Promise<string | null>, meta: (grid: Uint8Array) => number[]): Promise<GridLookup> {
  const found: GridLookup = { keys: new Map(), read: new Set() };
  if (store.off || job.warm) return found;
  const digest = await kernel;
  if (!digest) return found;
  await Promise.all(volumesOf(job).map(async volume => {
    const { source } = volume;
    if (source.grid || !source.positions?.length) return;
    const positions = await digestOf(source.positions);
    if (!positions) return;
    const key = gridKey(positions, volume.settings, digest);
    found.keys.set(volume, key);
    const grid = await store.get(key);
    if (!grid) return;
    if (!fits(grid, source.positions, volume.settings, meta)) { void store.remove(key); return; }
    // (Volumes of one source and settings share the descriptor's source object or not: each gets it.)
    source.grid = grid; found.read.add(grid);
  }));
  return found;
}

/** After a job: the grids it converted are kept, and those it read from the
 * store are marked so in what goes back to the page (`sourceStored`). */
export function keepGrids(job: SDFJob, buffers: SDFBuffer[], lookup: GridLookup, store: GridStore): void {
  const converted = new Map<string, Uint8Array>();
  for (const buffer of buffers) {
    const grid = buffer.volume?.source.grid;
    if (!buffer.volume || !grid) continue;
    if (lookup.read.has(grid)) buffer.volume.metrics.sourceStored = true;
    else if (!buffer.volume.metrics.sourceCached) converted.set(buffer.volume.source.key, grid);
  }
  if (store.off || !converted.size) return;
  for (const [volume, key] of lookup.keys) {
    const grid = converted.get(volume.source.key);
    if (grid && !lookup.read.has(grid)) void store.put(key, grid);
  }
}

/** A job that used a grid from the store failed: those records are not trusted again. */
export function distrustGrids(lookup: GridLookup, store: GridStore): void {
  for (const [volume, key] of lookup.keys) if (volume.source.grid && lookup.read.has(volume.source.grid)) void store.remove(key);
}
