// Export STL as the page makes its file, and the file read as a printing slicer reads it: for the tests of what leaves
// Esper when the pieces of a Slice are written together (scripts/slice-two-solids.test.mjs).
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { wasm, isSDF, normalizeSDF } from './slice-kit.mjs';

const { meshSDFAsync } = await load('sdf');
const { sdfAssemblies } = await load('sdf-scope');
const { needsVolumeCPU } = await load('sdf-job');
const { executeSDFJob } = await load('sdf-job-executor');
const { executeVolumeJob } = await load('volume');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel } = await load('volume-kernel');
const { exportObjects, exportSDFSources, meshExportSDFs, slicedExport, slicedSolidCount, closingAgain } = await load('export-selection');
const { prepareDecimation } = await load('mesh-master');
const { isObjectHidden } = await load('object-visibility');
const { createModifiers } = await load('modifiers');
const { stlSurfaces, writeSTL, stlTriangles } = await load('stl');
const { MAX_VOLUME_MEMORY_MB } = await load('volume-types');
const { printCheck } = await load('print-check');
export { stlTriangles, printCheck };

let kernel;
const nano = async () => kernel ??= createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));

/** What Export STL writes for `chosen` (nothing chosen: the scene), made the way the page makes it (src/main-files.ts
 * selectionSTL): the objects exported, their SDFs and the cutters that hold them, meshed at export detail by the page's
 * own jobs, their modifiers applied, the surfaces written and cleaned by the writer (src/stl.ts). `apart`: as the Export
 * STL button asks, the pieces of a Slice written as solids of their own; without it, as Bake SDF asks, the form as drawn.
 * Returns the file, what the export line would say of sliced pieces (`told`), the mesher's jobs, and what Finer where
 * detailed did in each job of the file written (`finer`: the job's total, as its converted shapes report it, or null)
 * and how much coarser than asked each was meshed (`coarser`: 1 where it was meshed as asked), and why (`coarsenedFor`:
 * 'memory' or 'cells', as its converted shapes report it, or null);
 * with `surfaces`,
 * also the surfaces as the writer is handed them, before it cleans them: each one's triangles in the world (nine numbers
 * each) and its solid (0: none); with `alone`, each solid's file as the writer makes it by itself, before it sets any
 * back (by its number). Where a solid written is not closed, the export is made again with its form as one solid, as
 * drawn, as the page does (src/main-files.ts selectionSTL), and that one is returned. */
