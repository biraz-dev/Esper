import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { createSDF, sdfSeed } = await load('sdf');
const { createSDFWorkerQueue } = await load('sdf-worker-queue');
const { compatibleSDFRunner } = await load('sdf-compatible-runner');
function model() {
  const mesh = new THREE.Mesh(sdfSeed()); mesh.userData = { kind: 'sdf-sphere', sdf: { blend: .25 } }; return mesh;
}
function deferredRunner() {
  const requests = [];
  return { requests, run(job, key) { return new Promise((resolve, reject) => requests.push({ job, key, resolve, reject })); } };
}
function buffers(request, marker = 0, empty = false) {
  return request.job.objects.map(object => ({ id: object.id, limited: false, index: empty ? null : new Uint16Array([0, 1, 2]),
    vertices: empty ? new Float32Array() : new Float32Array([marker,0,0, 0,0,1, marker+1,0,0, 0,0,1, marker,1,0, 0,0,1]) }));
}
const tick = async () => { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };

test('async SDF generation preserves seeds and applies completed worker buffers before whenIdle resolves', async () => {
  const mesh = model(), seed = mesh.geometry, runner = deferredRunner(), objects = [mesh];
  const system = createSDF({}, objects, undefined, runner);
  system.setMeshing({ resolution: 3 }); system.update(); assert(system.busy); assert.equal(runner.requests.length, 1);
  assert.equal(seed.getAttribute('position').count, 0);
  const waiting = system.whenIdle(); runner.requests[0].resolve(buffers(runner.requests[0], 7)); await waiting;
  assert.equal(system.busy, false); assert.equal(system.geometry(mesh).getAttribute('position').getX(0), 7);
  assert.equal(system.triangles, 1); assert.equal(mesh.geometry, seed);
  assert(system.geometry(mesh).userData.sdfSmoothNormals); system.dispose();
});

test('unrelated object drags do not switch unchanged SDFs into preview or rebuild full meshes', async () => {
  const mesh = model(), ordinary = new THREE.Mesh(), objects = [mesh, ordinary], runner = deferredRunner(); ordinary.userData.kind = 'cube';
  const system = createSDF({}, objects, undefined, runner); system.setMeshing({ resolution: 4, decimation: .5 });
  // A settled update slower than 40 ms: this shape drags at preview quality.
  system.update(); await new Promise(resolve => setTimeout(resolve, 60)); runner.requests[0].resolve(buffers(runner.requests[0])); await system.whenIdle();
  const full = system.geometry(mesh); ordinary.position.x = 4;
  assert.equal(system.update(true), false); assert.equal(system.update(false), false);
  assert.equal(runner.requests.length, 1); assert.equal(system.geometry(mesh), full);
  mesh.position.x = .5; system.update(true); assert.equal(runner.requests[1].job.settings.resolution, 1);
  runner.requests[1].resolve(buffers(runner.requests[1], 1)); await tick(); system.update(true);
  const preview = system.geometry(mesh); assert.notEqual(preview, full);
  system.update(false); assert.equal(runner.requests[2].job.settings.resolution, 4);
  runner.requests[2].resolve(buffers(runner.requests[2], 2)); await system.whenIdle();
  const restored = system.geometry(mesh); system.update(true); system.update(false);
  assert.equal(runner.requests.length, 3); assert.equal(system.geometry(mesh), restored); system.dispose();
});

test('a shape whose settled update is quick drags at its settled quality, so letting go changes nothing', async () => {
  const mesh = model(), objects = [mesh], runner = deferredRunner();
  const system = createSDF({}, objects, undefined, runner); system.setMeshing({ resolution: 3, decimation: 0 });
  system.update(); runner.requests[0].resolve(buffers(runner.requests[0])); await system.whenIdle();
  mesh.position.x = .5; system.update(true);
  assert.equal(runner.requests[1].job.settings.resolution, 3); assert.equal(runner.requests[1].job.interactive, undefined);
  runner.requests[1].resolve(buffers(runner.requests[1], 1)); await tick(); system.update(true);
  const dragged = system.geometry(mesh);
  system.update(false); assert.equal(runner.requests.length, 2, 'the last drag result is the settled one');
  assert.equal(system.geometry(mesh), dragged);
  // Settled-quality updates that come slowly hand the rest of the drag to the preview levels.
  for (let i = 0; i < 3; i++) {
    mesh.position.x += .1; system.update(true);
    const request = runner.requests.at(-1); assert.equal(request.job.settings.resolution, 3);
    await new Promise(resolve => setTimeout(resolve, 60)); request.resolve(buffers(request, i)); await tick(); system.update(true);
  }
  mesh.position.x += .1; system.update(true);
  assert.equal(runner.requests.at(-1).job.settings.resolution, 1); assert.ok(runner.requests.at(-1).job.interactive >= 1);
  system.dispose();
});

