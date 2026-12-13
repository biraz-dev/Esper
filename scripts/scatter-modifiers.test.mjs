import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// A Scatter object in the modifier stack (src/modifiers.ts): where it acts
// among the Symmetries and Radials above it, and what it covers.
const { createModifiers } = await load('modifiers');
const { copiedModels, normalizeScatter, scatterStatus } = await load('scatter');
const { reparent } = await load('hierarchy');
const { createProgressiveSDF } = await load('progressive-sdf');
const { isSDF } = await load('sdf');

const empty = () => new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([], 3))
  .setAttribute('normal', new THREE.Float32BufferAttribute([], 3));
function helper(kind, data = {}) { const object = new THREE.Mesh(empty()); object.userData = { kind, ...data }; return object; }
function model(geometry, kind = 'cube', name = '') {
  const object = new THREE.Mesh(geometry, new THREE.MeshMatcapMaterial());
  object.name = name; object.userData = { kind }; return object;
}
const scatterOf = data => helper('scatter', { scatter: normalizeScatter(data) });
// A piece's vertices where they are drawn.
function points(mesh) {
  mesh.updateWorldMatrix(true, false);
  const position = mesh.geometry.getAttribute('position');
  return Array.from({ length: position.count }, (_, i) => new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld));
}

test('a Scatter inside a Symmetry or a Radial lays its copies out first, and the whole layout is then mirrored or repeated', () => {
  for (const kind of ['symmetry', 'radial']) {
    // A unit box at the origin, a Scatter at x = 2 covering it, one small bead
    // at the Scatter's origin. Mirrored across x = 0 or turned by quarters,
    // the box is itself, so every copy stays on it.
    const box = model(new THREE.BoxGeometry(1, 1, 1));
    const holder = helper(kind, kind === 'radial' ? { radial: { count: 4, radius: 0 } } : {});
    const scatter = scatterOf({ count: 10, overlap: 1, targetId: box.uuid }); scatter.position.x = 2;
    const bead = model(new THREE.BoxGeometry(.1, .1, .1)); bead.position.x = 2;
    const objects = [box, holder, scatter, bead];
    reparent([scatter], holder, objects); reparent([bead], scatter, objects);
    createModifiers(objects).update();
    const all = points(bead);
    assert(all.length > 0, kind);
    // The bead reaches .087 from a point on the box, at up to 1.2 times its size.
    for (const point of all) for (const axis of ['x', 'y', 'z']) {
      assert(Math.abs(point[axis]) <= .5 + .11, `${kind}: a copy off the box at ${axis} = ${point[axis].toFixed(3)}`);
    }
  }
});

test('beads scattered over a pot under a Symmetry all sit on the mirrored pot', () => {
  // The pot at x = 1.5 and its mirror at -1.5; the Scatter is parented to the pot.
  const symmetry = helper('symmetry');
  const pot = model(new THREE.SphereGeometry(1, 32, 16), 'sphere', 'Pot'); pot.position.x = 1.5;
  const scatter = scatterOf({ count: 20, overlap: 1 }); scatter.position.x = 1.5;
  const bead = model(new THREE.BoxGeometry(.1, .1, .1)); bead.position.x = 1.5;
  const objects = [symmetry, pot, scatter, bead];
  reparent([pot], symmetry, objects); reparent([scatter], pot, objects); reparent([bead], scatter, objects);
  createModifiers(objects).update();
  const centres = [new THREE.Vector3(1.5, 0, 0), new THREE.Vector3(-1.5, 0, 0)];
  const all = points(bead), off = all.filter(point => {
    const distance = Math.min(...centres.map(centre => point.distanceTo(centre)));
    return distance < .85 || distance > 1.15;
  });
  assert(all.length > 0);
  assert.equal(off.length, 0, `${off.length} of ${all.length} bead vertices float off the pot`);
  // Mirrored: as many on each side.
  assert.equal(all.filter(point => point.x > 0).length, all.filter(point => point.x < 0).length);
});

// An analytic SDF sphere, which starts from an empty seed (src/sdf.ts sdfSeed).
function sdfSphere() {
  const object = new THREE.Mesh(empty(), new THREE.MeshMatcapMaterial()); object.name = 'Sphere';
  object.userData = { kind: 'sdf-sphere', sdf: { blend: 0, operation: 'union' } };
  return object;
}

test('a picked surface listed below the pieces is covered in one update, as Export STL evaluates once', () => {
  // Export STL's stand-ins (src/main-files.ts selectionSTL) start from each
  // shape's seed and evaluate once, in Scene list order; the sphere's mesh
  // comes from the mesher.
  const sphere = sdfSphere(), scatter = scatterOf({ count: 10, overlap: 1, targetId: sphere.uuid });
  const bead = model(new THREE.BoxGeometry(.1, .1, .1), 'cube', 'Bead');
  const objects = [scatter, bead, sphere], meshed = new THREE.SphereGeometry(1, 16, 8);
  reparent([bead], scatter, objects);
  createModifiers(objects, () => {}, object => object === sphere ? meshed : undefined).update();
  assert.equal(bead.geometry.getAttribute('position').count, 10 * 24, 'ten copies of the bead');
  assert.match(scatterStatus(scatter.uuid), /^10 of 10 copies on Sphere/);
});

