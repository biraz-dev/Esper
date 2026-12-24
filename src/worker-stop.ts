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
// The workers that several commands share (the page's mesh helper, mesh-worker.ts, and the mesher's worker,
// sdf-worker.ts) ask the same rule (ranOutOfMemory), but go on answering in their own words, which To SDF, Bake SDF,
// Slice and the display show as they are; beside them they say that memory ran out (`memory`), their clients hand that
// on with the failure (workerFailure), and the page's rule knows it (outOfMemory). So Export STL and a panel as it
// opens say the page's sentence, and Import and Repair words of their own (main-files.ts), wherever in their work the
// memory ran out.
// (The mesher's worker answers its start too: where the browser had no room for its module, it says so, and its queue
// fails the jobs that wait as out of memory and starts another worker for the next one, sdf-worker-queue.ts.)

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

const words = (error: unknown) => error instanceof Error ? error.message : String(error);
/** Whether a request that threw `error` ran out of memory, asked in the worker that answered it, on the module that
 * answered (before a fresh one takes its place): a buffer the module could not make (the page's own sentence), the
 * browser without room, or the module refused an allocation since `refused` (allocationsRefused() as the request
 * began), whatever it said. */
export const ranOutOfMemory = (error: unknown, refused: number) => words(error) === OUT_OF_MEMORY || noRoom(error) || refusedSince(refused);

/** A worker's answer to a request that threw `error`. `refused`: allocationsRefused() as the request began. */
export function stopReply(error: unknown, refused: number): { error: string; stopped: boolean } {
  const message = words(error);
  const stopped = error instanceof WebAssembly.RuntimeError;
  const memory = ranOutOfMemory(error, refused);
  if (stopped) {
    // (A fresh copy needs little room. Without even that, the answer still goes: the panel asks nothing more of this
    // worker, and its next opening starts another.)
    try { renewGeometryCore(); } catch { /* as above */ }
  }
  return { error: memory ? OUT_OF_MEMORY : message, stopped };
}

/** The worker's answer as the request's failure: named ModuleStopped when its module stopped; and, where a worker
 * that answers in its own words said beside them that memory ran out (`memory`), marked so for the page's rule. */
export function workerFailure(reply: { error: string; stopped?: boolean; memory?: boolean }): Error {
  const failure = new Error(reply.error);
  if (reply.stopped) failure.name = 'ModuleStopped';
  if (reply.memory === true) Object.assign(failure, { outOfMemory: true });
  return failure;
}
// Whether the worker that answered said that memory ran out (workerFailure).
const saidByWorker = (failure: unknown) => (failure as { outOfMemory?: unknown } | null)?.outOfMemory === true;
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
/** Whether memory ran out: the worker's (in the page's sentence, or in the worker's own words with its word that
 * memory ran out), the browser's own on the page (a panel's copy of what it shows), or the browser's own in a worker
 * that stopped for it. */
export const outOfMemory = (failure: unknown) =>
  (failure as Error | null)?.message === OUT_OF_MEMORY || noRoom(failure) || noRoomInWorker(failure) || saidByWorker(failure);
// What Import and Repair say when memory ran out (main-files.ts), in place of "Unable to import: …" and "Unable to
// repair: …". The page's sentence speaks of output detail, and neither has any to lower: each says what happened, then
// what helps, which is fewer triangles. Measured in Node: an import holds 122 bytes a triangle from 100,000 triangles
// to two million (a binary STL's 50 and the mesh's 72), and in a process whose room was held down a file of a million
// triangles was refused where one of half a million came in; the repair's module holds 416 bytes a triangle at its
// most (mesh-repair.ts), so that with 16 MiB an open ball of 74,419 triangles stops it and one of 42,319 is repaired.
// Fewer triangles do not help where the helper itself is gone for want of room in the browser (noRoomInWorker): it was
// refused before the mesh was looked at, and a smaller mesh is refused the same. There, what happened is said alone.
const withFewer = (failure: unknown, said: string, helps: string) => noRoomInWorker(failure) ? said : `${said} ${helps}`;
/** What Import says when memory ran out (`cage`: of a cage file, which has no triangles to speak of). */
export const importOutOfMemory = (failure: unknown, cage = false) =>
  cage ? 'Not enough memory to import this file.' : withFewer(failure, 'Not enough memory to import this file.', 'A file with fewer triangles needs less memory.');
/** What Repair says when memory ran out (it goes on to say that the mesh is as it was). */
export const repairOutOfMemory = (failure: unknown) => withFewer(failure, 'Not enough memory to repair this mesh.', 'A mesh with fewer triangles needs less memory.');
/** What a panel says when its worker's module stopped, not for want of memory: plainly, the cause kept (for whoever
 * looks into it), and what to do. `stopped`: what stopped ("Mesh Master stopped"). */
export const stoppedUnexpectedly = (stopped: string, failure: unknown) =>
  `${stopped} unexpectedly (${(failure as Error | null)?.message}) · Close it and open it again`;
