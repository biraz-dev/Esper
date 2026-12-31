import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Bent shapes on the GPU (src/sdf-warp.ts): how far a deformer can move a
// point, and the deformers packed for the shaders. (The shaders' maps are
// compared with the finished meshes in scripts/browser/gpu-preview.spec.mjs.)
const { deformationReach, packDeformers, PREVIEW_DEFORMERS, PREVIEW_DEFORMERS_MORE, PREVIEW_WARPS, stackRoom } = await load('sdf-warp');
const { deformField, deformLattice } = await load('geometry-core');

// Points over a box, for the Rust deformers to move.
function grid(min, max, count = 9) {
  const points = [];
  for (let i = 0; i < count; i++) for (let j = 0; j < count; j++) for (let k = 0; k < count; k++) {
    points.push(...[i, j, k].map((n, axis) => min[axis] + (max[axis] - min[axis]) * n / (count - 1)));
  }
  return new Float32Array(points);
}
// The farthest Rust moves any of them, in world units.
function farthest(points, moved) {
  let most = 0;
  for (let i = 0; i < points.length; i += 3) most = Math.max(most, Math.hypot(moved[i] - points[i], moved[i + 1] - points[i + 1], moved[i + 2] - points[i + 2]));
  return most;
}
const lattice = (matrix, offsets, divisions) => ({ id: 'l', kind: 'lattice', matrix: matrix.toArray(), offsets, ...(divisions ? { divisions } : {}) });
const field = (matrix, data) => ({ id: 'f', kind: 'field', matrix: matrix.toArray(), data: { radius: 1.5, strength: 1, translation: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], ...data } });

test('a lattice moves no point farther than its farthest moved point, in world units', () => {
  const frame = new THREE.Matrix4().compose(new THREE.Vector3(1, 2, 3), new THREE.Quaternion().setFromEuler(new THREE.Euler(.3, .5, -.2)), new THREE.Vector3(2, 1, 3));
  const offsets = Array(81).fill(0);
  offsets[13 * 3 + 1] = .3; offsets[26 * 3] = -.2; offsets[26 * 3 + 2] = .1;
  const deformation = lattice(frame, offsets), reach = deformationReach(deformation);
  // The farthest point moved (26: .2 along x times 2, .1 along z times 3), mapped to world.
  const expected = new THREE.Vector3(-.2, 0, .1).applyMatrix3(new THREE.Matrix3().setFromMatrix4(frame)).length();
  assert(Math.abs(reach - Math.max(expected, new THREE.Vector3(0, .3, 0).applyMatrix3(new THREE.Matrix3().setFromMatrix4(frame)).length())) < 1e-9);
  // Points inside and around the cage move no farther (Rust, rust/src/deform.rs).
  const points = grid([-2, -1, -3], [4, 5, 9]).map((value, i) => value);
  const local = new THREE.Matrix4().copy(frame).invert();
  const moved = deformLattice(points, new Float32Array(points.length).fill(0).map((_, i) => i % 3 === 1 ? 1 : 0), local.elements, offsets).positions;
  assert(farthest(points, moved) <= reach + 1e-5, `${farthest(points, moved)} > ${reach}`);
  assert(farthest(points, moved) > reach * .5, 'and the bound is not slack');
  // A bigger lattice the same way.
  const big = Array(5 * 3 * 7 * 3).fill(0); big[40] = .5;
  assert(Math.abs(deformationReach(lattice(new THREE.Matrix4(), big, [5, 3, 7])) - .5) < 1e-12);
});

test('a Field moves no point farther than its strength times its transform within its radius', () => {
  const frame = new THREE.Matrix4().compose(new THREE.Vector3(.5, 0, 0), new THREE.Quaternion(), new THREE.Vector3(1.5, 1.5, 1.5));
  for (const data of [{ translation: [0, .6, 0] }, { rotation: [0, 40, 10], strength: .7 }, { scale: [1.4, .8, 1], translation: [.2, 0, .1] }]) {
    const deformation = field(frame, data), reach = deformationReach(deformation);
    const points = grid([-2.5, -2.5, -2.5], [3.5, 2.5, 2.5], 13);
    const local = frame.clone().invert();
    const result = deformField(points, null, local.elements, [deformation.data.radius, deformation.data.strength,
      ...deformation.data.translation, ...deformation.data.rotation, ...deformation.data.scale]);
    const moved = result?.positions ?? points;
    assert(farthest(points, moved) <= reach + 1e-5, `${JSON.stringify(data)}: ${farthest(points, moved)} > ${reach}`);
  }
  assert.equal(deformationReach(field(frame, { strength: 0, translation: [0, 1, 0] })), 0, 'no strength: nothing moves');
});

