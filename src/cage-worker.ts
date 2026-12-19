// The cage helper: Cages' grids, off the page's thread (cage-build.ts). The page
// starts it when the first Cage asks for its grid (cage-client.ts), and it then
// loads the cage engine: the SIMD build where this browser takes it, otherwise
// the plain one, as the lab does. Each grid's arrays are transferred to the
// page, not copied.

import { cageLab } from './generated/cage-scripts';
import { createCageBuilder, type CageBuilder, type CageBuilt } from './cage-build';
import type { CageModel } from './cage-module';

export type CageRequest =
  | { type: 'init'; simd: string; plain: string; geometry: ArrayBuffer }
  | { type: 'build'; id: number; model: CageModel; pixel?: number };
export type CageReply = { id: number } & ({ type: 'built'; built: CageBuilt } | { type: 'error'; error: string });

const scope = self as unknown as {
  onmessage: (event: MessageEvent<CageRequest>) => void;
  postMessage(message: CageReply, transfer?: Transferable[]): void;
};

/** A build's bytes, from where the page has it (a data: URL, in a page made into one file). */
async function bytesOf(url: string): Promise<Uint8Array<ArrayBuffer>> {
  if (url.startsWith('data:')) return Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), char => char.charCodeAt(0));
  const response = await fetch(url);
  if (!response.ok) throw new Error(`The cage engine could not be fetched (${response.status}).`);
  return new Uint8Array(await response.arrayBuffer());
}

let builder: Promise<CageBuilder> | undefined;
scope.onmessage = async ({ data: request }) => {
  if (request.type === 'init') {
    builder = (async () => {
      const simd = await bytesOf(request.simd);
      const builds = WebAssembly.validate(simd) ? { simd } : { plain: await bytesOf(request.plain) };
      return createCageBuilder(builds, request.geometry, cageLab());
    })();
    return;
  }
  try {
    if (!builder) throw new Error('The cage helper was not started.');
    const built = (await builder).build(request.model, request.pixel);
    scope.postMessage({ id: request.id, type: 'built', built }, [built.grid.buffer, built.triangles.buffer]);
  } catch (error) {
    scope.postMessage({ id: request.id, type: 'error', error: error instanceof Error ? error.message : String(error) });
  }
};
