import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// Export STL's work on a sliced form's triangles moved off the page (scripts/slice-export-page.test.mjs) is the same
// work, to the bit: whether the pieces of a form written whole lie apart (solids-apart.ts piecesApart), and a part's
// triangles joined into one surface (export-selection.ts joinedInto, join-corners.ts joinCorners). Each is held here
// against the way it was done before, corner by corner, keyed by strings (the references below, as they stood in
// src/export-selection.ts), on random layouts built to sit on the edges: corners a hair either side of 0.005 mm apart,
// at the edge of a box, and corners at the very same distance from one that is joined.
// The wrong cures these tests were seen to fail on: corners near a box judged only within it (no margin), the
// distances taken before single precision, a snap's reach kept only within the box of the corners brought across, and
// the corners of a cell looked at last placed first.
const { piecesApart, SOLIDS_NEAR } = await load('solids-apart');
const { joinedInto } = await load('export-selection');
const { joinCorners } = await load('join-corners');

/** A generator of numbers from 0 up to 1, the same for the same `seed`. */
function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const frame = (random, size = 100, scale = [.5, 40]) => new THREE.Matrix4().compose(
  new THREE.Vector3(random() - .5, random() - .5, random() - .5).multiplyScalar(size),
  new THREE.Quaternion().setFromEuler(new THREE.Euler(random() * 6.3, random() * 6.3, random() * 6.3)),
  new THREE.Vector3().setScalar(scale[0] + random() * (scale[1] - scale[0])));
const direction = random => new THREE.Vector3(random() - .5, random() - .5, random() - .5).normalize();

// Whether pieces lie apart, as Export STL judged it before: every corner of every piece placed in the world as three.js
// places it, in single precision, and looked for in the 27 cells of SOLIDS_NEAR about it, keyed by strings.
function apartAsBefore(pieces, near = SOLIDS_NEAR) {
  const owner = new Map(), point = new THREE.Vector3(), matrix = new THREE.Matrix4();
  for (const [k, part] of pieces.entries()) for (const { positions, matrix: elements } of part) {
    matrix.fromArray(elements);
    for (let i = 0; i + 2 < positions.length; i += 3) {
      point.set(positions[i], positions[i + 1], positions[i + 2]).applyMatrix4(matrix);
      const x = Math.fround(point.x), y = Math.fround(point.y), z = Math.fround(point.z);
      const cx = Math.floor(x / near), cy = Math.floor(y / near), cz = Math.floor(z / near);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        const list = owner.get(`${cx + dx},${cy + dy},${cz + dz}`);
        if (list) for (let at = 0; at < list.length; at += 4) if (list[at] !== k && Math.hypot(list[at + 1] - x, list[at + 2] - y, list[at + 3] - z) <= near) return false;
      }
      const key = `${cx},${cy},${cz}`, list = owner.get(key) ?? [];
      list.push(k, x, y, z); owner.set(key, list);
    }
  }
  return true;
}

/** Pieces of a random layout: the first piece's corners, each repeated as a mesh repeats them, in one or two shapes;
 * the others' about as far from them as a slicer joins across, or well beyond (`edge`: the distance of the one pair that
 * decides it). Some lie well apart, and some shapes keep their corners in double precision. */
function apartLayout(random) {
  const near = SOLIDS_NEAR, size = 10 ** (random() * 2.5 - .5), count = 20 + Math.floor(random() * 60);
  const world = Array.from({ length: count }, () => new THREE.Vector3(random(), random(), random()).multiplyScalar(50 * size));
  const shape = (targets, wide = random() < .2) => {
    const matrix = frame(random, 100 * size), back = matrix.clone().invert();
    const positions = new (wide ? Float64Array : Float32Array)(targets.length * 3);
    targets.forEach((target, i) => target.clone().applyMatrix4(back).toArray(positions, i * 3));
    return { positions, matrix: matrix.elements.slice() };
  };
  const repeated = points => points.flatMap(point => Array(1 + Math.floor(random() * 4)).fill(point));
  const first = repeated(world), split = Math.floor(random() * first.length);
  const pieces = [random() < .5 ? [shape(first)] : [shape(first.slice(0, split)), shape(first.slice(split))]];
  const others = 1 + (random() < .2 ? 1 : 0), edge = near * (.995 + random() * .01);
  for (let k = 0; k < others; k++) {
    const away = random() < .15 ? direction(random).multiplyScalar(200 * size) : new THREE.Vector3();
    const points = world.filter(() => random() < .5).map(point => point.clone().addScaledVector(direction(random), near * (5 + random() * 20)).add(away));
    if (k === 0) points.push(world[Math.floor(random() * world.length)].clone().addScaledVector(direction(random), edge).add(away));
    pieces.push([shape(repeated(points))]);
  }
  return pieces;
}

