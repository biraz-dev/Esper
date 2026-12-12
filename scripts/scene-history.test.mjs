import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { versionsStore } from './recovery-versions-fake.mjs';

const { captureSceneObjects, restoreSceneObject, sceneHistoryKey } = await load('scene-state');
const { createHistory } = await load('history');
const { encodeProject, decodeProject, createProjectRecovery } = await load('project');
const { DEFAULT_CYLINDER } = await load('cylinder');

function model(kind) {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshMatcapMaterial());
  mesh.userData = { kind, shading: 'white' };
  if (kind.startsWith('sdf-')) mesh.userData.sdf = { blend: 0, operation: 'union' };
  if (kind === 'sdf-volume') mesh.userData.volume = {
    voxelSize: .1, bandVoxels: 4, previewVoxelSize: .2, exportVoxelSize: .1, memoryLimitMB: 128,
  };
  if (kind === 'cylinder') mesh.userData.cylinder = { ...DEFAULT_CYLINDER };
  return mesh;
}

function editor(mesh) {
  let objects = [mesh];
  const defaults = { activeShading: 'white', defaultWireframe: false, spawnScale: 1 };
  const capture = () => ({ objects: captureSceneObjects(objects), defaults,
    selected: objects.map(object => object.uuid), points: null, curvePoints: null, polygonPoints: null, editingPivot: null });
  const restore = state => {
    objects.forEach(object => object.material.dispose());
    objects = state.objects.map(row => restoreSceneObject(row, new THREE.MeshMatcapMaterial()));
  };
  return { capture, restore, get mesh() { return objects[0]; },
    history: createHistory(capture, restore, sceneHistoryKey),
    dispose() { objects.forEach(object => object.material.dispose()); } };
}

test('opening a volume source revision records its authoritative geometry for undo and redo', () => {
  const original = model('sdf-volume'), initial = original.geometry, state = editor(original);
  const incoming = model('sdf-volume'); incoming.uuid = original.uuid;
  incoming.geometry.dispose(); incoming.geometry = new THREE.BoxGeometry(4, 4, 4);
  const incomingEditor = editor(incoming);
  const document = decodeProject(encodeProject(incomingEditor.capture()));
  const replacement = document.scene.objects[0].geometry;
  const before = state.capture(), oldArray = initial.getAttribute('position').array;
  try {
    state.history.begin(); state.restore(document.scene); state.history.commit();
    assert.notEqual(sceneHistoryKey(before), sceneHistoryKey(state.capture()));
    assert.equal(state.history.canUndo, true);
    assert.equal(state.mesh.geometry, replacement, 'restoration borrows the validated source without cloning');
    state.history.undo(); assert.equal(state.mesh.geometry, initial); assert.equal(state.history.canRedo, true);
    state.history.redo(); assert.equal(state.mesh.geometry, replacement);
    assert.equal(initial.getAttribute('position').array, oldArray, 'history does not copy source buffers');
    assert.equal(state.mesh.uuid, original.uuid); assert.equal(state.mesh.userData.kind, 'sdf-volume');
    replacement.computeBoundingBox(); assert.equal(replacement.boundingBox.max.x, 2);
  } finally {
    state.dispose(); incomingEditor.dispose(); initial.dispose(); incoming.geometry.dispose(); replacement.dispose();
  }
});

test('analytic SDF seed regeneration and unchanged cylinder regeneration remain history no-ops', () => {
  for (const kind of ['sdf-sphere', 'cylinder']) {
    const mesh = model(kind), original = mesh.geometry, state = editor(mesh);
    const seed = original.clone(), before = state.capture();
    try {
      state.history.begin(); mesh.geometry = seed; state.history.commit();
      assert.equal(sceneHistoryKey(before), sceneHistoryKey(state.capture()));
      assert.equal(state.history.canUndo, false, kind);
      state.history.begin(); mesh.position.x = 1; state.history.commit();
      assert.equal(state.history.canUndo, true, 'definition/pose edits still create undo entries');
      state.history.undo(); assert.equal(state.mesh.position.x, 0);
      state.history.redo(); assert.equal(state.mesh.position.x, 1);
    } finally { state.dispose(); original.dispose(); seed.dispose(); }
  }
});

