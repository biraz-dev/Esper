import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Bent shapes on the GPU (src/sdf-warp.ts): how far a deformer can move a
// point, and the deformers packed for the shaders. (The shaders' maps are
// compared with the finished meshes in scripts/browser/gpu-preview.spec.mjs.)
const { bendsInto, bentBox, deformationReach, packDeformers, PREVIEW_DEFORMERS, PREVIEW_DEFORMERS_MORE, PREVIEW_WARPS, restBox, stackRoom } = await load('sdf-warp');
const { deformField, deformLattice } = await load('geometry-core');
const { fieldGeometry, fieldSteps } = await load('field');
const { latticeGeometry } = await load('modifier-math');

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

test('the box of what is bent holds all of it, however many bend it and wherever they stand; and so does the box it came from', () => {
  // Boxes with one to three Fields and Lattices about them, the points of each carried as the finished meshes are
  // (fieldGeometry, latticeGeometry): plain Fields and ones that flow, turned, moved, scaled unevenly, at any strength.
  // (Wrong versions of the second, restBox, seen to fail: a lattice's reach left out, a Field whose ball misses the box
  // though what it carries comes there, a ball where it ends alone, no ball at all.)
  let seed = 20261231, steps = 0, moved = 0, arrived = 0, without = 0, taken = 0;
  const random = () => (seed = seed * 48271 % 2147483647) / 2147483647, among = (a, b) => a + (b - a) * random(), three = (a, b) => [among(a, b), among(a, b), among(a, b)];
  const turned = most => new THREE.Quaternion().setFromEuler(new THREE.Euler(...three(-most, most)));
  for (let scene = 0; scene < 400; scene++) {
    const middle = new THREE.Vector3(...three(-1, 1)), half = new THREE.Vector3(...three(.2, 1.5)), box = new THREE.Box3(middle.clone().sub(half), middle.clone().add(half));
    const deformations = Array.from({ length: 1 + Math.floor(random() * 3) }, () => {
      const at = middle.clone().add(new THREE.Vector3(...three(-1.5, 1.5)).multiply(half)), frame = new THREE.Matrix4().compose(at, turned(3), new THREE.Vector3(...(random() < .5 ? Array(3).fill(among(.4, 2)) : three(.4, 2))));
      if (random() < .2) return lattice(frame, Array.from({ length: 81 }, () => among(-.4, .4)));
      return field(frame, { radius: among(.2, 2), strength: random() < .4 ? 1 : among(.05, 1), translation: random() < .8 ? three(-1.5, 1.5) : [0, 0, 0],
        rotation: random() < .4 ? three(-120, 120) : [0, 0, 0], scale: random() < .4 ? three(.3, 2) : [1, 1, 1], ...(random() < .6 ? { flow: true } : {}) });
    });
    const rest = grid(box.min.toArray(), box.max.toArray(), 7), start = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(rest, 3));
    start.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(rest.length).fill(.577), 3));
    const by = (geometry, deformation) => { const into = new THREE.Matrix4().fromArray(deformation.matrix).invert(); return deformation.kind === 'field' ? fieldGeometry(geometry, into, deformation.data) : latticeGeometry(geometry, into, deformation.offsets, deformation.divisions); };
    const bent = deformations.reduce(by, start); for (const { kind, data } of deformations) if (kind === 'field') steps = Math.max(steps, fieldSteps(data).count);
    const holds = bentBox(box, deformations).expandByScalar(1e-4), points = bent.getAttribute('position');
    let out = 0; const point = new THREE.Vector3();
    for (let i = 0; i < points.count; i++) if (!holds.containsPoint(point.fromBufferAttribute(points, i))) out++;
    if (farthest(rest, points.array) > .1) moved++;
    assert.equal(out, 0, `scene ${scene}: points outside its box`);
    // The other way about: whatever ends in a box somewhere on the bent form lay, before, in the box told for that.
    for (let aim = 0; aim < 4; aim++) {
      const about = new THREE.Box3().setFromCenterAndSize(point.fromBufferAttribute(points, Math.floor(random() * points.count)), new THREE.Vector3(...three(.05, .8))), before = restBox(about, deformations).expandByScalar(1e-4);
      let lost = 0;
      for (let i = 0; i < points.count; i++) if (about.containsPoint(point.fromBufferAttribute(points, i))) { if (point.fromArray(rest, i * 3), farthest(rest.subarray(i * 3, i * 3 + 3), points.array.subarray(i * 3, i * 3 + 3)) > .1) arrived++; if (!before.containsPoint(point)) lost++; }
      assert.equal(lost, 0, `scene ${scene}: points that came from outside the box told`);
      // And what has no part in it: left out, the box holds the same points at the same places; and each that has takes hold,
      // as the form lay before them all, of nothing outside the box told for it. (Wrong versions seen to fail: what reaches the
      // box judged without the bends after it; a Lattice left out where its own box is elsewhere; where one takes hold not
      // followed back through those before it, or through those after.)
      const into = bendsInto(about, deformations); let other = 0, strays = 0, now = start; without += deformations.length - into.length;
      for (const { deformation, held } of into) {
        const next = by(now, deformation), [p, q] = [now, next].map(geometry => geometry.getAttribute('position').array); held.expandByScalar(1e-4);
        for (let i = 0; i < p.length; i += 3) if (Math.hypot(p[i] - q[i], p[i + 1] - q[i + 1], p[i + 2] - q[i + 2]) > 1e-5) { taken++; if (!held.containsPoint(point.fromArray(rest, i))) strays++; }
        now = next;
      }
      const left = now.getAttribute('position').array; for (let i = 0; i < left.length; i += 3) if (about.containsPoint(point.fromArray(points.array, i)) || about.containsPoint(point.fromArray(left, i))) { if (Math.hypot(left[i] - points.array[i], left[i + 1] - points.array[i + 1], left[i + 2] - points.array[i + 2]) > 1e-5) other++; }
      assert.deepEqual([other, strays], [0, 0], `scene ${scene}: points that lie elsewhere without what was left out, and points taken hold of outside the box told`);
    }
  }
  assert(moved > 250 && steps > 5 && arrived > 2000, `most scenes move something, some in many steps, and much of what is looked for has moved: ${moved}, ${steps}, ${arrived}`);
  assert(without > 400 && taken > 1e5, `many a bend has no part in what is looked for, and the others move much: ${without}, ${taken}`);
});

