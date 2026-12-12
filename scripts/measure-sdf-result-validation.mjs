import {execFileSync} from 'node:child_process';
import ts from 'typescript';
import { fileURLToPath } from 'node:url';
import {load} from './load-typescript.mjs';
const root=fileURLToPath(new URL('../', import.meta.url));
const current=(await load('sdf-buffers')).sdfGeometry;
const text=execFileSync('git',['show','c8369e2:src/sdf-buffers.ts'],{cwd:root,encoding:'utf8'});
const code=ts.transpileModule(text,{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText.replace("from 'three'", `from ${JSON.stringify(import.meta.resolve("three"))}`);
const prior=(await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))).sdfGeometry;
const quant=(a,q)=>a.toSorted((a,b)=>a-b)[Math.floor((a.length-1)*q)];
for(const n of [30000,150000,600000]){
 const vertices=new Float32Array(n*6),index=new Uint32Array(n);
 for(let i=0;i<n;i++){vertices[i*6]=Math.sin(i*.1);vertices[i*6+1]=Math.cos(i*.1);vertices[i*6+2]=i/n;vertices[i*6+5]=1;index[i]=i;}
 const buffer={id:'valid',vertices,index,limited:false};
 const a=[],b=[];
 for(let i=0;i<70;i++)for(const [fn,list] of i%2?[[current,b],[prior,a]]:[[prior,a],[current,b]]){
 const start=performance.now(),g=fn(buffer);const elapsed=performance.now()-start;
 if(i>=10)list.push(elapsed);g.dispose();
 }
 console.log(JSON.stringify({vertices:n,MiB:(vertices.byteLength+index.byteLength)/2**20,baselineMedian:quant(a,.5),validatedMedian:quant(b,.5),baselineP95:quant(a,.95),validatedP95:quant(b,.95)}));
}