test('deformers are packed once for every stack that holds them, within the shaders\' limits', () => {
  const a = lattice(new THREE.Matrix4().makeScale(2, 2, 2), Array(27 * 3).fill(.01));
  const b = { ...field(new THREE.Matrix4().makeTranslation(1, 0, 0), { translation: [0, .5, 0], rotation: [0, 90, 0] }), id: 'g' };
  const packed = packDeformers([[a], [a, b]]);
  assert.equal(packed.count, 2); assert.equal(packed.stackCount, 2);
  assert.deepEqual(Array.from(packed.stacks), [0, -1, -1, -1, 0, 1, -1, -1]);
  assert.deepEqual(Array.from(packed.data.slice(0, 8)), [0, 3, 3, 3, 1, 1.5, 1, 1], 'the lattice, then the Field: its radius, strength and steps (one, unless it flows)');
  assert.deepEqual(Array.from(packed.inverses.slice(0, 16)), Array.from(new Float32Array(new THREE.Matrix4().makeScale(.5, .5, .5).elements)));
  // The Field's transform as rust/src/deform.rs composes it: a quarter turn about Y, then up.
  const transform = new THREE.Matrix4().fromArray(packed.transforms, 16), p = new THREE.Vector3(1, 0, 0).applyMatrix4(transform);
  assert(p.distanceTo(new THREE.Vector3(0, .5, -1)) < 1e-6, `${p.toArray()}`);
  assert.equal(packed.offsets.length % (256 * 4), 0, 'whole rows of the offsets texture');
  assert.equal(packed.offsets[1], Math.fround(.01));
  // A second lattice starts after the first's points.
  const c = { ...lattice(new THREE.Matrix4(), Array(6 * 1 * 1 * 3).fill(.02), [6, 1, 1]), id: 'm' };
  const two = packDeformers([[a], [c]]);
  assert.equal(two.starts[4], 27); assert.equal(two.offsets[27 * 4], Math.fround(.02));
  // Beyond the limits, nothing: the group keeps its meshes.
  const deformers = Array.from({ length: PREVIEW_DEFORMERS + 1 }, (_, i) => ({ ...a, id: `l${i}` }));
  assert.equal(packDeformers([deformers.slice(0, 2), deformers.slice(2)]), null, `more than ${PREVIEW_DEFORMERS} deformers`);
  assert.equal(packDeformers(Array.from({ length: PREVIEW_WARPS + 1 }, (_, i) => [{ ...a, id: `s${i}` }])), null, `more than ${PREVIEW_WARPS} stacks`);
  assert.equal(packDeformers([[a, b, { ...a, id: 'x' }, { ...b, id: 'y' }]]), null, 'a stack deeper than three');
  // Where the card has room for them, more: in one stack or two, each in its order.
  const many = Array.from({ length: PREVIEW_DEFORMERS_MORE + 1 }, (_, i) => ({ ...b, id: `m${i}`, data: { ...b.data, radius: i + 1 } })), most = many.slice(1), room = stackRoom(true);
  assert.equal(packDeformers([most]), null, 'not on a card without'); assert.equal(packDeformers([many], true), null, `more than ${PREVIEW_DEFORMERS_MORE}`);
  const full = packDeformers([most, [most.at(-1), most[0]]], true);
  assert.deepEqual([full.many, full.count, Array.from(full.sizes)], [true, PREVIEW_DEFORMERS_MORE, [PREVIEW_DEFORMERS_MORE, 2]]);
  assert.deepEqual(Array.from(full.stacks), [...most.keys(), most.length - 1, 0, ...Array(room - 2).fill(-1)]);
  assert.deepEqual(most.map((_, i) => full.data[i * 4 + 1]), most.map(({ data }) => data.radius));
  // A card with the room takes the roomy programs from the first deformer, whether it flows or not: one general program
  // then draws every bent group there (sdf-raymarch.ts generalKind). A card without has the small ones alone.
  const flowing = { ...b, data: { ...b.data, flow: true } };
  for (const stack of [[a], [a, b], [flowing]]) {
    assert.deepEqual([packDeformers([stack], true).many, packDeformers([stack], true).stacks.length], [true, 2 * room]);
    assert.deepEqual([packDeformers([stack]).many, packDeformers([stack]).stacks.length], [false, 8]);
  }
  assert.deepEqual([packDeformers([[a, b]], true).flows, packDeformers([[a, flowing]], true).flows], [false, true]);
  assert.equal(packDeformers([[{ ...a, offsets: [0, 0, 0] }]]), null, 'offsets that do not fit its size');
  assert.equal(packDeformers([[{ ...a, matrix: new THREE.Matrix4().makeScale(0, 1, 1).toArray() }]]), null, 'a flat frame');
  assert.equal(packDeformers([]), null);
  // Values a 32-bit shader cannot take (only an edited file holds them): the group keeps its meshes.
  assert.equal(packDeformers([[{ ...a, offsets: [NaN, ...a.offsets.slice(1)] }]]), null, 'a NaN offset');
  assert.equal(packDeformers([[{ ...a, offsets: [1e30, ...a.offsets.slice(1)] }]]), null, 'an offset past what the shader holds');
  assert.equal(packDeformers([[{ ...b, data: { ...b.data, radius: Infinity } }]]), null, 'an infinite Field radius');
  assert.equal(packDeformers([[{ ...b, data: { ...b.data, translation: [0, NaN, 0] } }]]), null, 'a NaN Field translation');
});
