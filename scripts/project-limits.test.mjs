import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// A project holds a mesh of the most triangles an import takes: the limits
// that let it are kept twice, where a project is written (src/project.ts)
// and where it is read (rust/src/project.rs).
const { encodeProject, decodeProject, PROJECT_FILE_LIMIT, PROJECT_FLOAT_LIMIT } = await load('project');
const { STL_TRIANGLE_LIMIT } = await load('stl');
function object(id, geometry) {
  return { id, parentId: null, name: id, kind: 'stl', shading: 'white', wireframe: false, hidden: false, isolatedOut: false,
    matrix: new THREE.Matrix4().toArray(), matrixAutoUpdate: true, geometry, position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
    displayScale: null, cylinder: null, lattice: null, curve: null, radial: null, pivot: null, field: null, fieldTargets: null, sdf: null, volume: null };
}
const scene = objects => ({ objects, selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
  defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });

test('the project limits are the same where a project is written and where it is read', async () => {
  const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
  const pointer = wasm.nv_alloc(16);
  wasm.nv_project_limits(pointer);
  assert.deepEqual(Array.from(new Float64Array(wasm.memory.buffer, pointer, 2)), [PROJECT_FLOAT_LIMIT, PROJECT_FILE_LIMIT]);
  wasm.nv_free(pointer, 16);
  // An import's triangles, each corner its own vertex with a normal: 18 floats, 96 characters.
  assert.equal(PROJECT_FLOAT_LIMIT, STL_TRIANGLE_LIMIT * 18);
  assert.ok(STL_TRIANGLE_LIMIT * 96 < PROJECT_FILE_LIMIT);
});

test('a mesh of two million triangles saves and reopens, and one triangle more is refused', () => {
  // About 8 s, and 1.4 GB at the most: the text is 192 million characters.
  const floats = STL_TRIANGLE_LIMIT * 9, positions = new Float32Array(floats), normals = new Float32Array(floats);
  for (let i = 0; i < floats; i++) { positions[i] = (Math.imul(i, 2654435761) >>> 8) / 4096 - 2048; normals[i] = i % 3 === 2 ? 1 : 0; }
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3))
    .setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  const text = encodeProject(scene([object('sculpt', geometry)]));
  assert.ok(text.length > 192_000_000 && text.length <= PROJECT_FILE_LIMIT);
  const restored = decodeProject(text).scene.objects[0].geometry;
  for (const [name, written] of [['position', positions], ['normal', normals]]) {
    const read = restored.getAttribute(name).array;
    assert.equal(read.length, floats);
    let same = true;
    for (let i = 0; same && i < floats; i++) same = read[i] === written[i];
    assert.ok(same, `${name}s read as written`);
  }
  restored.dispose();
  // One more, counted without its buffers.
  for (const name of ['position', 'normal']) geometry.getAttribute(name).count += 3;
  assert.throws(() => encodeProject(scene([object('sculpt', geometry)])), /Invalid Esper project: geometry attributes\./);
  geometry.dispose();
});

// Open project offers JSON files, and a JSON file of something else can hold
// millions of small values (a point list or a table of records from another
// program) in well under 256 MB. It is read by the page's own module, the one
// every save's check and every Open use, and a module's memory never shrinks:
// what it grows to while reading stays the page's until it is reloaded. So
// the reader takes at most 64 MiB for a file's values (rust/src/project.rs
// HOLD_LIMIT, counted as its lists, objects and strings grow) before it asks,
// from an outline of the file, whether it is a Esper project at all: one
// that is is read on, all of it, as before; anything else is refused there,
// in the words a small file of its kind is refused with. Before, the module
// stopped ("unreachable") and kept what it had taken; and when values were
// counted instead, each small record in a list took a block of its own, so
// that 4 million of them in 31 MB took 552 MiB and grew the module 583 MiB.
const { getGeometryCore, setGeometryCore } = await load('geometry-core');
// (HOLD_LIMIT is rust/src/project.rs's own figure, which the module does not hand out: change both together.)
const MiB = 2 ** 20, HOLD_LIMIT = 64 * MiB;
// `<head><unit>,<unit>,…<tail>` as the bytes Open project hands over.
function repeated(head, unit, count, tail) {
  const pattern = Buffer.from(`${unit},`), body = Buffer.alloc(count * pattern.length - 1);
  body.fill(pattern);
  return new Uint8Array(Buffer.concat([Buffer.from(head), body, Buffer.from(tail)]));
}
// `{<head>"points":[0,0,…,0]}`: 75 million numbers make 143 MiB.
const points = (head = '', count = 75_000_000) => repeated(`{${head}"points":[`, '0', count, ']}');
const project = '"format":"esper-project","version":1,';
function refusal(text) {
  try { decodeProject(text); } catch (error) { return error; }
  assert.fail('opened');
}
// The refusal, with the module's heap kept after it, the most taken
// meanwhile (the file's own copy included), and what the module grew by.
function measured(text) {
  const wasm = getGeometryCore(), before = wasm.esper_heap_bytes(), size = wasm.memory.buffer.byteLength;
  wasm.esper_heap_peak(1);
  const error = refusal(text);
  return { error, kept: wasm.esper_heap_bytes() - before, taken: wasm.esper_heap_peak(0) - before, grown: wasm.memory.buffer.byteLength - size };
}
// A project still saves and opens on the same module after.
function stillOpens() {
  const geometry = new THREE.BoxGeometry(), opened = decodeProject(encodeProject(scene([object('pot', geometry)])));
  assert.equal(opened.scene.objects.length, 1);
  opened.scene.objects[0].geometry.dispose(); geometry.dispose();
}
const wasmFile = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
// `run` on a module of its own, as the page's is when it has just loaded: what it grows to is the file's doing.
async function onModuleOfItsOwn(run, prepare = () => {}) {
  const page = getGeometryCore(), wasm = (await WebAssembly.instantiate(wasmFile)).instance.exports;
  prepare(wasm);
  setGeometryCore(wasm);
  try { return run(); } finally { setGeometryCore(page); }
}