test('the box of a form pulled out by a soft spot is close: as high as the pull, and no wider', () => {
  // (What a cut tool goes by: grown on every side by as far as the pull goes, a line's cutter was twice as large as the form.)
  const box = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1)), up = new THREE.Matrix4().makeTranslation(0, 1, 0);
  // (The second is no whole number of steps long: its last is a fifth of one.)
  for (const [data, top] of [[{ radius: .5, translation: [0, 2, 0], flow: true }, 3], [{ radius: .5, translation: [0, 1.9, 0], flow: true }, 2.9], [{ radius: .5, translation: [0, 2, 0], flow: true, strength: .5 }, 2], [{ radius: .5, translation: [0, .25, 0] }, 1.25]]) {
    const bent = bentBox(box, [field(up, data)]);
    assert(Math.abs(bent.max.y - top) < 1e-9, `${JSON.stringify(data)}: ${bent.max.y}`);
    assert.deepEqual([bent.min.toArray(), bent.max.x, bent.max.z], [[-1, -1, -1], 1, 1]);
  }
  // Two pulls, the second at the tip of the first; one that does not reach the form; one with nothing to it; an empty box.
  const twice = bentBox(box, [field(up, { radius: .5, translation: [0, 2, 0], flow: true }), field(new THREE.Matrix4().makeTranslation(0, 3, 0), { radius: .5, translation: [2, 0, 0], flow: true })]);
  assert(Math.abs(twice.max.y - 3) < 1e-9 && twice.max.x > 2 && twice.max.x < 2.6 && twice.min.x === -1, `${twice.max.toArray()}`);
  assert.deepEqual(bentBox(box, [field(new THREE.Matrix4().makeTranslation(0, 4, 0), { translation: [0, 2, 0] })]), box);
  assert.deepEqual(bentBox(box, [field(new THREE.Matrix4().makeScale(1, 0, 1), { translation: [0, 2, 0] })]), box);
  assert(bentBox(new THREE.Box3(), [field(up, { translation: [0, 2, 0] })]).isEmpty());
  // And the box it came from: the ball's whole way where the pull ends in the box, no more than the box where it does not.
  // (Wrong versions seen to fail: every ball taken in, a ball where it starts alone, the bends taken in the order they bend.)
  const pull = field(up, { radius: .5, translation: [0, 2, 0], flow: true }), tip = new THREE.Box3(new THREE.Vector3(-.1, 2.8, -.1), new THREE.Vector3(.1, 3.2, .1)), from = restBox(tip, [pull]);
  assert(from.min.y === .5 && from.max.y >= 3.2 && from.max.y < 3.5 && from.min.x === -.5 && from.max.x === .5, `${from.min.toArray()} to ${from.max.toArray()}`);
  assert.deepEqual(restBox(new THREE.Box3(new THREE.Vector3(3, 0, 0), new THREE.Vector3(4, 1, 1)), [pull]), new THREE.Box3(new THREE.Vector3(3, 0, 0), new THREE.Vector3(4, 1, 1)));
  assert(restBox(new THREE.Box3(), [pull]).isEmpty());
  // Back through two pulls, the later one first: what is at the second's end came from where the first began.
  const second = field(new THREE.Matrix4().makeTranslation(0, 3, 0), { radius: .5, translation: [2, 0, 0], flow: true }), end = restBox(new THREE.Box3(new THREE.Vector3(1.9, 2.9, -.1), new THREE.Vector3(2.1, 3.1, .1)), [pull, second]);
  assert(end.min.y === .5 && end.min.x === -.5 && end.max.x >= 2.1 && end.max.x < 2.5, `${end.min.toArray()} to ${end.max.toArray()}`);
  // And along the ball's whole way: what it meets there moves too, where nothing that lay in the ball at its start comes.
  const drawing = field(new THREE.Matrix4(), { radius: 1, translation: [1, 0, 0], scale: [.3, .3, 1], flow: true }), lay = grid([0, -1, -1], [2, 1, 1], 25), first = bentBox(new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1)), [drawing]);
  const drawn = fieldGeometry(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(lay.slice(), 3)).setAttribute('normal', new THREE.BufferAttribute(new Float32Array(lay.length).fill(.577), 3)), new THREE.Matrix4(), drawing.data).getAttribute('position');
  let taken = 0, lost = 0; const place = new THREE.Vector3();
  for (let i = 0; i < drawn.count; i++) {
    const about = new THREE.Box3().setFromCenterAndSize(place.fromBufferAttribute(drawn, i), new THREE.Vector3(.02, .02, .02)); place.fromArray(lay, i * 3);
    if (about.containsPoint(place) || about.intersectsBox(first)) continue;
    taken++; if (!restBox(about, [drawing]).containsPoint(place)) lost++;
  }
  assert(taken > 100, `${taken} points moved on the way alone`); assert.equal(lost, 0, `${lost} of ${taken} points moved on the way alone lay outside the box told`);
  assert.deepEqual(box, new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1)), 'the box given is left as it was');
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
