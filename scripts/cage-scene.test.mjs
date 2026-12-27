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
  const objects = [Object.assign(cage(), { name: 'Cage 1' })];
  assert.deepEqual(await cagesSettled(objects), [{ name: 'Cage 1', reason: 'This cell would fold over.' }]);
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
  // (Not vacuously: the Field bends both, and each of the others is refused, by the name the Scene list shows and no
  // id: the refusal is read in the footer. Seen failing with the id in it, and on the mesher's older internal words.)
  assert.match(answers[0], /\[1,\[\],"print ready"\]/);
  for (const [i, kind] of [[1, 'lattice'], [2, 'symmetry'], [3, 'radial']]) assert.match(answers[i], new RegExp(`\\["${kind}"\\].*refused: A Cage or a converted mesh takes Fields only, and is not made while ${kind} acts on it\\. Take ${kind} off it, or delete it\\.`), answers[i]);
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

// A Cage's grid comes from the cage helper with nothing in the Cage's settings changing as it comes: after the Cage is
// added, after its Detail is changed (its old grid shown meanwhile), and as a new pose is refused (it takes no part then).
// The page's meshing, which draws the meshes while Troubleshooting's "Draw SDF shapes as meshes" is ticked, looks again
// as each comes (cage-volumes.ts cageGridsCame). Seen failing before the change: an added Cage was never meshed (in the
// browser, none of its triangles drawn until Undo then Redo made the scene's objects anew: track P's fault (b), 21
// December). And on wrong cures, each failing here: whether each Cage still waits, in what the meshing compares (the new
// Detail's grid comes, and the Cage stays meshed from the old one); the meshing started afresh as a grid comes (every
// shape leaves the view until meshed again: Pot not drawn meanwhile); grids that come counted, refusals not (the
// refused pose stays meshed from the grid before it). (With a grid shape in the scene the meshing sends every shape in
// one request, the meshing helper sorting them out, sdf.ts sdfGroups: Pot goes with the Cage.)
test('with meshes drawn, a Cage is meshed as its grid comes: added, its Detail changed, and taking no part once its new pose is refused', async () => {
  clearCageGrids();
  const refused = new Set();
  setCageGridMaker({ build: (model, pixel, ask) => new Promise((resolve, reject) => setTimeout(() => {
    try { if (refused.has(JSON.stringify(model))) throw new Error('This cell would fold over.'); resolve(builder.build(model, pixel, ask)); } catch (error) { reject(error); }
  }, 5)) });
  const c = Object.assign(cage('box'), { name: 'Cage 1' }), pot = shape('sdf-sphere', { radius: 8 }, [60, 0, 0]), objects = [c, pot];
  const scene = new THREE.Scene(); scene.add(...objects);
  const requests = [], runner = { run: job => new Promise((resolve, reject) => requests.push({ job, resolve, reject })), cancel() {} };
  const meshing = createProgressiveSDF({}, objects, () => {}, runner, () => {});
  /** The meshing looks, as the page has it look each frame and as a grid comes: what it sends to be meshed, the Cage by
   * the key of its grid, each answered with a triangle; whether the Cage is among what is drawn once it settles; and,
   * once Pot has been meshed, whether it is drawn meanwhile, from the surface it had. */
  let meshed = false;
  const look = async () => {
    meshing.update(false);
    const meanwhile = !meshed || meshing.displayGroups.some(group => group.members.includes(pot) && group.captured?.has(pot));
    const sent = [];
    for (let round = 0; round < 20 && (requests.length || meshing.busy); round++) {
      const jobs = requests.splice(0);
      sent.push(...jobs.flatMap(({ job }) => job.objects).map(object => object.id === c.uuid ? `Cage 1 at ${object.volume.source.key}` : object.id === pot.uuid ? 'Pot' : object.id));
      for (const { job, resolve } of jobs) resolve(job.objects.map(object => ({ id: object.id, limited: false, index: new Uint16Array([0, 1, 2]),
        vertices: new Float32Array([0, 0, 0, 0, 0, 1, .1, 0, 0, 0, 0, 1, 0, .1, 0, 0, 0, 1]) })));
      await new Promise(resolve => setImmediate(resolve));
    }
    meshed = true;
    return `${[...new Set(sent)].sort().join(', ') || 'nothing'}; ${meshing.displayGroups.some(group => group.members.includes(c)) ? 'the Cage drawn' : 'the Cage not drawn'}${
      meanwhile ? '' : '; Pot not drawn meanwhile'}`;
  };
  const wrong = [], expect = (step, got, wanted) => { if (got !== wanted) wrong.push(`${step}: ${got}`); };
  try {
    // Added: its grid still coming, it takes no part; Pot is meshed.
    expect('added', await look(), 'Pot; the Cage not drawn');
    await cagesSettled(objects);
    const balanced = cageShown(c).key;
    expect('its grid come', await look(), `Cage 1 at ${balanced}, Pot; the Cage drawn`);
    // Its Detail changed: drawn from the grid it showed until the new one comes (nothing to mesh again), then from that.
    setCageDetail(c, 'fine');
    expect('Fine chosen', await look(), 'nothing; the Cage drawn');
    await cagesSettled(objects);
    const fine = cageShown(c).key;
    expect('Fine come', await look(), `Cage 1 at ${fine}, Pot; the Cage drawn`);
    // A new pose the engine refuses: drawn from the grid before it while the answer comes, then taking no part.
    const pose = structuredClone(cageForm('curl'));
    refused.add(JSON.stringify(pose)); c.userData.cage = pose;
    expect('a new pose asked for', await look(), 'nothing; the Cage drawn');
    assert.deepEqual(await cagesSettled(objects), [{ name: 'Cage 1', reason: 'This cell would fold over.' }]);
    expect('the pose refused', await look(), 'Pot; the Cage not drawn');
  } finally { meshing.dispose(); setCageGridMaker(maker); }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// With meshes drawn (Troubleshooting's tick, Stats open, or the GPU display standing down) the page's meshing meshes its
// own copies of the scene's shapes (progressive-sdf.ts), each given its original's id, a Cage being dragged among them.
// Such a copy, marked as the meshing's copy of that Cage (cage-volumes.ts cageCopied), is shown what the Cage shows: the
// drag's newest preview, at Balanced (the owner's answer 2), asked for of the Cage itself. Seen failing before the
// change: the copy, not dragged itself, asked for each pose's settled grid at the Cage's own level, Extra fine here, one
// after another, and the drag moved no faster than those came (the final review of 22 December, walk finding 3). And on
// wrong cures, each failing here: the drags kept by the Cages' ids (the copy and the Cage share one drag, each asking
// for previews of its own); the copy shown what the Cage showed last, without asking for its newest
// pose (nothing asked while only the copy is looked at). A third, any shape with a dragged Cage's id taken for its copy,
// fails cage-stats.test.mjs: a Cage made afresh under that id is shown the drag's preview. (What a Cage, or a copy,
// showed is kept by it, never by its id: a Cage deleted lets its grids go, and one made anew by Undo under the same id
// is shown its own.)
test('with meshes drawn, a Cage dragged at Extra fine moves at Balanced, its settled grid asked for once as it is let go', async () => {
  const { startCageDrag, endCageDrag, isCagePreviewKey } = await load('cage-volumes');
  clearCageGrids();
  const asks = [];
  // (Each grid made at Balanced, whatever the level asked for, and said to be at that level: what is asked for counts.)
  setCageGridMaker({ build: (model, pixel, ask) => {
    asks.push(`${pixel ? 'preview' : 'settle'} at ${ask?.factor ?? 1}`);
    return new Promise(resolve => setTimeout(() => resolve({ ...builder.build(model, pixel, { factor: 1 }), factor: ask?.factor ?? 1 }), 5));
  } });
  const c = Object.assign(cage('box'), { name: 'Cage 1' }), objects = [c];
  setCageDetail(c, 'extra-fine');
  const scene = new THREE.Scene(); scene.add(...objects);
  const requests = [], runner = { run: job => new Promise((resolve, reject) => requests.push({ job, resolve, reject })), cancel() {} };
  const meshing = createProgressiveSDF({}, objects, () => {}, runner, () => {});
  /** The meshing looks (`interacting`: during a drag), as the page has it look each frame: the keys of the grids it
   * meshes the Cage from, each job answered with a triangle, the helper's answers let come meanwhile. */
  const look = async interacting => {
    meshing.update(interacting);
    const keys = [];
    for (let round = 0; round < 20 && (requests.length || meshing.busy); round++) {
      const jobs = requests.splice(0);
      keys.push(...jobs.flatMap(({ job }) => job.objects).filter(object => object.id === c.uuid).map(object => object.volume.source.key));
      for (const { job, resolve } of jobs) resolve(job.objects.map(object => ({ id: object.id, limited: false, index: new Uint16Array([0, 1, 2]),
        vertices: new Float32Array([0, 0, 0, 0, 0, 1, .1, 0, 0, 0, 0, 1, 0, .1, 0, 0, 0, 1]) })));
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    return keys;
  };
  try {
    assert.deepEqual(await cagesSettled(objects), []);
    const before = cageShown(c).key;
    await look(false);
    asks.length = 0;
    // A point dragged through four poses, the meshing looking after each, the helper's answers let come.
    startCageDrag(c, .01);
    const meshed = [];
    for (let i = 1; i <= 4; i++) {
      const record = c.userData.cage;
      c.userData.cage = { ...record, verts: record.verts.map((p, n) => n ? p : [p[0] + .02, p[1], p[2]]), freeform: true };
      meshed.push(...await look(true));
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const held = [...new Set(asks)], newest = cageShown(c).key, letGoAt = asks.length;
    // Let go: its settled grid at Extra fine asked for, once; the last preview meshed until it comes, then that grid.
    endCageDrag(c);
    const meanwhile = await look(false);
    assert.deepEqual(await cagesSettled(objects), []);
    const settledKeys = await look(false), own = cageShown(c).key;
    assert.deepEqual([held, isCagePreviewKey(newest), meshed.some(isCagePreviewKey), meshed.every(key => isCagePreviewKey(key) || key === before)],
      [['preview at 1'], true, true, true], 'while held: asked for, shown and meshed');
    assert.deepEqual([asks.slice(letGoAt), meanwhile.includes(before), isCagePreviewKey(own), settledKeys.includes(own)],
      [['settle at 2'], false, false, true], 'let go');
  } finally { meshing.dispose(); setCageGridMaker(maker); }
});

/** A command that waits for the current geometry of `target` (Drop to Floor, Align, Add modifier: main.ts
 * withCurrentGeometry, progressive-sdf.ts withCurrent) while Cage 1's grid comes, held until the command waits. As on the
 * page, the scene is looked at again as a grid comes (main.ts, the grid maker's `onChange`). `gpu`: the GPU display, as
 * Esper starts, where a shape is meshed only for a command that needs it (main.ts meshlessModels); otherwise meshes drawn
 * (Settings, Troubleshooting). `near`: Cage 1 where it meets Ball, else 300 mm away. `fine`: Cage 1 shown at Balanced
 * with Fine chosen, its Fine grid coming; else Cage 1 just added. `moved`: Ball moved just before the command, its mesh
 * being made as it waits. `meanwhile`: Ball moved as the grid comes, a change of the owner's. What it says: whether the
 * command ran or was cancelled, and what had been meshed for it when it ran. */
async function waitedFor({ target = 'Ball', gpu = true, near = false, fine = false, moved = false, meanwhile = false }) {
  clearCageGrids();
  const gates = [];
  let meshing;
  setCageGridMaker({ build: (model, pixel, ask) => new Promise(resolve => gates.push(() => resolve(builder.build(model, pixel, ask)))) },
    () => meshing?.update(false));
  const ball = Object.assign(shape('sdf-sphere', { radius: 10 }), { name: 'Ball' }), c = Object.assign(cage('box', near ? [20, 0, 0] : [300, 0, 0]), { name: 'Cage 1' });
  const objects = [ball, c], scene = new THREE.Scene(); scene.add(...objects);
  const requests = [], runner = { run: job => new Promise((resolve, reject) => requests.push({ job, resolve, reject })), cancel() {} };
  meshing = createProgressiveSDF({}, objects, () => {}, runner, () => {});
  if (gpu) meshing.setDrawn(() => new Set(objects));
  // (What is sent to be meshed, a Cage by its grid's level, each answered with a triangle.)
  const sent = [], named = object => object.id === ball.uuid ? 'Ball' : `Cage 1 at ${object.volume.source.key.endsWith(':fine') ? 'Fine' : 'Balanced'}`;
  const answer = async () => {
    for (let round = 0; round < 20 && (requests.length || meshing.busy); round++) {
      const jobs = requests.splice(0);
      sent.push(...jobs.flatMap(({ job }) => job.objects.map(named)));
      for (const { job, resolve } of jobs) resolve(job.objects.map(object => ({ id: object.id, limited: false, index: new Uint16Array([0, 1, 2]),
        vertices: new Float32Array([0, 0, 0, 0, 0, 1, .1, 0, 0, 0, 0, 1, 0, .1, 0, 0, 0, 1]) })));
      await new Promise(resolve => setImmediate(resolve));
    }
  };
  // (The grid held comes, and the Cage is looked at, as the page's next frame looks at it.)
  const comes = async () => { gates.shift()(); for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve)); cageShown(c); };
  try {
    cageShown(c); meshing.update(false); await answer();
    if (fine) { await comes(); await answer(); setCageDetail(c, 'fine'); cageShown(c); meshing.update(false); await answer(); }
    if (!gates.length) return 'no grid coming';
    if (moved) { ball.position.x += 1; ball.updateMatrixWorld(); meshing.update(false); }
    sent.length = 0;
    let seen;
    const command = meshing.withCurrent(() => { seen = [...new Set(sent)].join(', ') || 'nothing'; }, undefined, [target === 'Ball' ? ball : c])
      .then(() => `ran after ${seen}`, error => error.name === 'AbortError' ? 'cancelled' : `failed: ${error.message}`);
    await new Promise(resolve => setImmediate(resolve));
    if (meanwhile) { ball.position.x += 1; ball.updateMatrixWorld(); }
    await comes();
    await answer();
    return await command;
  } finally { meshing.dispose(); setCageGridMaker(maker); }
}

// Nobody changes the scene as a Cage's grid comes: a command waiting for the current geometry waits for what the grid
// brings (the Cage meshed from it, where the command needs that) and runs, rather than being cancelled as if the scene
// had changed (the review of the joined branch, 21 December: with the GPU display, as Esper starts, Drop to Floor on a
// Ball said "Geometry command cancelled because its scene changed" and moved nothing whenever any Cage's grid came while
// it waited, a Cage 300 mm away too: on the page, 4 presses of 12 just after Fine was chosen on such a Cage). A change of
// the owner's while it waits still cancels it. Seen failing before the change: every one cancelled but the last. And on
// wrong cures, each failing here: counting only the grids of Cages meshed or needed by a command, as the review
// suggested (with meshes drawn, or Cage 1 the command's target, still cancelled); a change taken as only Cages' grids
// whenever one came, whatever else changed (Ball moved as the grid came: it ran). (No count of grids at all, as before
// track P's fault (b) was mended, passes here, a grid that comes while a command waits being met by the meshing still
// under way; the test above fails it.)
test('a command waiting for the current geometry waits for a Cage\'s grid that comes meanwhile, and only a change of the owner\'s cancels it', async () => {
  const wrong = [], expect = (step, got, wanted) => { if (got !== wanted) wrong.push(`${step}: ${got}`); };
  expect('GPU display, Ball, Cage 1 far off just added', await waitedFor({}), 'ran after Ball');
  expect('GPU display, Ball, Cage 1 meeting it just added', await waitedFor({ near: true }), 'ran after Ball, Cage 1 at Balanced');
  expect('GPU display, Cage 1 with Fine chosen', await waitedFor({ target: 'Cage 1', fine: true }), 'ran after Cage 1 at Balanced, Cage 1 at Fine');
  expect('meshes drawn, Ball moved, Cage 1 far off just added', await waitedFor({ gpu: false, moved: true }), 'ran after Ball, Cage 1 at Balanced');
  expect('GPU display, Ball moved as Cage 1\'s grid comes', await waitedFor({ meanwhile: true }), 'cancelled');
  assert.equal(wrong.length, 0, wrong.join('\n'));
});