test('obsolete SDF worker results never replace newer poses or resurrect deleted objects', async () => {
  const mesh = model(), objects = [mesh], runner = deferredRunner(), system = createSDF({}, objects, undefined, runner);
  system.update(); mesh.position.x = 2; system.update(); assert.equal(runner.requests.length, 2);
  assert.equal(runner.requests[0].job.objects[0].matrix[12], 0, 'worker inputs are click-time snapshots');
  runner.requests[0].resolve(buffers(runner.requests[0], 1)); await tick(); system.update();
  assert.equal(system.geometry(mesh).getAttribute('position').count, 0);
  runner.requests[1].resolve(buffers(runner.requests[1], 2)); await system.whenIdle();
  assert.equal(system.geometry(mesh).getAttribute('position').getX(0), 2);
  mesh.position.x = 3; system.update(); objects.length = 0; system.update();
  runner.requests[2].resolve(buffers(runner.requests[2], 3)); await system.whenIdle();
  assert.equal(system.geometry(mesh), undefined); assert.equal(system.triangles, 0); system.dispose();
});

test('a failed async rebuild retains the last successful surface while a valid empty result clears it', async () => {
  const mesh = model(), runner = deferredRunner(), messages = [], system = createSDF({}, [mesh], message => messages.push(message), runner);
  system.update(); runner.requests[0].resolve(buffers(runner.requests[0])); await system.whenIdle();
  const successful = system.geometry(mesh); let releases = 0; successful.addEventListener('dispose', () => releases++);
  mesh.position.x = 1; system.update(); runner.requests[1].reject(new Error('sampling budget'));
  await assert.rejects(system.whenIdle(), /sampling budget/);
  assert.equal(system.geometry(mesh), successful); assert.equal(releases, 0);
  assert.equal(messages.length, 1); assert.match(messages[0], /Keeping the last successful mesh/);
  system.update(); assert.equal(runner.requests.length, 2, 'failed work does not retry continuously each frame');
  system.retry(); system.update(); runner.requests[2].resolve(buffers(runner.requests[2], 0, true)); await system.whenIdle();
  assert.equal(system.geometry(mesh).getAttribute('position').count, 0); assert.equal(releases, 1); system.dispose();
});

test('returning to a cached SDF pose clears a failed rebuild without doing the successful work again', async () => {
  const mesh = model(), runner = deferredRunner(), system = createSDF({}, [mesh], () => {}, runner);
  system.update(); runner.requests[0].resolve(buffers(runner.requests[0])); await system.whenIdle();
  const first = system.geometry(mesh); mesh.position.x = 1; system.update();
  runner.requests[1].reject(new Error('Sampling limit')); await assert.rejects(system.whenIdle(), /Sampling limit/);
  mesh.position.x = 0; system.update(); await system.whenIdle();
  assert.equal(system.geometry(mesh), first); assert.equal(runner.requests.length, 2); system.dispose();
});

test('worker queue cancels superseded jobs, transfers a copy of Wasm, and ignores terminated-worker replies', async () => {
  class Worker {
    messages = []; terminated = false; onmessage; onerror;
    postMessage(message) { this.messages.push(message); }
    terminate() { this.terminated = true; }
    emit(data) { this.onmessage?.({ data }); }
  }
  const workers = [], bytes = new Uint8Array([1,2,3]), completed = [];
  const runner = createSDFWorkerQueue(bytes, () => { const worker = new Worker(); workers.push(worker); return worker; }, () => completed.push(1));
  const job = { objects: [], settings: { resolution: 1, decimation: 0 }, indexed: true };
  const first = runner.run(job, 'a'); workers[0].emit({ type: 'ready' });
  assert.notEqual(workers[0].messages[0].bytes, bytes.buffer); assert.deepEqual([...bytes], [1,2,3]);
  const pending = runner.run(job, 'b').catch(error => error);
  const latest = runner.run(job, 'b').catch(error => error);
  assert.equal((await pending).name, 'AbortError');
  const idA = workers[0].messages[1].id; workers[0].emit({ type: 'result', id: idA, buffers: [] }); await first;
  const idB = workers[0].messages.at(-1).id;
  runner.cancel('b'); assert.equal((await latest).name, 'AbortError'); assert(workers[0].terminated);
  const replacement = runner.run(job, 'b');
  workers[0].emit({ type: 'result', id: idB, buffers: [{ id: 'stale' }] });
  workers[1].emit({ type: 'ready' }); const id = workers[1].messages.at(-1).id;
  workers[1].emit({ type: 'result', id, buffers: [] }); assert.deepEqual(await replacement, []);
  assert.equal(completed.length, 2); runner.dispose(); assert(workers[1].terminated);
});

