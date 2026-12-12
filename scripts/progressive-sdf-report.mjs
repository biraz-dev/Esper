// Run alone after build: real analytic Wasm, main-thread harness (not browser latency).
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';
const {createProgressiveSDF}=await load('progressive-sdf');
const {createDisplaySnapshots}=await load('display-snapshots');
const {createModifiers}=await load('modifiers');
const {sdfSeed,createSDF}=await load('sdf');
const baseline=process.argv.includes('--baseline');
const {executeSDFJob}=await load('sdf-job-executor');
const {geometryBytes}=await load('geometry-leases');
const wasm=(await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm',import.meta.url)))).instance.exports;
const tick=async()=>{for(let i=0;i<24;i++)await Promise.resolve();};
const summary=values=>{values.sort((a,b)=>a-b);return {median:values[Math.floor(values.length/2)],max:values.at(-1)};};
for(const copies of [1,8]){
 const a=new THREE.Mesh(sdfSeed()),b=new THREE.Mesh(sdfSeed()),radial=new THREE.Mesh();
 for(const m of [a,b])m.userData={kind:'sdf-sphere',sdf:{blend:.25}};
 radial.userData={kind:'radial',radial:{count:copies,radius:0}};
 const objects=copies===1?[a,b]:[radial,a,b];if(copies>1)for(const m of [a,b])m.userData.parentId=radial.uuid;b.position.x=.5;
 const scene=new THREE.Scene();scene.add(...objects);let requests=[];
 const sdf=(baseline?createSDF:createProgressiveSDF)(wasm,objects,()=>{},{run(job){return new Promise(resolve=>requests.push({job,resolve}));},cancel(){}},()=>{});
 const mods=createModifiers(objects,()=>{},sdf.geometry,sdf.sharedEvaluation),display=createDisplaySnapshots(scene,objects,mods.frames);
 const capture=[],mesh=[],publish=[];let peakBytes=0,disposed=0;const tracked=new Set();
 for(let i=0;i<9;i++){
  a.position.x=i*.001;let start=performance.now();sdf.update(true);const captureMs=performance.now()-start;
  const jobs=requests;requests=[];start=performance.now();const outputs=jobs.map(({job})=>executeSDFJob(wasm,job));const meshMs=performance.now()-start;
  start=performance.now();jobs.forEach((job,j)=>job.resolve(outputs[j]));await tick();sdf.update(true);mods.update();display.update(sdf.displayGroups);const publishMs=performance.now()-start;
  const geos=[...new Set([a,b].flatMap(m=>[sdf.geometry(m),display.surface(m).geometry,m.geometry]))];
  peakBytes=Math.max(peakBytes,geometryBytes(geos));
  for(const geo of geos)if(!tracked.has(geo)){tracked.add(geo);geo.addEventListener('dispose',()=>{disposed++;tracked.delete(geo);});}
  if(i>=2){capture.push(captureMs);mesh.push(meshMs);publish.push(publishMs);}
 }
 sdf.dispose();display.dispose();mods.dispose();
 console.log(JSON.stringify({mode:baseline?'published-baseline':'progressive',fixture:`blended-spheres-${copies}-copies`,warmup:2,samples:7,captureMs:summary(capture),meshMs:summary(mesh),publicationAndLiveModifiersMs:summary(publish),peakCurrentRawLiveAndDisplayBytes:peakBytes,disposedOutputs:disposed,remainingOutputs:tracked.size}));
 objects.forEach(m=>{m.geometry.dispose();m.material.dispose();});
}
