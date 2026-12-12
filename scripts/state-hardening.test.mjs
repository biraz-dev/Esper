import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

const { parentOf, withDescendants, reparent, reorderObject, dropFromList } = await load('hierarchy');
const { createHistory, estimateHistoryMemory } = await load('history');
const MiB = 1024 * 1024;
const object = (uuid, parentId = null) => ({ uuid, userData: { parentId } });

test('hierarchy lookup follows direct parent changes and same-length restores/reorders without stale references', () => {
  const root = object('root'), other = object('other'), child = object('child', 'root');
  const objects = [root, other, child];
  assert.equal(parentOf(child, objects), root);
  objects.reverse(); assert.equal(parentOf(child, objects), root);
  const replacement = object('root'); objects[objects.indexOf(root)] = replacement;
  assert.equal(parentOf(child, objects), replacement);
  child.userData.parentId = 'other'; assert.equal(parentOf(child, objects), other);
  other.uuid = 'renamed'; child.userData.parentId = 'renamed'; assert.equal(parentOf(child, objects), other);
  child.userData.parentId = 'missing'; assert.equal(parentOf(child, objects), null);
  const lateParent = object('missing'); objects.push(lateParent); assert.equal(parentOf(child, objects), lateParent);
  objects.pop(); assert.equal(parentOf(child, objects), null);
});

test('descendant traversal reads every parent once even in a reverse-ordered deep hierarchy', () => {
  let reads = 0;
  const nodes = Array.from({ length: 512 }, (_, index) => {
    const mesh = object(String(index));
    Object.defineProperty(mesh.userData, 'parentId', { get() { reads++; return index ? String(index - 1) : null; } });
    return mesh;
  });
  const result = withDescendants([nodes[0]], [...nodes].reverse());
  assert.equal(result.length, nodes.length);
  assert.equal(result.at(-1), nodes.at(-1));
  assert.equal(reads, nodes.length, 'one children-index construction replaces repeated whole-scene scans');
});

test('indexed hierarchy traversal preserves cycle rejection and observes immediate hierarchy edits', () => {
  const a = object('a'), b = object('b'), c = object('c'), nodes = [c, b, a];
  assert(reparent([b], a, nodes)); assert(reparent([c], b, nodes));
  assert.equal(reparent([a], c, nodes), false);
  assert.deepEqual(withDescendants([a], nodes), [a, b, c]);
  assert(reorderObject(c, a, true, nodes)); assert.equal(parentOf(c, nodes), null);
  assert.deepEqual(withDescendants([a], nodes), [a, b]);
  // Defensive traversal also terminates for externally supplied corrupt cycles.
  a.userData.parentId = b.uuid;
  assert.deepEqual(new Set(withDescendants([a], nodes)), new Set([a, b]));
});

test('taking out an object that is no longer in the scene leaves the scene\'s list as it is', () => {
  const vase = object('vase'), instance = object('instance'), lid = object('lid'), objects = [vase, instance, lid];
  dropFromList(instance, objects);
  assert.deepEqual(objects, [vase, lid]);
  // A second removal of the same object (a selection that outlived it, say)
  // must not take the last object of the list in its place.
  dropFromList(instance, objects);
  assert.deepEqual(objects, [vase, lid]);
});

test('history memory counts shared interleaved geometry buffers once and ignores renderer listeners', () => {
  const data = new Float32Array(18), interleaved = new THREE.InterleavedBuffer(data, 6);
  const geometry = new THREE.BufferGeometry()
    .setAttribute('position', new THREE.InterleavedBufferAttribute(interleaved, 3, 0))
    .setAttribute('normal', new THREE.InterleavedBufferAttribute(interleaved, 3, 3));
  geometry.setIndex([0, 1, 2]);
  geometry._listeners = { dispose: [new Uint8Array(1024)] };
  const memory = estimateHistoryMemory({ objects: [{ geometry }, { geometry }] });
  assert.equal(memory.resources.size, 2);
  assert.equal(memory.resources.get(data.buffer), data.byteLength);
  assert.equal([...memory.resources.values()].reduce((sum, bytes) => sum + bytes, 0), data.byteLength + geometry.index.array.byteLength);
  assert(memory.bytes > 0);
});

function historyFixture(size = 40) {
  let value = 0, buffer = new ArrayBuffer(size);
  const history = createHistory(() => ({ value, buffer }), state => { value = state.value; buffer = state.buffer; },
    state => String(state.value), state => ({ bytes: 0, resources: new Map([[state.buffer, state.buffer.byteLength]]) }));
  return {
    history, get value() { return value; },
    edit(next, replace = false) { history.begin(); value = next; if (replace) buffer = new ArrayBuffer(size); history.commit(); },
    load(next) { value = next; buffer = new ArrayBuffer(size); history.clear(); },
  };
}

test('history keeps cheap transform snapshots of a large shared current mesh within a small memory budget', () => {
  const fixture = historyFixture(MiB); fixture.history.setMemoryLimitMB(1024 / MiB);
  for (let value = 1; value <= 40; value++) fixture.edit(value);
  assert(fixture.history.memoryBytes < 1024, 'the current live mesh buffer is not charged for every transform');
  for (let value = 39; value >= 0; value--) { fixture.history.undo(); assert.equal(fixture.value, value); }
  assert.equal(fixture.history.canUndo, false);
  for (let value = 1; value <= 40; value++) { fixture.history.redo(); assert.equal(fixture.value, value); }
});

test('history evicts oldest unique geometry buffers to respect its byte budget across undo, redo, and branching', () => {
  const fixture = historyFixture(); fixture.history.setMemoryLimitMB(100 / MiB);
  for (let value = 1; value <= 4; value++) fixture.edit(value, true);
  assert(fixture.history.memoryBytes <= 100);
  fixture.history.undo(); assert.equal(fixture.value, 3);
  fixture.history.undo(); assert.equal(fixture.value, 2);
  fixture.history.undo(); assert.equal(fixture.value, 2, 'older exclusive geometry has been discarded');
  assert(fixture.history.memoryBytes <= 100);
  fixture.history.redo(); assert.equal(fixture.value, 3);
  fixture.edit(5, true); assert.equal(fixture.history.canRedo, false);
  assert(fixture.history.memoryBytes <= 100);
});

test('zero memory/step limits release all extra history and clearing a loaded project establishes a fresh anchor', () => {
  const fixture = historyFixture(); fixture.edit(1, true); fixture.edit(2, true);
  fixture.history.setMemoryLimitMB(0);
  assert.equal(fixture.history.memoryBytes, 0); assert.equal(fixture.history.canUndo, false);
  fixture.edit(3, true); fixture.history.undo(); assert.equal(fixture.value, 3);
  fixture.history.setMemoryLimitMB(1); fixture.edit(4, true); fixture.history.undo(); assert.equal(fixture.value, 3);
  fixture.load(20);
  assert.equal(fixture.history.memoryBytes, 0); assert.equal(fixture.history.canUndo, false); assert.equal(fixture.history.canRedo, false);
  fixture.edit(21); fixture.history.undo(); assert.equal(fixture.value, 20);
  fixture.history.setLimit(0); assert.equal(fixture.history.memoryBytes, 0);
  const limit = fixture.history.memoryLimitBytes;
  fixture.history.setMemoryLimitMB(NaN); assert.equal(fixture.history.memoryLimitBytes, limit);
});
