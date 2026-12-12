import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=f=>readFileSync(new URL(f,import.meta.url),'utf8');
const {Cage,Subdivision,CageProject}=vm.runInNewContext(
  read('cage.js')+read('subdivision.js')+read('project-file.js')+';({Cage,Subdivision,CageProject})');
const workspace={name:'Inset study',preset:'box',show:true,onSurface:true,material:1,
  camera:{yaw:.4,pitch:-.23,span:4,target:[.02,.05,-.5]}};
const m=Cage.box();
let face=Cage.topology(m).surface.find(f=>f.fi===5);
function capture(){
  const items=face?[face]:[],mode='face',file=CageProject.write(m,workspace,mode,items,face);
  const result=CageProject.read(file);
  assert.equal(JSON.stringify(result.model),JSON.stringify(m));
  assert.equal(JSON.stringify(result.workspace),JSON.stringify(workspace));
  if(face)assert.deepEqual(result.selection.ids,face.ids);
  assert.deepEqual(Subdivision.samples(Cage.pack(result.model)).data,Subdivision.samples(Cage.pack(m)).data);
  return file;
}
capture();
workspace.orientation='normal';capture();
const writer=CageProject.createWriter(),state=()=>[workspace,'face',face?[face]:[],face];
assert.equal(writer.write(m,...state()),CageProject.write(m,...state()));
const rotated={...workspace,camera:{...workspace.camera,yaw:1.1}};
assert.equal(writer.write(m,rotated,'edge',[],null),CageProject.write(m,rotated,'edge',[],null));
m.blend=.42;
writer.invalidate();
assert.equal(JSON.parse(writer.write(m,...state())).model.blend,.42);
const replacement=Cage.box();
assert.equal(writer.write(replacement,...state()),CageProject.write(replacement,...state()));
face=Cage.inset(m,face);const pristineInset=capture();
const immutableWriter=CageProject.createWriter({immutableCharts:true});
const variants=[m,Cage.checkpoint(m),{...m,verts:m.verts.map(([x,y,z])=>[x+.02,y,z])},
  {...m,frozen:undefined},{...m,detail:undefined,frozen:undefined}];
for(const model of [...variants,variants[0]]){
  immutableWriter.invalidate();
  assert.equal(immutableWriter.write(model,...state()),CageProject.write(model,...state()));
}
delete m.frozen;for(const i of face.ids)m.verts[i][2]+=.76;
m.creases[Cage.key(face.ids.slice(0,2))]=.8;capture();
face=Cage.extrude(m,face);capture();
Cage.split(m,{ids:face.ids.slice(0,2)});face=null;capture();
function corrupt(change){
  const raw=JSON.parse(pristineInset);change(raw);
  assert.throws(()=>CageProject.read(JSON.stringify(raw)));
}
corrupt(x=>x.version=42);
corrupt(x=>x.workspace.orientation='screen');
corrupt(x=>x.workspace.dragLimits='off');
corrupt(x=>x.model.freeform=1);
corrupt(x=>x.model.frozen.freeform='true');
corrupt(x=>x.model.cells[0][2]=99999);
corrupt(x=>x.model.verts[0][0]='2');
corrupt(x=>x.model.cells=[]);
corrupt(x=>x.model.detail.panels[0].frame.center=[[],[],[]]);
corrupt(x=>x.model.frozen.quads.pop());
corrupt(x=>x.model.frozen.contacts=[[0,0]]);
corrupt(x=>x.model.creases['0/1']=1.2);
corrupt(x=>x.selected=[x.selected[0],x.selected[0]]);
corrupt(x=>x.active=1);

// A past crossing and the limits for the next drag are independent. The file
// writer and the recovery writer must agree, even with limits back on.
const crossed=Cage.box(),tip=Cage.topology(crossed).edges.find(e=>Cage.key(e.ids)==='3/7');
for(const id of tip.ids)crossed.verts[id][0]=-1.35;
crossed.freeform=true;
crossed.creases={'2/6':.75,'3/7':.75};
crossed.pins=[0,4];
crossed.junctions={welds:[[[0,4]]]};
const journal=new Map(),sessionStorage={
  getItem:key=>journal.get(key)??null,setItem:(key,value)=>journal.set(key,String(value)),
};
const recovery=vm.runInNewContext(read('project-file.js')+';CageRecovery',{sessionStorage});
for(const dragLimits of [false,true]){
  const view={...workspace,dragLimits,symmetry:{axis:2,offset:0}};
  const file=CageProject.write(crossed,view,'edge',[tip],tip);
  assert.equal(immutableWriter.write(crossed,view,'edge',[tip],tip),file);
  assert.ok(await recovery.put(file));
  const reopened=CageProject.read(await recovery.get(true));
  assert.equal(JSON.stringify(reopened.model),JSON.stringify(crossed));
  assert.equal(JSON.stringify(reopened.workspace),JSON.stringify(view));
  assert.deepEqual(reopened.selection.ids,tip.ids);
  assert.ok(Subdivision.samples(Cage.pack(reopened.model)).data.every(Number.isFinite));
  for(const freeform of [undefined,false]){
    const strict={...crossed,freeform};
    assert.throws(()=>CageProject.read(CageProject.write(strict,view,'edge',[],null)));
  }
  for(const damage of [m=>m.cells[0][0]=1,m=>m.verts[2][1]=1e36,m=>m.pins=[8],m=>m.junctions.welds=[[[0,7]]]]){
    const model=Cage.copy(crossed);
    damage(model);
    assert.throws(()=>CageProject.read(CageProject.write(model,view,'edge',[],null)));
  }
}
console.log('Projects preserve frozen/live charts, crossed poses, workspace and selection through save and recovery. Invalid input is rejected.');
