import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { exportedSTL, stlTriangles, printReady } from './slice-export-kit.mjs';

// A Cage in the scene (docs/cage-in-esper.md, stage 1): its grid, made by the
// cage helper's own work, is a converted mesh's to the rest of Esper
// (src/volume-source.ts), so the page's own export takes it as it takes one,
// alone, blended, cut, as a cutter, in a Shell group and bent by a Field. Until
// its grid has come it takes no part, as a hidden shape takes none
// (src/cage-volumes.ts, src/object-visibility.ts), and copies of it share one
// grid.

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh, setCageDetail } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageBuilt, cageWaiting, cageBounds, cageShown } = await load('cage-volumes');
const { createProgressiveSDF } = await load('progressive-sdf');
const { isObjectHidden, isObjectVisible, cagesComing } = await load('object-visibility');
const { localExtent } = await load('object-extent');
const { volumeDescriptor } = await load('volume-source');
const { sdfSeed, NEW_SDF } = await load('sdf');
const { defaultVolumeSettings, normalizeVolumeSettings } = await load('volume-types');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
const nano = createVolumeKernel(await instantiateVolumeKernel(generated('sphere.wasm')));

/** Each grid asked for, by the cage helper's own work, a moment later (as the helper answers). */
const asked = [];
const maker = { build: model => { asked.push(model); return new Promise(resolve => setTimeout(() => resolve(builder.build(model)), 5)); } };
const material = new THREE.MeshMatcapMaterial();
const cage = (form = 'box', at = [0, 0, 0]) => {
  const mesh = newCageMesh(cageForm(form), material, 'white'); mesh.position.fromArray(at); mesh.updateMatrixWorld(); return mesh;
};
const shape = (kind, sdf, at = [0, 0, 0], parentId = null) => {
  const mesh = new THREE.Mesh(sdfSeed(), material);
  mesh.userData = { kind, shading: 'white', parentId, sdf: { ...NEW_SDF, ...sdf } }; mesh.position.fromArray(at); mesh.updateMatrixWorld();
  return mesh;
};

test('a Cage takes no part until its grid has come, which is asked for as it is looked at, and copies share it', async () => {
  clearCageGrids(); setCageGridMaker(maker); asked.length = 0;
  const first = cage(), objects = [first];
  assert.ok(isObjectHidden(first, objects) && !isObjectVisible(first, objects), 'waiting: no part yet');
  assert.equal(volumeDescriptor(first, objects).source.grid, undefined);
  assert.ok(isObjectHidden(first, objects));
  assert.equal(asked.length, 1, 'asked for once');
  assert.deepEqual(await cagesSettled(objects), []);
  assert.ok(!isObjectHidden(first, objects) && isObjectVisible(first, objects), 'come: it takes part');
  // Its eye closed, it is hidden as any shape is.
  first.userData.hidden = true;
  assert.ok(isObjectHidden(first, objects) && !isObjectVisible(first, objects));
  delete first.userData.hidden;
  // A copy (its own record, the same content) has the grid at once: the same arrays, under the same key.
  const copy = newCageMesh(structuredClone(first.userData.cage), material, 'white'), both = [first, copy];
  assert.ok(!cageWaiting(copy) && asked.length === 1);
  const [a, b] = both.map(mesh => volumeDescriptor(mesh, both));
  assert.ok(a.source.key === b.source.key && a.source.grid === b.source.grid && a.source.positions === b.source.positions);
  // Its settings are its grid's: its spacing, its band of 13 steps, shown and exported at its spacing.
  const built = cageBuilt(first);
  assert.deepEqual([a.settings.voxelSize, a.settings.bandVoxels, a.settings.exportVoxelSize, a.settings.previewVoxelSize, a.settings.nested],
    [built.voxel, 13, built.voxel, built.voxel, true]);
  // Another form is another grid.
  const curl = cage('curl');
  assert.ok(cageWaiting(curl) && asked.length === 2);
  assert.notEqual(volumeDescriptor(curl, [curl]).source.key, a.source.key);
});

test('a Cage whose grid could not be made takes no part, and says why', async () => {
  clearCageGrids(); setCageGridMaker({ build: () => { throw new Error('This cell would fold over.'); } });
  const objects = [cage()];
  assert.deepEqual(await cagesSettled(objects), ['This cell would fold over.']);
  assert.ok(isObjectHidden(objects[0], objects));
  clearCageGrids(); setCageGridMaker(maker);
});

