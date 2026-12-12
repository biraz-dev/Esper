import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';
const { createProgressiveSDF } = await load('progressive-sdf');
const { createModifiers } = await load('modifiers');
const { createDisplaySnapshots } = await load('display-snapshots');
const { sdfSeed } = await load('sdf');
const { executeSDFJob } = await load('sdf-job-executor');
const { exportSTL } = await load('stl');
const { dropToFloor } = await load('floor');
const tick = async () => { for (let i = 0; i < 32; i++) await Promise.resolve(); };
const model = (kind = 'sdf-sphere', x = 0) => {
  const mesh = new THREE.Mesh(sdfSeed()); mesh.userData = { kind, sdf: { blend: .25, operation: 'union' } }; mesh.position.x = x; return mesh;
};
function setup(objects = [model()], execute) {
  const requests = [], scene = new THREE.Scene(); scene.add(...objects);
  const runner = { run(job) { return new Promise((resolve, reject) => requests.push({ job, resolve, reject })); }, cancel() {} };
  const sdf = createProgressiveSDF({}, objects, () => {}, runner, () => {});
  const mods = createModifiers(objects, () => {}, sdf.geometry, sdf.sharedEvaluation);
  const display = createDisplaySnapshots(scene, objects, mods.frames);
  const finish = request => request.resolve(execute ? execute(request.job) : request.job.objects.map(object => ({ id: object.id, limited: false, index: null,
    vertices: new Float32Array([0,0,0,0,0,1, .1,0,0,0,0,1, 0,.1,0,0,0,1]) })));
  const update = (drag = true) => { sdf.update(drag); mods.update(); display.update(sdf.displayGroups); };
  return { objects, requests, sdf, mods, display, scene, finish, update,
    async settle() { update(false); const count = requests.length; requests.forEach(finish); await sdf.whenIdle(); update(false); return count; },
    dispose() { sdf.dispose(); display.dispose(); mods.dispose(); } };
}

test('200 isolated translations reuse one completed surface and consistent picking/bounds/render proxies until exact release', async () => {
  const a = model('sdf-torus'), s = setup([a]); await s.settle(); const count = s.requests.length;
  const geometry = s.display.surface(a).geometry, bytes = s.display.retainedBytes;
  for (let i = 1; i <= 200; i++) {
    a.position.x = i * .01; s.update();
    assert.equal(s.requests.length, count); assert.equal(s.sdf.pendingInputs, 0);
    assert.equal(s.display.surface(a).geometry, geometry); assert.equal(s.display.retainedBytes, bytes);
    assert.equal(s.display.surface(a).matrixWorld.elements[12], a.position.x);
    assert.equal(s.display.selectionCandidate(a).position.x, a.position.x);
    assert.equal(s.display.model(s.display.surface(a)), a);
    const ray = new THREE.Raycaster(new THREE.Vector3(a.position.x + .02, .02, 1), new THREE.Vector3(0, 0, -1));
    assert.equal(ray.intersectObject(s.display.surface(a)).length, 1);
    s.display.render(() => { assert.equal(s.display.surface(a).parent, s.scene); assert.equal(s.display.surface(a).visible, true); });
  }
  s.update(false); assert.equal(s.requests.length, count + 1); assert.equal(s.requests.at(-1).job.settings.resolution, 2);
  s.finish(s.requests.at(-1)); await s.sdf.whenIdle(); s.update(false); assert.notEqual(s.display.surface(a).geometry, geometry);
  s.dispose(); assert.equal(s.display.retainedBytes, 0);
});

test('entering influence immediately resumes jobs; exiting a connected snapshot must rebuild before translation reuse', async () => {
  const a = model(), b = model('sdf-sphere', 5), s = setup([a, b]); await s.settle(); const initial = s.requests.length;
  a.position.x = .1; s.update(); assert.equal(s.requests.length, initial);
  a.position.x = 4; s.update(); assert.equal(s.requests.length, initial + 1); assert.equal(s.requests.at(-1).job.objects.length, 2);
  s.finish(s.requests.at(-1)); await tick(); s.update();
  a.position.x = 0; s.update(); assert.equal(s.requests.length, initial + 3);
  s.requests.slice(-2).forEach(s.finish); await tick(); s.update();
  await s.settle(); const settled = s.requests.length;
  a.position.x = .1; s.update(); assert.equal(s.requests.length, settled); s.dispose();
});

for (const change of ['rotation', 'scale', 'parameters', 'quality', 'instance', 'parent', 'lattice', 'field', 'radial', 'hidden', 'replacement']) {
  test(`${change} invalidates translation proof conservatively`, async () => {
    const a = model(), s = setup([a]); await s.settle(); const initial = s.requests.length;
    a.position.x = .1; s.update(); assert.equal(s.requests.length, initial);
    if (change === 'rotation') a.rotation.z = .1;
    if (change === 'scale') a.scale.x = 1.1;
    if (change === 'parameters') a.userData.sdf.radius = 1.1;
    if (change === 'quality') s.sdf.setMeshing({ resolution: 3 });
    if (change === 'hidden') a.visible = false;
    if (change === 'hidden') a.userData.hidden = true;
    if (change === 'replacement') { const next = model(); next.uuid = a.uuid; s.objects[0] = next; }
    if (change === 'parent') { const parent = model('null'); s.objects.push(parent); a.userData.parentId = parent.uuid; }
    if (['instance', 'lattice', 'field', 'radial'].includes(change)) {
      const extra = model(change); s.objects.push(extra);
      if (change === 'lattice') extra.userData.lattice = { offsets: new Array(81).fill(0), targets: null };
      if (change === 'radial') { extra.userData.radial = { count: 2, radius: 0 }; a.userData.parentId = extra.uuid; }
      else extra.userData.parentId = a.uuid;
    }
    s.update();
    if (change !== 'hidden') assert(s.requests.length > initial);
    else { await tick(); assert.equal(s.sdf.displayGroups.length, 0); }
    s.dispose();
  });
}

