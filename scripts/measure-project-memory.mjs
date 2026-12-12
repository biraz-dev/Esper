import { fork, execFileSync } from 'node:child_process';
import ts from 'typescript';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
// Optional baseline comparison uses unchanged dependencies and the exact prior project module.
async function baselineModule(name, cache = new Map()) {
  if (cache.has(name)) return cache.get(name);
  const root = new URL('../', import.meta.url);
  const source = name === 'project' ? execFileSync('git', ['show', '8c4f751:src/project.ts'], { cwd: root, encoding: 'utf8' }) : readFileSync(new URL(`src/${name}.ts`, root), 'utf8');
  let code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText.replace(/from ['"]three['"]/g, `from '${import.meta.resolve('three')}'`);
  for (const match of [...code.matchAll(/from ['"]\.\/([^'"]+)['"]/g)]) code = code.replace(match[0], `from '${await baselineModule(match[1], cache)}'`);
  const url = `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`; cache.set(name, url); return url;
}
const { encodeProject, decodeProject } = process.env.ESPER_MEMORY_BASELINE === '1' ? await import(await baselineModule('project')) : await load('project');
function scene(vertices) {
  const positions=new Float32Array(vertices*3),normals=new Float32Array(vertices*3);
  for(let i=0;i<vertices;i++){positions[i*3]=i%3===1?1:0;positions[i*3+1]=i%3===2?1:0;positions[i*3+2]=Math.floor(i/3)*.0001;normals[i*3+2]=1;}
  const geometry=new THREE.BufferGeometry().setAttribute('position',new THREE.BufferAttribute(positions,3)).setAttribute('normal',new THREE.BufferAttribute(normals,3));
  const row={id:'source',parentId:null,name:'source',kind:'stl',shading:'white',wireframe:false,hidden:false,isolatedOut:false,matrix:new THREE.Matrix4().toArray(),matrixAutoUpdate:true,geometry,position:[0,0,0],rotation:[0,0,0,1],scale:[1,1,1],displayScale:null,cylinder:null,lattice:null,symmetrySize:undefined,curve:null,radial:null,pivot:null,field:null,fieldTargets:null,sdf:null,volume:null};
  return {objects:[row],selected:['source'],points:null,curvePoints:null,polygonPoints:null,editingPivot:null,defaults:{activeShading:'white',defaultWireframe:false,spawnScale:1}};
}
if(process.argv[2]==='child'){
  const vertices=Number(process.argv[3]),mode=process.argv[4];
  let input=scene(vertices),text;
  if(mode==='decode'){text=encodeProject(input);input.objects[0].geometry.dispose();input=null;}
  global.gc?.(); const before=process.memoryUsage();
  process.send({stage:'ready',before});
  await new Promise(resolve=>process.once('message',resolve));
  const start=performance.now(); const output=mode==='encode'?encodeProject(input):decodeProject(text);
  const elapsedMs=performance.now()-start,after=process.memoryUsage();
  const bytes=mode==='encode'?output.length:text.length;
  global.gc?.();const retained=process.memoryUsage();
  process.send({stage:'done',vertices,mode,sourceBytes:vertices*24,jsonCharacters:bytes,elapsedMs,before,after,retained,processLifetimeMaxRSSBytes:process.resourceUsage().maxRSS*1024});
  if(mode==='decode')output.scene.objects.forEach(row=>row.geometry.dispose());else input.objects[0].geometry.dispose();
  process.disconnect();
}else{
  for(const vertices of [3000,300000,1500000])for(const mode of ['encode','decode']){
    await new Promise((resolve,reject)=>{
      const child=fork(new URL(import.meta.url),['child',String(vertices),mode],{execArgv:['--expose-gc'],silent:true});let timer,peakRSS=0,result;
      const sample=()=>{try{const match=readFileSync(`/proc/${child.pid}/status`,'utf8').match(/^VmRSS:\s+(\d+)/m);if(match)peakRSS=Math.max(peakRSS,Number(match[1])*1024);}catch{}};
      child.on('message',message=>{if(message.stage==='ready'){sample();timer=setInterval(sample,5);child.send('run');}else{sample();clearInterval(timer);result={...message,sampledStagePeakRSSBytes:peakRSS};delete result.stage;}});
      child.stderr.on('data',data=>process.stderr.write(data));
      child.on('exit',code=>{clearInterval(timer);if(code||!result)reject(Error(`measurement child failed ${code}`));else{console.log(JSON.stringify(result));resolve();}});
    });
  }
}