test('worker creation failures reject cleanly instead of leaving a pending rebuild or uncaught promise', async () => {
  const runner = createSDFWorkerQueue(new Uint8Array([1]), () => { throw new Error('Workers unavailable'); }, () => {});
  await assert.rejects(runner.run({ objects: [], settings: { resolution: 1, decimation: 0 }, indexed: true }, 'one'), /Workers unavailable/);
  runner.dispose();
});

test('only unavailable-worker startup uses compatible meshing, while sampling errors remain errors', async () => {
  let calls = 0, builds = 0;
  const job = { objects: [], settings: { resolution: 1, decimation: 0 }, indexed: true };
  const runner = compatibleSDFRunner({ run: async () => { calls++; throw Object.assign(new Error('Blocked by CSP'), { workerUnavailable: true }); } },
    async () => { builds++; return []; }, () => {});
  assert.deepEqual(await runner.run(job, 'one'), []); assert.deepEqual(await runner.run(job, 'two'), []);
  assert.equal(calls, 1); assert.equal(builds, 2); runner.dispose();
  const failed = compatibleSDFRunner({ run: async () => { throw new Error('Sampling budget exceeded'); } }, async () => { builds++; return []; }, () => {});
  await assert.rejects(failed.run(job, 'one'), /Sampling budget/); assert.equal(builds, 2); failed.dispose();
});

test('queued compatible meshing is canceled before executing obsolete work', async () => {
  let builds = 0;
  const runner = compatibleSDFRunner({ run: async () => { throw Object.assign(new Error('No worker'), { workerUnavailable: true }); } },
    async () => { builds++; return []; }, () => {});
  const request = runner.run({ objects: [], settings: { resolution: 1, decimation: 0 }, indexed: true }, 'one');
  await tick(); runner.cancel('one'); await assert.rejects(request, { name: 'AbortError' });
  assert.equal(builds, 0); runner.dispose();
});

test('a new SDF keeps its Rust source display if a combined rebuild fails, then clears the error on recovery', async () => {
  const mesh = model(), native = new THREE.BoxGeometry(); mesh.geometry = native;
  const runner = deferredRunner(), messages = [], system = createSDF({}, [mesh], message => messages.push(message), runner);
  system.update(); const fallback = system.geometry(mesh);
  assert(fallback.getAttribute('position').count > 0);
  assert.notEqual(fallback, native, 'the manager owns a preview copy rather than disposing the source');
  runner.requests[0].reject(new Error('sampling budget'));
  await assert.rejects(system.whenIdle(), /sampling budget/);
  assert.equal(system.geometry(mesh), fallback);
  system.retry(); system.update(); runner.requests[1].resolve(buffers(runner.requests[1])); await system.whenIdle();
  assert.equal(messages.at(-1), 'SDF preview updated');
  assert.equal(mesh.geometry, native); system.dispose();
});

test('100 rapid edits keep one warm worker and dispatch only the latest waiting pose', async () => {
  class Worker {
    messages = []; onmessage; onerror; terminated = false;
    postMessage(message) { this.messages.push(message); }
    terminate() { this.terminated = true; }
    emit(data) { this.onmessage?.({ data }); }
  }
  const workers = [], outcomes = [];
  const runner = createSDFWorkerQueue(new Uint8Array([1]), () => {
    const worker = new Worker(); workers.push(worker); return worker;
  }, () => {});
  const job = marker => ({ objects: [], settings: { resolution: 1, decimation: 0 }, indexed: true, marker });
  outcomes.push(runner.run(job(0), 'live:a').catch(error => error.name));
  workers[0].emit({ type: 'ready' });
  for (let i = 1; i <= 100; i++) {
    outcomes.push(runner.run(job(i), 'live:a').catch(error => error.name));
    if (workers.at(-1).messages.length === 1) workers.at(-1).emit({ type: 'ready' });
  }
  assert.equal(workers.length, 1, 'edits must not reinitialize Wasm');
  assert.equal(workers[0].terminated, false);
  assert.equal(workers[0].messages.length, 2, 'one init and one active mesh');
  workers[0].emit({ type: 'result', id: workers[0].messages[1].id, buffers: [{ id: 'obsolete' }] });
  assert.equal(workers[0].messages.length, 3);
  assert.equal(workers[0].messages[2].job.marker, 100);
  workers[0].emit({ type: 'result', id: workers[0].messages[2].id, buffers: [{ id: 'latest' }] });
  const results = await Promise.all(outcomes);
  assert(results.slice(0, 100).every(result => result === 'AbortError'));
  assert.deepEqual(results[100], [{ id: 'latest' }]);
  runner.dispose(); assert(workers[0].terminated);
});