for (const interruption of ['abort', 'reset', 'delete', 'replace', 'new-move', 'failure']) {
  test(`exact command after deferred translation rejects ${interruption} without mutation`, async () => {
    const a = model(), s = setup([a]); await s.settle(); a.position.x = .1; s.update();
    let calls = 0; const controller = new AbortController();
    const waiting = s.sdf.withCurrent(() => calls++, controller.signal, [a]);
    const rejected = assert.rejects(waiting); const request = s.requests.at(-1);
    assert.equal(calls, 0);
    if (interruption === 'abort') controller.abort();
    if (interruption === 'reset') s.sdf.invalidate();
    if (interruption === 'delete') { s.objects.length = 0; s.update(); }
    if (interruption === 'replace') { const next = model(); next.uuid = a.uuid; s.objects[0] = next; s.update(); }
    if (interruption === 'new-move') { a.position.x = .2; s.update(); }
    if (interruption === 'failure') request.reject(Error('failed')); else s.finish(request);
    await tick(); s.requests.forEach(s.finish); await rejected; assert.equal(calls, 0); s.dispose();
  });
}

test('cancel/reset discards proof; return-to-origin release can reuse exact cached original', async () => {
  const a = model(), s = setup([a]); await s.settle(); a.position.x = .1; s.update(); a.position.x = 0; s.update(false);
  await s.sdf.whenIdle(); assert.equal(s.requests.length, 1);
  a.position.x = .1; s.update(); s.sdf.invalidate(); s.update(); assert.equal(s.requests.length, 2);
  s.finish(s.requests.at(-1)); await tick(); s.dispose();
});

test('real Wasm exact barrier refines translated torus before export/Floor, matching fresh extraction bytes', async () => {
  const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
  const a = model('sdf-torus'), s = setup([a], job => executeSDFJob(wasm, job)); await s.settle();
  a.position.set(.125, 2, 0); s.update(); assert.equal(s.requests.length, 1);
  let exported;
  const command = s.sdf.withCurrent(() => { s.mods.update(); exported = exportSTL([a]); }, undefined, [a]);
  assert.equal(exported, undefined); s.finish(s.requests.at(-1)); await command;
  const fresh = model('sdf-torus'); fresh.position.copy(a.position);
  const reference = setup([fresh], job => executeSDFJob(wasm, job)); await reference.settle();
  assert.deepEqual(new Uint8Array(exported.buffer), new Uint8Array(exportSTL([fresh]).buffer));
  a.position.y = 3; s.update(); let floored = false;
  const floor = s.sdf.withCurrent(() => { s.mods.update(); dropToFloor([[a]], { position: new THREE.Vector3(), orientation: new THREE.Quaternion() }, s.objects); floored = true; }, undefined, [a]);
  assert.equal(floored, false); s.finish(s.requests.at(-1)); await floor;
  const bounds = new THREE.Box3().setFromObject(a); assert(Math.abs(bounds.min.y) < 1e-6);
  s.dispose(); reference.dispose();
});

 test('near-singular completed poses do not skip work when presentation cannot translate safely', async () => {
  const a = model(), s = setup([a]); a.scale.setScalar(0.00005); await s.settle(); const initial = s.requests.length;
  a.position.x = .1; s.update(); assert.equal(s.requests.length, initial + 1); s.dispose();
 });

 test('undo/redo after deferred motion replaces identities and requires fresh exact geometry', async () => {
  const { createHistory } = await load('history');
  const { captureSceneObjects, restoreSceneObject, sceneHistoryKey } = await load('scene-state');
  const a = model(), s = setup([a]); a.userData.shading = 'white'; await s.settle();
  const capture = () => ({ objects: captureSceneObjects(s.objects), selected: [], points: null, curvePoints: null,
    polygonPoints: null, editingPivot: null, defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
  const history = createHistory(capture, state => {
    s.objects.splice(0, s.objects.length, ...state.objects.map(row => restoreSceneObject(row, new THREE.MeshMatcapMaterial())));
    s.sdf.invalidate();
  }, sceneHistoryKey);
  history.begin(); a.position.x = .1; s.update(); history.commit();
  assert.equal(s.requests.length, 1);
  let mutations = 0; const waiting = s.sdf.withCurrent(() => mutations++, undefined, [a]);
  const rejected = assert.rejects(waiting, { name: 'AbortError' }); history.undo(); await rejected;
  s.finish(s.requests.at(-1)); await tick(); assert.equal(mutations, 0); assert.equal(s.objects[0].position.x, 0);
  history.redo(); assert.equal(s.objects[0].position.x, .1); assert.notEqual(s.objects[0], a);
  const initial = s.requests.length; s.update(); assert.equal(s.requests.length, initial + 1); s.dispose();
 });

 test('explicit retry after failed exact release dispatches even while interaction resumes', async () => {
  const a = model(), s = setup([a]); await s.settle(); a.position.x = .1; s.update(); s.update(false);
  s.requests.at(-1).reject(Error('release failed')); await tick(); await assert.rejects(s.sdf.whenIdle(), /release failed/);
  const initial = s.requests.length; s.sdf.retry(); s.update(); assert.equal(s.requests.length, initial + 1);
  s.finish(s.requests.at(-1)); await tick(); s.dispose();
 });
