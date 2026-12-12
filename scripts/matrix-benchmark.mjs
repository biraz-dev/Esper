// Milestone 1's benchmark for Matrix's release classifier
// (docs/matrix-design.md section 18): a bust of blended primitives and
// Suzanne converted with To SDF, each meshed by Esper's own mesher,
// classified rough and fine, at one and four workers, and checked against a
// reference that marches the field itself along every path.
//
//   node scripts/matrix-benchmark.mjs [--points 400] [--out file.json]
//
// Not a test: it takes a minute or two. Its figures go into
// docs/matrix-milestone-1.md and the STATUS entry.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { load } from './load-typescript.mjs';

const THREE = await import(new URL('../node_modules/three/build/three.module.js', import.meta.url).href);
const { sdfFieldAt, sdfSeed, meshSDF } = await load('sdf');
const { repairMesh } = await load('mesh-repair');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { executeVolumeJob, volumeFieldAt } = await load('volume');
const { setGeometryCore } = await load('geometry-core');
const release = await load('matrix-release');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));

/** A bust of blended primitives, about 200 mm tall, meshed at `resolution`. */
export function bust(wasm, resolution) {
  let n = 0;
  const shape = (kind, position, scale, blend = 6) => {
    const mesh = new THREE.Mesh(sdfSeed(), new THREE.MeshMatcapMaterial());
    mesh.uuid = `bust-${String(n++).padStart(3, '0')}`;
    mesh.userData = { kind: `sdf-${kind}`, sdf: { blend, operation: 'union' }, parentId: null };
    mesh.position.fromArray(position); mesh.scale.fromArray(scale); mesh.updateMatrixWorld(true);
    return mesh;
  };
  const shapes = [
    shape('sphere', [0, 0, 150], [36, 40, 46]),       // head
    shape('sphere', [0, -36, 146], [7, 9, 13], 3),    // nose
    shape('sphere', [0, -30, 112], [15, 11, 9], 4),   // chin
    shape('sphere', [0, -27, 165], [28, 8, 7], 4),    // brow, over the eyes
    shape('sphere', [-38, 0, 150], [5, 10, 13], 2),   // ears
    shape('sphere', [38, 0, 150], [5, 10, 13], 2),
    shape('cylinder', [0, 0, 98], [17, 17, 26]),      // neck
    shape('sphere', [0, 0, 52], [68, 34, 38], 10),    // shoulders and chest
  ];
  const field = sdfFieldAt(wasm, shapes, shapes);
  return { ...meshed(wasm, shapes, resolution), field, lighter: meshed(wasm, shapes, 1).triangles, underestimate: 10 / 4 };
}

/** The shapes' mesh at a Detail, one triangle soup in the world. */
function meshed(wasm, shapes, resolution) {
  const parts = [];
  for (const [object, geometry] of meshSDF(wasm, shapes, { resolution })) {
    const p = geometry.getAttribute('position'), index = geometry.index, v = new THREE.Vector3();
    const corner = i => v.fromBufferAttribute(p, i).applyMatrix4(object.matrixWorld).toArray();
    const count = index ? index.count : p.count;
    for (let k = 0; k < count; k++) parts.push(...corner(index ? index.getX(k) : k));
  }
  // Its widest blend is 10: the field falls short by a quarter of it at most.
  // Each shape's part was placed on its own, so corners shared between
  // parts can differ in their last digits: snapped to a ten-thousandth of a
  // millimetre, they weld into one closed mesh, as an export's do.
  return { triangles: Float32Array.from(parts, v => Math.round(v * 1e4) / 1e4) };
}

/** A mesh converted with To SDF, as the app converts it: fitted in a
 * unit sphere, converted at `voxel` (in that sphere's units), placed by
 * `place(radius, centre)`. Its field is the converted grid itself, as the
 * display draws it and an export meshes it: a distance within its band of
 * four voxels, held beyond. And its mesh, meshed from that grid. */