test('whether the pieces of a form written whole lie apart is judged as before, corner for corner, a hair either side of 0.005 mm', () => {
  const random = rng(20261219);
  let mismatched = 0, apart = 0, touching = 0;
  for (let i = 0; i < 600; i++) {
    const pieces = apartLayout(random), before = apartAsBefore(pieces);
    if (piecesApart(pieces) !== before) mismatched++;
    if (before) apart++; else touching++;
  }
  assert.equal(mismatched, 0, 'judged as before');
  assert.ok(apart > 150 && touching > 150, `both answers given many times (${apart} apart, ${touching} touching)`);
});

// A part's triangles joined into the owner's, as Export STL joined them before (src/export-selection.ts): every corner
// kept to be found, in a Map keyed by strings. `snaps` counts the corners that took another's.
function joinedAsBefore(owner, own, foreign, counted = { snaps: 0 }) {
  const SNAP = 18;
  owner.updateWorldMatrix(true, false);
  const back = owner.matrixWorld.clone().invert(), parts = [...(own ? [[owner, own]] : []), ...foreign].filter(([, geometry]) => geometry.getAttribute('position'));
  const corners = parts.reduce((sum, [, geometry]) => sum + geometry.getAttribute('position').count, 0);
  const indices = parts.reduce((sum, [, geometry]) => sum + (geometry.index?.count ?? geometry.getAttribute('position').count), 0);
  const positions = new Float32Array(corners * 3), normals = new Float32Array(corners * 3), index = new Uint32Array(indices);
  const point = new THREE.Vector3(), normal = new THREE.Vector3();
  const elsewhere = parts.some(([model]) => { model.updateWorldMatrix(true, false); return model !== owner && !model.matrixWorld.equals(owner.matrixWorld); });
  let largest = 0;
  if (elsewhere) for (const [model, geometry] of parts) {
    const position = geometry.getAttribute('position');
    model.updateWorldMatrix(true, false);
    for (let v = 0; v < position.count; v++) {
      point.fromBufferAttribute(position, v).applyMatrix4(model.matrixWorld);
      largest = Math.max(largest, Math.abs(point.x), Math.abs(point.y), Math.abs(point.z));
    }
  }
  const reach = largest > 0 ? 2 ** (Math.floor(Math.log2(largest)) - SNAP) / owner.matrixWorld.getMaxScaleOnAxis() : 0;
  const placed = new Map(), cell = value => Math.floor(value / reach);
  const snapped = (x, y, z) => {
    let best = -1, nearest = reach;
    const cx = cell(x), cy = cell(y), cz = cell(z);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
      for (const corner of placed.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) {
        const far = Math.hypot(positions[corner * 3] - x, positions[corner * 3 + 1] - y, positions[corner * 3 + 2] - z);
        if (far <= nearest) { nearest = far; best = corner; }
      }
    }
    return best;
  };
  let first = 0, at = 0;
  for (const [model, geometry] of parts) {
    const position = geometry.getAttribute('position'), turned = geometry.getAttribute('normal'), given = geometry.index;
    model.updateWorldMatrix(true, false);
    const to = model === owner || model.matrixWorld.equals(owner.matrixWorld) ? null : back.clone().multiply(model.matrixWorld);
    const facing = to && new THREE.Matrix3().getNormalMatrix(to), mirrored = !!to && to.determinant() < 0;
    for (let v = 0; v < position.count; v++) {
      point.fromBufferAttribute(position, v); if (to) point.applyMatrix4(to);
      const twin = to && reach > 0 ? snapped(point.x, point.y, point.z) : -1;
      if (twin >= 0) counted.snaps++;
      positions.set(twin < 0 ? [point.x, point.y, point.z] : positions.subarray(twin * 3, twin * 3 + 3), (first + v) * 3);
      if (reach > 0) {
        const key = `${cell(positions[(first + v) * 3])},${cell(positions[(first + v) * 3 + 1])},${cell(positions[(first + v) * 3 + 2])}`;
        const list = placed.get(key); if (list) list.push(first + v); else placed.set(key, [first + v]);
      }
      if (turned) { normal.fromBufferAttribute(turned, v); if (facing) normal.applyMatrix3(facing).normalize(); normals.set([normal.x, normal.y, normal.z], (first + v) * 3); }
    }
    const n = given?.count ?? position.count;
    for (let i = 0; i < n; i++) {
      const corner = mirrored && i % 3 ? i + (i % 3 === 1 ? 1 : -1) : i;
      index[at++] = first + (given ? given.getX(corner) : corner);
    }
    first += position.count;
  }
  const joined = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3)).setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  joined.setIndex(new THREE.BufferAttribute(index, 1));
  joined.userData = { ...(own ?? foreign[0][1]).userData };
  joined.computeBoundingSphere();
  return joined;
}

