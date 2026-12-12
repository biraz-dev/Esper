import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// The page sends a converted mesh's triangles and grid to the SDF worker once;
// later jobs name them (src/kept-sources.ts).
const { createSourceSender, createSourceKeeper } = await load('kept-sources');
const { createSDFWorkerQueue } = await load('sdf-worker-queue');

const descriptor = (id, positions, grid) => ({ id, kind: 'sdf-volume', matrix: [], parameters: { blend: 0, operation: 'union' },
  volume: { settings: {}, fields: [], source: { key: `key-${id}`, positions, ...(grid ? { grid } : {}) } } });
const sphere = { id: 'ball', kind: 'sdf-sphere', matrix: [], parameters: { blend: 0, operation: 'union' } };
const job = (...objects) => ({ objects, settings: {}, indexed: true });
// As the worker receives a message: a copy.
const posted = sent => structuredClone(sent);

test('a source goes to the worker once; later jobs name it, and the worker puts it back', () => {
  const sender = createSourceSender(), keeper = createSourceKeeper();
  const positions = new Float32Array([1, 2, 3, 4, 5, 6, 7, 8, 9]), grid = new Uint8Array([9, 8, 7]);
  const original = job(descriptor('a', positions, grid), sphere);
  const first = sender.send(original);
  assert.equal(first.job.objects[0].volume.source.positions, positions, 'the first job carries the triangles');
  assert.equal(first.job.objects[0].volume.source.grid, grid, 'and the grid');
  assert.equal(first.job.objects[1], sphere, 'other objects are passed as they are');
  assert.equal(original.objects[0].volume.source.tokens, undefined, 'the page\'s job is left as it was');
  const one = posted(first.job);
  keeper.resolve(one, first.drop);
  const keptPositions = one.objects[0].volume.source.positions, keptGrid = one.objects[0].volume.source.grid;
  for (let round = 0; round < 3; round++) {
    const next = sender.send(job(descriptor('a', positions, grid)));
    const source = next.job.objects[0].volume.source;
    assert.equal(source.positions, undefined, 'named, not sent'); assert.equal(source.grid, undefined);
    assert.deepEqual(Object.keys(source.tokens).sort(), ['grid', 'positions']);
    const received = posted(next.job);
    keeper.resolve(received, next.drop);
    assert.equal(received.objects[0].volume.source.positions, keptPositions, 'the worker finds the same array each time');
    assert.equal(received.objects[0].volume.source.grid, keptGrid);
  }
  assert(keeper.holds(keptGrid) && !keeper.holds(new Uint8Array(3)), 'it knows which arrays the page sent');
  // A new grid for the same triangles (a new detail) goes once, and the triangles stay named.
  const finer = new Uint8Array([1, 1, 1, 1]), changed = sender.send(job(descriptor('a', positions, finer)));
  assert.equal(changed.job.objects[0].volume.source.positions, undefined);
  assert.equal(changed.job.objects[0].volume.source.grid, finer);
});

test('copies sharing one source send it once in a job; a replaced worker gets everything again', () => {
  const sender = createSourceSender(), keeper = createSourceKeeper();
  const positions = new Float32Array(9).fill(1), grid = new Uint8Array(4);
  const twice = sender.send(job(descriptor('a', positions, grid), descriptor('b', positions, grid)));
  const [a, b] = twice.job.objects.map(object => object.volume.source);
  assert.equal(a.positions, positions); assert.equal(b.positions, undefined, 'the second copy names the first one\'s triangles');
  const received = posted(twice.job);
  keeper.resolve(received, twice.drop);
  assert.equal(received.objects[1].volume.source.positions, received.objects[0].volume.source.positions);
  sender.reset();
  const again = sender.send(job(descriptor('a', positions, grid)));
  assert.equal(again.job.objects[0].volume.source.positions, positions, 'after a reset, sent again');
  // A worker that never had a source cannot put it back: the job fails, it does not guess.
  const named = sender.send(job(descriptor('a', positions, grid)));
  assert.throws(() => createSourceKeeper().resolve(posted(named.job)), /no longer holds/);
});