async function converted(rust, positions, key, voxel, place) {
  const nano = createVolumeKernel(await instantiateVolumeKernel(bytes));
  const box = new THREE.Box3().setFromArray(positions), centre = box.getCenter(new THREE.Vector3());
  let radius = 0;
  for (let i = 0; i < positions.length; i += 3) radius = Math.max(radius, Math.hypot(positions[i] - centre.x, positions[i + 1] - centre.y, positions[i + 2] - centre.z));
  const local = positions.map((x, i) => (x - centre.getComponent(i % 3)) / radius);
  const settings = { voxelSize: voxel, previewVoxelSize: voxel * 2, exportVoxelSize: voxel, bandVoxels: 4, memoryLimitMB: 2048 };
  const grid = nano.convert(local, settings, true);
  const matrix = place(radius, centre), scale = new THREE.Vector3().setFromMatrixScale(matrix).x;
  const object = { id: key, kind: 'sdf-volume', matrix: matrix.toArray(), parameters: { blend: 0, operation: 'union' },
    volume: { source: { key, positions: local, grid }, fields: [], settings } };
  const job = { objects: [object], settings: { resolution: 1, decimation: 0 }, indexed: true, quality: 'export' };
  // The mesh is in the object's own space; the field in the world's.
  const mesh = quality => {
    const [buffer] = executeVolumeJob(rust, nano, { ...job, quality });
    let largest = 0; for (const vertex of buffer.index) largest = Math.max(largest, vertex);
    const stride = buffer.vertices.length / (largest + 1), out = new Float32Array(buffer.index.length * 3), v = new THREE.Vector3();
    buffer.index.forEach((vertex, k) => out.set(v.fromArray(buffer.vertices, vertex * stride).applyMatrix4(matrix).toArray(), k * 3));
    return out;
  };
  const field = points => volumeFieldAt(rust, nano, job, points, 0);
  // The preview mesh, at twice the voxel, is the rough pass's.
  return { triangles: mesh('export'), lighter: mesh('preview'), field, reach: 4 * voxel * scale };
}

