// The cage helper: Cages' grids, off the page's thread (cage-build.ts). The page
// starts it when the first Cage asks for its grid (cage-client.ts), and it then
// loads the cage engine: the SIMD build where this browser takes it, otherwise
// the plain one, as the lab does (cage-fetch.ts, which says what went wrong
// where a build could not be fetched). Each grid's arrays are transferred to
// the page, not copied. An engine that never started is said as the helper's
// trouble, so that the page puts this helper away (cage-requests.ts).

import { cageLab } from './generated/cage-scripts';
import { cageAnswer, cageTransfers, createCageBuilder, type CageBuilder, type CageReply } from './cage-build';
import { cageEngineBuilds } from './cage-fetch';
import type { CageModel } from './cage-module';

export type { CageReply };
export type CageRequest =
  | { type: 'init'; simd: string; plain: string; geometry: ArrayBuffer }
  | { type: 'build'; id: number; model: CageModel; pixel?: number; factor?: number; exact?: boolean };

const scope = self as unknown as {
  onmessage: (event: MessageEvent<CageRequest>) => void;
  postMessage(message: CageReply, transfer?: Transferable[]): void;
};

let builder: Promise<CageBuilder> | undefined;
scope.onmessage = async ({ data: request }) => {
  if (request.type === 'init') {
    builder = cageEngineBuilds(request).then(builds => createCageBuilder(builds, request.geometry, cageLab()));
    // (Its failure is said to each request, cageAnswer: none goes unheard.)
    builder.catch(() => {});
    return;
  }
  const reply = await cageAnswer(builder, request);
  scope.postMessage(reply, reply.type === 'built' ? cageTransfers(reply.built) : []);
};
