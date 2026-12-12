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
type Entry = { volume?: PreviewVolume; bytes: number; used: number; pending?: { id: number; cap: number; voxel: number }; failed?: number;
  /** Told once nothing is being built for it any more (`built`). */
  waiting?: (() => void)[] };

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
  // Entries with a texture sent to the GPU since `drawn` last asked about them.
  const sent = new Set<Entry>();
  // The GPU did not take a near texture: none of as many texels is made again this session.
  let refused = false;
  let instance: Worker | undefined, serial = 0, frame = 0;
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
  const sameNear = (volume: PreviewVolume, near: GridTexture) => volume.nearSpacing === near.spacing && volume.band === near.band
    && near.origin.every((value, axis) => value === volume.nearOrigin.getComponent(axis)) && near.counts.every((count, axis) => count === volume.nearCounts.getComponent(axis));
  // `kept`: the entry's textures so far, where the new near texture would be
  // the one they have: that one stays, and only the far one is sent again.
  // `parts`: the boxes that hold its solid (volume-parts.ts), as the worker worked them out from the near texels.
  function upload(entry: Entry, { near, far }: VolumeTextureData, voxel: number, kept?: PreviewVolume, parts?: Float32Array): PreviewVolume {
    return {
      near: kept?.near ?? texture(entry, near.texels, near.counts, near.channels), far: texture(entry, far.texels, far.counts),
      nearOrigin: new THREE.Vector3(...near.origin), nearSpacing: near.spacing, nearCounts: new THREE.Vector3(...near.counts),
      farOrigin: new THREE.Vector3(...far.origin), farSpacing: far.spacing, farCounts: new THREE.Vector3(...far.counts),
      band: near.band, threshold: Math.max(0, near.band - near.spacing), cap: far.cap, stride: Math.max(1, Math.round(near.spacing / voxel)),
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
      if (!found) return;
      const [, entry] = found, { cap, voxel } = entry.pending!;
      entry.pending = undefined;
      if (data.type === 'error') { entry.failed = cap; console.warn(`Volume display: ${data.error}`); settle(entry); return; }
      if (data.stored) counts.stored++; else counts.built++;
      // Textures that reach farther (a blend or a wall grew) hold the same
      // near texture, at a fine detail many times the far one's size: it is
      // not sent again.
      const kept = entry.volume && sameNear(entry.volume, data.data.near) ? entry.volume : undefined;
      if (kept) kept.far.dispose(); else release(entry);
      // (Its boxes with it: the worker sends none for a near texture it was told the page holds.)
      entry.volume = upload(entry, data.data, voxel, kept, data.parts ?? kept?.parts);
      entry.bytes = data.data.near.texels.byteLength + data.data.far.texels.byteLength;
      settle(entry); evict(); onReady();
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
      for (const entry of entries.values()) if (entry.pending) { entry.failed = entry.pending.cap; entry.pending = undefined; settle(entry); }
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
    frame() { evict(); frame++; },
    /** The display textures of the converted mesh `owner` (a name for it and
     * its source: textures stand in for one another under one owner only)
     * whose source is `key`, holding distances `reach` beyond its surface
     * (its local units): they are built from its grid and source triangles.
     * `voxel` and `band` are its grid's. Until they are ready, the textures
     * it has that reach less far, or else those it was last drawn with for
     * another grid (before a new detail or band), are drawn; null when it
     * has none. `crisp`: they are built with Crisp edges (volume-texture.ts);
     * such textures are another source to this file, under a `key` of their
     * own (`crispKey`), so those without stand in while they are built. */
    get(owner: string, key: string, grid: Uint8Array | undefined, triangles: Float32Array, reach: number, voxel: number, band: number, crisp = false): PreviewVolume | null {
      const { needed, cap } = extent(reach, voxel, band);
      let entry = entries.get(key);
      if (!entry) entries.set(key, entry = { bytes: 0, used: frame });
      entry.used = frame;
      if (entry.volume && entry.volume.cap >= needed) { shown.set(owner, key); return draw(entry); }
      if (grid && triangles.length && !(entry.pending && entry.pending.cap >= cap) && !(entry.failed !== undefined && entry.failed >= cap)) {
        const builder = start();
        // (No worker can be started: left to its mesh, as by a worker that fails.)
        if (!builder) entry.failed = cap;
        else {
          const id = ++serial;
          entry.pending = { id, cap, voxel };
          // (`have`: the near texture held, where it has its boxes, so that the worker need not work them out again.)
          const held = entry.volume?.parts ? entry.volume : undefined;
          builder.postMessage({ type: 'build', id, grid, triangles, cap, maxCount, ...(nearTexels !== undefined ? { nearTexels } : {}), ...(store() ? { store: true } : {}), ...(crisp ? { crisp: true } : {}),
            ...(held ? { have: { spacing: held.nearSpacing, band: held.band, origin: held.nearOrigin.toArray(), counts: held.nearCounts.toArray() } } : {}) });
        }
      }
      if (entry.volume) return draw(entry);
      const before = shown.get(owner), held = before !== undefined && before !== key ? entries.get(before) : undefined;
      return held?.volume ? draw(held) : null;
    },
    /** What stands between the source `key` and textures that reach as far
     * as asked (`reach`, `voxel` and `band` as `get` takes them): nothing
     * ('ready'), a build under way ('building'), a build that failed and is
     * not tried again ('failed'), or a grid to build them from ('wanted'). */
    state(key: string, reach: number, voxel: number, band: number): 'ready' | 'building' | 'failed' | 'wanted' {
      const { needed, cap } = extent(reach, voxel, band), entry = entries.get(key);
      if (entry?.volume && entry.volume.cap >= needed) return 'ready';
      if (entry?.pending && entry.pending.cap >= cap) return 'building';
      return entry?.failed !== undefined && entry.failed >= cap ? 'failed' : 'wanted';
    },
    /** Whether textures for the source `key` are being built (`get` asked). */
    building(key: string) { return !!entries.get(key)?.pending; },
    /** After a frame is drawn. If it sent textures to the GPU, `refusal`
     * is asked then, and only then, whether the GPU did not take them (it
     * is given the textures of every entry it sent any of; main.ts reads
     * the WebGL errors, which waits for the GPU). If so, those textures are
     * dropped and built again, no near texture as large as the largest of
     * them made again this session (that one comes back at least a step
     * coarser); if that was already small, they are given up instead
     * (their meshes show them). */
    drawn(refusal: (textures: THREE.Data3DTexture[]) => boolean) {
      if (!sent.size) return;
      const asked = [...sent].filter(entry => entry.volume);
      sent.clear();
      if (!asked.length || !refusal(asked.flatMap(entry => [entry.volume!.near, entry.volume!.far]))) return;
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
      entries.clear(); shown.clear(); instance?.terminate(); instance = undefined;
    },
  };
}
