import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { createOutlineGeometry } = await load('selection-outline');
const { createSelection } = await load('selection');
const { createRenderLoop } = await load('render-loop');

test('outline welding smooths coincident indexed hard edges without changing visible mesh attributes', () => {
  const source = new THREE.BoxGeometry(), positions = source.getAttribute('position'), normals = source.getAttribute('normal');
  const before = normals.array.slice(), outline = createOutlineGeometry(source), smooth = outline.getAttribute('normal');
  assert.equal(outline.getAttribute('position'), positions); assert.equal(outline.index, source.index);
  for (let i = 0; i < positions.count; i++) {
    const expected = new THREE.Vector3().fromBufferAttribute(positions, i).normalize();
    assert(new THREE.Vector3().fromBufferAttribute(smooth, i).distanceTo(expected) < 1e-6);
  }
  assert.deepEqual(normals.array, before);
});

test('outline numeric hash collisions never merge distant vertices', () => {
  const source = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(new Float64Array([
    0, 0, 0, 2 ** 32 / 1e5, 0, 0,
  ]), 3)).setAttribute('normal', new THREE.Float32BufferAttribute([1, 0, 0, 0, 1, 0], 3));
  const smooth = createOutlineGeometry(source).getAttribute('normal');
  assert.deepEqual(Array.from(smooth.array), [1, 0, 0, 0, 1, 0]);
});

// The outline welding as it was (a Map of buckets): the reference for the table.
function bucketedOutlineNormals(source) {
  const positions = source.getAttribute('position'), normals = source.getAttribute('normal');
  const count = positions.count, ids = new Uint32Array(count);
  const coordinates = new Float64Array(count * 3), sums = new Float64Array(count * 3);
  const buckets = new Map();
  let groups = 0;
  for (let i = 0; i < count; i++) {
    const x = Math.round(positions.getX(i) * 1e5), y = Math.round(positions.getY(i) * 1e5), z = Math.round(positions.getZ(i) * 1e5);
    const hash = Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791);
    let bucket = buckets.get(hash), group = -1;
    if (bucket) for (const candidate of bucket) {
      const offset = candidate * 3;
      if (coordinates[offset] === x && coordinates[offset + 1] === y && coordinates[offset + 2] === z) { group = candidate; break; }
    }
    if (group < 0) {
      group = groups++;
      coordinates[group * 3] = x; coordinates[group * 3 + 1] = y; coordinates[group * 3 + 2] = z;
      if (!bucket) buckets.set(hash, bucket = []);
      bucket.push(group);
    }
    ids[i] = group;
    sums[group * 3] += normals.getX(i); sums[group * 3 + 1] += normals.getY(i); sums[group * 3 + 2] += normals.getZ(i);
  }
  for (let i = 0; i < groups; i++) {
    const offset = i * 3, length = Math.hypot(sums[offset], sums[offset + 1], sums[offset + 2]);
    if (length > 0) for (let axis = 0; axis < 3; axis++) sums[offset + axis] /= length;
  }
  const smooth = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const offset = ids[i] * 3;
    smooth[i * 3] = sums[offset]; smooth[i * 3 + 1] = sums[offset + 1]; smooth[i * 3 + 2] = sums[offset + 2];
  }
  return smooth;
}

test('outline welding by table gives the normals welding by buckets gave', () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  // A shard field: many triangles, corners shared at rounding distance, some a hair apart.
  const shards = new Float32Array(30000 * 9).map((_, i) => Math.round(random() * 400) / 100 + (i % 7 === 0 ? 1e-7 : 0));
  const geometries = [
    new THREE.BoxGeometry(1, 2, 3, 3, 2, 4), new THREE.SphereGeometry(1, 24, 16).toNonIndexed(), new THREE.TorusKnotGeometry(1, .3, 64, 8),
    new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(shards, 3)),
  ];
  geometries[3].computeVertexNormals();
  // Interleaved attributes too.
  const interleaved = new THREE.InterleavedBuffer(new Float32Array(geometries[1].getAttribute('position').count * 6), 6);
  const plain = geometries[1];
  for (let i = 0; i < plain.getAttribute('position').count; i++) for (let axis = 0; axis < 3; axis++) {
    interleaved.array[i * 6 + axis] = plain.getAttribute('position').getComponent(i, axis);
    interleaved.array[i * 6 + 3 + axis] = plain.getAttribute('normal').getComponent(i, axis);
  }
  geometries.push(new THREE.BufferGeometry().setAttribute('position', new THREE.InterleavedBufferAttribute(interleaved, 3, 0))
    .setAttribute('normal', new THREE.InterleavedBufferAttribute(interleaved, 3, 3)));
  for (const geometry of geometries) {
    assert.deepEqual(createOutlineGeometry(geometry).getAttribute('normal').array, bucketedOutlineNormals(geometry));
  }
});