const shapeAt = matrix => { const mesh = new THREE.Mesh(new THREE.BufferGeometry()); matrix.decompose(mesh.position, mesh.quaternion, mesh.scale); mesh.updateMatrixWorld(true); return mesh; };
/** Triangles as the mesher makes them (`interleaved`: corners and turns in one array), or as a join makes them. */
function surface(points, random, { interleaved = true, turns = true, indexed = false } = {}) {
  const geometry = new THREE.BufferGeometry(), count = points.length;
  const numbers = new Float32Array(count * 6);
  points.forEach((point, i) => { point.toArray(numbers, i * 6); direction(random).toArray(numbers, i * 6 + 3); });
  if (interleaved) {
    const buffer = new THREE.InterleavedBuffer(numbers, 6);
    geometry.setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 0));
    if (turns) geometry.setAttribute('normal', new THREE.InterleavedBufferAttribute(buffer, 3, 3));
  } else {
    geometry.setAttribute('position', new THREE.BufferAttribute(Float32Array.from({ length: count * 3 }, (_, i) => numbers[Math.floor(i / 3) * 6 + i % 3]), 3));
    if (turns) geometry.setAttribute('normal', new THREE.BufferAttribute(Float32Array.from({ length: count * 3 }, (_, i) => numbers[Math.floor(i / 3) * 6 + 3 + i % 3]), 3));
  }
  if (indexed) geometry.setIndex(new THREE.BufferAttribute((count <= 65535 ? Uint16Array : Uint32Array).from({ length: Math.floor(count / 3) * 3 }, () => Math.floor(random() * count)), 1));
  geometry.userData = { sdfLimited: random() < .5 };
  return geometry;
}
/** A part to join: the owner (a shape in a frame of its own) and its own triangles, with other shapes' of the same
 * solid: one standing exactly where it stands, a copy a hair away whose corners land within a snap's reach of the
 * owner's or just beyond it, one mirrored with an index, one whose corners and turns are arrays of their own (as a
 * join makes them) or that has no turns. */
