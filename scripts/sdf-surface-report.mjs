// Numerical CPU fixtures; this does not measure viewport frame time or GPU memory.
// Build first, then: node scripts/sdf-surface-report.mjs
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { load } from './load-typescript.mjs';
import { meshStatistics, stlTriangles } from './volume-experiment-fixtures.mjs';
const { meshSDF, sdfSeed } = await load('sdf');
const { exportSTL } = await load('stl');
const { primitiveEvaluator } = await load('sdf-primitives');
const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
function primitive(id, kind, parameters = {}, x = 0) {
  const mesh = new THREE.Mesh(sdfSeed()); mesh.uuid = id; mesh.position.x = x;
  mesh.userData = { kind: `sdf-${kind}`, sdf: { blend: 0, operation: 'union', ...parameters } };
  return mesh;
}
const fixtures = [
  ['sphere', [primitive('a', 'sphere')], 2],
  ['rounded-box', [primitive('a', 'cube', { bevel: .1 })], 2],
  ['thin-torus', [primitive('a', 'torus', { majorRadius: 1, tubeRadius: .02 })], 2],
  ['blend', [primitive('a', 'sphere', { blend: .3 }, -.5), primitive('b', 'sphere', { blend: .3 }, .5)], 2],
  ['subtraction', [primitive('a', 'sphere'), primitive('b', 'sphere', { operation: 'subtract', radius: .7 }, .8)], 2],
  ['thin-plate-low', [primitive('a', 'cube', { width: 2, height: .01, depth: 2 })], 1],
  ['thin-plate-default', [primitive('a', 'cube', { width: 2, height: .01, depth: 2 })], 2],
];
for (const [name, objects, resolution] of fixtures) {
  let surfaces;
  try {
    const start = performance.now(); surfaces = meshSDF(wasm, objects, { resolution });
    const buildMs = performance.now() - start, positions = [], hash = createHash('sha256');
    let maxResidual = 0, maxNormalLengthError = 0;
    const distance = objects.length === 1 ? primitiveEvaluator(objects[0].userData.kind, objects[0].userData.sdf) : undefined;
    for (const [mesh, geometry] of surfaces) {
      const p = geometry.getAttribute('position'), n = geometry.getAttribute('normal');
      const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
      for (let i = 0; i < p.count; i++) {
        const point = new THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld);
        const normal = new THREE.Vector3().fromBufferAttribute(n, i).applyMatrix3(normalMatrix);
        maxNormalLengthError = Math.max(maxNormalLengthError, Math.abs(normal.length() - 1));
        positions.push(...point.toArray());
        if (distance) maxResidual = Math.max(maxResidual, Math.abs(distance(...point.toArray())));
      }
      const array = p.isInterleavedBufferAttribute ? p.data.array : p.array;
      hash.update(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
    }
    const stats = meshStatistics(new Float32Array(positions), 0);
    const exportMeshes = [...surfaces].filter(([, g]) => g.getAttribute('position').count).map(([mesh, geometry]) => {
      const copy = new THREE.Mesh(geometry, mesh.material); copy.matrixAutoUpdate = false;
      copy.matrix.copy(mesh.matrixWorld); copy.matrixWorldNeedsUpdate = true; return copy;
    });
    const stl = exportSTL(exportMeshes), exported = meshStatistics(stlTriangles(new Uint8Array(stl.buffer, stl.byteOffset, stl.byteLength)), 0);
    console.log(JSON.stringify({ name, resolution, buildMs, triangles: stats.triangles, dimensions: stats.dimensions,
      rawNonManifoldEdges: stats.nonManifoldEdges, exportedNonManifoldEdges: exported.nonManifoldEdges, degenerateTriangles: stats.degenerateTriangles,
      maxNormalLengthError, ...(distance ? { maxResidual } : {}),
      limited: [...surfaces.values()].some(g => g.userData.sdfLimited), geometrySHA256: hash.digest('hex') }));
  } catch (error) { console.log(JSON.stringify({ name, resolution, error: error.message })); }
  finally { surfaces?.forEach(g => g.dispose()); objects.forEach(m => { m.geometry.dispose(); m.material.dispose(); }); }
}