test('unchanged volume sources remain no-ops while ordinary mesh replacement remains undoable', () => {
  for (const kind of ['sdf-volume', 'stl']) {
    const mesh = model(kind), original = mesh.geometry, state = editor(mesh), replacement = original.clone();
    try {
      state.history.begin(); state.history.commit(); assert.equal(state.history.canUndo, false);
      state.history.begin(); mesh.geometry = replacement; state.history.commit();
      assert.equal(state.history.canUndo, true, kind);
      state.history.undo(); assert.equal(state.mesh.geometry, original);
      state.history.redo(); assert.equal(state.mesh.geometry, replacement);
    } finally { state.dispose(); original.dispose(); replacement.dispose(); }
  }
});

function recoveryStorage(initial, blocked) {
  // `text` is the snapshot stored as 'latest'; the snapshot store's other records are `records`.
  const state = { versions: new Map(), text: initial, opens: 0, closes: 0, failWrite: false, late: null, records: new Map() };
  const factory = { open() {
    const database = { objectStoreNames: { contains: () => true }, close() { state.closes++; }, transaction() {
      // (A transaction's writes land together, or none of them when one fails.)
      const writes = [];
      const transaction = { objectStore: name => name === 'versions' ? versionsStore(transaction, state.versions) : ({
        get(key) { const request = {}; queueMicrotask(() => { request.result = key === 'latest' ? state.text : state.records.get(key); request.onsuccess(); }); return request; },
        put(value, key) { if (writes.push([key, value]) === 1) queueMicrotask(() => {
          if (state.failWrite) { state.failWrite = false; transaction.error = Error('quota'); transaction.onabort(); }
          else { for (const [key, value] of writes) if (key === 'latest') state.text = value; else state.records.set(key, value); transaction.oncomplete(); }
        }); } }),
      }; return transaction;
    } };
    const request = { result: database }; state.opens++;
    queueMicrotask(() => {
      if (state.opens === 1) {
        if (blocked) { state.late = request; request.onblocked(); }
        else { request.error = Error('open failed'); request.onerror(); }
      } else request.onsuccess();
    });
    return request;
  } };
  return { state, factory };
}

