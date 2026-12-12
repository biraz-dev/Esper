// Compare the final meshed SDF, including the cross-section at the bend.
// A cage-only volume test cannot detect shrinkage from subdivision smoothing.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const {Cage,Subdivision,Proportional,RotationSkin,BendSections}=vm.runInNewContext(
  ['cage.js','subdivision.js','proportional.js','rotation-skin.js','section-fit.js'].map(read).join('\n')+';({Cage,Subdivision,Proportional,RotationSkin,BendSections})');
const bytes=Buffer.from(read('index.html').match(/id="kernel"[^>]*>([^<]+)</)[1],'base64');
const wasm=new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
Cage.setKernel(wasm);Subdivision.setKernel(wasm);

const model={
  verts:Array.from({length:24},(_,i)=>[(i&1)?.6:-.6,(i&2)?.48:-.48,(i>>2)*.68]),
  cells:Array.from({length:5},(_,cell)=>Array.from({length:8},(_,slot)=>4*cell+slot)),
  creases:{},blend:.18,
};
function rotate(model,degrees,axis,transform,skin=false,radius=2.4,tip=model.cells.at(-1).slice(4),pivot=Cage.mean(tip.map(i=>model.verts[i])),sections=true){
  const plan=Proportional.measure(model,tip,wasm,'surface');
  const {weights}=Proportional.influence(plan,radius,wasm);
  const n=model.verts.length,c=model.cells.length,len=4*n+8*c,ptr=wasm.transform_input(len);
  const input=new Float64Array(wasm.memory.buffer,ptr,len);
  model.verts.forEach((p,i)=>{input.set(p,4*i);input[4*i+3]=weights[i];});
  model.cells.forEach((cell,i)=>input.set(cell,4*n+8*i));
  assert.ok(transform(n,c,1,degrees,...axis,...pivot));
  const output=new Float64Array(wasm.memory.buffer,ptr,4*n);
  let verts=model.verts.map((_,i)=>Array.from(output.slice(4*i,4*i+3)));
  if(skin){
    const reference=new Float64Array(wasm.memory.buffer,wasm.rotation_reference_ptr(),3*n);
    const authored=model.verts.map((_,i)=>Array.from(reference.subarray(3*i,3*i+3)));
    verts=RotationSkin.refine(model,authored,verts,weights);
    if(sections)verts=BendSections.fit(wasm,model,verts,weights,degrees);
  }
  for(let i=0;i<verts.length;i++){
    if(weights[i]===0)assert.deepEqual(verts[i],model.verts[i],'the fixed base must remain pinned');
    if(weights[i]!==1)continue;
    const local=Cage.add(model.verts[i],pivot,-1),theta=degrees*Math.PI/180;
    const expected=Cage.add(Cage.add(pivot,local,Math.cos(theta)),Cage.cross(axis,local),Math.sin(theta));
    const full=Cage.add(expected,axis,Cage.dot(axis,local)*(1-Math.cos(theta)));
    assert.ok(Cage.length(Cage.add(verts[i],full,-1))<1e-12,'selected cap must rotate exactly');
  }
  return {...model,verts};
}