test('a large JSON file that is not a project is refused as a small one is, keeps nothing and grows the module by little more than the reader may take', async () => {
  const over = [];
  for (const [name, file, small] of [
    // 143 MiB of numbers (the file first reported), 4 million small records in 31 MB, records within records, an object of 4 million entries.
    ['numbers', points(), '{"points":[0,0,0]}'],
    ['records', repeated('[', '{"a":0}', 4_000_000, ']'), '[{"a":0}]'],
    ['records within records', repeated('[', '{"a":{"a":{"a":0}}}', 1_500_000, ']'), '[{"a":{"a":{"a":0}}}]'],
    ['entries', repeated('{', '"a":0', 4_000_000, '}'), '{"a":0}'],
  ]) {
    await onModuleOfItsOwn(() => {
      const words = refusal(small).message, { error, kept, taken, grown } = measured(file);
      assert.equal(error.message, words, name);
      assert.equal(kept, 0, `${name}: nothing kept`);
      const beyond = bytes => `${((bytes - file.length) / MiB).toFixed(0)} MiB`;
      // The file's own copy, and what the values took before the reader asked: the limit, and a block's overhead each.
      if (taken >= file.length + HOLD_LIMIT * 1.25) over.push(`${name}: ${beyond(taken)} taken beyond the file`);
      // A list that doubles leaves the room it grew out of behind: twice the limit at the most.
      if (grown >= file.length + HOLD_LIMIT * 2) over.push(`${name}: the module grew ${beyond(grown)} beyond the file`);
      stillOpens();
    });
  }
  assert.deepEqual(over, []);
});

test('a project the page itself saves opens as before, however many values it holds', async () => {
  // 330 curves of 4,096 points each, the most a curve keeps: 89 MiB, 17.6 million values, 434 MiB of them held while
  // read, far past the limit. Opening it once said there was not enough memory, where the module had room to spare.
  const { decodeProjectFile } = await load('geometry-core');
  const box = new THREE.BoxGeometry(), curve = c => Object.assign(object(`c${c}`, box), { kind: 'curve', curve: {
    points: Array.from({ length: 4096 }, (_, i) => ({ position: [i, 1000 + c, 0], in: [i - .5, 1000 + c, 0], out: [i + .5, 1000 + c, 1] })), closed: false, copies: 1 } });
  // What the page saves for them, one curve's text repeated (saving all 330 took minutes in a test): the same text it saves for two.
  const one = encodeProject(scene([curve(0)])), entry = JSON.stringify(JSON.parse(one).scene.objects[0]);
  const saved = count => one.replace(entry, () => Array.from({ length: count }, (_, c) => entry.replaceAll('"c0"', `"c${c}"`).replaceAll(',1000,', `,${1000 + c},`)).join(','));
  assert.equal(saved(2), encodeProject(scene([curve(0), curve(1)])));
  const file = new TextEncoder().encode(saved(330));
  assert.ok(file.length > 85 * MiB, `${(file.length / MiB).toFixed(0)} MiB`);
  await onModuleOfItsOwn(() => {
    // (Read as Open project reads it, short of building the scene.)
    const { document, geometries } = decodeProjectFile(file);
    assert.equal(geometries.length, 1);
    assert.ok(document.startsWith('{"scene":{"objects":[{"id":"c0",'));
    assert.ok(document.includes('{"position":[4095.0,1329.0,0.0],"in":[4094.5,1329.0,0.0],"out":[4095.5,1329.0,1.0]}],"closed":false,"copies":1.0}'));
  });
  box.dispose();
});

test('a file that says it is a project is read on past the limit, and answered as before', async () => {
  // 5 million numbers, 10 MB, whose list grows past the limit: read through and refused for what it lacks, as a small one is.
  await onModuleOfItsOwn(() => {
    const { error, kept } = measured(points(project, 5_000_000));
    assert.equal(error.message, 'Invalid Esper project: geometry table.');
    assert.equal(kept, 0, 'nothing kept');
    stillOpens();
  });
});

test('a file the module has no room to read is refused in words, and what it took is given back', async () => {
  // 10 million numbers, 19 MiB: with room, read through and refused for what it lacks.
  const file = points(project, 10_000_000);
  assert.equal(refusal(file).message, 'Invalid Esper project: geometry table.');
  // A module of its own with all but 160 MiB of its 2 GiB taken, as other work can leave the page's: the list of numbers outgrows it.
  await onModuleOfItsOwn(() => {
    const { error, kept } = measured(file);
    assert.equal(error.message, 'Not enough memory to read this project.');
    assert.equal(kept, 0, 'nothing kept');
    stillOpens();
  }, wasm => wasm.memory.grow(32768 - wasm.memory.buffer.byteLength / 65536 - 2560));
});
