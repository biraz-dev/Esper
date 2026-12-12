// Source-only CPU geometry/shading diagnostic, not a viewport benchmark.
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';
import { meshStatistics } from './volume-experiment-fixtures.mjs';
const { meshSDF, sdfSeed } = await load('sdf');
const { primitiveEvaluator } = await load('sdf-primitives');
const wasm = (await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
const mesh = new THREE.Mesh(sdfSeed());
mesh.userData = { kind: 'sdf-cylinder', sdf: { blend: 0, bottomRadius: .75, topRadius: .75, height: 2 } };
const distance = primitiveEvaluator(mesh.userData.kind, mesh.userData.sdf);
for (const resolution of [1,2,3,4]) {
  const geometry = meshSDF(wasm, [mesh], { resolution }).get(mesh), p = geometry.getAttribute('position'), n = geometry.getAttribute('normal');
  let vertexError = 0, centroidError = 0, capInteriorError = 0, normalAngleMax = 0;
  for (let i = 0; i < p.count; i += 3) {
    const center = new THREE.Vector3();
    for (let j = 0; j < 3; j++) {
      const point = new THREE.Vector3().fromBufferAttribute(p, i+j), radial = Math.hypot(point.x,point.z);
      center.add(point); vertexError = Math.max(vertexError, Math.abs(distance(...point.toArray())));
      if (radial < .65 && Math.abs(point.y) > .9) capInteriorError = Math.max(capInteriorError, Math.abs(Math.abs(point.y)-1));
      const sideGap = Math.abs(radial-.75), capGap = Math.abs(Math.abs(point.y)-1);
      if (Math.abs(sideGap-capGap) > 1e-5) {
        const expected = capGap < sideGap ? new THREE.Vector3(0,Math.sign(point.y),0) : new THREE.Vector3(point.x,0,point.z).normalize();
        const normal = new THREE.Vector3().fromBufferAttribute(n,i+j).normalize();
        normalAngleMax = Math.max(normalAngleMax, Math.acos(THREE.MathUtils.clamp(normal.dot(expected),-1,1))*180/Math.PI);
      }
    }
    center.divideScalar(3); centroidError = Math.max(centroidError, Math.abs(distance(...center.toArray())));
  }
  const flat = new Float32Array(p.count*3); for(let i=0;i<p.count;i++) flat.set([p.getX(i),p.getY(i),p.getZ(i)],i*3);
  const stats = meshStatistics(flat,0);
  console.log(JSON.stringify({resolution,triangles:p.count/3,vertexError,centroidError,capInteriorError,normalAngleMax,nonManifoldEdges:stats.nonManifoldEdges}));
  geometry.dispose();
}
mesh.geometry.dispose(); mesh.material.dispose();