/** Suzanne converted with To SDF, 140 mm across, upright and facing -y. */
async function suzanne(rust) {
  const file = readFileSync(new URL('../src/assets/suzanne.bin', import.meta.url));
  const packed = new Float32Array(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
  const raw = Float32Array.from({ length: packed.length / 2 }, (_, i) => packed[Math.floor(i / 3) * 6 + i % 3]);
  return converted(rust, repairMesh({ positions: raw }).positions, 'matrix-suzanne', 2 / 160,
    () => new THREE.Matrix4().makeRotationX(Math.PI / 2).premultiply(new THREE.Matrix4().makeScale(70, 70, 70)).setPosition(0, 0, 120));
}

/** A bust kept outside the repository (its licence is its owner's), as a
 * raw float32 triangle soup in millimetres: `--nefertiti file`. Its scan
 * is not quite closed (a few duplicated triangles and edges shared by more
 * than two faces), so Esper's converter refuses it, and Esper's repair
 * stops at 200,000 triangles. It is taken as it is: its field is the
 * distance to its own triangles, signed by the winding of a ray, worked out
 * by a second instance of the Rust module that holds them. */
async function outside(rust, file) {
  const data = readFileSync(file), triangles = new Float32Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
  const holder = (await WebAssembly.instantiate(bytes)).instance.exports;
  const at = holder.nv_alloc(triangles.byteLength);
  new Float32Array(holder.memory.buffer, at, triangles.length).set(triangles);
  if (holder.nv_matrix_mesh(at, triangles.length) < 0) throw new Error('The scan cannot be held');
  holder.nv_free(at, triangles.byteLength);
  const field = points => {
    const count = points.length / 3, p = holder.nv_alloc(points.byteLength), out = holder.nv_alloc(count * 4);
    try {
      new Float32Array(holder.memory.buffer, p, points.length).set(points);
      holder.nv_matrix_signed(p, count, 1000, out);
      return new Float32Array(holder.memory.buffer, out, count).slice();
    } finally { holder.nv_free(p, points.byteLength); holder.nv_free(out, count * 4); }
  };
  return { triangles, field };
}

/** The field's largest slope between nearby points, measured: a Lipschitz bound for the benchmark. */
function slope(field, triangles) {
  let seed = 11; const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pairs = 20000, a = new Float32Array(pairs * 3), b = new Float32Array(pairs * 3);
  for (let k = 0; k < pairs; k++) {
    const t = Math.floor(random() * triangles.length / 9) * 9, d = [random() - .5, random() - .5, random() - .5], l = Math.hypot(...d);
    for (let i = 0; i < 3; i++) {
      a[k * 3 + i] = triangles[t + i] + (random() - .5) * 8;
      b[k * 3 + i] = a[k * 3 + i] + d[i] / l * .5;
    }
  }
  const fa = field(a), fb = field(b);
  let most = 0;
  for (let k = 0; k < pairs; k++) most = Math.max(most, Math.abs(fa[k] - fb[k]) / .5);
  return Math.max(1, most * 1.2);
}

const argument = (flag, fallback) => { const i = process.argv.indexOf(flag); return i > 0 ? process.argv[i + 1] : fallback; };
const RESOLUTION = Number(argument('--resolution', workerData?.resolution ?? 4));
const OUTSIDE = argument('--nefertiti', workerData?.outside ?? null);

export async function form(name, rust) {
  const built = name === 'bust' ? bust(rust, RESOLUTION) : name === 'suzanne' ? await suzanne(rust) : await outside(rust, OUTSIDE);
  return { ...built, lipschitz: slope(built.field, built.triangles) };
}

/** The passes: the rough one on the preview mesh, with coarser points and
 * pulls; the fine one on the whole mesh. */
const PASSES = {
  rough: { level: 1, spacing: 6, prepare: { doubtStep: 8, errorSamples: 8000 } },
  fine: { level: 2, spacing: 2, prepare: { doubtStep: 4 } },
};

export async function module() {
  const rust = (await WebAssembly.instantiate(bytes)).instance.exports;
  setGeometryCore(rust);
  return rust;
}

if (!isMainThread) {
  // A worker: its own module and form (for the field), the prepared edit
  // handed to it, and its share of the points.
  // It builds its form first and says so; all start together when told.
  const { name, pass, share } = workerData, rust = await module(), f = await form(name, rust);
  const { pulls } = release.pullSet(PASSES[pass].level);
  parentPort.once('message', async ({ prepared }) => {
    const started = performance.now();
    const result = await release.classifyPrepared(rust, prepared, f.field, { pulls, share });
    parentPort.postMessage({ codes: result.codes, states: result.states, overlaps: result.overlaps, ms: performance.now() - started });
  });
  parentPort.postMessage({ ready: true });
} else if (process.argv[1]?.endsWith('matrix-benchmark.mjs')) {
  const referencePoints = Number(argument('--points', 400)), out = argument('--out', null);
  const names = argument('--forms', OUTSIDE ? 'bust,suzanne,nefertiti' : 'bust,suzanne').split(',');
  const report = {};
  const hash = (codes, states, overlaps) => createHash('sha256').update(codes).update(states).update(new Uint8Array(overlaps.buffer)).digest('hex').slice(0, 16);
  const ms = timings => Object.fromEntries(Object.entries(timings).map(([k, v]) => [k, Math.round(v)]));
  for (const name of names) {
    report[name] = {};
    const rust = await module(), started = performance.now(), f = await form(name, rust), built = performance.now() - started;
    for (const pass of argument('--passes', 'rough,fine').split(',')) {
      const { pulls, opposite } = release.pullSet(PASSES[pass].level);
      const options = { pulls, spacing: PASSES[pass].spacing, ...PASSES[pass].prepare, ...(pass === 'rough' && f.lighter ? { lighter: f.lighter } : {}) };
      // One worker: prepare, then classify everything.
      const t0 = performance.now(), prepared = await release.prepareRelease(rust, f, options), t1 = performance.now();
      const r = await release.classifyPrepared(rust, prepared, f.field, options, true), t2 = performance.now();
      // Four workers: the prepared edit handed to each, a share each.
      const workers = [0, 1, 2, 3].map(k => new Worker(new URL(import.meta.url), { workerData: { name, pass, share: [k, 4], resolution: RESOLUTION, outside: OUTSIDE } }));
      await Promise.all(workers.map(worker => new Promise((resolve, reject) => { worker.once('message', resolve); worker.once('error', reject); })));
      const shares = await Promise.all(workers.map(worker => new Promise((resolve, reject) => {
        worker.once('message', message => { resolve(message); worker.terminate(); }); worker.once('error', reject);
        worker.postMessage({ prepared });
      })));
      const joined = {
        codes: new Uint8Array(shares.flatMap(s => [...s.codes])), states: new Uint8Array(shares.flatMap(s => [...s.states])),
        overlaps: Float32Array.from(shares.flatMap(s => [...s.overlaps])),
      };
      const count = r.range[1], states = [0, 0, 0, 0, 0, 0];
      for (const st of r.states) states[st]++;
      const pairs = release.twoBlocks(r, opposite);
      const entry = {
        triangles: f.triangles.length / 9, classifiedTriangles: prepared.triangles, rough: r.rough, lipschitz: +f.lipschitz.toFixed(3),
        points: count, pulls: pulls.length / 3, meshError: +r.meshError.toFixed(4), tolerance: +r.tolerance.toFixed(4),
        doubtfulCells: r.doubtfulCells, fieldPoints: r.fieldPoints,
        states: { clear: states[1], lowDraft: states[2], tolerated: states[3], trapped: states[4], unresolved: states[5] },
        twoBlocks: pairs && { pull: [...pulls.slice(pairs.pair[0] * 3, pairs.pair[0] * 3 + 3)].map(v => +v.toFixed(3)), released: pairs.released, lowDraft: pairs.lowDraft,
          blocked: pairs.blocked, unresolved: pairs.unresolved, where: whereBlocked(r, pairs.pair) },
        ms: {
          formBuild: Math.round(built), ...ms(r.timings),
          prepare: Math.round(t1 - t0), classifyAll: Math.round(t2 - t1), oneWorker: Math.round(t2 - t0),
          slowestShare: Math.round(Math.max(...shares.map(s => s.ms))),
          fourWorkers: Math.round(t1 - t0 + Math.max(...shares.map(s => s.ms))),
        },
        sameBytesWithFourWorkers: hash(joined.codes, joined.states, joined.overlaps) === hash(r.codes, r.states, r.overlaps),
      };
      if (pass === 'fine') entry.reference = await reference({ result: r, form: f }, referencePoints);
      report[name][pass] = entry;
      console.log(name, pass, JSON.stringify(entry));
    }
  }
  if (out) writeFileSync(out, JSON.stringify(report, null, 2) + '\n');
}

/** Where the points the two blocks leave blocked are, by position in the
 * form's box: left, middle or right (x), front, middle or back (y; front is
 * -y), and low, middle or high (z), the most common first. */
function whereBlocked(r, [a, b]) {
  const count = r.range[1], pullCount = r.pulls.length / 3, lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < count; i++) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], r.points[i * 6 + k]); hi[k] = Math.max(hi[k], r.points[i * 6 + k]); }
  const third = (v, k, names) => names[Math.min(2, Math.floor((v - lo[k]) / (hi[k] - lo[k]) * 3))];
  const tally = new Map();
  for (let i = 0; i < count; i++) {
    const ca = r.codes[i * pullCount + a], cb = r.codes[i * pullCount + b];
    if ([ca, cb].some(c => c === release.PULL.clear || c === release.PULL.lowDraft || c === release.PULL.unresolved)) continue;
    const p = r.points.subarray(i * 6, i * 6 + 3);
    const key = `${third(p[0], 0, ['left', 'middle', 'right'])} ${third(p[1], 1, ['front', 'middle', 'back'])} ${third(p[2], 2, ['low', 'middle', 'high'])}`;
    tally.set(key, (tally.get(key) ?? 0) + 1);
  }
  return [...tally.entries()].sort((x, y) => y[1] - x[1]).slice(0, 6);
}

