import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

const { createSDFWorkerQueue } = await load('sdf-worker-queue');
class Worker {
  messages = [];
  postMessage(message) { this.messages.push(message); }
  terminate() { this.terminated = true; }
  respond(data) { this.onmessage({ data }); }
}
const job = { objects: [] };

test('invalid decoded worker envelopes settle all work and allow a fresh retry', async () => {
  for (const malformed of [null, undefined, 42, {}, { type: 'unknown', id: 1 },
    { type: 'result', id: 1, buffers: null }, { type: 'result', id: NaN, buffers: [] },
    { type: 'error', id: 1, error: null }, { type: 'progress', id: 1, done: NaN, total: 2 }, { type: 'progress', id: 0, done: 1, total: 2 }]) {
    const workers = [];
    const queue = createSDFWorkerQueue(new Uint8Array([1]), () => {
      const worker = new Worker(); workers.push(worker); return worker;
    }, () => {});
    const active = queue.run(job, 'active').catch(error => error);
    workers[0].respond({ type: 'ready' });
    const waiting = queue.run(job, 'waiting').catch(error => error);
    assert.doesNotThrow(() => workers[0].respond(malformed));
    assert.match((await active).message, /Invalid SDF worker response/);
    assert.match((await waiting).message, /Invalid SDF worker response/);
    assert.equal(workers[0].terminated, true);
    const retry = queue.run(job, 'retry');
    workers[0].respond(null); // The terminated worker's epoch cannot affect a retry.
    workers[1].respond({ type: 'ready' });
    workers[1].respond({ type: 'result', id: workers[1].messages.at(-1).id, buffers: [] });
    assert.deepEqual(await retry, []);
    queue.dispose();
  }
});

test('startup protocol failure is unavailable and valid stale result IDs remain harmless', async () => {
  const workers = [];
  const queue = createSDFWorkerQueue(new Uint8Array([1]), () => {
    const worker = new Worker(); workers.push(worker); return worker;
  }, () => {});
  const startup = queue.run(job, 'startup').catch(error => error);
  workers[0].respond(null);
  assert.equal((await startup).workerUnavailable, true);
  let settled = false;
  const result = queue.run(job, 'retry').then(value => { settled = true; return value; });
  workers[1].respond({ type: 'ready' });
  workers[1].respond({ type: 'result', id: 1, buffers: [] });
  await Promise.resolve();
  assert.equal(settled, false);
  workers[1].respond({ type: 'result', id: workers[1].messages.at(-1).id, buffers: [] });
  assert.deepEqual(await result, []);
  queue.dispose();
});

test('a drag that supersedes a settled job asks the worker to drop it; previews are never dropped', async () => {
  const workers = [];
  const queue = createSDFWorkerQueue(new Uint8Array([1]), () => {
    const worker = new Worker(); workers.push(worker); return worker;
  }, () => {});
  const worker = () => workers[0];
  const settled = queue.run({ objects: [] }, 'live:a').catch(error => error);
  worker().respond({ type: 'ready' });
  const settledId = worker().messages.at(-1).id;
  // A drag of the same group while the settled job is still running.
  const drag = queue.run({ objects: [], interactive: 2 }, 'live:a');
  assert.equal((await settled).name, 'AbortError');
  assert.deepEqual(worker().messages.at(-1), { type: 'abandon', id: settledId });
  assert.equal(worker().terminated, undefined, 'The worker keeps its caches.');
  // The worker stops the settled job and reports it; the drag job runs next.
  worker().respond({ type: 'error', id: settledId, error: 'Superseded SDF rebuild' });
  const dragMessage = worker().messages.at(-1);
  assert.equal(dragMessage.type, 'mesh'); assert.equal(dragMessage.job.interactive, 2);
  // A newer drag pose supersedes the running preview, which still finishes.
  const next = queue.run({ objects: [], interactive: 2 }, 'live:a');
  assert.equal(worker().messages.filter(message => message.type === 'abandon').length, 1);
  worker().respond({ type: 'result', id: dragMessage.id, buffers: [] });
  await assert.rejects(drag, { name: 'AbortError' });
  worker().respond({ type: 'result', id: worker().messages.at(-1).id, buffers: [] });
  assert.deepEqual(await next, []);
  // Another group's drag leaves a settled job of this group alone.
  const other = queue.run({ objects: [] }, 'live:b');
  const otherDrag = queue.run({ objects: [], interactive: 2 }, 'live:c');
  assert.equal(worker().messages.filter(message => message.type === 'abandon').length, 1);
  worker().respond({ type: 'result', id: worker().messages.at(-1).id, buffers: [] });
  assert.deepEqual(await other, []);
  worker().respond({ type: 'result', id: worker().messages.at(-1).id, buffers: [] });
  assert.deepEqual(await otherDrag, []);
  queue.dispose();
});