function measure(pose){
  const samples=Subdivision.samples(Cage.pack(pose)),ptr=wasm.input_ptr(samples.data.length);
  new Float32Array(wasm.memory.buffer,ptr,samples.data.length).set(samples.data);
  wasm.prepare(samples.triangles,samples.pairs,pose.blend);
  const size=wasm.export_obj(),obj=Buffer.from(wasm.memory.buffer,wasm.obj_ptr(),size).toString();
  wasm.release_obj();
  const ringCenter=i=>Cage.mean(pose.verts.slice(4*i,4*i+4));
  const sections=pose.cells.map((_,i)=>{
    const start=ringCenter(i),end=ringCenter(i+1);
    return {center:Cage.mean([start,end]),axis:Cage.unit(Cage.add(end,start,-1)),area:0};
  });
  let volume=0;
  const vertices=[];
  for(const line of obj.split('\n')){
    if(line.startsWith('v ')){vertices.push(line.slice(2).split(' ').map(Number));continue;}
    if(!line.startsWith('f '))continue;
    const face=line.slice(2).split(' ').map(s=>vertices[Number(s.split('/')[0])-1]);
    for(let j=1;j+1<face.length;j++){
      const tri=[face[0],face[j],face[j+1]];
      volume+=Cage.dot(tri[0],Cage.cross(tri[1],tri[2]))/6;
      // Intersect with a plane perpendicular to this section of the posed
      // centerline. Sum the oriented cut edges to measure its actual area.
      for(const section of sections){
        const {center,axis}=section;
        const h=tri.map(p=>Cage.dot(Cage.add(p,center,-1),axis));
        const cut=[];
        for(let a=0;a<3;a++){
          const b=(a+1)%3;
          if((h[a]>0)===(h[b]>0))continue;
          cut[Number(h[a]>0)]=Cage.add(tri[a],Cage.add(tri[b],tri[a],-1),h[a]/(h[a]-h[b]));
        }
        if(cut.length)section.area+=Cage.dot(axis,Cage.cross(cut[0],cut[1]))/2;
      }
    }
  }
  const areas=sections.map(s=>Math.abs(s.area));
  assert.ok(volume>0&&areas.every(a=>a>0));
  return {volume,areas};
}

function checkTurn(name,source,rest,angle,axis,skin=false){
  const off=measure(rotate(source,angle,axis,wasm.transform_weighted));
  const kept=rotate(source,angle,axis,wasm.transform_preserve_volume,skin);
  const on=measure(kept);
  const volume=on.volume/rest.volume,areas=on.areas.map((a,i)=>a/rest.areas[i]);
  for(const [key,before,after] of [
    ['volume',off.volume/rest.volume,volume],
    ['joint area',off.areas[3]/rest.areas[3],areas[3]],
  ]){
    assert.ok(before<.95,name+' needs measurable shrinkage');
    assert.ok(Math.abs(1-after)<.82*(1-before),name+' should recover '+key+' on the exported SDF');
    console.log(name+' '+angle+'°, retained '+key+': '+(100*before).toFixed(2)+'% → '+(100*after).toFixed(2)+'%');
  }
  // Recovering the waist by inflating the base or creating a bulge close
  // to the cap would be visible even at a nearly perfect total volume.
  console.log(name+' section retention '+areas.map(a=>(a*100).toFixed(1)).join(' / '));
  assert.ok(areas.every(a=>a<1.07),name+' created a swollen section');
  return {volume,areas,verts:kept.verts};
}

const rest=measure(model);
// The seven-cell picked-pivot bend exposes shrinkage in the finished SDF
// even when the native cage retains most of its volume.
const rings=[[-.25,-2.15,.59],[-.22,-1.55,.57],[-.18,-.90,.53],[-.11,-.25,.48],[.01,.40,.43],[.23,1,.38],[.56,1.54,.30],[.92,2,.22]];
const arm={...model,verts:rings.flatMap(([x,y,r])=>Array.from({length:4},(_,i)=>[x+(i&1?r:-r),y,i&2?r:-r])),
  cells:rings.slice(1).map((_,i)=>Array.from({length:8},(_,j)=>4*(i+(j>>1&1))+(j&1)+2*(j>>2)))};
