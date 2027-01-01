import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { createVolumeKernel, sphere, wasm } from './slice-kit.mjs';
import { form, pull } from './pulled-kit.mjs';

// A bent surface's triangles without area (src/flat-triangles.ts). A Field or a Lattice rounds a mesh's corners anew, and a
// sliver's now and then fall together or into one line; the converter takes no such triangle, and the whole export stopped
// with "Mesh contains a degenerate triangle": one of 175 random groups of pulled shapes (31 December).
//
// (Wrong versions seen to fail here: those in a line left out as well, which leaves a side open; one round only; the
// neighbour taken as it comes, flat or not; parted the wrong way round, or along another side than the longest; only what
// has fallen together taken out; the array handed over changed; the plain shapes left as they are, or the converted ones.)

const { withoutFlatTriangles } = await load('flat-triangles');
const { volumeFieldAt } = await load('volume');

/** What a surface's triangles come to: how many have no area; how many edges are not run as often one way as the other, and
 * how many are run more than once; what they enclose, and how large they are together. */
function told(triangles) {
  const runs = new Map(), places = new Map(), place = at => { const key = `${triangles[at] + 0} ${triangles[at + 1] + 0} ${triangles[at + 2] + 0}`; return places.get(key) ?? (places.set(key, places.size), places.size - 1); };
  let flat = 0, volume = 0, area = 0; const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), u = new THREE.Vector3(), v = new THREE.Vector3();
  for (let at = 0; at < triangles.length; at += 9) {
    a.fromArray(triangles, at); b.fromArray(triangles, at + 3); c.fromArray(triangles, at + 6); const twice = u.subVectors(b, a).cross(v.subVectors(c, a)).length();
    if (!(twice > 0)) flat++; area += twice / 2; volume += a.dot(u.crossVectors(b, c)) / 6;
    const ids = [0, 3, 6].map(k => place(at + k)); for (let k = 0; k < 3; k++) if (ids[k] !== ids[(k + 1) % 3]) { const key = `${ids[k]} ${ids[(k + 1) % 3]}`; runs.set(key, (runs.get(key) ?? 0) + 1); }
  }
  let open = 0, doubled = 0; for (const [key, count] of runs) { if ((runs.get(key.split(' ').reverse().join(' ')) ?? 0) !== count) open++; if (count > 1) doubled++; }
  return { flat, open, doubled, volume, area };
}
const box = () => { const made = new THREE.BoxGeometry(1, 1, 1).toNonIndexed().getAttribute('position').array; return Array.from({ length: made.length / 9 }, (_, i) => [0, 3, 6].map(k => Array.from(made.subarray(i * 9 + k, i * 9 + k + 3)))); };
const rowed = seed => { let state = seed * 7919 + 13; return () => (state = state * 48271 % 2147483647) / 2147483647; };

test('corners in a line: the surface lies where it lay, closed, and every triangle has an area', () => {
  // A box whose sides were parted on one side alone, by a place exactly on them, a triangle without area on the other: over and
  // over, those triangles too, so that they lie in rows, and back to back with their places apart.
  let parted = 0, most = 0;
  for (let scene = 1; scene <= 300; scene++) {
    const random = rowed(scene), among = count => Math.floor(random() * count), triangles = box();
    for (let i = 0, times = 1 + among(30); i < times; i++) {
      const t = among(triangles.length), k = among(3), turned = [0, 1, 2].map(j => triangles[t][(k + j) % 3]), [a, b, c] = turned, share = [.25, .5, .75][among(3)], m = a.map((value, axis) => value + (b[axis] - value) * share);
      if (!m.every(value => value === Math.fround(value)) || a.every((value, axis) => value === b[axis])) continue;
      triangles.splice(t, 1, [a, m, c], [m, b, c], [a, b, m]); parted++;
    }
    const before = Float32Array.from(triangles.flat(2)), copy = before.slice(), had = told(before); assert.equal(had.open, 0); most = Math.max(most, had.flat);
    const after = withoutFlatTriangles(before), now = told(after);
    assert.deepEqual([now.flat, now.open, now.doubled], [0, 0, 0], `scene ${scene}, of ${had.flat} triangles without area: how many are left, edges left open, and edges run twice`);
    assert(Math.abs(now.volume - had.volume) < 1e-6 && Math.abs(now.area - had.area) < 1e-6, `scene ${scene}: ${now.volume} for ${had.volume}, ${now.area} for ${had.area}`);
    assert(before.every((value, i) => value === copy[i]), 'what was handed over is left as it was');
  }
  assert(parted > 3000 && most > 20, `${parted} sides parted, at most ${most} triangles without area in one`);
});

test('corners fallen together: the triangle goes, and its neighbours meet there', () => {
  // (A ball's corners moved onto a neighbour's place, one after another.)
  let fell = 0; const ball = new THREE.IcosahedronGeometry(1, 6).getAttribute('position').array;
  for (let scene = 1; scene <= 40; scene++) {
    const random = rowed(scene), triangles = ball.slice();
    for (let i = 0; i < 20; i++) {
      const at = Math.floor(random() * triangles.length / 9) * 9, [from, to] = [0, 3].map(k => Array.from(triangles.subarray(at + k, at + k + 3)));
      for (let p = 0; p < triangles.length; p += 3) if (from.every((value, axis) => value === triangles[p + axis])) triangles.set(to, p);
    }
    const had = told(triangles), now = told(withoutFlatTriangles(triangles)); fell += had.flat; assert.equal(had.open, 0);
    assert.deepEqual([now.flat, now.open], [0, 0], `scene ${scene}`); assert(Math.abs(now.volume - had.volume) < 1e-9);
  }
  assert(fell > 1000, `${fell} triangles fell together`);
});

