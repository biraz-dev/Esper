import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { versionsStore } from './recovery-versions-fake.mjs';
const { createProjectSession } = await load('project-session');
const { encodeProject } = await load('project');
const scene = { objects: [], selected: [], points: null, curvePoints: null, editingPivot: null,
  defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } };
const valid = encodeProject(scene);

async function fixture(restore, run, text = valid, storage = undefined, captured = scene) {
  const originalDocument = globalThis.document, originalWindow = globalThis.window;
  const originalStorage = globalThis.indexedDB, originalClearTimeout = globalThis.clearTimeout;
  const elements = new Map(['#save-project', '#open-project', '#project-file', '#restore-project-recovery', '#project-versions'].map(id => [id, {
    disabled: false, hidden: false, value: '', attributes: {}, setAttribute(name, value) { this.attributes[name] = value; },
    options: [], replaceChildren(...options) { this.options = options; },
    get selectedOptions() { return this.options.filter(option => option.value === this.value); },
  }]));
  const originalOption = globalThis.Option;
  globalThis.Option = class { constructor(text, value) { this.textContent = text; this.value = value; } };
  let busy = false, scheduled = 0, captures = 0, session, redraws = 0, refreshes = 0;
  const timers = new Map();
  const messages = [], transitions = [];
  const listeners = new Map();
  globalThis.document = { querySelector: id => elements.get(id), visibilityState: 'visible',
    addEventListener: (type, listener) => listeners.set(type, listener), removeEventListener: type => listeners.delete(type) };
  globalThis.window = { setTimeout: callback => { timers.set(++scheduled, callback); return scheduled; } };
  globalThis.clearTimeout = id => timers.delete(id);
  globalThis.indexedDB = storage?.factory;
  const setBusy = value => { busy = value; transitions.push(value); session?.syncBusy(); };
  session = createProjectSession({ capture: () => { captures++; return { scene: captured, extras: {} }; }, restore,
    isBusy: () => busy, setBusy,
    report: message => messages.push(message), invalidate() { redraws++; }, refresh() { refreshes++; } });
  const file = elements.get('#project-file');
  file.files = [{ name: 'saved.esper', size: text.length, text: async () => text }];
  try {
    await new Promise(resolve => setImmediate(resolve));
    await run({ file, elements, session, messages, transitions, setBusy, listeners,
      async runTimer() { const entry = timers.entries().next().value; if (entry) { timers.delete(entry[0]); await entry[1](); } },
      get busy() { return busy; }, get scheduled() { return scheduled; }, get captures() { return captures; }, get pendingTimers() { return timers.size; },
      get redraws() { return redraws; }, get refreshes() { return refreshes; } });
  }
  finally {
    session.dispose(); globalThis.document = originalDocument; globalThis.window = originalWindow;
    globalThis.indexedDB = originalStorage; globalThis.clearTimeout = originalClearTimeout; globalThis.Option = originalOption;
  }
}

test('project load retains a returned generation warning with the opened filename', async () => {
  await fixture(async () => 'SDF generation needs attention: sampling budget', async state => {
    await state.file.onchange();
    assert.equal(state.messages.at(-1), 'Opened saved.esper · SDF generation needs attention: sampling budget');
    assert.deepEqual(state.transitions, [true, false]); assert.equal(state.busy, false); assert.equal(state.scheduled, 1);
  });
});

test('a project file is read as its bytes where the browser gives them, a byte order mark or none, and opens the same', async () => {
  let restored = [];
  await fixture(async document => { restored.push(JSON.stringify(document)); }, async state => {
    const text = await state.file.files[0].text(), bytes = new TextEncoder().encode(text);
    let texts = 0;
    const file = data => [{ name: 'saved.esper', size: data.byteLength, text: async () => { texts++; return text; }, arrayBuffer: async () => data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) }];
    state.file.files = file(bytes);
    await state.file.onchange(); assert.equal(state.messages.at(-1), 'Opened saved.esper');
    state.file.files = file(new Uint8Array([0xef, 0xbb, 0xbf, ...bytes]));
    await state.file.onchange(); assert.equal(state.messages.at(-1), 'Opened saved.esper');
    assert.equal(texts, 0, 'never read as text');
    assert.equal(restored.length, 2); assert.equal(restored[0], restored[1]); assert.match(restored[0], /"defaults"/);
    // Bytes that are no text are refused as any file that is no project is.
    state.file.files = file(new Uint8Array([0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d]));
    await state.file.onchange(); assert.match(state.messages.at(-1), /^Unable to open project: /); assert.equal(restored.length, 2);
  });
});