test('an export waits for the grids of the Cages that take part, and nothing where there are none; a Cage\'s box is its surface\'s', async () => {
  clearCageGrids(); setCageGridMaker(maker); asked.length = 0;
  const ball = shape('sdf-sphere', { radius: 10 }), hidden = cage('handle');
  hidden.userData.hidden = true;
  assert.equal(cagesComing([ball]), undefined, 'no Cage: no wait');
  assert.equal(cagesComing([ball, hidden]), undefined, 'a hidden Cage is not waited for');
  assert.ok(isObjectHidden(hidden, [ball, hidden]) && !asked.length, 'nor asked for');
  const shown = cage('horns'), objects = [ball, hidden, shown];
  assert.deepEqual(await cagesComing(objects), []);
  assert.ok(asked.length === 1 && !isObjectHidden(shown, objects));
  // Its own box once its grid has come (the Inspector's sizes, a group's frame), and none while it waits.
  const size = localExtent(shown), box = cageBounds(shown).getSize(new THREE.Vector3());
  assert.ok(size?.equals(box) && Math.min(box.x, box.y, box.z) > 5, `${size?.toArray()} against ${box.toArray()}`);
  assert.equal(localExtent(cage('curl')), null);
});

/** Export STL of `objects` as the page makes it, the Cages' grids waited for first; Mesh Master's verdict on it. */
async function exported(objects, resolution = 1) {
  assert.deepEqual(await cagesSettled(objects), []);
  const triangles = stlTriangles((await exportedSTL(objects, [], { resolution })).stl);
  return { triangles, verdict: printReady(triangles) };
}
const volumeOf = triangles => {
  let volume = 0;
  for (let i = 0; i < triangles.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = triangles.subarray(i, i + 9);
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  return volume;
};

test('Export STL writes a Cage as its grid\'s surface, closed and print ready, at every Detail', async () => {
  clearCageGrids(); setCageGridMaker(maker);
  const at = [40, -12, 7], objects = [cage('box', at)];
  await cagesSettled(objects);
  const built = cageBuilt(objects[0]), own = Math.abs(volumeOf(built.triangles));
  for (const resolution of [1, 2, 3, 4]) {
    const { triangles, verdict } = await exported(objects, resolution);
    assert.ok(verdict.passes, `Detail ${resolution}: ${verdict.said}`);
    // Each corner on the Cage's own surface (read from its grid, in its own frame), within a third of a grid step.
    const local = triangles.map((value, i) => value - at[i % 3]);
    const furthest = nano.sample(built.grid, local).reduce((most, value) => Math.max(most, Math.abs(value)), 0);
    assert.ok(furthest < built.voxel / 3, `Detail ${resolution}: a corner ${furthest} mm off its surface (a step is ${built.voxel})`);
    // As much clay as the lab's own surface holds, to a hundredth.
    assert.ok(Math.abs(volumeOf(triangles) / own - 1) < 0.01, `Detail ${resolution}: ${volumeOf(triangles)} mm³ against ${own}`);
  }
});

// A Cage's RAM allowance is To SDF's at the level of the same name as its grid's (volume-quality.ts
// VOLUME_DETAIL_PRESETS: Balanced 1,024 MB, as every Cage had, Fine 2,048 and Extra fine 4,096), as its Detail follows
// To SDF's levels and it has no box of its own for it. With 1,024 at every level, a Cage alone at Extra fine was
// exported 1.5 times coarser to fit it where its To SDF mesh was not (the search's scene 264).
// Seen failing: before the allowance followed the level; on 4,096 at every level (a Balanced Cage's export would
// change); and on the allowance of the level asked for rather than of the grid shown (a grid built at Fine, where
// Extra fine was asked for after a drag past the limits, is meshed as Fine's).
test('a Cage\'s RAM allowance is To SDF\'s at the level of the grid it shows', async () => {
  const balanced = builder.build(cageForm('box'));
  // (The grid of the box at Balanced, told as built at the level asked, or at Fine whatever was asked.)
  const asked = { build: (model, pixel, ask) => ({ ...balanced, factor: ask?.factor ?? 1 }) }, fine = { build: () => ({ ...balanced, factor: 4 / 3 }) };
  const allowance = async (maker, id) => {
    clearCageGrids(); setCageGridMaker(maker);
    const mesh = cage('box');
    setCageDetail(mesh, id);
    assert.deepEqual(await cagesSettled([mesh]), []);
    return volumeDescriptor(mesh, [mesh]).settings.memoryLimitMB;
  };
  try {
    assert.equal(await allowance(asked, 'balanced'), 1024);
    assert.equal(normalizeVolumeSettings(undefined).memoryLimitMB, 1024, 'Balanced\'s is the allowance every Cage had');
    assert.equal(await allowance(asked, 'fine'), 2048);
    assert.equal(await allowance(asked, 'extra-fine'), 4096);
    assert.equal(await allowance(fine, 'extra-fine'), 2048, 'a grid built at Fine where Extra fine was asked for');
  } finally { clearCageGrids(); setCageGridMaker(maker); }
});

function shelled(wall) {
  const group = new THREE.Mesh(new THREE.BufferGeometry(), material);
  group.userData = { kind: 'null', shading: 'white', parentId: null, sdf: { operation: 'shell', blend: 0, wall } };
  const c = cage('box'); c.userData.parentId = group.uuid;
  return [group, c];
}

test('a Cage blends, is cut, cuts, is shelled and is bent as a converted mesh is, and exports print ready', async () => {
  clearCageGrids(); setCageGridMaker(maker);
  const scenes = {
    'blended with a ball': () => { const c = cage('curl'); c.userData.sdf.blend = 4; return [c, shape('sdf-sphere', { radius: 12, blend: 4 }, [20, 0, 0])]; },
    'cut by a cube, hard': () => [cage('box'), shape('sdf-cube', { width: 20, height: 20, depth: 20, operation: 'subtract', hardCut: true }, [12, 12, 12])],
    'cut by a ball, soft': () => [cage('handle'), shape('sdf-sphere', { radius: 10, operation: 'subtract', blend: 3 }, [0, 20, 0])],
    'cutting a cube': () => { const c = cage('box', [15, 0, 0]); c.userData.sdf.operation = 'subtract'; return [shape('sdf-cube', { width: 40, height: 40, depth: 40 }), c]; },
    'in a Shell group': () => shelled(3),
    // (Deeper than its grid's band, 12 steps or about 3.2 mm: there its triangles give its distances.)
    'in a Shell group, deeper than its band': () => shelled(6),
    'bent by a Field': () => {
      // (No surface of its own, as on the page, modifier-objects.ts: none is written.)
      const c = cage('curl'), field = new THREE.Mesh(new THREE.BufferGeometry(), material);
      field.userData = { kind: 'field', parentId: c.uuid, field: { translation: [0, 0, 0.3], radius: 1.25 } };
      field.scale.setScalar(20); field.position.set(20, 0, 0); field.updateMatrixWorld();
      return [c, field];
    },
  };
  const failed = [], clay = new Map();
  for (const [name, make] of Object.entries(scenes)) {
    const { triangles, verdict } = await exported(make());
    if (!verdict.passes) failed.push(`${name}: ${verdict.said}`);
    clay.set(name, volumeOf(triangles));
  }
  assert.deepEqual(failed, []);
  // Shelled, hollow: less clay than the box solid, by the cavity a wall that deep leaves.
  const solid = volumeOf((await exported([cage('box')])).triangles);
  for (const [name, most, least] of [['in a Shell group', .7, .3], ['in a Shell group, deeper than its band', .9, .5]]) {
    const share = clay.get(name) / solid;
    assert.ok(share > least && share < most, `${name}: ${share} of the solid box's clay`);
  }
});

// What a converted mesh takes, a Cage takes, with its limits (docs/cage-in-esper.md, pick 2): a Field bends either; a
// Lattice, a Symmetry and a Radial array take neither, and the export says so alike (volume-source.ts unsupported).
test('a Lattice, a Symmetry and a Radial array take a Cage as they take a converted mesh, its surface converted: not at all, said alike', async () => {
  clearCageGrids(); setCageGridMaker(builder);
  const probe = cage('box'); await cagesSettled([probe]);
  const surface = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(cageBuilt(probe).triangles, 3));
  const stands = {
    Cage: () => cage('box'),
    converted: () => {
      const mesh = new THREE.Mesh(surface, material);
      mesh.userData = { kind: 'sdf-volume', shading: 'white', parentId: null, volume: defaultVolumeSettings(31), sdf: { ...NEW_SDF } };
      return mesh;
    },
  };
  const modifier = (kind, more = {}) => {
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), material);
    mesh.userData = { kind, shading: 'white', parentId: null, ...more }; mesh.name = kind; return mesh;
  };
  const under = (holder, stand) => { stand.userData.parentId = holder.uuid; holder.updateMatrixWorld(); return [holder, stand]; };
  const scenes = {
    'a Field': stand => [stand, Object.assign(modifier('field', { parentId: stand.uuid, field: { translation: [0, 0, 0.3], radius: 1.25 } }), {})],
    'a Lattice': stand => [stand, modifier('lattice', { lattice: { offsets: Array.from({ length: 27 }, () => [0, 2, 0]).flat(), targets: [stand.uuid] } })],
    'a Symmetry': stand => { const mirror = modifier('symmetry'); mirror.position.set(-20, 0, 0); return under(mirror, stand); },
    'a Radial array': stand => { const ring = modifier('radial'); ring.position.set(0, 0, -30); return under(ring, stand); },
  };
  const id = text => text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'id');
  const answers = [];
  for (const [name, make] of Object.entries(scenes)) {
    const said = {};
    for (const [which, stand] of Object.entries(stands)) {
      const objects = make(stand());
      for (const mesh of objects) mesh.updateMatrixWorld();
      if (name === 'a Field') { objects[1].scale.setScalar(12); objects[1].position.set(10, 0, 0); objects[1].updateMatrixWorld(); }
      await cagesSettled(objects);
      const shape = objects.find(mesh => mesh.userData.sdf), d = volumeDescriptor(shape, objects);
      let exported;
      try { exported = printReady(stlTriangles((await exportedSTL(objects, [], { resolution: 1 })).stl)).said; }
      catch (error) { exported = `refused: ${error?.message ?? error}`; }
      said[which] = id(JSON.stringify([d.fields.length, d.unsupported, exported]));
    }
    answers.push(`${name}: ${said.Cage === said.converted ? 'alike' : `Cage ${said.Cage}, converted ${said.converted}`}; ${said.Cage}`);
  }
  assert.deepEqual(answers.map(answer => answer.split(';')[0]), ['a Field: alike', 'a Lattice: alike', 'a Symmetry: alike', 'a Radial array: alike'], answers.join('\n'));
  // (Not vacuously: the Field bends both, and each of the others is refused, by name.)
  assert.match(answers[0], /\[1,\[\],"print ready"\]/);
  for (const [i, kind] of [[1, 'lattice'], [2, 'symmetry'], [3, 'radial']]) assert.match(answers[i], new RegExp(`"${kind} \\(id\\)".*refused: `), answers[i]);
});

