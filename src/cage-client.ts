import CageWorker from './cage-worker?worker&inline';
import cageSimdUrl from './generated/cage.wasm?url';
import cagePlainUrl from './generated/cage-plain.wasm?url';
import { createCageRequests } from './cage-requests';

/**
 * The cage helper (cage-worker.ts) as the page asks it for Cages' grids (cage-requests.ts). Nothing starts until
 * the first is asked for; then the helper starts, with Esper's geometry module (`geometry`, its bytes) beside the
 * cage engine. A helper in trouble is put away, its grids refused as its trouble, and the next request starts
 * another. `fresh`: whether a helper grown too large may be replaced by a fresh one; `wanted`, whether any Cage is
 * left to want one (cage-requests.ts).
 */
export function createCageClient(geometry: Uint8Array, start: () => Worker = () => new CageWorker(), fresh?: () => boolean, wanted?: () => boolean) {
  // (Where the builds are: a data: URL as it is, in a page made into one file, which has no plain build, so none:
  // scripts/build-preview.mjs.)
  const absolute = (url: string) => !url || url.startsWith('data:') ? url : new URL(url, location.href).href;
  return createCageRequests(geometry, start, { simd: absolute(cageSimdUrl), plain: absolute(cagePlainUrl) }, fresh, undefined, wanted);
}
export type CageClient = ReturnType<typeof createCageClient>;