test('successful project load preserves its ordinary status and restores readiness', async () => {
  await fixture(async () => {}, async state => {
    await state.file.onchange(); assert.equal(state.messages.at(-1), 'Opened saved.esper');
    assert.deepEqual(state.transitions, [true, false]); assert.equal(state.scheduled, 1);
  });
});

test('failed project restoration clears busy state without saving a partially restored scene', async () => {
  await fixture(async () => { throw new Error('restore failed'); }, async state => {
    await state.file.onchange(); assert.equal(state.messages.at(-1), 'Unable to open project: restore failed');
    assert.deepEqual(state.transitions, [true, false]); assert.equal(state.busy, false); assert.equal(state.scheduled, 0);
  });
});

test('invalid project data never reaches restoration and still restores readiness', async () => {
  let restores = 0;
  await fixture(async () => { restores++; }, async state => {
    await state.file.onchange(); assert.equal(restores, 0); assert.match(state.messages.at(-1), /valid JSON/);
    assert.deepEqual(state.transitions, [true, false]); assert.equal(state.scheduled, 0);
  }, 'invalid project');
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

test('project file reads lock immediately and reject a second open before it can race the accepted project', async () => {
  const restores = [], first = deferred(); let secondReads = 0;
  await fixture(async document => restores.push(document.scene.defaults.spawnScale), async state => {
    state.file.files = [{ name: 'first.esper', size: valid.length, text: () => first.promise }];
    const opening = state.file.onchange();
    assert.equal(state.busy, true, 'The editor is locked before File.text resolves.');
    assert.equal(state.elements.get('#save-project').disabled, true);
    assert.equal(state.elements.get('#open-project').disabled, true);
    state.file.files = [{ name: 'second.esper', size: valid.length,
      text: async () => { secondReads++; return valid; } }];
    await state.file.onchange();
    assert.equal(secondReads, 0); assert.deepEqual(restores, []);
    first.resolve(encodeProject({ ...scene, defaults: { ...scene.defaults, spawnScale: 2 } }));
    await opening;
    assert.deepEqual(restores, [2]); assert.deepEqual(state.transitions, [true, false]);
    assert.equal(state.busy, false); assert.equal(state.scheduled, 1);
    assert.equal(state.elements.get('#save-project').disabled, false);
  });
});

test('a file selected during another operation is ignored without reading or restoring it', async () => {
  let reads = 0, restores = 0;
  await fixture(async () => restores++, async state => {
    state.setBusy(true);
    state.file.files = [{ name: 'ignored.esper', size: valid.length, text: async () => { reads++; return valid; } }];
    await state.file.onchange();
    assert.equal(reads, 0); assert.equal(restores, 0); assert.equal(state.busy, true); assert.equal(state.scheduled, 0);
    state.setBusy(false);
  });
});

test('failed file reading releases the editor and leaves recovery untouched', async () => {
  let restores = 0;
  await fixture(async () => restores++, async state => {
    state.file.files = [{ name: 'unreadable.esper', size: valid.length, text: async () => { throw new Error('read failed'); } }];
    await state.file.onchange();
    assert.equal(restores, 0); assert.equal(state.busy, false); assert.equal(state.scheduled, 0);
    assert.match(state.messages.at(-1), /read failed/); assert.deepEqual(state.transitions, [true, false]);
  });
});

test('disposing while a file read is pending prevents the completed read from restoring a stale scene', async () => {
  let restores = 0; const read = deferred();
  await fixture(async () => restores++, async state => {
    state.file.files = [{ name: 'late.esper', size: valid.length, text: () => read.promise }];
    const opening = state.file.onchange();
    assert.equal(state.busy, true);
    state.session.dispose(); read.resolve(valid); await opening;
    assert.equal(restores, 0); assert.equal(state.busy, false); assert.equal(state.scheduled, 0);
    assert.deepEqual(state.messages, []); assert.deepEqual(state.transitions, [true, false]);
  });
});

function recoveryStorage(initial) {
  // `text` is the snapshot stored as 'latest'; the snapshot store's other records are `records`.
  // (A transaction's writes land together. With `fail` set, the next writes to the snapshot store are
  // refused, as a full browser storage refuses them: a save after them may succeed.)
  const state = { versions: new Map(), text: initial, commits: [], records: new Map(), fail: false };
  const database = { objectStoreNames: { contains: () => true }, close() {},
    transaction() {
      const transaction = {}, writes = [];
      transaction.objectStore = name => name === 'versions' ? versionsStore(transaction, state.versions) : ({
        get(key) {
          const request = {};
          queueMicrotask(() => { request.result = key === 'latest' ? state.text : state.records.get(key); request.onsuccess?.(); }); return request;
        },
        put(value, key) {
          if (writes.push([key, value]) === 1) queueMicrotask(() => {
            if (state.fail) { state.fail = false; transaction.error = new Error('quota exceeded'); transaction.onabort?.(); return; }
            for (const [key, value] of writes) if (key === 'latest') { state.text = value; state.commits.push(value); } else state.records.set(key, value);
            transaction.oncomplete?.();
          });
        },
      });
      return transaction;
    },
  };
  return { state, factory: { open() {
    const request = { result: database }; queueMicrotask(() => request.onsuccess?.()); return request;
  } } };
}

test('opening invalid data preserves the previous saved recovery instead of replacing it with the default scene', async () => {
  const previous = encodeProject({ ...scene, defaults: { ...scene.defaults, spawnScale: 7 } });
  const storage = recoveryStorage(previous), restored = [];
  await fixture(async document => restored.push(document.scene.defaults.spawnScale), async state => {
    await state.file.onchange();
    assert.equal(state.pendingTimers, 0); assert.deepEqual(storage.state.commits, []); assert.equal(storage.state.text, previous);
    state.elements.get('#restore-project-recovery').onclick();
    // (Restore reads the recovery as it is stored, after the storage requests made before it.)
    for (let i = 0; i < 5 && !restored.length; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.deepEqual(restored, [7]); assert.equal(state.scheduled, 1);
  }, 'broken project', storage);
});

test('Restore brings back the recovery kept now, though another tab saved it after this one opened', async () => {
  const opened = encodeProject({ ...scene, defaults: { ...scene.defaults, spawnScale: 7 } });
  const storage = recoveryStorage(opened), restored = [];
  await fixture(async document => { restored.push(document.scene.defaults.spawnScale); }, async state => {
    // Another tab saves its newer work over the recovery this one read as it opened.
    storage.state.text = encodeProject({ ...scene, defaults: { ...scene.defaults, spawnScale: 9 } });
    state.elements.get('#restore-project-recovery').onclick();
    for (let i = 0; i < 5 && !restored.length; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.deepEqual(restored, [9]); assert.equal(state.messages.at(-1), 'Restored the latest browser recovery');
  }, valid, storage);
});

// A change of the settings a project keeps (its units, its mesh detail: main.ts) is saved for recovery as an
// edit is, but only once the recovery is this session's own: until then it is the one an earlier visit left,
// for Restore, and the start-up scene must not be saved over it.
test('a change of settings before Restore saves no recovery over the one an earlier visit left', async () => {
  const previous = encodeProject({ ...scene, defaults: { ...scene.defaults, spawnScale: 7 } });
  const storage = recoveryStorage(previous), restored = [];
  await fixture(async document => restored.push(document.scene.defaults.spawnScale), async state => {
    const restore = state.elements.get('#restore-project-recovery');
    state.session.scheduleSettingRecovery();
    assert.equal(state.pendingTimers, 0); assert.equal(restore.attributes['aria-busy'], 'false'); assert.equal(restore.disabled, false);
    assert.equal(state.captures, 0); assert.deepEqual(storage.state.commits, []); assert.equal(storage.state.text, previous);
    restore.onclick();
    for (let i = 0; i < 5 && !restored.length; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.deepEqual(restored, [7], 'Restore brings back the earlier visit\'s work');
    // Restored, the scene is this session's: it is saved, and a change of settings is saved after it.
    assert.equal(state.pendingTimers, 1); await state.runTimer(); assert.deepEqual(storage.state.commits, [valid]);
    state.session.scheduleSettingRecovery(); assert.equal(state.pendingTimers, 1);
    await state.runTimer(); assert.deepEqual(storage.state.commits, [valid, valid]);
  }, valid, storage);
});

test('a change of settings is saved once this session has saved a recovery, or while one waits to be', async () => {
  const storage = recoveryStorage('previous');
  await fixture(async () => {}, async state => {
    // An edit: its save waits. A change of settings meanwhile is saved with it, by a save started afresh.
    state.session.scheduleRecovery(); assert.equal(state.pendingTimers, 1);
    const scheduled = state.scheduled;
    state.session.scheduleSettingRecovery();
    assert.equal(state.scheduled, scheduled + 1); assert.equal(state.pendingTimers, 1);
    await state.runTimer(); assert.equal(state.captures, 1); assert.deepEqual(storage.state.commits, [valid]);
    assert.equal(state.elements.get('#restore-project-recovery').attributes['aria-busy'], 'false');
    // Saved: the recovery is this session's, and a change of settings alone saves it again.
    state.session.scheduleSettingRecovery(); assert.equal(state.pendingTimers, 1);
    assert.equal(state.elements.get('#restore-project-recovery').attributes['aria-busy'], 'true');
    await state.runTimer(); assert.equal(state.captures, 2); assert.deepEqual(storage.state.commits, [valid, valid]);
  }, valid, storage);
});

test('a change of settings is saved after a project is opened, though its recovery could not be saved', async () => {
  // (Browser storage that refuses the opened project's save, as a full one does: a later save may succeed.)
  const storage = recoveryStorage('previous');
  await fixture(async () => {}, async state => {
    state.session.scheduleSettingRecovery(); assert.equal(state.pendingTimers, 0);
    await state.file.onchange(); assert.equal(state.messages.at(-1), 'Opened saved.esper');
    storage.state.fail = true;
    await state.runTimer(); assert.equal(state.messages.at(-1), 'Recovery could not be saved. Use Save project: quota exceeded');
    assert.deepEqual(storage.state.commits, []);
    state.session.scheduleSettingRecovery(); assert.equal(state.pendingTimers, 1);
    await state.runTimer(); assert.deepEqual(storage.state.commits, [valid]);
  }, valid, storage);
});

// In a browser with no IndexedDB at all nothing can ever be kept. Each edit says its save failed, once; a
// change of settings says nothing more, before a project is opened and after it. (Where IndexedDB is there
// but will not open, as in Chrome with site data blocked, a change of settings after an opened project still
// says so again, as it always did: an open that fails can succeed later.)
test('with no IndexedDB at all a change of settings says nothing more than an edit does, before a project is opened and after', async () => {
  const failed = 'Recovery could not be saved. Use Save project: Browser project recovery is unavailable. Use Save project.';
  await fixture(async () => {}, async state => {
    const restore = state.elements.get('#restore-project-recovery');
    // An edit says its save failed, once. A change of settings after it schedules nothing.
    state.session.scheduleRecovery(); await state.runTimer(); assert.deepEqual(state.messages, [failed]);
    state.session.scheduleSettingRecovery(); assert.equal(state.pendingTimers, 0);
    // A project opened: its save fails and says so, once, as an edit's does.
    await state.file.onchange(); assert.equal(state.pendingTimers, 1);
    await state.runTimer(); assert.deepEqual(state.messages, [failed, 'Opened saved.esper', failed]);
    // A change of settings alone: nothing is saved, and nothing more is said.
    const captures = state.captures;
    state.session.scheduleSettingRecovery();
    assert.equal(state.pendingTimers, 0, 'no save is scheduled'); assert.equal(restore.attributes['aria-busy'], 'false');
    await state.runTimer(); assert.equal(state.captures, captures); assert.equal(state.messages.length, 3);
    // An edit still says so, once, with a change of settings made while its save waits.
    state.session.scheduleRecovery(); state.session.scheduleSettingRecovery(); assert.equal(state.pendingTimers, 1);
    await state.runTimer(); assert.deepEqual(state.messages.slice(3), [failed]); assert.equal(state.pendingTimers, 0);
  });
});

test('a project that failed to open leaves the recovery to Restore: a change of settings saves nothing', async () => {
  const previous = encodeProject({ ...scene, defaults: { ...scene.defaults, spawnScale: 7 } });
  const storage = recoveryStorage(previous);
  await fixture(async () => {}, async state => {
    await state.file.onchange(); assert.match(state.messages.at(-1), /^Unable to open project: /);
    state.session.scheduleSettingRecovery();
    assert.equal(state.pendingTimers, 0); assert.deepEqual(storage.state.commits, []); assert.equal(storage.state.text, previous);
  }, 'broken project', storage);
});

test('recovery waits until a gesture or operation finishes before capturing the scene', async () => {
  const storage = recoveryStorage('previous');
  await fixture(async () => {}, async state => {
    state.session.scheduleRecovery(); state.setBusy(true);
    await state.runTimer();
    assert.equal(state.captures, 0); assert.deepEqual(storage.state.commits, []); assert.equal(state.pendingTimers, 1);
    assert.equal(state.elements.get('#restore-project-recovery').disabled, true);
    state.setBusy(false); await state.runTimer();
    assert.equal(state.captures, 1); assert.deepEqual(storage.state.commits, [valid]);
    assert.equal(state.elements.get('#restore-project-recovery').disabled, false);
  }, valid, storage);
});

test('a failed read resumes an interrupted autosave of prior committed edits', async () => {
  const storage = recoveryStorage('previous'), read = deferred();
  await fixture(async () => {}, async state => {
    state.session.scheduleRecovery(); assert.equal(state.pendingTimers, 1);
    state.file.files = [{ name: 'waiting.esper', size: valid.length, text: () => read.promise }];
    const opening = state.file.onchange();
    assert.equal(state.pendingTimers, 0); await state.runTimer(); assert.equal(state.captures, 0);
    read.reject(new Error('read failed')); await opening;
    assert.deepEqual(storage.state.commits, []); assert.equal(state.pendingTimers, 1);
    await state.runTimer();
    assert.equal(state.captures, 1); assert.deepEqual(storage.state.commits, [valid]);
    assert.equal(state.elements.get('#restore-project-recovery').disabled, false);
  }, valid, storage);
});

test('invalid project data resumes only a preexisting autosave while a failed restore preserves recovery', async () => {
  const storage = recoveryStorage('previous');
  await fixture(async () => { throw new Error('partial restore failed'); }, async state => {
    state.session.scheduleRecovery(); await state.file.onchange();
    assert.equal(state.pendingTimers, 1); await state.runTimer();
    assert.deepEqual(storage.state.commits, [valid]);
    state.session.scheduleRecovery();
    state.file.files = [{ name: 'partial.esper', size: valid.length, text: async () => valid }];
    await state.file.onchange();
    assert.equal(state.pendingTimers, 0); assert.deepEqual(storage.state.commits, [valid]);
  }, 'invalid project', storage);
});

test('an earlier version restores after the latest recovery was replaced', async () => {
  const previous = encodeProject({ ...scene, defaults: { ...scene.defaults, spawnScale: 7 } });
  const storage = recoveryStorage(previous), restored = [];
  await fixture(async document => restored.push(document.scene.defaults.spawnScale), async state => {
    const versions = state.elements.get('#project-versions');
    for (let i = 0; i < 5 && !versions.options.length; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(versions.hidden, true); assert.equal(versions.options.length, 1);
    // An edit autosaves over the scene this session opened with.
    state.session.scheduleRecovery(); await state.runTimer();
    assert.deepEqual(storage.state.commits, [valid]);
    for (let i = 0; i < 5 && versions.hidden; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(versions.hidden, false); assert.equal(versions.options.length, 2);
    versions.value = versions.options[1].value; await versions.onchange();
    for (let i = 0; i < 5 && !restored.length; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.deepEqual(restored, [7]); assert.equal(versions.value, '');
    assert.match(state.messages.at(-1), /^Restored the version from /);
  }, valid, storage);
});

test('leaving the page saves a pending edit without waiting for the delay', async () => {
  const storage = recoveryStorage('previous');
  await fixture(async () => {}, async state => {
    state.session.scheduleRecovery(); assert.equal(state.pendingTimers, 1);
    globalThis.document.visibilityState = 'hidden'; state.listeners.get('visibilitychange')();
    assert.equal(state.pendingTimers, 0);
    for (let i = 0; i < 5 && !storage.state.commits.length; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.deepEqual(storage.state.commits, [valid]); assert.equal(state.captures, 1);
    state.listeners.get('visibilitychange')(); // Nothing pending: no second save.
    await new Promise(resolve => setTimeout(resolve, 10)); assert.equal(state.captures, 1);
  }, valid, storage);
});

test('leaving the page while a large sculpt is written out for its first save saves it at once', async () => {
  // 360,000 triangles, each corner its own vertex: 34.6 million characters,
  // saved as a Blob whose parts are written out a slice at a time, with a
  // timer between slices that this page never runs.
  const floats = 360_000 * 9, positions = new Float32Array(floats), normals = new Float32Array(floats).fill(1);
  for (let i = 0; i < floats; i++) positions[i] = i % 4096;
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3)).setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  const sculpt = { id: 'sculpt', parentId: null, name: 'sculpt', kind: 'stl', shading: 'white', wireframe: false, hidden: false, isolatedOut: false,
    matrix: new THREE.Matrix4().toArray(), matrixAutoUpdate: true, geometry, position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
    displayScale: null, cylinder: null, lattice: null, curve: null, radial: null, pivot: null, field: null, fieldTargets: null, sdf: null, volume: null };
  const large = { ...scene, objects: [sculpt] }, storage = recoveryStorage('previous');
  await fixture(async () => {}, async state => {
    state.session.scheduleRecovery();
    const saving = state.runTimer();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.pendingTimers, 1, 'waiting between slices'); assert.deepEqual(storage.state.commits, []);
    globalThis.document.visibilityState = 'hidden'; state.listeners.get('visibilitychange')();
    await saving;
    assert.equal(state.pendingTimers, 1, 'no further wait');
    assert.equal(storage.state.commits.length, 1); assert.ok(storage.state.commits[0] instanceof Blob);
    assert.equal(await storage.state.commits[0].text(), encodeProject(large));
  }, valid, storage, large);
  geometry.dispose();
});

test('a recovery saved asks for no redraw of the scene: only for the page to catch up', async () => {
  await fixture(async () => {}, async state => {
    const redraws = state.redraws, refreshes = state.refreshes;
    state.session.scheduleRecovery();
    await state.runTimer(); await new Promise(resolve => setImmediate(resolve));
    assert.equal(state.captures, 1);
    assert.equal(state.redraws, redraws, 'the scene is as it was');
    assert.equal(state.refreshes, refreshes + 1);
  }, valid, versionsStore());
});