test('a settled job dropped for a drag leaves the worker its converted meshes: the drag names them without sending them again', async () => {
  const workers = [];
  const queue = createSDFWorkerQueue(new Uint8Array([1]), () => { const worker = new Worker(); workers.push(worker); return worker; }, () => {});
  const positions = new Float32Array(9), grid = new Uint8Array(16);
  const volumeJob = interactive => ({ ...(interactive ? { interactive } : {}), objects: [{ id: 's', kind: 'sdf-volume', matrix: [], parameters: { blend: 0, operation: 'union' },
    volume: { settings: {}, fields: [], source: { key: 'k', positions, grid } } }] });
  const sent = () => workers[0].messages.filter(message => message.type === 'mesh').at(-1);
  const carried = () => { const { positions, grid } = sent().job.objects[0].volume.source; return [positions, grid]; };
  const first = queue.run(volumeJob(), 'live:a');
  workers[0].respond({ type: 'ready' });
  assert.deepEqual(carried(), [positions, grid], 'The first job carries the arrays.');
  workers[0].respond({ type: 'result', id: sent().id, buffers: [] }); await first;
  // A settled job, then a drag before it ends: the worker is asked to drop it, and says it did.
  const dropped = queue.run(volumeJob(), 'live:a').catch(error => error), droppedId = sent().id;
  assert.deepEqual(carried(), [undefined, undefined]);
  const drag = queue.run(volumeJob(2), 'live:a').catch(error => error);
  assert.deepEqual(workers[0].messages.at(-1), { type: 'abandon', id: droppedId });
  workers[0].respond({ type: 'error', id: droppedId, error: 'Superseded SDF rebuild' });
  assert.equal((await dropped).name, 'AbortError');
  assert.equal(sent().job.interactive, 2);
  assert.deepEqual(carried(), [undefined, undefined], 'The worker took the arrays in before the dropped job began, and keeps them.');
  assert.deepEqual(sent().job.objects[0].volume.source.tokens, { positions: '1', grid: '2' });
  // A job that fails for a reason of its own: whatever the worker holds, the next carries everything.
  workers[0].respond({ type: 'error', id: sent().id, error: 'Out of memory' });
  assert.equal((await drag).message, 'Out of memory');
  const after = queue.run(volumeJob(), 'live:a').catch(error => error);
  assert.deepEqual(carried(), [positions, grid]);
  // So does the next after a job that was asked to drop but failed otherwise.
  const again = queue.run(volumeJob(2), 'live:a').catch(error => error);
  assert.deepEqual(workers[0].messages.at(-1), { type: 'abandon', id: sent().id });
  workers[0].respond({ type: 'error', id: sent().id, error: 'The SDF worker no longer holds a converted mesh\'s source. Try the edit again.' });
  assert.equal((await after).name, 'AbortError');
  assert.deepEqual(carried(), [positions, grid]);
  workers[0].respond({ type: 'result', id: sent().id, buffers: [] });
  assert.deepEqual(await again, []);
  queue.dispose();
});

test('each mesh job carries the helper count chosen when it is sent', async () => {
  const workers = [];
  let choice = null;
  const queue = createSDFWorkerQueue(new Uint8Array([1]), () => { const worker = new Worker(); workers.push(worker); return worker; }, () => {}, () => choice);
  const first = queue.run(job, 'live:a');
  workers[0].respond({ type: 'ready' });
  const sent = () => workers[0].messages.filter(message => message.type === 'mesh').at(-1);
  assert.equal(sent().helpers, null, 'Auto');
  workers[0].respond({ type: 'result', id: sent().id, buffers: [] }); await first;
  choice = 9;
  const second = queue.run(job, 'live:a');
  assert.equal(sent().helpers, 9);
  workers[0].respond({ type: 'result', id: sent().id, buffers: [] }); await second;
  queue.dispose();
});

test('abandon gives up a group\'s active job at its next pause, keeping the worker; the next job follows the worker\'s answer', async () => {
  const workers = [];
  const queue = createSDFWorkerQueue(new Uint8Array([1]), () => {
    const worker = new Worker(); workers.push(worker); return worker;
  }, () => {});
  const fine = queue.run({ objects: [] }, 'matrix').catch(error => error);
  workers[0].respond({ type: 'ready' });
  const fineId = workers[0].messages.at(-1).id;
  queue.abandon('matrix');
  assert.equal((await fine).name, 'AbortError');
  assert.deepEqual(workers[0].messages.at(-1), { type: 'abandon', id: fineId });
  assert.equal(workers[0].terminated, undefined, 'the worker is kept');
  // Asked again, it is told once; a job queued meanwhile waits for the worker's answer.
  queue.abandon('matrix');
  assert.equal(workers[0].messages.filter(message => message.type === 'abandon').length, 1);
  const rough = queue.run({ objects: [], interactive: 1 }, 'matrix');
  assert.equal(workers[0].messages.filter(message => message.type === 'mesh').length, 1, 'not sent while the dropped job unwinds');
  workers[0].respond({ type: 'error', id: fineId, error: 'Superseded SDF rebuild' });
  const sent = workers[0].messages.at(-1);
  assert.equal(sent.type, 'mesh'); assert.equal(sent.job.interactive, 1);
  workers[0].respond({ type: 'result', id: sent.id, buffers: [] });
  assert.deepEqual(await rough, []);
  // With nothing of the group active or queued, it does nothing.
  queue.abandon('matrix');
  assert.equal(workers[0].messages.filter(message => message.type === 'abandon').length, 1);
  queue.dispose();
});

test('a job\'s progress goes to whoever asked for it, only while that job is the active one; nothing else changes', async () => {
  const workers = [], told = [];
  const queue = createSDFWorkerQueue(new Uint8Array([1]), () => { const worker = new Worker(); workers.push(worker); return worker; }, () => {});
  const making = queue.run(job, 'matrix-make', (done, total) => told.push(`${done}/${total}`));
  workers[0].respond({ type: 'ready' });
  const id = workers[0].messages.at(-1).id;
  workers[0].respond({ type: 'progress', id, done: 1, total: 3 });
  workers[0].respond({ type: 'progress', id: id + 5, done: 2, total: 3 });
  assert.deepEqual(told, ['1/3']);
  workers[0].respond({ type: 'result', id, buffers: [] });
  assert.deepEqual(await making, []);
  // (A late word about a finished job reaches no one.)
  workers[0].respond({ type: 'progress', id, done: 3, total: 3 });
  assert.deepEqual(told, ['1/3']);
  queue.dispose();
});