test('after Open, the copies come back once the picked surface is meshed, wherever it is listed', () => {
  // Opened: every shape starts from its seed, and the mesher's result
  // arrives in a later update; nothing else changes after that.
  const sphere = sdfSphere(), scatter = scatterOf({ count: 10, overlap: 1, targetId: sphere.uuid });
  const bead = model(new THREE.BoxGeometry(.1, .1, .1), 'cube', 'Bead');
  const objects = [scatter, bead, sphere], meshed = new THREE.SphereGeometry(1, 16, 8);
  reparent([bead], scatter, objects);
  let ready = false;
  const system = createModifiers(objects, () => {}, object => object === sphere && ready ? meshed : undefined);
  system.update();
  assert.equal(bead.geometry.getAttribute('position').count, 24, 'not meshed yet: the bead shows as it is');
  ready = true;
  for (let i = 0; i < 3; i++) system.update();
  assert.equal(bead.geometry.getAttribute('position').count, 10 * 24, 'ten copies once the sphere is meshed');
  assert.match(scatterStatus(scatter.uuid), /^10 of 10 copies on Sphere/);
});

test('a picked surface with no mesh yet is among the models copies are made from', () => {
  // With the GPU drawing shapes without meshes (main.ts meshlessModels),
  // these are meshed all the same: a Scatter lays its copies over a mesh.
  const sphere = sdfSphere(), scatter = scatterOf({ targetId: sphere.uuid }), bead = model(new THREE.BoxGeometry(.1, .1, .1));
  const objects = [sphere, scatter, bead];
  reparent([bead], scatter, objects);
  assert(copiedModels(objects).has(sphere));
  // Not a null, nor anything in the Scatter's own hierarchy.
  const group = helper('null'); objects.push(group);
  scatter.userData.scatter = normalizeScatter({ targetId: group.uuid });
  assert(!copiedModels(objects).has(sphere));
  scatter.userData.scatter = normalizeScatter({ targetId: bead.uuid });
  assert(!copiedModels(objects).has(bead));
});

test('with the GPU drawing shapes without meshes, the picked surface is meshed and covered', async () => {
  const sphere = sdfSphere(), scatter = scatterOf({ count: 10, overlap: 1, targetId: sphere.uuid });
  const bead = model(new THREE.BoxGeometry(.1, .1, .1), 'cube', 'Bead');
  const objects = [sphere, scatter, bead];
  reparent([bead], scatter, objects);
  // The live meshing jobs (a settled job's drag warm-ups are never answered).
  const requests = [];
  const runner = { run(job, key) { return new Promise((resolve, reject) => { if (key.includes(':live:')) requests.push({ job, resolve, reject }); }); }, cancel() {} };
  const sdf = createProgressiveSDF({}, objects, () => {}, runner, () => {});
  const mods = createModifiers(objects, () => {}, sdf.geometry, sdf.sharedEvaluation);
  // As main.ts meshlessModels: every SDF the GPU can draw goes without a mesh, but for those copies are made from.
  sdf.setDrawn(() => { const needed = copiedModels(objects); return new Set(objects.filter(mesh => isSDF(mesh) && !needed.has(mesh))); });
  try {
    sdf.update(false); mods.update();
    assert.equal(requests.length, 1, 'the sphere is meshed');
    requests[0].resolve(requests[0].job.objects.map(object => ({ id: object.id, limited: false, index: null,
      vertices: new Float32Array([0, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, -1, 0, 0, 1]) })));
    await sdf.whenIdle(); sdf.update(false); mods.update();
    assert.equal(bead.geometry.getAttribute('position').count, 10 * 24, 'ten copies of the bead');
  } finally { sdf.dispose(); mods.dispose(); }
});

test('a piece with nothing to copy is not said to be over the memory limit; a heavy one still is', () => {
  // An instance whose picked source was deleted (as a cutter or a shape cut
  // away): no surface, so no copies, whatever the count.
  const box = model(new THREE.BoxGeometry(1, 1, 1), 'cube', 'Box'), scatter = scatterOf({ count: 10, overlap: 1, targetId: box.uuid });
  const piece = new THREE.Mesh(empty(), new THREE.MeshMatcapMaterial()); piece.name = 'Bead';
  piece.userData = { kind: 'instance', instanceSourceId: 'gone' };
  const objects = [box, scatter, piece], reports = [];
  reparent([piece], scatter, objects);
  createModifiers(objects, message => reports.push(message)).update();
  assert.equal(piece.geometry.getAttribute('position').count, 0);
  assert.deepEqual(reports.filter(message => /memory limit/.test(message)), []);
  // A piece too heavy for all its copies is still told so.
  const heavy = model(new THREE.SphereGeometry(.05, 256, 256), 'sphere', 'Heavy'), crowd = scatterOf({ count: 60, overlap: 1, targetId: box.uuid });
  const scene = [box, crowd, heavy], said = [];
  reparent([heavy], crowd, scene);
  createModifiers(scene, message => said.push(message)).update();
  assert.deepEqual(said, ['Scatter: Heavy shows 15 of 60 copies within the memory limit. Use fewer copies or a lighter piece.']);
});

test('a Scatter whose pieces are gone no longer gives their count', () => {
  const box = model(new THREE.BoxGeometry(1, 1, 1), 'cube', 'Box'), scatter = scatterOf({ count: 10, overlap: 1, targetId: box.uuid });
  const bead = model(new THREE.BoxGeometry(.1, .1, .1), 'cube', 'Bead');
  const objects = [box, scatter, bead];
  reparent([bead], scatter, objects);
  const system = createModifiers(objects); system.update();
  assert.equal(scatterStatus(scatter.uuid), '10 of 10 copies on Box · 1 piece');
  // Deleted: the Inspector says what a Scatter needs (options.ts), not "10 of 10 copies · 1 piece".
  objects.splice(objects.indexOf(bead), 1); system.update();
  assert.equal(scatterStatus(scatter.uuid), undefined);
  // Back (undo): counted again.
  objects.push(bead); system.update();
  assert.equal(scatterStatus(scatter.uuid), '10 of 10 copies on Box · 1 piece');
});
