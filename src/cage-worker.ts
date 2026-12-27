// The cage helper: Cages' grids, off the page's thread (cage-build.ts). The page
// starts it when the first Cage asks for its grid (cage-client.ts), and it then
// loads the cage engine: the SIMD build where this browser takes it, otherwise
// the plain one, as the lab does (cage-fetch.ts, which says what went wrong
// where a build could not be fetched). The first helper to fetch the build
// sends it to the page once its engine has started, and every helper started
// after is handed it, needing no network (cage-fetch.ts cageHelperEngine).
// Each grid's arrays are transferred to the page, not copied. An engine that
// never started is said as the helper's trouble, so that the page puts this
// helper away (cage-requests.ts).

import { cageLab } from './generated/cage-scripts';
import { cageAnswer, cageTransfers, createCageBuilder, type CageBuilder, type CageReply } from './cage-build';
import { cageHelperEngine, type CageEngineBuild } from './cage-fetch';
import type { CageModel } from './cage-module';
import type { CageEdit } from './cage-tools';

export type { CageReply };
/** What the page sends the helper: where the engine's builds are, or the build itself (`engine`), with Esper's geometry
 * module; then each grid wanted, and each structural edit of a cage (cage-tools.ts). */
export type CageRequest =
  | { type: 'init'; simd: string; plain: string; geometry: ArrayBuffer; engine?: CageEngineBuild }
  | { type: 'build'; id: number; model: CageModel; pixel?: number; factor?: number; exact?: boolean }
  | { type: 'edit'; id: number; model: CageModel; edit: CageEdit };
/** What the helper sends the page: each grid, or why it was not made (CageReply); and once, the engine's build it
 * fetched, its engine started, for the page to hand to the helpers it starts later. */
export type CageHelperSaid = CageReply | { type: 'engine'; engine: CageEngineBuild };

const scope = self as unknown as {
  onmessage: (event: MessageEvent<CageRequest>) => void;
  postMessage(message: CageHelperSaid, transfer?: Transferable[]): void;
};

let builder: Promise<CageBuilder> | undefined;
scope.onmessage = async ({ data: request }) => {
  if (request.type === 'init') {
    builder = cageHelperEngine(request, build => createCageBuilder(build, request.geometry, cageLab()), engine => scope.postMessage({ type: 'engine', engine }));
    // (Its failure is said to each request, cageAnswer: none goes unheard.)
    builder.catch(() => {});
    return;
  }
  const reply = await cageAnswer(builder, request);
  scope.postMessage(reply, reply.type === 'built' ? cageTransfers(reply.built) : []);
};