export async function exportedSTL(objects, chosen = [], { resolution = 1, apart = true, surfaces: handed = false, alone: byItself = false, told: given } = {}) {
  const jobs = [], finer = [], coarser = [], coarsenedFor = [], volumes = await nano();
  const runner = { async run(job) {
    jobs.push(job);
    const out = needsVolumeCPU(job) ? await executeVolumeJob(wasm, volumes, job) : executeSDFJob(wasm, job);
    finer.push(out.find(buffer => buffer?.volume?.metrics?.refined)?.volume.metrics.refined ?? null);
    coarser.push(out.find(buffer => buffer?.volume?.metrics)?.volume.metrics.coarsened ?? 1);
    coarsenedFor.push(out.find(buffer => buffer?.volume?.metrics)?.volume.metrics.coarsenedFor ?? null);
    return out;
  } };
  const meshes = exportObjects(chosen, objects), sources = exportSDFSources(meshes, objects, isSDF);
  // (The cutters main.ts hands Export: cutters and the shapes of a cutting group, less the hidden ones.)
  const models = objects.filter(isSDF), held = sdfAssemblies(models, objects);
  const cutters = models.filter(mesh => (normalizeSDF(mesh.userData.sdf).operation !== 'union' || held.has(mesh)) && !isObjectHidden(mesh, objects));
  const told = apart ? given ?? slicedExport?.() ?? { solids: 0, joined: 0, parts: new Map() } : undefined;
  const surfaces = await meshExportSDFs(meshes, sources, cutters.filter(mesh => !sources.includes(mesh)), cutters, objects,
    made => meshSDFAsync(made, { resolution, decimation: 0 }, undefined, runner, false, 'export', 'export', objects, 0, true), told);
  const proxies = objects.map(object => {
    const proxy = object.clone(false); proxy.uuid = object.uuid; proxy.geometry = object.geometry; proxy.material = object.material.clone();
    return proxy;
  });
  const evaluator = createModifiers(proxies, () => {}, proxy => surfaces.get(objects.find(mesh => mesh.uuid === proxy.uuid)));
  try {
    evaluator.update();
    const written = stlSurfaces(proxies.filter(proxy => meshes.some(mesh => mesh.uuid === proxy.uuid)), MAX_VOLUME_MEMORY_MB,
      told?.solids ? proxy => told.parts.get(proxy.uuid) : undefined);
    const inWorld = handed ? written.map(surface => ({ solid: surface.solid ?? 0, triangles: worldTriangles(surface) })) : undefined;
    const alone = byItself && told?.solids ? new Map([...new Set(written.flatMap(surface => surface.solid ? [surface.solid] : []))].map(number =>
      [number, stlTriangles(writeSTL(written.filter(surface => surface.solid === number).map(({ solid, ...surface }) => surface), MAX_VOLUME_MEMORY_MB))])) : undefined;
    const stl = writeSTL(written, MAX_VOLUME_MEMORY_MB, told?.solids ? told : undefined);
    const again = told && closingAgain?.(told);
    if (again) {
      const made = await exportedSTL(objects, chosen, { resolution, apart, surfaces: handed, alone: byItself, told: again });
      return { ...made, jobs: [...jobs, ...made.jobs] };
    }
    return { stl, told, jobs, finer, coarser, coarsenedFor, ...(inWorld ? { surfaces: inWorld } : {}), ...(alone ? { alone } : {}) };
  } finally {
    proxies.forEach(proxy => proxy.material.dispose()); proxies.length = 0; evaluator.update();
    surfaces.forEach(geometry => geometry.dispose());
  }
}

/** A surface's triangles in the world, as STLExporter places them (its matrix on each corner, in single precision). */
function worldTriangles({ positions, index, matrix }) {
  const transform = new THREE.Matrix4().fromArray(matrix), point = new THREE.Vector3(), corners = index ? index.length : positions.length / 3;
  const out = new Float32Array(corners * 3);
  for (let i = 0; i < corners; i++) {
    const v = index ? index[i] : i;
    point.set(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]).applyMatrix4(transform);
    out[i * 3] = point.x; out[i * 3 + 1] = point.y; out[i * 3 + 2] = point.z;
  }
  return out;
}

/** How many solids Export STL would write the sliced pieces of `chosen` as, with nothing meshed (src/main-files.ts
 * slicedSolids): what Mesh Master and the Hollower ask before they take a form. */
export async function slicedSolids(objects, chosen = []) {
  const meshes = exportObjects(chosen, objects), sources = exportSDFSources(meshes, objects, isSDF);
  // (The cutters main.ts hands Export, as exportedSTL takes them.)
  const models = objects.filter(isSDF), held = sdfAssemblies(models, objects);
  const cutters = models.filter(mesh => (normalizeSDF(mesh.userData.sdf).operation !== 'union' || held.has(mesh)) && !isObjectHidden(mesh, objects));
  return slicedSolidCount(meshes, sources, cutters.filter(mesh => !sources.includes(mesh)), cutters, objects);
}

/** Mesh Master's verdict on triangles (nine numbers each), come to as its panel comes to it: cleaned as it cleans what
 * it is handed, then its print check at its own tolerance. `passes`, and the problems in words. */
export function printReady(triangles) {
  let decimation;
  try {
    decimation = prepareDecimation(triangles, null);
    const { positions, index } = decimation.mesh(decimation.base), report = printCheck(positions, index, 1, decimation.tolerance);
    return { passes: report.passes, said: report.passes ? 'print ready' : Object.entries(report.counts).filter(([, count]) => count).map(([problem, count]) => `${count} ${problem}`).join(', ') };
  } catch (error) { return { passes: false, said: `Mesh Master stopped: ${error?.message ?? error}` }; }
  finally { try { decimation?.release(); } catch { /* nothing was held */ } }
}

/** Where two lists of numbers first differ, bit for bit (-1: nowhere; the shorter's length where one is longer). Long
 * lists are compared here and never handed to an assertion: Node works out the difference of two long lists that
 * differ line by line, at a cost in memory without limit. */