test('beyond the allowance, the least recently used sources a job does not name are dropped, here and in the worker', () => {
  const sender = createSourceSender(100), keeper = createSourceKeeper();
  const sources = [0, 1, 2].map(() => new Float32Array(10)); // 40 bytes each
  for (const positions of sources.slice(0, 2)) {
    const sent = sender.send(job(descriptor('x', positions)));
    assert.deepEqual(sent.drop, []);
    keeper.resolve(posted(sent.job), sent.drop);
  }
  // The first is used again, so the second is now the least recently used.
  const reused = sender.send(job(descriptor('x', sources[0])));
  keeper.resolve(posted(reused.job), reused.drop);
  const third = sender.send(job(descriptor('x', sources[2])));
  assert.equal(third.drop.length, 1, 'one source dropped to fit');
  keeper.resolve(posted(third.job), third.drop);
  assert.equal(keeper.size, 2);
  const dropped = third.drop[0], second = sender.send(job(descriptor('x', sources[1])));
  assert.equal(second.job.objects[0].volume.source.positions, sources[1], 'the dropped one, the second, is sent again when next named');
  assert.notEqual(second.job.objects[0].volume.source.tokens.positions, undefined);
  assert.equal(second.job.objects[0].volume.source.tokens.positions, dropped, 'under its token as before');
  keeper.resolve(posted(second.job), second.drop);
  // That made room by dropping the first (now the least recently used): it is sent again in turn.
  const first = sender.send(job(descriptor('x', sources[0])));
  assert.equal(first.job.objects[0].volume.source.positions, sources[0]);
  assert.equal(keeper.size, 2, 'the worker holds what the page counts');
});

// The queue's side of it, with a stand-in worker.
class Worker {
  messages = [];
  postMessage(message) { this.messages.push(structuredClone(message)); }
  terminate() { this.terminated = true; }
  respond(data) { this.onmessage({ data }); }
}
const meshes = worker => worker.messages.filter(message => message.type === 'mesh');

test('the worker queue sends a source once, again after a failed job, and again to a new worker', async () => {
  const workers = [], queue = createSDFWorkerQueue(new Uint8Array([1]), () => { const worker = new Worker(); workers.push(worker); return worker; }, () => {});
  const positions = new Float32Array(9).fill(2), grid = new Uint8Array(8).fill(3), data = () => job(descriptor('a', positions, grid));
  const answer = (worker, reply = { type: 'result', buffers: [] }) => worker.respond({ ...reply, id: meshes(worker).at(-1).id });
  const first = queue.run(data(), 'a');
  workers[0].respond({ type: 'ready' });
  answer(workers[0]); await first;
  const second = queue.run(data(), 'a'); answer(workers[0]); await second;
  const [sent, named] = meshes(workers[0]).map(message => message.job.objects[0].volume.source);
  assert(sent.positions instanceof Float32Array && sent.grid instanceof Uint8Array, 'the first job carries the source');
  assert.equal(named.positions, undefined); assert.equal(named.grid, undefined);
  assert.deepEqual(named.tokens, sent.tokens, 'the second names it');
  // A failed job: the next one sends it again, whatever the worker kept.
  const failing = queue.run(data(), 'a'); answer(workers[0], { type: 'error', error: 'Volume: out of memory' });
  await assert.rejects(failing, /out of memory/);
  const after = queue.run(data(), 'a'); answer(workers[0]); await after;
  assert(meshes(workers[0]).at(-1).job.objects[0].volume.source.positions instanceof Float32Array, 'sent again after a failure');
  // A cancelled job stops the worker; its replacement gets the source again.
  const cancelled = queue.run(data(), 'a').catch(error => error); queue.cancel('a');
  assert.equal((await cancelled).name, 'AbortError');
  const fresh = queue.run(data(), 'a');
  workers[1].respond({ type: 'ready' }); answer(workers[1]); await fresh;
  assert(meshes(workers[1])[0].job.objects[0].volume.source.positions instanceof Float32Array, 'a new worker is sent the source');
  queue.dispose();
});

test('a worker warmed ahead of its first job is started once, and the job goes to it when it is ready', async () => {
  const workers = [], queue = createSDFWorkerQueue(new Uint8Array([1]), () => { const worker = new Worker(); workers.push(worker); return worker; }, () => {});
  queue.warm(); queue.warm();
  assert.equal(workers.length, 1, 'started with nothing asked of it yet, once');
  assert.deepEqual(workers[0].messages.map(message => message.type), ['init']);
  const first = queue.run(job(sphere), 'a');
  assert.equal(workers.length, 1); assert.equal(meshes(workers[0]).length, 0, 'the job waits for it to be ready');
  workers[0].respond({ type: 'ready' });
  assert.equal(meshes(workers[0]).length, 1);
  workers[0].respond({ type: 'result', buffers: [], id: meshes(workers[0])[0].id }); await first;
  // Ready and idle: warming changes nothing, and a job goes at once.
  queue.warm();
  const second = queue.run(job(sphere), 'a');
  assert.equal(workers.length, 1); assert.equal(meshes(workers[0]).length, 2);
  workers[0].respond({ type: 'result', buffers: [], id: meshes(workers[0])[1].id }); await second;
  queue.dispose(); queue.warm();
  assert.equal(workers.length, 1, 'none started once it is disposed of');
});