function joinLayout(random) {
  const size = 10 ** (random() * 2 - .5), matrix = frame(random, 100 * size, [.2, 50]), owner = shapeAt(matrix);
  const local = Array.from({ length: 30 + Math.floor(random() * 60) }, () => new THREE.Vector3(random() - .5, random() - .5, random() - .5).multiplyScalar(2));
  const triangles = count => Array.from({ length: count * 3 }, () => local[Math.floor(random() * local.length)]);
  // (The reach of a snap, about: the corners brought across land within it of the owner's, or a little beyond.)
  const largest = Math.max(...local.flatMap(point => point.clone().applyMatrix4(matrix).toArray().map(Math.abs)));
  const reach = 2 ** (Math.floor(Math.log2(largest)) - 18) / matrix.getMaxScaleOnAxis();
  const own = random() < .9 ? surface(triangles(40), random) : undefined, foreign = [];
  if (random() < .6) foreign.push([shapeAt(matrix.clone()), surface(triangles(10), random, { interleaved: random() < .5 })]);
  // (A hair away: a small turn and move; its corners on the owner's, give or take a few units in the last place.)
  const hair = new THREE.Matrix4().compose(direction(random).multiplyScalar(random() * 1e-3), new THREE.Quaternion().setFromAxisAngle(direction(random), random() * 1e-3), new THREE.Vector3(1, 1, 1));
  const copies = 1 + Math.floor(random() * 2);
  for (let c = 0; c < copies; c++) {
    const at = matrix.clone().multiply(hair), back = hair.clone().invert();
    const points = triangles(20).map(point => point.clone().addScaledVector(direction(random), reach * 3 * random()).applyMatrix4(back));
    foreign.push([shapeAt(at), surface(points, random, { interleaved: random() < .7, turns: random() < .8, indexed: random() < .3 })]);
  }
  if (random() < .4) {
    const mirror = matrix.clone().multiply(new THREE.Matrix4().makeScale(-1, 1, 1)).multiply(hair);
    foreign.push([shapeAt(mirror), surface(triangles(12), random, { indexed: true })]);
  }
  return { owner, own, foreign: foreign.length ? foreign : [[shapeAt(matrix.clone().multiply(hair)), surface(triangles(5), random)]] };
}
/** Where two joins differ: the first corner, turn or index that does (as bits), or the sphere; nothing where none. */
function difference(a, b) {
  for (const name of ['position', 'normal']) {
    const x = new Uint32Array(a.getAttribute(name).array.buffer), y = new Uint32Array(b.getAttribute(name).array.buffer);
    if (x.length !== y.length) return `${name}: ${x.length} numbers against ${y.length}`;
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return `${name} ${i}`;
  }
  const x = a.index.array, y = b.index.array;
  if (x.length !== y.length) return `index: ${x.length} against ${y.length}`;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return `index ${i}`;
  const [s, t] = [a.boundingSphere, b.boundingSphere];
  if (![...s.center.toArray(), s.radius].every((value, i) => Object.is(value, [...t.center.toArray(), t.radius][i]))) return 'bounding sphere';
  if (JSON.stringify(a.userData) !== JSON.stringify(b.userData)) return 'userData';
  return null;
}
const join = async (parts, ownerScale) => joinCorners(parts, ownerScale);

test('a part\'s triangles are joined as before, corner for corner, the snaps of corners brought across frames too', async () => {
  const random = rng(19122026), counted = { snaps: 0 };
  let mismatched = 0, first = null;
  for (let i = 0; i < 300; i++) {
    const { owner, own, foreign } = joinLayout(random);
    const before = joinedAsBefore(owner, own, foreign, counted), now = await joinedInto(owner, own, foreign, join);
    const differs = difference(before, now);
    if (differs) { mismatched++; first ??= `layout ${i}: ${differs}`; }
  }
  assert.equal(mismatched, 0, `joined as before (${first})`);
  assert.ok(counted.snaps > 500, `corners brought across frames took another's (${counted.snaps})`);
});

test('a corner brought across frames as near two corners takes the one the join took before: in a cell, the one placed last; across a cell\'s edge, the later cell\'s', async () => {
  // The owner where the world is, its largest corner a whole unit out (so a snap reaches 2^-18), and a copy moved by
  // exactly 2^-20, which brings a corner to the middle of two of the owner's.
  const reach = 2 ** -18, moved = 2 ** -20;
  // [the owner's two corners, in the order placed; where the corner brought across lands; the one it takes]
  const cases = [
    [[0, 2 * moved], moved, 2 * moved],
    [[2 * moved, 0], moved, 0],
    [[reach + moved / 2, reach - moved / 2], reach, reach + moved / 2],
  ];
  for (const [placed, landing, taken] of cases) {
    const owner = shapeAt(new THREE.Matrix4()), random = rng(5);
    const own = surface([new THREE.Vector3(1, 0, 0), ...placed.map(x => new THREE.Vector3(x, 0, 0))], random);
    const theirs = surface([new THREE.Vector3(landing - moved, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)], random);
    const foreign = [[shapeAt(new THREE.Matrix4().makeTranslation(moved, 0, 0)), theirs]];
    const reference = joinedAsBefore(owner, own, foreign), now = await joinedInto(owner, own, foreign, join);
    assert.equal(reference.getAttribute('position').getX(3), taken, `before: the corners at ${placed}, one brought to ${landing}`);
    assert.equal(difference(reference, now), null, `the corners at ${placed}, one brought to ${landing}`);
  }
});
