import { allocationsRefused, OUT_OF_MEMORY, renewGeometryCore } from './geometry-core';

// When Mesh Master's worker, or the Hollower's, cannot answer a request (mesh-master-worker.ts, hollower-worker.ts):
// what it answers, and how the panel tells it. Out of memory, the page says its own sentence, whatever ran out: a
// buffer the module could not make (allocate), the worker's own copy of a result (the browser had no room), or the
// module itself, refused an allocation while it answered. Rust stops (a trap) when one is refused; where its code is
// ready for one (a reservation it tries), it says so in its own words, or in those of what could not be made (the
// Hollower's "The cavity is too large to mesh at this detail."). A limit of the module's own (a largest size) asks for
// nothing, and keeps its words. A trap leaves the module as the stop found it: what it was making still allocated (its
// memory never shrinks) and anything it was reading still borrowed, so that later calls stop at once. The worker goes
// on with a fresh copy, as the writer's verdict does (master-verdict.ts), and what it held is gone: its answer says so
// (`stopped`). Where no trap came, the module is whole, and goes on.
// (A worker for which the browser had no room at all, its module refused as it started, answers nothing: the panel
// knows that by the line the browser makes of its failure, noRoomInWorker below.)

export { OUT_OF_MEMORY };

// The words by which the browser says it had no room, in a RangeError: "Array buffer allocation failed" for a buffer,
// "WebAssembly.Instance(): Out of memory: Cannot allocate Wasm memory for new instance" for a module's memory.
const NO_ROOM = /allocation failed|out of memory/i;
/** Whether the browser had no room: for a buffer (the RangeError `new ArrayBuffer` throws then), or for a module's
 * memory (the one a new instance of it throws). */
export const noRoom = (error: unknown) => error instanceof RangeError && NO_ROOM.test(error.message);
/** Whether `error` stops the work rather than refusing the mesh: the module stopped (a trap), or memory ran out. */
export const stopsWork = (error: unknown) =>
  error instanceof WebAssembly.RuntimeError || (error as Error | null)?.message === OUT_OF_MEMORY || noRoom(error);
/** Whether the module was refused an allocation since `refused` (allocationsRefused() as the request began): then it
 * ran out of memory, whatever it said. */
export const refusedSince = (refused: number) => allocationsRefused() > refused;

/** A worker's answer to a request that threw `error`. `refused`: allocationsRefused() as the request began. */
export function stopReply(error: unknown, refused: number): { error: string; stopped: boolean } {
  const message = error instanceof Error ? error.message : String(error);
  const stopped = error instanceof WebAssembly.RuntimeError;
  // (Counted on the module that answered, before a fresh one takes its place.)
  const memory = message === OUT_OF_MEMORY || noRoom(error) || refusedSince(refused);
  if (stopped) {
    // (A fresh copy needs little room. Without even that, the answer still goes: the panel asks nothing more of this
    // worker, and its next opening starts another.)
    try { renewGeometryCore(); } catch { /* as above */ }
  }
  return { error: memory ? OUT_OF_MEMORY : message, stopped };
}

/** The worker's answer as the request's failure: named ModuleStopped when its module stopped. */
export function workerFailure(reply: { error: string; stopped?: boolean }): Error {
  const failure = new Error(reply.error);
  if (reply.stopped) failure.name = 'ModuleStopped';
  return failure;
}
/** Whether the worker's module stopped: the worker goes on with a fresh one, holding nothing. */
export const moduleStopped = (failure: unknown) => (failure as Error | null)?.name === 'ModuleStopped';
/** Whether a worker stopped because the browser had no room in it. Such a failure comes out of the worker uncaught,
 * and of that the browser gives the page one line only, the failure's kind and words, which is all the worker's client
 * can hand on (the panel's own, or that of another worker its form is made with, mesh-worker-client.ts): "Uncaught
 * RangeError: WebAssembly.Instance(): Out of memory: Cannot allocate Wasm memory for new instance", where the browser
 * had no room for the worker's module as it started. So the browser's lack of room (noRoom) is known there by that
 * line, with the word "Uncaught" before it (Chrome's, in which it was seen) or without; any other kind of failure, and
 * any other RangeError, is not. The worker is gone, and what it held with it. */
export const noRoomInWorker = (failure: unknown) => {
  const line = /^(?:Uncaught )?RangeError: (.*)/.exec((failure as Error | null)?.message ?? '');
  return !!line && NO_ROOM.test(line[1]);
};
/** Whether memory ran out: the worker's, the browser's own on the page (a panel's copy of what it shows), or the
 * browser's own in a worker that stopped for it. */
export const outOfMemory = (failure: unknown) =>
  (failure as Error | null)?.message === OUT_OF_MEMORY || noRoom(failure) || noRoomInWorker(failure);
/** What a panel says when its worker's module stopped, not for want of memory: plainly, the cause kept (for whoever
 * looks into it), and what to do. `stopped`: what stopped ("Mesh Master stopped"). */
export const stoppedUnexpectedly = (stopped: string, failure: unknown) =>
  `${stopped} unexpectedly (${(failure as Error | null)?.message}) · Close it and open it again`;