// The page's own meshing (progressive-sdf.ts, the meshes drawn while Troubleshooting's "Draw SDF shapes as meshes" is
// ticked, and those a command reads) works on copies of the scene's objects, made from the settings each keeps: a
// Cage's copy carries its record (without it, the page stopped with "Cannot read properties of undefined" as a Cage
// was added: seen in the browser), so that the job the meshing helper is sent holds its grid, as the export's does.
test('the page\'s meshing takes a Cage as the export does: its job holds the Cage\'s grid, under its key', async () => {
  clearCageGrids(); setCageGridMaker(builder);
  const c = cage('box'), ball = shape('sdf-sphere', { radius: 8 }, [25, 0, 0]), objects = [c, ball];
  const scene = new THREE.Scene(); scene.add(...objects);
  await cagesSettled(objects);
  const requests = [], runner = { run: job => new Promise((resolve, reject) => requests.push({ job, resolve, reject })), cancel() {} };
  const meshing = createProgressiveSDF({}, objects, () => {}, runner, () => {});
  try {
    meshing.update(false);
    const shown = cageShown(c), sent = requests.flatMap(({ job }) => job.objects).filter(object => object.id === c.uuid);
    assert.equal(sent.length, 1, 'the Cage is sent to be meshed');
    const [{ volume }] = sent;
    assert.ok(volume.source.grid === shown.built.grid && volume.source.key === shown.key && volume.source.positions === shown.built.triangles,
      `its grid, key and surface: ${volume.source.key}`);
  } finally { meshing.dispose(); }
});
