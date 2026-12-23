// One tree's outputs for seeded scenes without a Cage, as short hashes, to compare with another tree's
// (scripts/no-cage-compare.mjs). Each tree runs in a process of its own, with its own sources and its own
// sphere.wasm, so nothing of one tree's modules or caches reaches the other's. Written in review of the Cage
// (docs/cage-in-esper.md, "Scenes without a Cage"), as the proof that they are unchanged; not run by the tests.
// A tree is a copy of the repository at a commit, outside it, with its node_modules and src/generated built.
//
// Scenes: analytic shapes and converted meshes (To SDF of a torus, a ball, a box, a knot, a cylinder and a
// faceted icosahedron; Smooth, Crisp edges, Finer where detailed and Smooth shading ticked at random), Add,
// Subtract and Intersect, blends, hard cuts and Hard edge, walls, groups (plain, cutting and Shell), Fields,
// Lattices, Symmetry, the two pieces of a Slice, hidden shapes.
// Outputs: Export STL at Detail 1 and 2 (pieces apart) and the form whole (as Bake SDF asks); the view's meshes,
// settled and while dragged; distances at points (as Matrix and the cut tools ask the worker); the display's
// programs and full fragment shader, with converted meshes given stand-in textures; converted meshes' display
// textures (plain and crisp) from their grids; the project's text and what opening it gives; the Undo key, and
// the key again after each object is restored from its snapshot; visibility and own sizes.
// Usage: node scripts/no-cage-run.mjs <tree> <out.json> <first> <last>
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const [root, out, firstArg, lastArg] = process.argv.slice(2);
const first = Number(firstArg ?? 1), last = Number(lastArg ?? 5);

// three.js deals uuids from Math.random: seeded, and set again before each scene is made, so that both trees
// deal the same ids to the same objects and geometries.
let state = 1;
Math.random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };

const THREE = await import(`${root}/node_modules/three/build/three.module.js`);
const { mergeVertices } = await import(`${root}/node_modules/three/examples/jsm/utils/BufferGeometryUtils.js`);
const { load } = await import(`${root}/scripts/load-typescript.mjs`);
const kit = await import(`${root}/scripts/slice-export-kit.mjs`);
const { wasm } = await import(`${root}/scripts/slice-kit.mjs`);
const sdf = await load('sdf'), types = await load('volume-types'), source = await load('volume-source');
const visibility = await load('object-visibility'), extent = await load('object-extent'), project = await load('project');
const sceneState = await load('scene-state'), raymarch = await load('sdf-raymarch'), texture = await load('volume-texture');
const { needsVolumeCPU } = await load('sdf-job'), { executeSDFJob } = await load('sdf-job-executor'), { executeVolumeJob, executeFieldJob } = await load('volume');
const { instantiateVolumeKernel } = await load('volume-wasi'), { createVolumeKernel } = await load('volume-kernel');
const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(`${root}/src/generated/sphere.wasm`)));
// (As the geometry worker answers: a field job by executeFieldJob, the kernel loaded where the job needs it, sdf-worker.ts.)
const runner = { async run(job) { return job.field ? executeFieldJob(wasm, needsVolumeCPU(job) ? nano : undefined, job) : needsVolumeCPU(job) ? executeVolumeJob(wasm, nano, job) : executeSDFJob(wasm, job); } };

const sha = (...parts) => {
  const hash = createHash('sha256');
  for (const part of parts) {
    if (typeof part === 'string') hash.update(part);
    else if (ArrayBuffer.isView(part)) hash.update(new Uint8Array(part.buffer, part.byteOffset, part.byteLength));
    else hash.update(JSON.stringify(part) ?? 'undefined');
    hash.update('|');
  }
  return hash.digest('hex').slice(0, 20);
};
function rng(seed) { return () => (seed = (seed * 16807) % 2147483647) / 2147483647; }
const welded = geometry => { const merged = mergeVertices(new THREE.BufferGeometry().setAttribute('position', geometry.getAttribute('position')).setIndex(geometry.index), 1e-6); merged.computeVertexNormals(); return merged; };
const SOURCES = [() => welded(new THREE.TorusGeometry(10, 3.5, 24, 48)), () => welded(new THREE.SphereGeometry(9, 32, 16)),
  () => welded(new THREE.BoxGeometry(16, 10, 12)), () => welded(new THREE.TorusKnotGeometry(8, 2.5, 96, 12)),
  () => welded(new THREE.CylinderGeometry(6, 8, 18, 24)), () => welded(new THREE.IcosahedronGeometry(9, 1))];
