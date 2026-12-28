import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
const { DEFAULT_FIELD, normalizeField, patchField, fieldWeight, fieldGeometry } = await load('field');
const close = (a, b, epsilon = 1e-6) => assert(Math.abs(a - b) < epsilon, `${a} != ${b}`);
const vecClose = (a, b, epsilon = 1e-6) => assert(a.distanceTo(b) < epsilon, `${a.toArray()} != ${b.toArray()}`);
function geometry(points, normal = [0, 0, 1]) {
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(points, 3))
    .setAttribute('normal', new THREE.Float32BufferAttribute(Array.from({ length: points.length / 3 }, () => normal).flat(), 3));
}

test('field quintic falloff is full at center, half at half-radius, and smoothly zero at boundary', () => {
  assert.equal(fieldWeight(0, 2), 1); close(fieldWeight(1, 2), .5);
  assert.equal(fieldWeight(2, 2), 0); assert.equal(fieldWeight(3, 2), 0);
  assert.equal(fieldWeight(Infinity, 2), 0); assert.equal(fieldWeight(0, 0), 0);
  const epsilon = 1e-4;
  assert((1 - fieldWeight(epsilon, 1)) / epsilon < 1e-5);
  assert(fieldWeight(1 - epsilon, 1) / epsilon < 1e-5);
});

test('translation is full at center, attenuated at known radius, zero outside, and source immutable', () => {
  const source = geometry([0, 0, 0, .5, 0, 0, 1, 0, 0, 2, 0, 0]);
  const originals = source.getAttribute('position').array.slice();
  const parameters = normalizeField({ radius: 1, translation: [0, 2, 0] });
  const result = fieldGeometry(source, new THREE.Matrix4(), parameters);
  const p = result.getAttribute('position');
  close(p.getY(0), 2); close(p.getY(1), 1); close(p.getY(2), 0); close(p.getY(3), 0);
  assert.deepEqual(source.getAttribute('position').array, originals);
  assert.notEqual(result, source);
  assert.equal(fieldGeometry(source, new THREE.Matrix4(), DEFAULT_FIELD), source);
  assert.equal(fieldGeometry(source, new THREE.Matrix4(), { ...parameters, strength: 0 }), source);
  const outside = geometry([2, 0, 0, 3, 0, 0, 2, 1, 0]);
  assert.equal(fieldGeometry(outside, new THREE.Matrix4(), parameters), outside);
});

test('rotation, scale, and strength evaluate one weighted endpoint about the field origin', () => {
  const source = geometry([.5, 0, 0, 0, .5, 0, 0, 0, .5]);
  const parameters = normalizeField({ radius: 1, translation: [1, 2, 3], rotation: [0, 0, 90], scale: [2, .5, 1], strength: .8 });
  const transform = new THREE.Matrix4().compose(new THREE.Vector3(1, 2, 3),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, Math.PI / 2)), new THREE.Vector3(2, .5, 1));
  const result = fieldGeometry(source, new THREE.Matrix4(), parameters);
  for (let i = 0; i < 3; i++) {
    const original = new THREE.Vector3().fromBufferAttribute(source.getAttribute('position'), i);
    const expected = original.clone().lerp(original.clone().applyMatrix4(transform), .4);
    vecClose(new THREE.Vector3().fromBufferAttribute(result.getAttribute('position'), i), expected);
  }
});

test('field normals follow the analytic Jacobian measured by numerical surface tangents', () => {
  const center = new THREE.Vector3(.2, .3, .1), tangentA = new THREE.Vector3(1, 0, 0), tangentB = new THREE.Vector3(0, 1, 0);
  const source = geometry([...center.toArray(), ...center.clone().addScaledVector(tangentA, 1e-4).toArray(), ...center.clone().addScaledVector(tangentB, 1e-4).toArray()]);
  const parameters = normalizeField({ radius: 1.5, translation: [.2, -.3, .4], rotation: [10, -15, 20], scale: [1.3, .7, 1.1] });
  const result = fieldGeometry(source, new THREE.Matrix4(), parameters), p = result.getAttribute('position');
  const a = new THREE.Vector3().fromBufferAttribute(p, 1).sub(new THREE.Vector3().fromBufferAttribute(p, 0));
  const b = new THREE.Vector3().fromBufferAttribute(p, 2).sub(new THREE.Vector3().fromBufferAttribute(p, 0));
  const expected = a.cross(b).normalize(), actual = new THREE.Vector3().fromBufferAttribute(result.getAttribute('normal'), 0);
  assert(expected.dot(actual) > .9999, `${expected.toArray()} != ${actual.toArray()}`);
});

