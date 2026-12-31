import * as THREE from 'three';
import VolumeTextureWorker from './volume-texture-worker?worker&inline';
import type { VolumeTextureData } from './volume-texture';
import type { GridTexture } from './volume-kernel';
import type { PreviewVolume } from './sdf-raymarch';

// Converted meshes' display textures on the GPU (volume-texture.ts), built in
// a worker of their own, kept while they are used, and released after.

/** The key a source's textures built with Crisp edges go by (`get`): its own, marked. */
export const crispKey = (key: string, crisp: boolean) => crisp ? `${key} crisp` : key;

/** Bytes of texels kept at most, and textures kept for meshes not drawn. */
const BYTES_LIMIT = 256 * 1024 * 1024, UNUSED_KEPT = 4;
/** A near texture of no more texels than this is not made coarser for a GPU
 * that ran out of memory: one that refuses it draws no converted mesh. */
const LEAST_TEXELS = 262_144;

type Message = { type: 'result'; id: number; data: VolumeTextureData; parts?: Float32Array; stored?: boolean } | { type: 'error'; id: number; error: string };
// `near` (an entry's, and a build's): how far outside and inside its surface its near texture holds exact
// distances, as asked (`widths`); none (0) where it holds them to its band only.
type Near = readonly [number, number];
type Build = { cap: number; voxel: number; near: Near };
type Entry = { volume?: PreviewVolume; near?: Near; bytes: number; used: number; pending?: Build & { id: number }; failed?: number;
  /** Asked for while another was being built: sent once that one is done (`ask`). */
  next?: Build & { send: () => void };
  /** Told once nothing is being built for it any more (`built`). */
  waiting?: (() => void)[];
  /** What each mesh drawn from it (`get`'s owner) asked for, and in which frame: copies of one mesh share it. */
  asks?: Map<string, Asked>;
  /** A widened build failed (no memory for its search, or the worker was lost): none is asked for again this
   * session, and its plain textures draw it, as they did before widening (`wanted`). */
  plain?: boolean;
  /** Passing textures held back in this frame while their owner's last are built (`passing`). */
  heldBack?: number };
type Asked = { cap: number; needed: number; wide: Near; frame: number };

/** `bytes`: the geometry module; `onReady`: a texture can be drawn now;
 * `maxCount`: the most texels along a 3D texture's axis this GPU takes;
 * `nearTexels`: the most texels a near texture holds, where asked for
 * (volume-texture.ts NEAR_TEXELS otherwise); `store`: whether textures are
 * kept in this browser and read back from it (texture-store.ts). */