const armVolume=measure(arm).volume,picked=[-.19853325051554463,-1.265541902166156,.5079694711454892];
for(const angle of [-130,-170]){
  const args=[arm,angle,[0,0,1],wasm.transform_preserve_volume,true,3.3,[28,29,30,31],picked];
  const ordinary=measure(rotate(...args,false)).volume/armVolume;
  const fitted=measure(rotate(...args)).volume/armVolume;
  console.log('Picked bend '+angle+'° exported volume · '+ordinary.toFixed(4)+' → '+fitted.toFixed(4));
  assert.ok(fitted>ordinary+.02&&fitted<1.005,'the measured sections should recover visible volume in a deep bend');
}
function checkMirrored(name,angle,axis,skin=false){
  const forward=checkTurn(name,model,rest,angle,axis,skin);
  const backward=checkTurn(name,model,rest,-angle,axis,skin);
  // The previous cell-volume projection held the bend's narrowest section
  // at 68.5% and the twist's at 85.9%, despite good whole-model volume.
  const minimum=name.startsWith('bend')?.72:.89;
  assert.ok(Math.min(...forward.areas,...backward.areas)>minimum,name+' pinched between the measured rings');
  forward.verts.forEach(([x,y,z],i)=>{
    const [a,b,c]=backward.verts[i^1];
    assert.ok(Math.hypot(x+a,y-b,z-c)<1e-8,name+' correction should mirror');
  });
  assert.ok(Math.abs(forward.volume-backward.volume)<.003);
  assert.ok(forward.areas.every((a,i)=>Math.abs(a-backward.areas[i])<.015));
  return forward;
}
for(const [name,angle,axis] of [['bend',85,[0,1,0]],['twist',140,[0,0,1]]]){
  const native=checkMirrored(name+' cage',angle,axis);
  const editor=checkMirrored(name+' surface',angle,axis,true);
  assert.ok(Math.min(...editor.areas)>=Math.min(...native.areas)-.003,'surface correction pinched the narrowest section');
  assert.ok(Math.abs(1-editor.volume)<Math.abs(1-native.volume),'surface correction must improve volume over cage correction');
}

// A tapered, semi-sharp limb supplies a different relationship between cage
// cell volume and the subdivided surface. Keep both creases on one side.
const tapered={...model,creases:{},verts:model.verts.map(([x,y,z])=>[x*(1-.10*z),y*(1-.07*z),z])};
for(let ring=0;ring<5;ring++)for(const corner of [0,1]){
  const a=ring*4+corner;
  tapered.creases[Cage.key([a,a+4])]=.65;
}
const taperedTwist=checkTurn('tapered creased twist',tapered,measure(tapered),-110,[0,0,1],true);
assert.ok(taperedTwist.areas[3]>.93,'tapered ridge loses thickness near the joint');

// Approach a fold limit without crossing it. Successive tiny rotations must
// slide the corrected controls continuously along the validity boundary.
const oblique=Cage.unit([1,-.5,.8]);
function largestStep(a,b){
  return Math.max(...a.map((p,i)=>Cage.length(Cage.add(p,b[i],-1))));
}
for(const skin of [false,true]){
  const finePoses=[];
  for(let step=0;step<=130;step++){
    const angle=117+step*.025;
    const {verts}=rotate(model,angle,oblique,wasm.transform_preserve_volume,skin);
    if(step){
      const jump=largestStep(verts,finePoses[step-1]);
      assert.ok(jump<.003,'rotation snapped '+jump+' model units at '+angle+'°');
    }
    if(step>=10&&step%10===0){
      const jump=largestStep(verts,finePoses[step-10]);
      assert.ok(jump<.018,'quarter-degree drag jumped '+jump+' model units at '+angle+'°');
    }
    finePoses.push(verts);
  }
  for(let step=130;step>=0;step-=10){
    const reverse=rotate(model,117+step*.025,oblique,wasm.transform_preserve_volume,skin);
    assert.deepEqual(reverse.verts,finePoses[step],'reversing a preview returns to the same pose');
  }
  assert.deepEqual(rotate(model,0,oblique,wasm.transform_preserve_volume,skin).verts,model.verts);
}

// On this oblique turn the surface response changes sign near 122.7°.
// A barely helpful projection once switched on at full strength in one step.
const grazingAxis=Cage.unit([-.4,.6,1]);
// The smaller radius also reaches a fold guard where only an intermediate
// correction is valid. Keep following the same path past that transition.
for(const [start,radius] of [[121,3],[134,1.6]]){
  let last;
  for(let i=0;i<=12;i++){
    const angle=start+i*.25;
    const {verts}=rotate(model,angle,grazingAxis,wasm.transform_preserve_volume,true,radius);
    if(last)assert.ok(largestStep(verts,last)<.013,'correction switched abruptly at '+angle+'°');
    last=verts;
  }
}