test('full mirrored/sheared frame maps displacement correctly without changing model pose', () => {
  const frame = new THREE.Matrix4().set(-1.2, .3, 0, .2, 0, .8, .2, -.1, 0, 0, 1.1, .1, 0, 0, 0, 1);
  const inverse = frame.clone().invert();
  const localPoints = [new THREE.Vector3(), new THREE.Vector3(.3, 0, 0), new THREE.Vector3(0, .4, 0)];
  const source = geometry(localPoints.flatMap(point => point.clone().applyMatrix4(inverse).toArray()));
  const copy = frame.clone(), parameters = normalizeField({ radius: 1, translation: [.2, -.1, .3] });
  const result = fieldGeometry(source, frame, parameters);
  localPoints.forEach((point, i) => {
    const expected = point.clone().addScaledVector(new THREE.Vector3(.2, -.1, .3), fieldWeight(point.length(), 1)).applyMatrix4(inverse);
    vecClose(new THREE.Vector3().fromBufferAttribute(result.getAttribute('position'), i), expected);
  });
  assert(frame.equals(copy));
  assert(result.getAttribute('normal').array.every(Number.isFinite));
});

test('field parameters and degenerate transforms stay finite, independent, and safe', () => {
  const patched = patchField(normalizeField(), { tx: 2, ry: 45, sz: -1, radius: 3, strength: .4 });
  assert.deepEqual(patched.translation, [2, 0, 0]); assert.deepEqual(patched.rotation, [0, 45, 0]); assert.deepEqual(patched.scale, [1, 1, -1]);
  assert.equal(patched.radius, 3); assert.equal(patched.strength, .4); assert.deepEqual(DEFAULT_FIELD.translation, [0, 0, 0]);
  const invalid = normalizeField({ radius: NaN, strength: 2, translation: [Infinity, 1, NaN], scale: [1, 0, -1] });
  assert.equal(invalid.strength, 1); assert.deepEqual(invalid.translation, [0, 1, 0]);
  const source = geometry([0, 0, 0, .1, 0, 0, 0, .1, 0]);
  assert.equal(fieldGeometry(source, new THREE.Matrix4().makeScale(0, 1, 1), patched), source);
  const collapsed = fieldGeometry(source, new THREE.Matrix4(), normalizeField({ scale: [0, 0, 0] }));
  assert(collapsed.getAttribute('position').array.every(Number.isFinite)); assert(collapsed.getAttribute('normal').array.every(Number.isFinite));
  assert.equal(fieldGeometry(new THREE.BufferGeometry(), new THREE.Matrix4(), patched).getAttribute('position'), undefined);
});

// ---- A Field that flows (fieldSteps): what a soft move of a shape leaves (src/soft-spot.ts) ----
const { fieldSteps, fieldShare, FIELD_STEPS } = await load('field');
const { packDeformers, deformationReach } = await load('sdf-warp');
const flowing = data => normalizeField({ radius: 10, flow: true, ...data });
// Places through the ball and past it, along and across a move up Y, and where a Field takes them.
const line = (count, at) => new Float32Array(Array.from({ length: count }, (_, i) => at(i / (count - 1))).flat());
const taken = (points, data) => fieldGeometry(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(points, 3)), new THREE.Matrix4(), data).getAttribute('position').array;

test('a Field that flows is kept so, and one that does not is as it was', () => {
  assert.equal(flowing({}).flow, true);
  assert(!('flow' in normalizeField({ flow: false })) && !('flow' in normalizeField({ flow: 1 })) && !('flow' in normalizeField()));
  assert.equal(patchField(flowing({}), { tx: 3 }).flow, true);
  assert.deepEqual(fieldSteps(normalizeField({ radius: 1, translation: [0, 50, 0] })), { count: 1, step: 1, last: 1 }, 'a plain Field is one step, however far');
  const points = line(41, t => [1, -12 + 24 * t, .5]), move = { translation: [.5, 2.3, 0] };
  assert.deepEqual([...taken(points, flowing(move))], [...taken(points, normalizeField({ radius: 10, ...move }))], 'a short move is the plain one, to the bit');
});

