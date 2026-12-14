import { instantiateVolumeKernel } from './volume-wasi';
import { createVolumeKernel, type VolumeCPU } from './volume-kernel';
import { NEAR_TEXELS, nearValues, volumeTextureData, type VolumeTextureData } from './volume-texture';
import { contentDigest, createGridStore, type GridStore } from './grid-store';
import { packTextures, textureKey, unpackTextures } from './texture-store';
import { volumeParts } from './volume-parts';

// Builds converted meshes' display textures (volume-texture.ts) away from the
// page and from the geometry worker, whose meshing never waits for them.
// `prepare`: a source about to be converted, whose triangles' tree the
// far texture needs: it is built while the grid is made, and kept.
// `nearTexels`: the most texels the near texture holds, where the page asks
// for other than volume-texture.ts's (?near=, or a GPU that refused one).
// `store`: textures built are kept in this browser once the page says it drew
// them (`keep`; `drop`: it did not, a Blend dragged on), and those kept are
// read back in place of a build (texture-store.ts); the result says so (`stored`).
// Either way the result carries the boxes that hold the mesh's solid more
// closely than its one box (`parts`, volume-parts.ts), worked out here from
// the near texture's texels: once for each set of textures, never on the page.
// `crisp`: the near texture keeps the source's creases crisp (Crisp edges,
// rust/src/volume/crisp.rs): two values a texel, kept under a key of their own.
// `near`: how far outside and inside its surface the near texture holds exact
// distances (volume-texture.ts widen), where a group's blends are wide; a
// source's near texture widened last (built or read back) is kept, and widened
// again from, until `forget` (the page draws that source no more).
type Request = { type: 'init'; bytes: ArrayBuffer } | { type: 'prepare'; triangles: Float32Array } | { type: 'forget' } | { type: 'keep'; id: number } | { type: 'drop'; id: number }
  | { type: 'build'; id: number; grid: Uint8Array; triangles: Float32Array; cap: number; maxCount: number; nearTexels?: number; store?: boolean; have?: NearHeld; crisp?: boolean; near?: [number, number]; voxel?: number };
// The near texture the page holds for this source, with its boxes: where the one built is the same lattice (its
// texels do not depend on how far the far texture reaches), the boxes are not worked out again (up to 0.3 s at
// the finest detail), and none are sent. As volume-textures.ts tells a near texture it may keep (sameNear).
type NearHeld = { spacing: number; band: number; origin: number[]; counts: number[] };
const held = (have: NearHeld | undefined, near: { spacing: number; band: number; origin: ArrayLike<number>; counts: ArrayLike<number> }) => !!have
  && have.spacing === near.spacing && have.band === near.band && [0, 1, 2].every(axis => have.origin[axis] === near.origin[axis] && have.counts[axis] === near.counts[axis]);
// (One value a node, whatever the near texture holds: nearValues. `voxel`, the grid's, as the page sends it: the
// boxes are as tight as widening leaves them, volume-parts.ts withinLimit.)
const partsOf = (near: Parameters<typeof nearValues>[0] & Parameters<typeof volumeParts>[0], voxel?: number) => volumeParts({ ...near, texels: nearValues(near), voxel });
const scope = self as unknown as { onmessage: (event: MessageEvent<Request>) => void; postMessage(message: unknown, transfer?: Transferable[]): void };
let bytes: ArrayBuffer | undefined, kernel: Promise<VolumeCPU> | undefined;
let store: GridStore | undefined, digest: Promise<string | null> | undefined;
// The near texture widened last, with the grid and triangles it was widened from.
let widened: { grid: Uint8Array; triangles: Float32Array; near: VolumeTextureData['near'] } | undefined;
// Textures built, packed for the store, until the page says whether it drew them (by the build's id).
const unanswered = new Map<number, { key: string; packed: Uint8Array }>();
const same = (a: ArrayBufferView, b: ArrayBufferView) => {
  if (a.byteLength !== b.byteLength) return false;
  const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength), y = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
};
scope.onmessage = async ({ data: request }) => {
  if (request.type === 'init') { bytes = request.bytes; return; }
  if (request.type === 'forget') { widened = undefined; return; }
  if (request.type === 'keep' || request.type === 'drop') {
    const built = unanswered.get(request.id);
    unanswered.delete(request.id);
    if (built && request.type === 'keep' && store) { try { void store.put(built.key, built.packed); } catch { /* Built again next time. */ } }
    return;
  }
  // A source's textures are built again for each new reach or band: its
  // tree is kept between them.
  const ready = () => kernel ??= instantiateVolumeKernel(bytes!).then(createVolumeKernel).then(cpu => { cpu.keepExtensionTrees(true); return cpu; });
  if (request.type === 'prepare') {
    // Only a head start: a build that follows reports what fails.
    try { if (bytes) (await ready()).prepareExtension(request.triangles); } catch { kernel = undefined; }
    return;
  }
  try {
    if (!bytes) throw new Error('The volume texture worker has no geometry module.');
    // Kept from an earlier session: read back, and nothing is built (the kernel is not even started).
    let key: string | null = null;
    if (request.store) {
      try {
        store ??= createGridStore();
        const module = await (digest ??= contentDigest(bytes));
        if (module && !store.off) key = await textureKey(request.grid, request.triangles, request.cap, request.maxCount, request.nearTexels ?? NEAR_TEXELS, module, request.crisp === true, request.near);
        const packed = key ? await store.get(key) : undefined;
        const kept = packed && unpackTextures(packed, request.cap, request.maxCount, request.nearTexels ?? NEAR_TEXELS, request.crisp === true, request.near);
        if (kept) {
          if (kept.near.reach) widened = { grid: request.grid, triangles: request.triangles, near: { ...kept.near, texels: kept.near.texels.slice() } };
          const parts = held(request.have, kept.near) ? undefined : partsOf(kept.near, request.voxel);
          scope.postMessage({ type: 'result', id: request.id, data: kept, ...(parts ? { parts } : {}), stored: true }, [kept.near.texels.buffer, kept.far.texels.buffer, ...(parts ? [parts.buffer] : [])]);
          return;
        }
        if (packed && key) void store.remove(key);
      } catch { key = null; }
    }
    const from = request.near && widened && same(widened.grid, request.grid) && same(widened.triangles, request.triangles) ? widened.near : undefined;
    const data = volumeTextureData(await ready(), request.grid, request.triangles, request.cap, request.maxCount, request.nearTexels, undefined, request.crisp === true, request.near, from);
    // (A copy: the texels are handed on to the page.)
    if (data.near.reach) widened = { grid: request.grid, triangles: request.triangles, near: { ...data.near, texels: data.near.texels.slice() } };
    // (Packed before they are handed on, and kept once the page says it drew them.)
    if (key && store) { try { unanswered.set(request.id, { key, packed: packTextures(data) }); } catch { /* Built again next time. */ } }
    const parts = held(request.have, data.near) ? undefined : partsOf(data.near, request.voxel);
    scope.postMessage({ type: 'result', id: request.id, data, ...(parts ? { parts } : {}) }, [data.near.texels.buffer, data.far.texels.buffer, ...(parts ? [parts.buffer] : [])]);
  } catch (error) {
    // A failed operation can leave the kernel's memory in use: the next starts afresh.
    kernel = undefined;
    scope.postMessage({ type: 'error', id: request.id, error: error instanceof Error ? error.message : String(error) });
  }
};
