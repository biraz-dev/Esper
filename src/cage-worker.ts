// The cage helper: Cages' grids, off the page's thread (cage-build.ts). The page
// starts it when the first Cage asks for its grid (cage-client.ts), and it then
// loads the cage engine: the SIMD build where this browser takes it, otherwise
// the plain one, as the lab does. Each grid's arrays are transferred to the
// page, not copied. An engine that never started is said as the helper's
// trouble, so that the page puts this helper away (cage-requests.ts).

import { cageLab } from './generated/cage-scripts';
import { cageAnswer, cageTransfers, createCageBuilder, type CageBuilder, type CageReply } from './cage-build';
import type { CageModel } from './cage-module';

export type { CageReply };
export type CageRequest =
  | { type: 'init'; simd: string; plain: string; geometry: ArrayBuffer }
  | { type: 'build'; id: number; model: CageModel; pixel?: number; factor?: number; exact?: boolean };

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
    // (Its failure is said to each request, cageAnswer: none goes unheard.)
    builder.catch(() => {});
    return;
  }
  const reply = await cageAnswer(builder, request);
  scope.postMessage(reply, reply.type === 'built' ? cageTransfers(reply.built) : []);
};