test('a pull far past where a plain Field tears keeps every line of points in order', () => {
  const points = line(2001, t => [0, -12 + 24 * t, 0]);
  const inOrder = moved => { for (let i = 1; i < 2001; i++) if (!(moved[i * 3 + 1] > moved[i * 3 - 2])) return false; return true; };
  // (8/15 of the radius is where the falloff's steepest slope, 15/8, turns the line back.)
  assert(inOrder(taken(points, normalizeField({ radius: 10, translation: [0, 5.3, 0] }))) && !inOrder(taken(points, normalizeField({ radius: 10, translation: [0, 5.4, 0] }))), 'where a plain one tears');
  for (const far of [5.4, 9, 20, 38, 80]) {
    const moved = taken(points, flowing({ translation: [0, far, 0] }));
    assert(inOrder(moved), `${far} mm folds`);
    close(moved[1000 * 3 + 1], far, 1e-4 * far);
  }
  for (const [strength, scale, rotation] of [[.4, [1, 1, 1], [0, 0, 0]], [1, [4, 4, 4], [0, 0, 0]], [1, [.2, .2, .2], [0, 0, 0]], [.7, [1, 3, 1], [0, 0, 0]]])
    assert(inOrder(taken(points, flowing({ translation: scale[0] === 1 ? [0, 25, 0] : [0, 0, 0], strength, scale, rotation }))), `${strength} ${scale}`);
  // Half the strength takes the middle half the way, the steps after it going with it.
  close(taken(points, flowing({ translation: [0, 20, 0], strength: .5 }))[1000 * 3 + 1], 10, 1e-3);
});

test('the form changes by as little as the move does, over every change in the count of steps', () => {
  const points = line(301, t => [3, -12 + 24 * t, 1]);
  for (const [name, at, hair] of [['move', x => ({ translation: [0, x, 0] }), 1e-3], ['turn', x => ({ rotation: [0, 0, 4.8 * x] }), 1e-3], ['scale', x => ({ scale: [1, Math.exp(x / 12), 1] }), 1e-3]]) {
    // (2.5 mm, 12 degrees and a quarter are a step each: these pass a whole number of steps, and the most there are.)
    for (const near of [2.5, 5, 7.5, 2.5 * FIELD_STEPS, 12 * Math.log(1.25), 24 * Math.log(1.25)]) {
      const before = taken(points, flowing(at(near - hair))), after = taken(points, flowing(at(near + hair)));
      let most = 0;
      for (let i = 0; i < before.length; i++) most = Math.max(most, Math.abs(before[i] - after[i]));
      assert(most < 60 * hair, `${name} at ${near}: ${most}`);
    }
  }
});

test('a turn that flows keeps every point near its distance from the middle, where a plain one draws it in', () => {
  const points = new Float32Array([2, 0, 0, 4, 0, 1, 6, 0, 0, 8, 1, 0]);
  const moved = taken(points, flowing({ rotation: [0, 170, 0] })), plain = taken(points, normalizeField({ radius: 10, rotation: [0, 170, 0] }));
  const far = (array, i) => Math.hypot(array[i * 3], array[i * 3 + 1], array[i * 3 + 2]);
  for (let i = 0; i < 4; i++) assert(Math.abs(far(moved, i) / far(points, i) - 1) < .08, `${i}: ${far(points, i)} becomes ${far(moved, i)}`);
  assert(far(plain, 1) < .6 * far(points, 1), `a plain one draws ${far(points, 1)} in to ${far(plain, 1)}`);
  close(Math.atan2(-moved[2], moved[0]) * 180 / Math.PI, 170 * fieldWeight(2, 10), 1);
});