export function firstDifference(a, b) {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) if (!Object.is(a[i], b[i])) return i;
  return a.length === b.length ? -1 : length;
}

/** The triangles read as a slicer reads them: corners that coincide become one (exactly the same numbers; or, with a
 * `tolerance`, any two within it, and so on along a chain), and triangles that then share a corner hang together as one
 * shell. Returns each shell's triangles (by number), in the order of each shell's first triangle. */
export function shellsOf(triangles, tolerance = 0) {
  const corners = triangles.length / 3, vertex = new Uint32Array(corners), root = [];
  const find = i => { while (root[i] !== i) i = root[i] = root[root[i]]; return i; };
  const exact = new Map(), points = [];
  for (let corner = 0; corner < corners; corner++) {
    // (Nothing and minus nothing are the same number to a slicer.)
    const x = triangles[corner * 3] + 0, y = triangles[corner * 3 + 1] + 0, z = triangles[corner * 3 + 2] + 0, key = `${x},${y},${z}`;
    let id = exact.get(key);
    if (id === undefined) { id = points.length; exact.set(key, id); points.push([x, y, z]); root.push(id); }
    vertex[corner] = id;
  }
  if (tolerance > 0) {
    const cells = new Map(), cell = value => Math.floor(value / tolerance);
    points.forEach((point, id) => {
      const [cx, cy, cz] = point.map(cell);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        for (const other of cells.get(`${cx + dx},${cy + dy},${cz + dz}`) ?? []) {
          if (Math.hypot(point[0] - points[other][0], point[1] - points[other][1], point[2] - points[other][2]) <= tolerance) root[find(id)] = find(other);
        }
      }
      const key = `${cx},${cy},${cz}`;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(id);
    });
  }
  // Merged corners first, then triangles through their corners.
  const merged = Uint32Array.from(vertex, id => find(id)), shell = points.map((_, id) => id);
  const top = i => { while (shell[i] !== i) i = shell[i] = shell[shell[i]]; return i; };
  for (let face = 0; face < corners / 3; face++) for (const k of [1, 2]) shell[top(merged[face * 3 + k])] = top(merged[face * 3]);
  const shells = new Map();
  for (let face = 0; face < corners / 3; face++) {
    const key = top(merged[face * 3]);
    if (!shells.has(key)) shells.set(key, []);
    shells.get(key).push(face);
  }
  return [...shells.values()];
}

/** Those triangles of a file as a mesh of their own (nine numbers each). */
export function taken(triangles, faces) {
  const out = new Float32Array(faces.length * 9);
  faces.forEach((face, i) => out.set(triangles.subarray(face * 9, face * 9 + 9), i * 9));
  return out;
}

/** Whether a shell is closed: every edge between two of its corners is walked once each way. Returns the edges that are not. */
export function openEdges(triangles) {
  const ids = new Map(), id = at => {
    const key = `${triangles[at] + 0},${triangles[at + 1] + 0},${triangles[at + 2] + 0}`;
    if (!ids.has(key)) ids.set(key, ids.size);
    return ids.get(key);
  };
  const walked = new Map();
  for (let face = 0; face < triangles.length / 9; face++) {
    const corner = [0, 1, 2].map(k => id(face * 9 + k * 3));
    for (let k = 0; k < 3; k++) { const key = `${corner[k]}>${corner[(k + 1) % 3]}`; walked.set(key, (walked.get(key) ?? 0) + 1); }
  }
  let open = 0;
  for (const [key, count] of walked) { const [a, b] = key.split('>'); if (count !== 1 || walked.get(`${b}>${a}`) !== 1) open++; }
  return open;
}

/** A closed shell's volume. */
export function volumeOf(triangles) {
  let six = 0;
  for (let at = 0; at < triangles.length; at += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = triangles.subarray(at, at + 9);
    six += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return six / 6;
}

/** The whole scene made `times` larger about the origin (every object stands in the scene's own frame). */
export function enlarged(objects, times) {
  for (const object of objects) { object.position.multiplyScalar(times); object.scale.multiplyScalar(times); object.updateMatrixWorld(true); }
  return objects;
}
export { THREE };