test('repeated completed edits release obsolete surfaces and disposal releases the last surface', async () => {
  const mesh = model(), runner = deferredRunner(), system = createSDF({}, [mesh], undefined, runner);
  let released = 0;
  for (let i = 0; i < 50; i++) {
    mesh.position.x = i;
    system.update();
    const request = runner.requests.at(-1);
    request.resolve(buffers(request, i)); await system.whenIdle();
    system.geometry(mesh).addEventListener('dispose', () => released++);
    assert.equal(released, i, 'only the current full-quality surface remains owned');
  }
  assert.equal(runner.requests.length, 50);
  system.dispose(); assert.equal(released, 50);
});

test('queued replacements preserve group fairness and recover after obsolete work errors', async () => {
  class Worker {
    messages = []; onmessage; onerror; terminated = false;
    postMessage(message) { this.messages.push(message); }
    terminate() { this.terminated = true; }
    emit(data) { this.onmessage?.({ data }); }
  }
  const worker = new Worker(), runner = createSDFWorkerQueue(new Uint8Array([1]), () => worker, () => {});
  const job = marker => ({ objects: [], settings: { resolution: 1, decimation: 0 }, indexed: true, marker });
  const a = runner.run(job('a'), 'a').catch(error => error.message); worker.emit({ type: 'ready' });
  const b = runner.run(job('b'), 'b').catch(error => error.name);
  const c = runner.run(job('c'), 'c');
  const latestB = runner.run(job('b-new'), 'b');
  assert.equal(await b, 'AbortError');
  worker.emit({ type: 'error', id: worker.messages.at(-1).id, error: 'output capacity' });
  assert.equal(await a, 'output capacity');
  assert.equal(worker.messages.at(-1).job.marker, 'b-new', 'frequent edits retain their place ahead of later groups');
  worker.emit({ type: 'result', id: worker.messages.at(-1).id, buffers: [] }); await latestB;
  assert.equal(worker.messages.at(-1).job.marker, 'c');
  worker.emit({ type: 'result', id: worker.messages.at(-1).id, buffers: [] }); await c;
  runner.dispose();
});

test('a crashed warm worker rejects waiting edits and the next edit starts a fresh worker', async () => {
  class Worker {
    messages = []; onmessage; onerror; terminated = false;
    postMessage(message) { this.messages.push(message); }
    terminate() { this.terminated = true; }
    emit(data) { this.onmessage?.({ data }); }
  }
  const workers = [], runner = createSDFWorkerQueue(new Uint8Array([1]), () => {
    const worker = new Worker(); workers.push(worker); return worker;
  }, () => {});
  const job = { objects: [], settings: { resolution: 1, decimation: 0 }, indexed: true };
  const first = runner.run(job, 'a').catch(error => error.message); workers[0].emit({ type: 'ready' });
  const next = runner.run(job, 'a').catch(error => error.message);
  const other = runner.run(job, 'b').catch(error => error.message);
  workers[0].onerror({ preventDefault() {}, message: 'worker crash' });
  assert.match(await first, /Superseded/); assert.equal(await next, 'worker crash'); assert.equal(await other, 'worker crash');
  assert(workers[0].terminated);
  const recovered = runner.run(job, 'a'); workers[1].emit({ type: 'ready' });
  workers[0].emit({ type: 'result', id: workers[0].messages.at(-1).id, buffers: [{ id: 'stale' }] });
  workers[1].emit({ type: 'result', id: workers[1].messages.at(-1).id, buffers: [] });
  assert.deepEqual(await recovered, []); runner.dispose();
});