export function createVolumeTextures(bytes: Uint8Array, onReady: () => void, maxCount = 256,
  worker: () => Worker = () => new VolumeTextureWorker(), nearTexels?: number, store: () => boolean = () => false) {
  const entries = new Map<string, Entry>();
  // For each converted mesh (`get`'s owner), the source key whose textures it
  // was last drawn with: drawn on while those of a new grid are built.
  const shown = new Map<string, string>();
  // For each converted mesh (`get`'s owner), the passing textures last sent to be built for it (a Cage's drag pose,
  // cage-volumes.ts). Its poses can come faster than their textures are built: each sent in turn, they would queue
  // in the worker, and the pose shown would never be ready while it moves. So while those are built a newer pose's
  // are held back, the newest asked being sent once they are done; and once built they are drawn in the place of
  // the newer pose's (`shown`), until those are built, or the owner's settled ones are drawn.
  const passing = new Map<string, string>();
  // Entries with a texture sent to the GPU since `drawn` last asked about them.
  const sent = new Set<Entry>();
  // The GPU did not take a near texture: none of as many texels is made again this session.
  let refused = false;
  let instance: Worker | undefined, serial = 0, frame = 0;
  // The entry whose near texture the worker widened last, and keeps to widen again from (volume-texture-worker.ts):
  // it is told to let it go once that entry is not drawn (deleted, hidden, another project opened, evicted).
  let keptWide: Entry | undefined;
  // Textures read back from the ones kept in this browser, and textures built, this session.
  const counts = { stored: 0, built: 0 };
  // `channels` 2: a near texture built with Crisp edges, two half floats a texel.
  function texture(entry: Entry, texels: Uint16Array, [nx, ny, nz]: number[], channels?: 2) {
    const result = new THREE.Data3DTexture(texels, nx, ny, nz);
    result.format = channels === 2 ? THREE.RGFormat : THREE.RedFormat; result.type = THREE.HalfFloatType;
    result.minFilter = result.magFilter = THREE.LinearFilter;
    result.wrapS = result.wrapT = result.wrapR = THREE.ClampToEdgeWrapping;
    // Rows of two-byte texels need not start on four bytes.
    result.unpackAlignment = 1; result.generateMipmaps = false; result.needsUpdate = true;
    // (The renderer calls this as it sends the texture: in the first frame
    // that draws it, which need not be the first that asks for it.)
    result.onUpdate = () => { sent.add(entry); };
    return result;
  }
  // Whether `near` is the lattice `volume`'s near texture holds: the same
  // grid's, whose texels do not depend on how far the far texture reaches.
  const sameLattice = (volume: PreviewVolume, near: GridTexture) => volume.nearSpacing === near.spacing && volume.band === near.band
    && near.origin.every((value, axis) => value === volume.nearOrigin.getComponent(axis)) && near.counts.every((count, axis) => count === volume.nearCounts.getComponent(axis));
  // (And widened as far: volume-texture.ts widen.)
  const sameNear = (volume: PreviewVolume, near: GridTexture & { reach?: [number, number] }) => sameLattice(volume, near)
    && volume.reach?.[0] === near.reach?.[0] && volume.reach?.[1] === near.reach?.[1];
  // Whether `far` is the far texture `volume` holds: the same lattice and reach (the same grid's, whose texels
  // do not depend on how far its near texture was widened).
  const sameFar = (volume: PreviewVolume, far: VolumeTextureData['far']) => volume.cap === far.cap && volume.farSpacing === far.spacing
    && far.origin.every((value, axis) => value === volume.farOrigin.getComponent(axis)) && far.counts.every((count, axis) => count === volume.farCounts.getComponent(axis));
  // `kept`: the entry's textures so far, where the new near texture would be
  // the one they have: that one stays, and only the far one is sent again.
  // `keptFar`: likewise where the far texture would be the one they have (a near texture widened farther).
  // `parts`: the boxes that hold its solid (volume-parts.ts), as the worker worked them out from the near texels.
  function upload(entry: Entry, { near, far }: VolumeTextureData, voxel: number, kept?: PreviewVolume, parts?: Float32Array, keptFar?: PreviewVolume): PreviewVolume {
    return {
      near: kept?.near ?? texture(entry, near.texels, near.counts, near.channels), far: keptFar?.far ?? texture(entry, far.texels, far.counts),
      nearOrigin: new THREE.Vector3(...near.origin), nearSpacing: near.spacing, nearCounts: new THREE.Vector3(...near.counts),
      farOrigin: new THREE.Vector3(...far.origin), farSpacing: far.spacing, farCounts: new THREE.Vector3(...far.counts),
      // (`threshold`: where the far texture answers, a texel short of the band. Widened, a texel short of the farther of its
      // reaches, and read by nothing: a group draws it to the hand-over of the reach it asks, sdf.ts drawnReach.)
      band: near.band, threshold: Math.max(0, Math.max(near.band, ...near.reach ?? []) - near.spacing), cap: far.cap, stride: Math.max(1, Math.round(near.spacing / voxel)),
      ...(near.reach ? { reach: [...near.reach] as [number, number] } : {}),
      ...(parts?.length ? { parts } : {}),
      ...((kept ? kept.crisp : near.channels === 2) ? { crisp: true } : {}),
    };
  }
  function release(entry: Entry) { entry.volume?.near.dispose(); entry.volume?.far.dispose(); entry.volume = undefined; entry.bytes = 0; sent.delete(entry); }
  function settle(entry: Entry) { const waiting = entry.waiting; entry.waiting = undefined; waiting?.forEach(done => done()); }
  // The least recently drawn go first, beyond the byte limit or the few kept unused.
  function evict() {
    const ordered = [...entries].sort((a, b) => a[1].used - b[1].used);
    let total = ordered.reduce((sum, [, entry]) => sum + entry.bytes, 0), unused = ordered.filter(([, entry]) => entry.used < frame).length;
    for (const [key, entry] of ordered) {
      if (entry.used >= frame || total <= BYTES_LIMIT && unused <= UNUSED_KEPT) break;
      total -= entry.bytes; unused--; release(entry); entries.delete(key); settle(entry);
      for (const [owner, drawn] of shown) if (drawn === key) shown.delete(owner);
      for (const [owner, building] of passing) if (building === key) passing.delete(owner);
    }
  }
  // The worker, started where there is none. None where none can be started
  // (a page that allows no workers): what it would build is left to its mesh.
  function start(): Worker | undefined {
    if (instance) return instance;
    try { instance = worker(); } catch { return undefined; }
    instance.postMessage({ type: 'init', bytes: bytes.slice().buffer });
    instance.onmessage = ({ data }: MessageEvent<Message>) => {
      const found = [...entries].find(([, entry]) => entry.pending?.id === data.id);
      // (The worker keeps in this browser only the textures the page takes into its cache, drawn or not: it is told
      // which, by their build.)
      const answer = (type: 'keep' | 'drop') => { if (data.type === 'result' && !data.stored) instance?.postMessage({ type, id: data.id }); };
      // (A widened build the worker keeps, answered or not, of a source no longer here; or the one it kept, gone
      // from here while another of its builds was under way: let go.)
      if (!found) {
        answer('drop');
        if (data.type === 'result' && data.data.near.reach || keptWide && ![...entries.values()].includes(keptWide)) { instance?.postMessage({ type: 'forget' }); keptWide = undefined; }
        return;
      }
      const [key, entry] = found, { cap, voxel, near } = entry.pending!;
      entry.pending = undefined;
      // (A frame asked for: what stands in, plain textures held or built, is drawn or asked with the page at rest.)
      if (data.type === 'error') { failure(entry, { cap, voxel, near }); entry.next = undefined; console.warn(`Volume display: ${data.error}`); settle(entry); onReady(); return; }
      if (data.stored) counts.stored++; else counts.built++;
      if (data.data.near.reach) keptWide = entry;
      // Textures asked for since are built in their place, from these (the worker keeps them): these are not sent
      // to the GPU, a texture as large as the near one is a hitch on the page's thread, and those held stand in;
      // unless they serve an ask still standing (another copy's, which the next holds too) that those held do not.
      const next = entry.next;
      entry.next = undefined;
      if (next && !standing(entry).some(asked => serves({ cap, voxel, near }, asked.cap, asked.wide) && !holds(entry, asked))) { answer('drop'); next.send(); return; }
      answer('keep');
      // Textures that reach farther (a blend or a wall grew) hold the same
      // near texture, at a fine detail many times the far one's size: it is
      // not sent again.
      // So too a far texture reaching as far, with a near one widened farther.
      const kept = entry.volume && sameNear(entry.volume, data.data.near) ? entry.volume : undefined;
      const keptFar = !kept && entry.volume && sameFar(entry.volume, data.data.far) ? entry.volume : undefined;
      // (Its boxes with it: the worker sends none for a near texture on the lattice it was told the page holds,
      // widened or not, whose values past its band less the grid's voxel do not move them: volume-parts.ts withinLimit.)
      const parts = data.parts ?? (entry.volume && sameLattice(entry.volume, data.data.near) ? entry.volume.parts : undefined);
      if (kept) kept.far.dispose(); else if (keptFar) keptFar.near.dispose(); else release(entry);
      entry.volume = upload(entry, data.data, voxel, kept, parts, keptFar); entry.near = near;
      entry.bytes = data.data.near.texels.byteLength + data.data.far.texels.byteLength;
      // (Passing textures, built: drawn in the place of the newer pose's their owner asks meanwhile.)
      for (const [owner, building] of passing) if (building === key) shown.set(owner, key);
      next?.send();
      if (!entry.pending) settle(entry);
      evict(); onReady();
    };
    // A worker that cannot run leaves what it was building to its mesh, and
    // is let go: it answers nothing more, so what is asked for later goes to
    // a fresh one (else a new detail stayed building for good, its mesh
    // drawn, and a bake waited until Escape). One that cannot run either
    // fails each source once.
    const failed = instance;
    instance.onerror = event => {
      event.preventDefault?.();
      if (instance !== failed) return;
      failed.terminate(); instance = undefined;
      for (const entry of entries.values()) if (entry.pending) { failure(entry, entry.pending); entry.pending = entry.next = undefined; settle(entry); }
      onReady();
    };
    return instance;
  }
  // How far textures must reach to hold distances `reach` beyond a surface,
  // and the reach they are built with: past the band, rounded up to a power
  // of two voxels, so that a little more blend does not build them again. A
  // reach of a power of two voxels can round to a cap a hair short of it:
  // that one is enough (else it would be built again and again).
  function extent(reach: number, voxel: number, band: number) {
    const needed = Math.max(reach, band + 2 * voxel);
    return { needed: needed * (1 - 1e-9), cap: voxel * 2 ** Math.ceil(Math.log2(needed / voxel)) };
  }
  // How far outside and inside its surface a near texture is asked to hold exact distances (`near`, as `get`
  // takes it), as it is built: none where its band holds them (two texels short of the reach: volume-texture.ts
  // widen), else rounded up to a quarter of an octave of voxels, so that a little more blend does not build it
  // again (a power of two cost a sixth more of the build's time for the owner's sculpt).
  function widths(near: Near | undefined, voxel: number, band: number): Near {
    const width = (reach: number) => !(reach > 0) || reach + 2 * voxel <= band ? 0 : voxel * 2 ** (Math.ceil(4 * Math.log2(reach / voxel) - 1e-9) / 4);
    return near ? [width(near[0]), width(near[1])] : [0, 0];
  }
  // How far an entry's near texture is asked to hold exact distances (`widths`): none after a widened build failed.
  const wanted = (entry: Entry | undefined, near: Near | undefined, voxel: number, band: number): Near => entry?.plain ? [0, 0] : widths(near, voxel, band);
  // A build that failed: a widened one leaves the entry to its plain textures (those held, or built plain), any
  // other to its mesh, reaching as far.
  function failure(entry: Entry, build: Build) {
    if (build.near[0] > 0 || build.near[1] > 0) entry.plain = true; else entry.failed = build.cap;
  }
  // Whether a near texture built for `held` holds what `asked` asks: as far each way, or farther.
  const covers = (held: Near | undefined, asked: Near) => asked[0] <= (held?.[0] ?? 0) && asked[1] <= (held?.[1] ?? 0);
  // Whether `build` holds what is asked: a far texture reaching `cap`, a near one as wide as `wide`.
  const serves = (build: Build | undefined, cap: number, wide: Near) => !!build && build.cap >= cap && covers(build.near, wide);
  // Whether the textures an entry holds serve `asked`.
  const holds = (entry: Entry, asked: Asked) => !!entry.volume && entry.volume.cap >= asked.needed && covers(entry.near, asked.wide);
  // The asks of the meshes drawn from an entry in this frame or the one before.
  const standing = (entry: Entry) => [...entry.asks?.values() ?? []].filter(asked => asked.frame >= frame - 1);
  // Asks the worker for an entry's textures (reaching `cap`, `wide`) unless they are being built: at once, or,
  // while others are being built for it, once those are done (in place of any asked for meanwhile, which they
  // cover). One build at a time for each source: a slider dragged across many reaches builds few, and the
  // worker does not build textures no longer wanted. As far and as wide as those held or being built (the one
  // under way too: two copies whose asks neither holds the other's are both served by the next).
  function ask(entry: Entry, builder: Worker, grid: Uint8Array, triangles: Float32Array, cap: number, wide: Near, voxel: number, crisp: boolean, kept: boolean) {
    const most = (builds: (Build | undefined)[]): Build => ({ voxel, cap: Math.max(cap, ...builds.map(build => build?.cap ?? 0)),
      near: [0, 1].map(side => Math.max(wide[side], ...builds.map(build => build?.near[side] ?? 0))) as unknown as Near });
    const send = (build: Build) => {
      const id = ++serial;
      entry.pending = { ...build, id };
      // (`have`: the near texture held, where it has its boxes, so that the worker need not work them out again.)
      const held = entry.volume?.parts ? entry.volume : undefined;
      builder.postMessage({ type: 'build', id, grid, triangles, cap: build.cap, voxel: build.voxel, maxCount, ...(build.near[0] || build.near[1] ? { near: build.near } : {}),
        ...(nearTexels !== undefined ? { nearTexels } : {}), ...(kept && store() ? { store: true } : {}), ...(crisp ? { crisp: true } : {}),
        ...(held ? { have: { spacing: held.nearSpacing, band: held.band, origin: held.nearOrigin.toArray(), counts: held.nearCounts.toArray() } } : {}) });
    };
    if (!entry.pending) { send(most([entry.volume && { cap: entry.volume.cap, voxel, near: entry.near ?? [0, 0] }])); return; }
    const build = most([entry.pending, entry.next]);
    entry.next = { ...build, send: () => send(most([build, entry.volume && { cap: entry.volume.cap, voxel, near: entry.near ?? [0, 0] }])) };
  }
  // An entry's textures, about to be drawn.
  function draw(entry: Entry) { entry.used = frame; return entry.volume!; }
  return {
    /** A source about to be converted (To SDF): the worker builds the tree
     * of `triangles` its far texture needs while the grid is made. */
    prepare(triangles: Float32Array) {
      if (triangles.length) start()?.postMessage({ type: 'prepare', triangles });
    },
    /** Starts the worker ahead of a build that is on its way (a project being opened). */
    warm() { start(); },
    /** Marks the start of a frame: textures not asked for since are unused. */
    frame() {
      if (keptWide && keptWide.used < frame && !keptWide.pending) { instance?.postMessage({ type: 'forget' }); keptWide = undefined; }
      evict(); frame++;
    },
    /** The display textures of the converted mesh `owner` (a name for it and
     * its source: textures stand in for one another under one owner only)
     * whose source is `key`, holding distances `reach` beyond its surface
     * (its local units): they are built from its grid and source triangles.
     * `voxel` and `band` are its grid's. Until they are ready, the textures
     * it has that reach less far, or else those it was last drawn with for
     * another grid (before a new detail or band), are drawn; null when it
     * has none. `crisp`: they are built with Crisp edges (volume-texture.ts);
     * such textures are another source to this file, under a `key` of their
     * own (`crispKey`), so those without stand in while they are built.
     * `near`: how far outside and inside its surface its near texture must
     * hold exact distances (where a group's blends are wide; sdf.ts
     * volumeReach): textures whose near texture holds them as far stand in
     * while it is built, and a near texture that holds them farther serves.
     * Where a widened build failed, plain textures serve (`Entry.plain`).
     * `kept`: false for passing textures (a Cage's drag preview, cage-volumes.ts), which the browser neither keeps nor
     * is asked for. */
    get(owner: string, key: string, grid: Uint8Array | undefined, triangles: Float32Array, reach: number, voxel: number, band: number, crisp = false, near?: Near,
      kept = true): PreviewVolume | null {
      const { needed, cap } = extent(reach, voxel, band);
      let entry = entries.get(key);
      if (!entry) entries.set(key, entry = { bytes: 0, used: frame });
      const wide = wanted(entry, near, voxel, band);
      entry.used = frame;
      entry.asks ??= new Map();
      for (const [other, asked] of entry.asks) if (asked.frame < frame - 1) entry.asks.delete(other);
      entry.asks.set(owner, { cap, needed, wide, frame });
      if (entry.volume && entry.volume.cap >= needed && covers(entry.near, wide)) { shown.set(owner, key); if (kept) passing.delete(owner); return draw(entry); }
      // (Passing textures wait while the owner's last passing ones are built, which are kept meanwhile: `passing`.)
      const building = kept ? undefined : passing.get(owner), under = building !== undefined && building !== key ? entries.get(building) : undefined;
      if (under?.pending) { under.used = frame; entry.heldBack = frame; }
      else if (grid && triangles.length && !serves(entry.pending, cap, wide) && !serves(entry.next, cap, wide) && !(entry.failed !== undefined && entry.failed >= cap)) {
        const builder = start();
        // (No worker can be started: left to its mesh, as by a worker that fails.)
        if (!builder) entry.failed = cap;
        else { ask(entry, builder, grid, triangles, cap, wide, voxel, crisp, kept); if (!kept) passing.set(owner, key); }
      }
      if (entry.volume) return draw(entry);
      const before = shown.get(owner), held = before !== undefined && before !== key ? entries.get(before) : undefined;
      return held?.volume ? draw(held) : null;
    },
    /** What stands between the source `key` and textures that reach as far
     * as asked (`reach`, `voxel` and `band` as `get` takes them): nothing
     * ('ready'), a build under way ('building'), a build that failed and is
     * not tried again ('failed'), or a grid to build them from ('wanted'). */
    state(key: string, reach: number, voxel: number, band: number, near?: Near): 'ready' | 'building' | 'failed' | 'wanted' {
      const { needed, cap } = extent(reach, voxel, band), entry = entries.get(key), wide = wanted(entry, near, voxel, band);
      if (entry?.volume && entry.volume.cap >= needed && covers(entry.near, wide)) return 'ready';
      if (serves(entry?.pending, cap, wide) || serves(entry?.next, cap, wide)) return 'building';
      return entry?.failed !== undefined && entry.failed >= cap ? 'failed' : 'wanted';
    },
    /** Whether textures for the source `key` are being built (`get` asked), or held back in this frame while
     * others of its owner's are (`passing`). */
    building(key: string) { const entry = entries.get(key); return !!entry?.pending || entry?.heldBack === frame; },
    /** After a frame is drawn. If it sent textures to the GPU, `refusal`
     * is asked then, and only then, whether the GPU did not take them (it
     * is given the textures of every entry it sent any of; main.ts reads
     * the WebGL errors, which waits for the GPU). If so, those textures are
     * dropped and built again, no near texture as large as the largest of
     * them made again this session (that one comes back at least a step
     * coarser); if that was already small, they are given up instead
     * (their meshes show them). 'again': it may have been another that went
     * with them; these are sent once more, as they are, and asked about then. */
    drawn(refusal: (textures: THREE.Data3DTexture[]) => boolean | 'again') {
      if (!sent.size) return;
      const asked = [...sent].filter(entry => entry.volume);
      sent.clear();
      const answer = asked.length > 0 && refusal(asked.flatMap(entry => [entry.volume!.near, entry.volume!.far]));
      if (!answer) return;
      if (answer === 'again') { for (const { volume } of asked) { volume!.near.dispose(); volume!.far.dispose(); } onReady(); return; }
      const largest = Math.max(...asked.map(entry => entry.volume!.nearCounts.x * entry.volume!.nearCounts.y * entry.volume!.nearCounts.z));
      for (const entry of asked) {
        const cap = entry.volume!.cap;
        release(entry);
        if (largest <= LEAST_TEXELS) entry.failed = cap;
      }
      if (largest > LEAST_TEXELS) { nearTexels = Math.min(nearTexels ?? Infinity, largest - 1); refused = true; }
      onReady();
    },
    /** For Stats: the bytes of texels held, the most kept, the most texels
     * along an axis, whether the GPU refused a near texture this session,
     * and how many textures were read back from this browser and how many built. */
    report() { return { bytes: [...entries.values()].reduce((sum, entry) => sum + entry.bytes, 0), limit: BYTES_LIMIT, maxCount, refused, stored: counts.stored, built: counts.built }; },
    /** Resolves once none are being built for the source `key`: they are
     * ready, could not be made, or it is no longer kept (at once with none
     * asked for). A bake waits here, so its object's first frame draws it. */
    built(key: string): Promise<void> {
      const entry = entries.get(key);
      return entry?.pending ? new Promise(done => { (entry.waiting ??= []).push(done); }) : Promise.resolve();
    },
    dispose() {
      for (const entry of entries.values()) { release(entry); settle(entry); }
      entries.clear(); shown.clear(); passing.clear(); instance?.terminate(); instance = undefined; keptWide = undefined;
    },
  };
}