/** The reference: for `most` points spread through the run, every pull
 * they face, marched through the field itself from the same start, with a
 * fine step everywhere near the surface. Compared pair by pair. */
async function reference({ result: r, form: f }, most) {
  const count = r.range[1], pullCount = r.pulls.length / 3, step = Math.max(1, Math.floor(count / most));
  const tasks = [], pairs = [];
  // From the same start as the classifier's own paths.
  const lift = r.lift;
  for (let i = 0; i < count; i += step) {
    const p = r.points.subarray(i * 6, i * 6 + 6);
    for (let j = 0; j < pullCount; j++) {
      const d = r.pulls.subarray(j * 3, j * 3 + 3), facing = p[3] * d[0] + p[4] * d[1] + p[5] * d[2];
      if (facing < -Math.sin(.5 * Math.PI / 180)) continue;
      const o = [0, 1, 2].map(a => p[a] + p[3 + a] * lift);
      tasks.push(...o, ...d, 0, 400);
      pairs.push([i, j]);
    }
  }
  const started = performance.now();
  // Half the classifier's tolerance as the step's bound: finer than it marches.
  const verdicts = await release.march(Float32Array.from(tasks), async points => f.field(points), r.tolerance, f.lipschitz * 2, 40000);
  const ms = performance.now() - started;
  const tally = { pairs: pairs.length, falseClear: 0, falseBlocked: 0, unresolvedByClassifier: 0, unresolvedByReference: 0, agree: 0 };
  const examples = [];
  pairs.forEach(([i, j], k) => {
    const c = r.codes[i * pullCount + j], ref = verdicts[k];
    const released = c === release.PULL.clear || c === release.PULL.lowDraft;
    if (ref === release.PULL.unresolved) { tally.unresolvedByReference++; return; }
    if (c === release.PULL.unresolved) { tally.unresolvedByClassifier++; return; }
    if (released && ref === release.PULL.blocked) { tally.falseClear++; if (examples.length < 5) examples.push({ point: i, pull: j, code: c }); }
    else if (c === release.PULL.blocked && ref === release.PULL.clear) tally.falseBlocked++;
    else tally.agree++;
  });
  return { ...tally, falseBlockedShare: +(tally.falseBlocked / Math.max(1, tally.pairs)).toFixed(5), ms: Math.round(ms), examples };
}