test('split results publish atomically and failures recover', async () => {
  const a = model(), b = model(); a.position.x = -.5; b.position.x = .5;
  const runner = deferredRunner(), system = createSDF({}, [a, b], () => {}, runner);
  system.update(); runner.requests[0].resolve(buffers(runner.requests[0])); await system.whenIdle();
  const joinedA = system.geometry(a), joinedB = system.geometry(b);
  b.position.x = 10; system.update();
  const split = runner.requests.slice(1); assert.equal(split.length, 2);
  const forA = split.find(request => request.job.objects[0].id === a.uuid);
  const forB = split.find(request => request.job.objects[0].id === b.uuid);
  forA.resolve(buffers(forA, 9)); await tick(); system.update();
  assert.equal(system.geometry(a), joinedA, 'first split result is staged');
  assert.equal(system.geometry(b), joinedB, 'second split result retains previous geometry');
  forB.reject(new Error('failed split')); await assert.rejects(system.whenIdle(), /failed split/);
  assert.equal(system.geometry(a), joinedA);
  system.retry(); system.update();
  const retry = runner.requests.at(-1); retry.resolve(buffers(retry, 10)); await system.whenIdle();
  assert.equal(system.geometry(a).getAttribute('position').getX(0), 9);
  assert.equal(system.geometry(b).getAttribute('position').getX(0), 10);
  system.dispose();
});

test('a pending joined group does not block an unrelated completed object and deletion does not resurrect it', async () => {
  const a = model(), b = model(), c = model(); b.position.x = .5; c.position.x = 20;
  const objects = [a,b,c], runner = deferredRunner(), system = createSDF({}, objects, () => {}, runner);
  system.update(); for(const request of runner.requests) request.resolve(buffers(request)); await system.whenIdle();
  a.position.x = .1; c.position.x = 21; system.update();
  const latest = runner.requests.slice(2), independent = latest.find(request => request.job.objects.length === 1);
  independent.resolve(buffers(independent, 12)); await tick(); system.update();
  assert.equal(system.geometry(c).getAttribute('position').getX(0), 12);
  objects.splice(objects.indexOf(b), 1); system.update();
  for(const request of runner.requests.slice(2)) request.resolve(buffers(request, 15));
  await system.whenIdle(); assert.equal(system.geometry(b), undefined); assert(system.geometry(a)); system.dispose();
});

test('undoing a partially completed split rejects stale pieces and restores one joined revision', async () => {
  const a = model(), b = model(), runner = deferredRunner(), objects = [a,b]; b.position.x = .5;
  const system = createSDF({}, objects, () => {}, runner);
  system.update(); runner.requests[0].resolve(buffers(runner.requests[0])); await system.whenIdle();
  const originalA = system.geometry(a), originalB = system.geometry(b);
  b.position.x = 10; system.update();
  runner.requests[1].resolve(buffers(runner.requests[1], 7)); await tick(); system.update();
  b.position.x = .5; system.update();
  runner.requests[2].resolve(buffers(runner.requests[2], 8)); await tick(); system.update();
  assert.equal(system.geometry(a), originalA); assert.equal(system.geometry(b), originalB);
  const joined = runner.requests.at(-1); assert.equal(joined.job.objects.length, 2);
  joined.resolve(buffers(joined, 11)); await system.whenIdle();
  assert.equal(system.geometry(a).getAttribute('position').getX(0), 11);
  assert.equal(system.geometry(b).getAttribute('position').getX(0), 11); system.dispose();
});

test('unreadable worker responses settle active and waiting jobs and permit a fresh retry', async () => {
  const workers = [];
  class Worker {
    messages = []; terminated = false;
    postMessage(message) { this.messages.push(message); }
    terminate() { this.terminated = true; }
    emit(data) { this.onmessage?.({ data }); }
  }
  const runner = createSDFWorkerQueue(new Uint8Array([1]), () => { const worker = new Worker(); workers.push(worker); return worker; }, () => {});
  const job = { objects: [], settings: { resolution: 1, decimation: 0 }, indexed: true };
  let settled = 0;
  const a = runner.run(job, 'a').catch(error => { settled++; return error; }); workers[0].emit({ type: 'ready' });
  const b = runner.run(job, 'b').catch(error => { settled++; return error; });
  workers[0].onmessageerror?.({}); await tick();
  assert.equal(settled, 2, 'transport decoding failures must not leave geometry waits pending');
  assert.match((await a).message, /decode/); assert.match((await b).message, /decode/); assert(workers[0].terminated);
  const retry = runner.run(job, 'a'); workers[1].emit({ type: 'ready' });
  workers[0].onmessageerror?.({});
  workers[1].emit({ type: 'result', id: workers[1].messages.at(-1).id, buffers: [] }); assert.deepEqual(await retry, []);
  runner.dispose(); workers[1].onmessageerror?.({});
});