test('a surface with none is handed back as it is, and what cannot be mended is left to the converter', () => {
  const ball = new THREE.IcosahedronGeometry(1, 6).getAttribute('position').array; assert.equal(withoutFlatTriangles(ball), ball);
  // (Open beside it; corners that are no numbers; nothing at all.)
  const alone = Float32Array.from([0, 0, 0, 2, 0, 0, 1, 0, 0]); assert.equal(told(withoutFlatTriangles(alone)).flat, 1);
  assert.equal(withoutFlatTriangles(new Float32Array(18).fill(NaN)).length, 18); assert.equal(withoutFlatTriangles(new Float32Array()).length, 0);
  // All of a long wall pressed into its foot, as a Lattice can: done in no time.
  const wall = []; for (let i = 0; i < 20000; i++) { const [x, next] = [i, i + 1].map(value => value % 20000 / 64); wall.push(x, 0, 0, next, 0, 0, next, 0, 0, x, 0, 0, next, 0, 0, x, 0, 0); }
  const began = performance.now(); assert.equal(withoutFlatTriangles(Float32Array.from(wall)).length, 0); assert(performance.now() - began < 2000);
});

// The cylinder of the group that was refused, and the pull that bent it: one corner of a sliver fell into the line of the other two.
const CYLINDER = { blend: 0, operation: 'union', bottomRadius: .7, topRadius: .7, height: 1.2995969875713795 };
const PLACE = [.7736003809402935, -.3731043077517049, -.5121871007221424, 0, .3618176455066521, .9236470504236225, -.126349189327692, 0, .5202215316661312, -.08757454984676416, .8495294322212039, 0, -1.5624665585171742, .5922512724959529, -.19902112320951237, 1];
const PULL = { at: [-2.31954525179005, .34396305988349174, -.6123588976833236], move: [-.3550944359615605, .2538858407002117, -.21084914444095426], radius: .7650956244045382 };

test('a cylinder that a pull bends is made where a triangle of it had lost its area', () => {
  const mesh = sphere(0, 'Shape'); mesh.userData.kind = 'sdf-cylinder'; mesh.userData.sdf = CYLINDER; mesh.applyMatrix4(new THREE.Matrix4().fromArray(PLACE)); mesh.updateMatrixWorld(true);
  // (Its middle is clay, and what lies well beside it is none.)
  const places = [[0, 0, 0], [0, .5, 0], [.9, 0, 0]].flatMap(place => new THREE.Vector3(...place).applyMatrix4(mesh.matrixWorld).toArray());
  const [middle, above, beside] = form([mesh, pull(mesh, null, PULL)], Float32Array.from(places)); assert(middle < 0 && above < 0 && beside > 0);
});

test('and so is a converted mesh that a Field bends', () => {
  // A box whose top lies level with its own middle, and there a triangle a ten-thousandth wide and far thinner yet. Near 0
  // such places can be told apart; carried .3 away to the side where it is thin, no longer. (Carried up alone, they still can.)
  const triangles = box().map(corners => corners.map(([x, y, z]) => [x * 2 + .3, y - .5, z * 2 + .2])), flatly = ([ax, , az], [bx, , bz], [cx, , cz]) => (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
  const thin = [[-1e-4, 0, 0], [1e-4, 0, 0], [0, 0, 1e-8]];
  for (const place of thin) {
    const t = triangles.findIndex(([a, b, c]) => a[1] === 0 && b[1] === 0 && c[1] === 0 && [[a, b], [b, c], [c, a]].every(([p, q]) => flatly(p, q, place) < 0)), [a, b, c] = triangles[t];
    triangles.splice(t, 1, [a, b, place], [b, c, place], [c, a, place]);
  }
  const positions = Float32Array.from(triangles.flat(2)), had = told(positions); assert.deepEqual([had.flat, had.open], [0, 0]); assert(Math.abs(had.volume - 4) < 1e-6);
  const voxel = .05, settings = { voxelSize: voxel, previewVoxelSize: voxel, exportVoxelSize: voxel, bandVoxels: 4, memoryLimitMB: 1024 }, field = { id: 'pull', matrix: new THREE.Matrix4().toArray(), data: { radius: .5, strength: 1, translation: [0, .3, .3], rotation: [0, 0, 0], scale: [1, 1, 1] } };
  const kernel = createVolumeKernel(new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).exports);
  const [under, over] = volumeFieldAt(wasm, kernel, { objects: [{ id: 'box', kind: 'sdf-volume', matrix: new THREE.Matrix4().toArray(), parameters: { blend: 0, operation: 'union' }, volume: { source: { key: 'box', positions }, fields: [field], settings } }], settings: { resolution: 2, decimation: 0 }, indexed: false, quality: 'export' }, Float32Array.of(0, .2, .25, 0, .4, .3), 0);
  assert(under < 0 && over > 0, `${under} under the top of the bump, ${over} over it`);
});
