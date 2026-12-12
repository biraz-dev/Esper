// Run alone after build. Measures CPU presentation bookkeeping and borrowed
// typed-array bytes, not GPU memory, worker latency or viewport frame rate.
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';
const { createDisplaySnapshots }=await load('display-snapshots');
const { retireGeometry, geometryBytes }=await load('geometry-leases');
const { meshSDF, sdfSeed }=await load('sdf');
const { indexSDFGeometry }=await load('sdf-buffers');
const { radialGeometry }=await load('radial');
const wasm=(await WebAssembly.instantiate(readFileSync(new URL('../src/generated/sphere.wasm',import.meta.url)))).instance.exports;
const seed=new THREE.Mesh(sdfSeed());seed.userData={kind:'sdf-sphere',sdf:{blend:0}};
const raw=meshSDF(wasm,[seed],{resolution:2}).get(seed),base=indexSDFGeometry(raw);if(base!==raw)raw.dispose();
function model(geometry=base,kind='sdf-sphere'){const mesh=new THREE.Mesh(geometry);mesh.userData={kind,sdf:{blend:.25}};return mesh;}
function timed(fn){for(let i=0;i<100;i++)fn(i);const samples=[];for(let i=0;i<1000;i++){const start=performance.now();fn(i+100);samples.push(performance.now()-start);}samples.sort((a,b)=>a-b);return {medianMs:samples[500],p95Ms:samples[950],maxMs:samples.at(-1)};}
for(const count of [2,32,128]){
  const objects=Array.from({length:count},()=>model()),cutters=Array.from({length:4},()=>model(base,'sdf-cube'));cutters.forEach(mesh=>mesh.userData.sdf.operation='subtract');
  const scene=new THREE.Scene();scene.add(...objects,...cutters);const display=createDisplaySnapshots(scene,[...objects,...cutters]);
  const group={members:objects,dependencies:[...objects,...cutters],ready:true};display.update([group]);
  let clones=0;const clone=base.clone;base.clone=()=>{clones++;return clone.call(base);};
  const time=timed(i=>{objects[0].position.x=i*.0001;display.update([{...group,ready:false}]);});
  console.log(JSON.stringify({fixture:'joined-with-four-cutters',members:count,...time,borrowedBytes:display.retainedBytes,retiredBytes:display.retiredBytes,geometryClones:clones}));
  base.clone=clone;display.dispose();objects.concat(cutters).forEach(mesh=>mesh.material.dispose());
}
{
  const a=model(),b=model(),radial=model(base,'radial'),objects=[a,b,radial],scene=new THREE.Scene();scene.add(...objects);
  const array=()=>radialGeometry(base,a.matrixWorld,radial.matrixWorld,{count:8,radius:2});a.geometry=array();
  const display=createDisplaySnapshots(scene,objects,mesh=>mesh===a?[radial]:[]),group={members:[a,b],ready:true};
  let disposed=0,maxRetired=0,maxBorrowed=0;display.update([group]);
  const arrayBytes=geometryBytes([a.geometry]);
  for(let edit=0;edit<20;edit++){
    const old=a.geometry;old.addEventListener('dispose',()=>disposed++);a.position.x+=.01;a.updateMatrixWorld();a.geometry=array();retireGeometry(old);
    for(let frame=0;frame<50;frame++){display.update([{...group,ready:false}]);maxRetired=Math.max(maxRetired,display.retiredBytes);maxBorrowed=Math.max(maxBorrowed,display.retainedBytes);}
    display.update([group]);
    if(display.retiredBytes!==0||disposed!==edit+1)throw Error('retired snapshot failed to release');
  }
  retireGeometry(a.geometry);display.dispose();
  console.log(JSON.stringify({fixture:'eight-copy-array',completedEdits:20,pendingFrames:1000,arrayBytes,maxRetiredBytes:maxRetired,maxBorrowedBytes:maxBorrowed,retiredDisposals:disposed,afterDisposeBytes:display.retainedBytes}));
  objects.forEach(mesh=>mesh.material.dispose());
}
base.dispose();seed.geometry.dispose();seed.material.dispose();