const KINDS = ['sphere', 'cube', 'cone', 'cylinder', 'torus', 'polygon'];

function sceneOf(seed) {
  const r = rng(seed), pick = list => list[Math.floor(r() * list.length)], meshes = [];
  const helper = (kind, id, extra = {}) => {
    // (A small box, as a project keeps every object's geometry with its normals.)
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshMatcapMaterial());
    mesh.userData = { kind, shading: 'white', parentId: null, ...extra }; mesh.uuid = id; mesh.name = id; meshes.push(mesh); return mesh;
  };
  const groups = Math.floor(r() * 3);
  for (let g = 0; g < groups; g++) {
    const kind = r();
    const group = helper('null', `g${g}`, kind < .3 ? { sdf: { operation: pick(['subtract', 'intersect']), blend: r() < .5 ? 0 : r() * 3 } }
      : kind < .6 ? { sdf: { operation: 'shell', blend: 0, wall: .8 + r() * 3 } } : {});
    group.position.set((r() - .5) * 6, (r() - .5) * 6, (r() - .5) * 6);
  }
  const symmetry = r() < .12 ? helper('symmetry', 'mirror', { symmetrySize: 20 }) : null;
  const count = 1 + Math.floor(r() * 4), shapes = [];
  for (let i = 0; i < count; i++) {
    const operation = i && r() < .35 ? pick(['subtract', 'intersect']) : 'union';
    const parameters = { operation, blend: r() < .3 ? 0 : r() * 4 };
    if (operation === 'subtract' && r() < .3) parameters.hardCut = true;
    if (operation === 'intersect' && r() < .3) { parameters.hardCut = true; parameters.hardEdge = true; }
    if (operation === 'union' && r() < .12) parameters.wall = 1 + r() * 2;
    let mesh;
    if (r() < .5) {
      const geometry = pick(SOURCES)(); geometry.computeBoundingBox();
      const size = geometry.boundingBox.getSize(new THREE.Vector3());
      mesh = new THREE.Mesh(geometry, new THREE.MeshMatcapMaterial());
      const volume = types.defaultVolumeSettings(Math.max(size.x, size.y, size.z) * (r() < .3 ? 1.6 : 1));
      if (r() < .25) volume.smooth = true;
      if (r() < .3) volume.crisp = true;
      if (r() < .5) volume.finer = true;
      if (r() < .2) volume.smoothShading = true;
      mesh.userData = { kind: 'sdf-volume', shading: 'white', volume: types.normalizeVolumeSettings(volume), sdf: sdf.normalizeSDF(parameters) };
    } else {
      mesh = new THREE.Mesh(sdf.sdfSeed(), new THREE.MeshMatcapMaterial());
      const kind = pick(KINDS), sizes = { sphere: { radius: 6 + r() * 8 }, cube: { width: 8 + r() * 14, height: 8 + r() * 14, depth: 8 + r() * 14 },
        cone: { bottomRadius: 5 + r() * 8, topRadius: r() * 3, height: 10 + r() * 14 }, cylinder: { bottomRadius: 4 + r() * 6, topRadius: 4 + r() * 6, height: 10 + r() * 14 },
        torus: { majorRadius: 8 + r() * 4, tubeRadius: 2 + r() * 3 },
        polygon: { height: 6 + r() * 8, contour: [{ position: [-8, -6], in: [0, 0], out: [3, -2] }, { position: [8, -7], in: [0, 0], out: [0, 0] },
          { position: [9, 7], in: [0, 0], out: [0, 0] }, { position: [-7, 8], in: [0, 2], out: [0, 0] }] } }[kind];
      mesh.userData = { kind: `sdf-${kind}`, shading: 'white', sdf: sdf.normalizeSDF({ ...parameters, ...sizes }) };
    }
    mesh.userData.parentId = symmetry && r() < .5 ? symmetry.uuid : groups && r() < .4 ? `g${Math.floor(r() * groups)}` : null;
    if (r() < .08) mesh.userData.hidden = true;
    mesh.uuid = `s${i}`; mesh.name = `Shape ${i}`;
    mesh.position.set((r() - .5) * 16, (r() - .5) * 16, (r() - .5) * 16);
    mesh.quaternion.setFromEuler(new THREE.Euler(r() * 6.3, r() * 6.3, r() * 6.3));
    mesh.scale.setScalar(.7 + r() * .6);
    meshes.push(mesh); shapes.push(mesh);
    if (r() < .2) {
      const field = helper('field', `f${i}`, { parentId: mesh.uuid, field: { radius: 1.25, strength: 1, translation: [0, 0, .15 + r() * .2], rotation: [0, 0, 0], scale: [1, 1, 1] } });
      field.scale.setScalar(10); field.position.copy(mesh.position).add(new THREE.Vector3(4, 0, 0));
    }
  }
  if (r() < .15) {
    const target = pick(shapes);
    const lattice = helper('lattice', 'lattice', { lattice: { offsets: Array.from({ length: 81 }, (_, i) => (i % 7 === 3 ? .08 : 0) * (i % 2 ? 1 : -1)), targets: [target.uuid] } });
    lattice.position.copy(target.position); lattice.scale.setScalar(30);
  }
  // The two pieces of a Slice: marked alike, the first standing where the Slice was.
  const unions = shapes.filter(mesh => mesh.userData.sdf.operation === 'union');
  if (unions.length >= 2 && r() < .2) { unions[0].userData.sliceId = 'slice-1'; unions[0].userData.sliceFirst = true; unions[1].userData.sliceId = 'slice-1'; }
  for (const mesh of meshes) mesh.updateMatrixWorld(true);
  return meshes;
}
// (As main.ts makes a scene's: the seed set again, then the scene.)
function made(seed) { state = seed >>> 0; return sceneOf(seed); }