test('SDF outlines borrow their existing gradient normals and indices without allocating welded buffers', () => {
  const source = new THREE.SphereGeometry(1, 16, 12); source.userData.sdfSmoothNormals = true;
  const outline = createOutlineGeometry(source);
  assert.equal(outline.getAttribute('normal'), source.getAttribute('normal'));
  assert.equal(outline.getAttribute('position'), source.getAttribute('position'));
  assert.equal(outline.index, source.index);
});

test('shared outline resources are released once without disposing model-owned GPU attributes', () => {
  const source = new THREE.BoxGeometry(), a = new THREE.Mesh(source), b = new THREE.Mesh(source), objects = [a, b];
  const canvas = { dataset: {}, setAttribute() {}, addEventListener() {}, clientWidth: 100, clientHeight: 100 };
  const selection = createSelection(objects, canvas, () => new THREE.PerspectiveCamera(), () => {}, () => false,
    () => false, () => false, () => {});
  selection.select(objects);
  const outline = a.children.find(child => child.renderOrder === 2).geometry;
  assert.equal(outline, b.children.find(child => child.renderOrder === 2).geometry);
  let disposals = 0;
  outline.addEventListener('dispose', () => {
    disposals++; assert.equal(outline.getAttribute('position'), undefined); assert.equal(outline.index, null);
  });
  selection.select(null); selection.release(a); assert.equal(disposals, 0);
  selection.releaseRemoved([]); assert.equal(disposals, 1);
  selection.releaseRemoved([]); assert.equal(disposals, 1);
  assert.equal(source.getAttribute('position').count, 24); assert(source.index);
});

function scheduler() {
  let id = 0; const callbacks = new Map();
  return {
    request(callback) { const handle = ++id; callbacks.set(handle, callback); return handle; },
    cancel(handle) { callbacks.delete(handle); },
    get pending() { return callbacks.size; },
    next() { const [handle, callback] = callbacks.entries().next().value; callbacks.delete(handle); callback(handle * 16); },
  };
}

test('demand rendering coalesces input and becomes idle after camera damping settles', () => {
  const queue = scheduler(); let frames = 0;
  const loop = createRenderLoop(() => ++frames < 3, queue);
  loop.invalidate(); loop.invalidate(); assert.equal(queue.pending, 1);
  queue.next(); queue.next(); queue.next(); assert.equal(frames, 3); assert.equal(queue.pending, 0);
  loop.invalidate(); assert.equal(queue.pending, 1); loop.dispose(); assert.equal(queue.pending, 0);
  loop.invalidate(); assert.equal(queue.pending, 0);
});

test('worker completion or invalidation inside a render schedules exactly one follow-up frame', () => {
  const queue = scheduler(); let frames = 0, loop;
  loop = createRenderLoop(() => { frames++; if (frames === 1) { loop.invalidate(); loop.invalidate(); } return false; }, queue);
  queue.next(); assert.equal(queue.pending, 1); queue.next(); assert.equal(frames, 2); assert.equal(queue.pending, 0);
});

test('context restoration wakes an idle viewport and coalesces repeated restore notifications', () => {
  const queue = scheduler(), canvas = new EventTarget(); let frames = 0;
  const loop = createRenderLoop(() => { frames++; return false; }, queue, canvas);
  queue.next(); assert.equal(queue.pending, 0);
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.equal(queue.pending, 1); queue.next();
  assert.equal(frames, 2); assert.equal(queue.pending, 0);
  loop.dispose();
});

test('restoration during a frame requests one follow-up without starting a continuous loop', () => {
  const queue = scheduler(), canvas = new EventTarget(); let frames = 0;
  const loop = createRenderLoop(() => {
    if (++frames === 1) canvas.dispatchEvent(new Event('webglcontextrestored'));
    return false;
  }, queue, canvas);
  queue.next(); assert.equal(queue.pending, 1); queue.next();
  assert.equal(frames, 2); assert.equal(queue.pending, 0); loop.dispose();
});

test('repeated render-loop disposal removes context listeners and cancels queued redraws', () => {
  class Canvas extends EventTarget {
    listeners = new Set();
    addEventListener(type, listener, options) { if (type === 'webglcontextrestored') this.listeners.add(listener); super.addEventListener(type, listener, options); }
    removeEventListener(type, listener, options) { if (type === 'webglcontextrestored') this.listeners.delete(listener); super.removeEventListener(type, listener, options); }
  }
  const canvas = new Canvas(), queue = scheduler(); let frames = 0;
  for (let i = 0; i < 200; i++) {
    const loop = createRenderLoop(() => { frames++; return false; }, queue, canvas);
    assert.equal(canvas.listeners.size, 1); queue.next();
    canvas.dispatchEvent(new Event('webglcontextrestored')); assert.equal(queue.pending, 1);
    loop.dispose(); loop.dispose(); assert.equal(canvas.listeners.size, 0); assert.equal(queue.pending, 0);
    canvas.dispatchEvent(new Event('webglcontextrestored')); assert.equal(queue.pending, 0);
  }
  assert.equal(frames, 200);
});
