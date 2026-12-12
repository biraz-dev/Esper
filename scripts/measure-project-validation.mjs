import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import ts from 'typescript';
import * as THREE from 'three';
import assert from 'node:assert/strict';
const root = new URL('../', import.meta.url), cache = new Map();
async function moduleURL(name, baseline = false) {
  const key = `${name}:${baseline}`; if (cache.has(key)) return cache.get(key);
  const source = baseline && name === 'project' ? execFileSync('git', ['show', 'b80aca8:src/project.ts'], { cwd: root, encoding: 'utf8' }) : await readFile(new URL(`src/${name}.ts`, root), 'utf8');
  let code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replace(/from ['"]three['"]/g, `from '${import.meta.resolve('three')}'`);
  for (const match of [...code.matchAll(/from ['"]\.\/([^'"]+)['"]/g)]) code = code.replace(match[0], `from '${await moduleURL(match[1], baseline)}'`);
  const url = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`; cache.set(key, url); return url;
}
const baseline = await import(await moduleURL('project', true)), candidate = await import(await moduleURL('project'));
const median = values => values.toSorted((a,b) => a-b)[Math.floor(values.length/2)];
for (const facets of [32, 128]) {
  const geometry = new THREE.SphereGeometry(1, facets, facets/2);
  const row = { id:'source', parentId:null, name:'source', kind:'stl', shading:'white', wireframe:false, hidden:false, isolatedOut:false,
    matrix:new THREE.Matrix4().toArray(), matrixAutoUpdate:true, geometry, position:[0,0,0], rotation:[0,0,0,1], scale:[1,1,1],
    displayScale:null, cylinder:null, lattice:null, symmetrySize:undefined, curve:null, radial:null, pivot:null, field:null, fieldTargets:null, sdf:null, volume:null };
  const scene = { objects:[row], selected:['source'], points:null, curvePoints:null, polygonPoints:null, editingPivot:null,
    defaults:{activeShading:'white',defaultWireframe:false,spawnScale:1} };
  for (const mode of ['cold','cached']) {
    const times = [[],[]]; let exact = true;
    for (let sample=0; sample<30; sample++) {
      if (mode==='cold') { geometry.attributes.position.needsUpdate=true; geometry.attributes.normal.needsUpdate=true; geometry.index.needsUpdate=true; }
      const results=[];
      for (const index of sample%2 ? [1,0] : [0,1]) {
        const start=performance.now(); results[index]=[baseline,candidate][index].encodeProject(scene); const elapsed=performance.now()-start;
        if(sample>=5)times[index].push(elapsed);
      }
      assert.equal(results[0],results[1]); exact &&= results[0]===results[1];
    }
    console.log(JSON.stringify({vertices:geometry.attributes.position.count,indices:geometry.index.count,mode,baselineMedianMs:median(times[0]),candidateMedianMs:median(times[1]),byteIdentical:exact}));
  }
  geometry.dispose();
}