const geometryHash = geometries => sha(...[...geometries].flatMap(([mesh, geometry]) => [mesh.uuid,
  geometry.getAttribute('position')?.array ?? new Float32Array(), geometry.getAttribute('normal')?.array ?? new Float32Array(), geometry.index?.array ?? new Uint32Array()]));
const defaults = { activeShading: 'white', defaultWireframe: false, spawnScale: 1 };
const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' && !ArrayBuffer.isView(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const standIn = mesh => ({ near: new THREE.Data3DTexture(new Uint16Array(8), 2, 2, 2), far: new THREE.Data3DTexture(new Uint16Array(8), 2, 2, 2),
  nearOrigin: new THREE.Vector3(-12, -12, -12), nearSpacing: .25, nearCounts: new THREE.Vector3(96, 96, 96), farOrigin: new THREE.Vector3(-30, -30, -30),
  farSpacing: 1, farCounts: new THREE.Vector3(60, 60, 60), band: 1, threshold: .75, cap: 6, stride: 1,
  ...(mesh.userData.volume?.crisp ? { crisp: true } : {}) });

const results = {};
const started = Date.now();
for (let s = first; s <= last; s++) {
  const seed = 9000 + s * 7919, answers = {};
  const check = async (what, run) => {
    try { answers[what] = await run(); } catch (error) { answers[what] = `threw ${String(error?.message ?? error).slice(0, 200)}`; }
  };
  const objects = made(seed);
  const models = objects.filter(sdf.isSDF);
  await check('visibility and sizes', () => sha(objects.map(o => [visibility.isObjectHidden(o, objects), visibility.isObjectVisible(o, objects), extent.localExtent(o)?.toArray() ?? null]),
    sdf.sdfSolidBounds(models)));
  for (const resolution of [1, 2]) await check(`Export STL, Detail ${resolution}`, async () => {
    const { stl, told } = await kit.exportedSTL(objects, [], { resolution });
    return sha(stl, told ? { solids: told.solids, joined: told.joined } : null);
  });
  await check('Export STL, the form whole', async () => sha((await kit.exportedSTL(objects, [], { resolution: 1, apart: false })).stl));
  await check('view, settled', async () => geometryHash(await sdf.meshSDFAsync(objects, { resolution: 1, decimation: 0 }, undefined, runner, true, 'view', 'preview', objects, 0)));
  await check('view, dragged', async () => geometryHash(await sdf.meshSDFAsync(objects, { resolution: 1, decimation: 0 }, undefined, runner, true, 'drag', 'preview', objects, 1)));
  await check('distances at points', async () => {
    const r = rng(seed + 1), points = new Float32Array(3 * 1500);
    for (let i = 0; i < points.length; i++) points[i] = (r() - .5) * 50;
    const field = sdf.sdfFieldAtAsync(models, objects, runner);
    return sha(await field(points, 0), await field(points, 2.5));
  });
  await check('display programs and shader', () => {
    const undrawable = new Set(), waiting = new Set(), why = [];
    // (Every group, as a scene drawn whole: `moving` holds them all.)
    const sources = sdf.sdfPreviewShapes(objects, new Set(objects), undrawable, mesh => standIn(mesh), waiting, why);
    const groups = [], parts = [];
    for (const source of sources) {
      if (!source) { parts.push('none'); continue; }
      const program = raymarch.previewProgram(wasm, source), group = raymarch.previewGroup(source, program);
      parts.push(JSON.stringify(source.shapes.map(shape => shape.row)), program ?? new Float32Array(), group ? raymarch.specializedProgram(group).code : 'no group',
        group ? raymarch.programKey(group) : 'no group');
      if (group) groups.push(group);
    }
    const scene = new THREE.Scene(), preview = raymarch.createRaymarchPreview(scene);
    try {
      if (groups.length) preview.show(groups, 1e-3);
      const shaders = scene.children.filter(child => child.userData.gpuPreview).map(child => [child.material.fragmentShader, child.material.vertexShader]);
      return sha(...parts, [...undrawable].map(mesh => mesh.uuid), [...waiting].map(mesh => mesh.uuid), why, shaders);
    } finally { preview.dispose(); }
  });
  await check('converted meshes\' textures', () => sha(...objects.filter(mesh => mesh.userData.kind === 'sdf-volume').flatMap(mesh => {
    const descriptor = source.volumeDescriptor(mesh, objects);
    if (!descriptor.source.grid) return ['no grid', descriptor.source.key];
    const plain = texture.volumeTextureData(nano, descriptor.source.grid, descriptor.source.positions, 6);
    const crisp = texture.volumeTextureData(nano, descriptor.source.grid, descriptor.source.positions, 6, 256, undefined, undefined, true);
    return [descriptor.source.key, descriptor.settings, nano.meta(descriptor.source.grid), descriptor.source.grid,
      ...[plain, crisp].flatMap(data => [data.near.origin, data.near.spacing, data.near.counts, data.near.band, data.near.texels, data.far.origin, data.far.spacing, data.far.counts, data.far.texels])];
  })));
  await check('project text', () => sha(project.encodeProject({ objects: sceneState.captureSceneObjects(objects), selected: ['s0'], points: null, curvePoints: null,
    polygonPoints: null, editingPivot: null, defaults }, { meshing: { resolution: 2, decimation: 0 } })));
  await check('project opened', () => {
    const text = project.encodeProject({ objects: sceneState.captureSceneObjects(objects), selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null, defaults });
    const document = project.decodeProject(text), table = [], ref = geometry => { let i = table.indexOf(geometry); if (i < 0) { i = table.length; table.push(geometry); } return i; };
    const rows = document.scene.objects.map(({ geometry, repair, ...row }) => ({ ...row, geometry: ref(geometry), repair: repair ? { report: repair.report } : null }));
    return sha(JSON.stringify(canonical({ scene: { ...document.scene, objects: rows }, extras: document.extras })),
      ...table.flatMap(geometry => [geometry.getAttribute('position').array, geometry.getAttribute('normal')?.array ?? new Float32Array(), geometry.index?.array ?? new Uint32Array()]));
  });
  await check('Undo key, and again after restoring', () => {
    const rows = sceneState.captureSceneObjects(objects), key = sceneState.sceneHistoryKey({ objects: rows, defaults });
    const restored = rows.map(row => sceneState.restoreSceneObject(row, new THREE.MeshMatcapMaterial()));
    for (const mesh of restored) mesh.updateMatrixWorld(true);
    const again = sceneState.sceneHistoryKey({ objects: sceneState.captureSceneObjects(restored), defaults });
    return sha(key, again === key ? 'same after restoring' : sha(again));
  });
  results[seed] = answers;
  if (s % 5 === 0 || s === last) console.log(`${s - first + 1} scenes, ${((Date.now() - started) / 1000).toFixed(0)} s`);
}
writeFileSync(out, JSON.stringify(results));
console.log(`wrote ${Object.keys(results).length} scenes to ${out}`);