test('the steps make up the whole, and the display is given them', () => {
  for (const data of [{ translation: [0, 9.1, 0] }, { rotation: [0, -205, 0] }, { scale: [.3, 1, 2] }, { translation: [0, 400, 0] }]) {
    const field = flowing(data), { count, step, last } = fieldSteps(field);
    assert(count > 1 && count <= FIELD_STEPS && last > 0 && last <= step + 1e-12); close((count - 1) * step + last, 1, 1e-12);
    const whole = fieldShare(field, step), rest = fieldShare(field, last);
    for (let k = 0; k < 3; k++) {
      close(whole.translation[k] * (count - 1) + rest.translation[k], field.translation[k], 1e-9); close(whole.rotation[k] * (count - 1) + rest.rotation[k], field.rotation[k], 1e-9);
      close(whole.scale[k] ** (count - 1) * rest.scale[k], field.scale[k], 1e-9);
    }
    const matrix = new THREE.Matrix4().makeScale(2, 2, 2).toArray(), packed = packDeformers([[{ id: 'f', kind: 'field', matrix, data: field }]]);
    assert.equal(packed.data[3], count);
    close(packed.transforms[13], whole.translation[1], 1e-4); close(packed.lasts[13], rest.translation[1], 1e-4);
    // And no point goes farther than is said of it.
    const points = line(400, t => [9 * Math.cos(40 * t) * t, 20 * t - 10, 9 * Math.sin(40 * t) * t]), moved = taken(points, field), reach = deformationReach({ id: 'f', kind: 'field', matrix, data: field });
    for (let i = 0; i < 400; i++) assert(2 * Math.hypot(moved[i * 3] - points[i * 3], moved[i * 3 + 1] - points[i * 3 + 1], moved[i * 3 + 2] - points[i * 3 + 2]) <= reach + 1e-3);
  }
  assert.deepEqual(fieldSteps(flowing({ scale: [1, -2, 1] })), { count: 1, step: 1, last: 1 }, 'a mirrored scale has no steps');
});

test('normals follow a Field that flows', () => {
  const at = [2, 1, .5], source = geometry([...at, at[0] + 1e-3, at[1], at[2], at[0], at[1] + 1e-3, at[2]]);
  const result = fieldGeometry(source, new THREE.Matrix4(), flowing({ translation: [3, 14, 6] })), p = result.getAttribute('position');
  const v = i => new THREE.Vector3().fromBufferAttribute(p, i), expected = v(1).sub(v(0)).cross(v(2).sub(v(0))).normalize(), actual = new THREE.Vector3().fromBufferAttribute(result.getAttribute('normal'), 0);
  assert(expected.dot(actual) > .999, `${expected.toArray()} != ${actual.toArray()}`);
});

test('the farthest a Field is taken to move anything holds for its turns and scales too', () => {
  const points = []; for (let x = -10; x <= 10; x += .5) for (let y = -10; y <= 10; y += .5) points.push(x, y, .1);
  for (const change of [{ rotation: [0, 0, 11] }, { scale: [1.24, 1, 1] }, { scale: [2.6, 2.6, 2.6] }, { rotation: [0, 0, 100] }, { translation: [0, 30, 0] }]) for (const flow of [true, false]) {
    const data = normalizeField({ radius: 10, flow, ...change }), moved = taken(new Float32Array(points), data);
    let far = 0; for (let i = 0; i < points.length; i += 3) far = Math.max(far, Math.hypot(moved[i] - points[i], moved[i + 1] - points[i + 1], moved[i + 2] - points[i + 2]));
    const reach = deformationReach({ id: 'f', kind: 'field', matrix: new THREE.Matrix4().toArray(), data });
    assert(far <= reach + 1e-5, `${JSON.stringify(change)} moves ${far}, said ${reach}`);
    // (In a frame that shows its own X alone there is no slack in the frame's part, and a scale along X comes within a hundredth.)
    if (change.scale?.[1] === 1) { const tight = deformationReach({ id: 'f', kind: 'field', matrix: new THREE.Matrix4().makeScale(1, 1e-4, 1e-4).toArray(), data }); assert(far <= tight + 1e-5 && far > .98 * tight, `${far}, said ${tight}`); }
  }
});

test('the display is handed each step and the last, and leaves a long pull with a Lattice beside it to the mesh', () => {
  const field = (id, data) => ({ id, kind: 'field', matrix: new THREE.Matrix4().toArray(), data: flowing(data) }), lattice = { id: 'l', kind: 'lattice', matrix: new THREE.Matrix4().toArray(), offsets: Array(81).fill(0) };
  const packed = packDeformers([[field('a', { translation: [0, 6, 0] })]]);
  // (6 mm at 2.5 mm a step: two steps and .4 of one.)
  assert.equal(packed.data[3], 3); close(packed.transforms[13], 2.5, 1e-5); close(packed.lasts[13], 1, 1e-5);
  assert.equal(fieldSteps(flowing({ translation: [0, 60, 0] })).count, 24, 'a quarter of the reach a step, up to 32 of them');
  assert(packDeformers([[lattice, field('a', { translation: [0, 20, 0] })]])); assert.equal(packDeformers([[lattice, field('a', { translation: [0, 21, 0] })]]), null);
  assert(packDeformers([[field('a', { translation: [0, 60, 0] }), field('b', { translation: [0, 60, 0] })]]));
});