test('20 save/open/edit/undo cycles preserve valid scenes through recovery failures and history trimming', { timeout: 15000 }, async t => {
  const original = model('sdf-volume'), state = editor(original), geometries = new Set([original.geometry]);
  state.history.setMemoryLimitMB(.05); let peakHistoryBytes = 0, rejectedFiles = 0, connections = 0, closes = 0;
  try {
    for (let cycle = 0; cycle < 20; cycle++) {
      const before = state.capture(), previous = state.mesh.geometry, priorText = encodeProject(before);
      assert.equal(encodeProject(before), priorText, 'repeated valid save is deterministic');
      const incoming = { ...before, objects: before.objects.map(row => ({ ...row, geometry: new THREE.BoxGeometry(2 + cycle, 2, 2) })) };
      geometries.add(incoming.objects[0].geometry);
      const text = encodeProject(incoming), opened = decodeProject(text); geometries.add(opened.scene.objects[0].geometry);
      assert.deepEqual(JSON.parse(encodeProject(opened.scene, opened.extras)), JSON.parse(text), 'decode/encode preserves all valid document values');
      assert.equal(encodeProject(opened.scene, opened.extras), encodeProject(opened.scene, opened.extras), 'loaded scene encoding is deterministic');
      state.history.begin(); state.restore(opened.scene); state.history.commit();
      const replacement = state.mesh.geometry;
      assert.equal(replacement, opened.scene.objects[0].geometry, 'restore borrows source');
      state.history.undo(); assert.equal(state.mesh.geometry, previous);
      assert.equal(encodeProject(state.capture()), priorText);
      state.history.redo(); assert.equal(state.mesh.geometry, replacement);
      const reopenedText = encodeProject(state.capture());
      state.history.begin(); state.mesh.position.x += .25; state.history.commit();
      assert.notEqual(encodeProject(state.capture()), reopenedText);
      state.history.undo(); assert.equal(encodeProject(state.capture()), reopenedText);
      state.history.redo(); const editedText = encodeProject(state.capture());
      const historyKey = sceneHistoryKey(state.capture()), undo = state.history.canUndo, redo = state.history.canRedo;
      for (const invalid of ['not JSON', editedText.replace('"version":1', '"version":999'), (() => {
        const data = JSON.parse(editedText); data.geometries[0].groups = [{ start: -1, count: 3, materialIndex: 0 }]; return JSON.stringify(data);
      })()]) {
        assert.throws(() => { const document = decodeProject(invalid); state.history.begin(); state.restore(document.scene); state.history.commit(); }); rejectedFiles++;
        assert.equal(sceneHistoryKey(state.capture()), historyKey); assert.equal(encodeProject(state.capture()), editedText);
        assert.equal(state.history.canUndo, undo); assert.equal(state.history.canRedo, redo);
      }
      const storage = recoveryStorage(priorText, cycle % 2 === 0), recovery = createProjectRecovery(storage.factory);
      await assert.rejects(recovery.save(editedText), /blocked|open failed/); assert.equal(storage.state.text, priorText);
      await recovery.save(editedText); assert.equal(await recovery.load(), editedText);
      if (storage.state.late) storage.state.late.onsuccess();
      storage.state.failWrite = true; await assert.rejects(recovery.save(priorText), /quota/);
      assert.equal(await recovery.load(), editedText, 'failed write preserves last committed recovery');
      await recovery.save(priorText); assert.equal(await recovery.load(), priorText);
      recovery.close(); await Promise.resolve(); connections += storage.state.opens; closes += storage.state.closes;
      assert.equal(storage.state.opens, 2); assert.equal(storage.state.closes, cycle % 2 === 0 ? 2 : 1);
      peakHistoryBytes = Math.max(peakHistoryBytes, state.history.memoryBytes);
      assert(state.history.memoryBytes <= state.history.memoryLimitBytes);
    }
    state.restore({ ...state.capture(), objects: [], selected: [] }); state.history.clear();
    assert.equal(state.history.memoryBytes, 0); assert.equal(state.history.canUndo, false); assert.equal(state.history.canRedo, false);
    t.diagnostic(JSON.stringify({ cycles: 20, rejectedFiles, connectionAttempts: connections, successfulConnectionsClosed: closes, peakHistoryBytes, historyBudgetBytes: state.history.memoryLimitBytes, historyBytesAfterReset: state.history.memoryBytes }));
  } finally { state.dispose(); geometries.forEach(geometry => geometry.dispose()); }
});

test('a rollback returns to its mark as if the edits since were never made, and refuses what it cannot find', () => {
  let value = 0;
  const history = createHistory(() => ({ value }), state => { value = state.value; }, state => String(state.value), () => 8);
  const edit = next => { history.begin(); value = next; history.commit(); };
  edit(1);
  const mark = history.mark();
  edit(2); edit(3);
  assert.equal(history.rollback(mark), true); assert.equal(value, 1);
  assert.equal(history.canRedo, false, 'nothing of the edits since to redo');
  history.undo(); assert.equal(value, 0, 'Undo reaches the edit before the mark');
  history.redo(); assert.equal(value, 1);
  assert.equal(history.rollback(history.mark()), true, 'nothing since, nothing to do'); assert.equal(value, 1);
  const undone = history.mark(); history.undo();
  assert.equal(history.rollback(undone), false, 'undone past the mark'); assert.equal(value, 0);
  history.redo(); assert.equal(value, 1);
  history.begin(); assert.equal(history.rollback(mark), false, 'while an edit is open'); history.commit();
  history.setLimit(2);
  const kept = history.mark(); edit(4);
  assert.equal(history.rollback(kept), true, 'found after trimming older entries'); assert.equal(value, 1);
  const dropped = history.mark(); edit(5); edit(6); edit(7);
  assert.equal(history.rollback(dropped), false, 'its state trimmed away'); assert.equal(value, 7);
  const cleared = history.mark(); history.clear(); edit(8);
  assert.equal(history.rollback(cleared), false, 'from before a clear'); assert.equal(value, 8);
  history.setLimit(0);
  const none = history.mark(); edit(9);
  assert.equal(history.rollback(none), false, 'no history kept'); assert.equal(value, 9);
});