test('malformed or duplicate batch results cannot leak already reconstructed surfaces', async () => {
  const {meshSDFAsync}=await load('sdf'),a=model(),b=model();
  const valid={id:a.uuid,vertices:new Float32Array([0,0,0,0,0,1, 1,0,0,0,0,1, 0,1,0,0,0,1]),index:null,limited:false};
  const dispose=THREE.BufferGeometry.prototype.dispose;let disposed=0;
  THREE.BufferGeometry.prototype.dispose=function(){disposed++;return dispose.call(this);};
  try {
    await assert.rejects(meshSDFAsync([a,b],{},undefined,{run:async()=>[valid,{...valid,id:b.uuid,vertices:new Float32Array(7)}]}),/invalid SDF geometry/i);
    assert.equal(disposed,1,'earlier valid geometry in a rejected batch is released');
    disposed=0;
    await assert.rejects(meshSDFAsync([a],{},undefined,{run:async()=>[valid,valid]}),/duplicate SDF/i);
    assert.equal(disposed,1,'duplicate owner does not overwrite and leak its first geometry');
  } finally {THREE.BufferGeometry.prototype.dispose=dispose;a.geometry.dispose();b.geometry.dispose();}
});


test('invalid geometry preserves the displayed surface and a valid retry recovers', async () => {
  const a = model(), runner = deferredRunner(), system = createSDF({}, [a], () => {}, runner);
  system.update(); runner.requests[0].resolve(buffers(runner.requests[0])); await system.whenIdle();
  const previous = system.geometry(a);
  a.position.x = 1; system.update();
  const invalid = buffers(runner.requests.at(-1)); invalid[0].vertices[0] = NaN;
  runner.requests.at(-1).resolve(invalid);
  await assert.rejects(system.whenIdle(), /invalid SDF geometry/i);
  assert.equal(system.geometry(a), previous);
  system.retry(); system.update();
  runner.requests.at(-1).resolve(buffers(runner.requests.at(-1), 7)); await system.whenIdle();
  assert.equal(system.geometry(a).getAttribute('position').getX(0), 7);
  system.dispose(); a.geometry.dispose();
});


test('incomplete connected results retain both surfaces until a complete retry', async () => {
  const a = model(), b = model(), runner = deferredRunner(), system = createSDF({}, [a, b], () => {}, runner);
  system.update(); runner.requests[0].resolve(buffers(runner.requests[0])); await system.whenIdle();
  const previous = [system.geometry(a), system.geometry(b)];
  a.position.x = .1; system.update();
  runner.requests.at(-1).resolve(buffers(runner.requests.at(-1)).slice(0, 1));
  await assert.rejects(system.whenIdle(), /incomplete SDF results/);
  assert.equal(system.geometry(a), previous[0]); assert.equal(system.geometry(b), previous[1]);
  system.retry(); system.update();
  runner.requests.at(-1).resolve(buffers(runner.requests.at(-1), 0, true)); await system.whenIdle();
  assert.equal(system.geometry(a).getAttribute('position').count, 0);
  assert.equal(system.geometry(b).getAttribute('position').count, 0);
  system.dispose(); a.geometry.dispose(); b.geometry.dispose();
});

test('rejected geometry batches do not adopt earlier volume cache metadata', async () => {
  const { meshSDFAsync } = await load('sdf'), { volumeDescriptor } = await load('volume-source');
  const a = new THREE.Mesh(new THREE.BoxGeometry()), b = model(); a.userData.kind = 'sdf-volume';
  const descriptor = volumeDescriptor(a, [a, b]);
  const valid = { id: a.uuid, vertices: new Float32Array(), index: null, limited: false,
    volume: { source: { key: descriptor.source.key, grid: new Uint8Array([1, 2]) }, metrics: { importMs: 123 }, appliedModifiers: [] } };
  await assert.rejects(meshSDFAsync([a, b], {}, undefined, { run: async () => [valid, { ...valid, id: b.uuid, vertices: new Float32Array(7) }] }), /invalid SDF geometry/i);
  assert.equal(volumeDescriptor(a, [a, b]).source.grid, undefined);
  assert.equal(a.userData.volumeMetrics, undefined);
  a.geometry.dispose(); b.geometry.dispose();
});
