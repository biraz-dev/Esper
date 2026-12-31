import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
const { createDisplaySnapshots } = await load('display-snapshots');
const { retireGeometry } = await load('geometry-leases');
const { createModifiers } = await load('modifiers');
const { radialGeometry } = await load('radial');
const { createSDF, sdfSeed } = await load('sdf');
function model(kind='sdf-sphere') { const mesh = new THREE.Mesh(new THREE.BoxGeometry(.1,.1,.1)); mesh.userData={kind,sdf:{blend:.25}}; return mesh; }
function setup(objects, frames) { const scene = new THREE.Scene(); scene.add(...objects); return createDisplaySnapshots(scene,objects,frames); }
const tick = async()=>{await Promise.resolve(); await Promise.resolve(); await Promise.resolve();};
const world = (mesh,i=0)=>new THREE.Vector3().fromBufferAttribute(mesh.geometry.getAttribute('position'),i).applyMatrix4(mesh.matrixWorld);
const close = (a,b)=>assert(a.distanceTo(b)<1e-6, `${a.toArray()} != ${b.toArray()}`);

test('relative edits freeze shared display, common parent transforms remain immediate, identities and raycasts agree',()=>{
  const a=model(),b=model(),objects=[a,b],display=setup(objects);
  display.update([{members:objects,ready:true}]);
  const original=a.geometry, point=world(display.surface(a));
  a.position.x=.1; display.update([{members:objects,ready:false}]);
  close(world(display.surface(a)),point); assert.equal(a.geometry,original); assert.equal(display.model(display.surface(a)),a);
  const ray=new THREE.Raycaster(new THREE.Vector3(0,0,1),new THREE.Vector3(0,0,-1));
  const hit=ray.intersectObject(display.surface(a))[0]; assert(hit); assert.equal(display.model(hit.object),a);
  b.position.x=.1; display.update([{members:objects,ready:false}]); close(world(display.surface(a)),point.clone().add(new THREE.Vector3(.1,0,0)));
  const parent=new THREE.Group(); parent.add(a,b); parent.position.y=2; parent.rotation.z=.3; parent.updateMatrixWorld(true);
  display.update([{members:objects,ready:false}]); close(world(display.surface(a)),world(a));
  display.dispose(); assert.equal(a.layers.mask,1); assert.equal(display.snapshotCount,0);
});

test('post-modifier radial snapshots retain both copies; covariance permits whole-frame motion',()=>{
  const a=model(),b=model(),radial=model('radial'),objects=[a,b,radial]; radial.userData.radial={count:2,radius:0};
  a.position.x=1; a.updateMatrixWorld();
  const source=a.geometry;
  a.geometry=radialGeometry(source,a.matrixWorld,radial.matrixWorld,radial.userData.radial);
  const display=setup(objects,mesh=>mesh===a?[radial]:[]);
  display.update([{members:[a,b],ready:true}]); const before=[world(display.surface(a)),world(display.surface(a),source.getAttribute('position').count)];
  a.position.x=1.1; a.updateMatrixWorld(); a.geometry=radialGeometry(source,a.matrixWorld,radial.matrixWorld,radial.userData.radial);
  display.update([{members:[a,b],ready:false}]); before.forEach((point,i)=>close(world(display.surface(a),i*source.getAttribute('position').count),point));
  assert.notEqual(display.surface(a).geometry,a.geometry);
  a.position.x=2; b.position.x=1; radial.position.x=1;
  display.update([{members:[a,b],ready:false}]); close(world(display.surface(a)),before[0].clone().add(new THREE.Vector3(1,0,0)));
  display.dispose();
});

test('linked instances borrow authoritative output without compensation or delayed-source drift',()=>{
  const a=model(),b=model(),instance=model('instance'),objects=[a,b,instance]; instance.position.x=5;
  const modifiers=createModifiers(objects),display=setup(objects,modifiers.frames);
  modifiers.update(); display.update([{members:[a,b],ready:true}]); const before=world(display.surface(instance));
  const shape=instance.geometry;
  a.position.x=.1; modifiers.update(); display.update([{members:[a,b],ready:false}]);
  close(world(display.surface(instance)),before); assert.equal(instance.geometry,shape); assert.equal(instance.geometry,a.geometry);
  instance.position.x=6; modifiers.update(); display.update([{members:[a,b],ready:false}]); close(world(display.surface(instance)),before.clone().add(new THREE.Vector3(1,0,0)));
  display.dispose();
});

test('one borrowed revision is pinned without cloning and retired buffers release on replacement, deletion and reload',()=>{
  const a=model(),b=model(),objects=[a,b],display=setup(objects);
  let clones=0,disposed=0; const old=a.geometry; old.clone=()=>{clones++;throw Error('must not clone');}; old.addEventListener('dispose',()=>disposed++);
  display.update([{members:objects,ready:true}]); const bytes=display.retainedBytes;
  a.geometry=new THREE.BoxGeometry(.2,.2,.2); retireGeometry(old);
  for(let i=0;i<100;i++){a.position.x=i*.001;display.update([{members:objects,ready:false}]); assert.equal(display.retainedBytes,bytes);}
  assert.equal(clones,0); assert.equal(disposed,0); assert.equal(display.surface(a).geometry,old);
  display.update([{members:objects,ready:true}]); assert.equal(disposed,1); assert.equal(display.surface(a).geometry,a.geometry);
  const proxy=display.surface(a); objects.splice(0,1); display.update([{members:[b],ready:false}]); assert.equal(proxy.parent,null); assert.equal(a.layers.mask,1);
  const restored=model();restored.uuid=a.uuid;objects.splice(0,1,restored); display.update([{members:[restored],ready:true}]); assert.notEqual(display.surface(restored),proxy);
  display.dispose();display.dispose();assert.equal(display.retainedBytes,0);
});

test('async split, stale completion, failure/retry and undo keep display revisions coherent',async()=>{
  const a=model(),b=model(),objects=[a,b],requests=[]; a.geometry=sdfSeed();b.geometry=sdfSeed();b.position.x=.5;
  const runner={run(job,key){return new Promise((resolve,reject)=>requests.push({job,key,resolve,reject}));}};
  const sdf=createSDF({},objects,()=>{},runner),modifiers=createModifiers(objects,()=>{},sdf.geometry),display=setup(objects,modifiers.frames);
  const update=()=>{sdf.update();modifiers.update();display.update(sdf.displayGroups);};
  const result=(request,marker=0)=>request.job.objects.map(object=>({id:object.id,limited:false,index:new Uint16Array([0,1,2]),vertices:new Float32Array([marker,0,0,0,0,1,marker+.1,0,0,0,0,1,marker,.1,0,0,0,1])}));
  update();requests[0].resolve(result(requests[0]));await sdf.whenIdle();update();
  const before=world(display.surface(b)),oldA=display.surface(a).geometry;
  b.position.x=10;update();close(world(display.surface(b)),before);
  requests[1].resolve(result(requests[1],2));await tick();update();assert.equal(display.surface(a).geometry,oldA);
  requests[2].reject(Error('budget'));await assert.rejects(sdf.whenIdle(),/budget/);update();close(world(display.surface(b)),before);
  sdf.retry();update();requests.at(-1).resolve(result(requests.at(-1),3));await sdf.whenIdle();update();assert.notEqual(display.surface(a).geometry,oldA);
  b.position.x=.5;update();const stale=requests.at(-1);b.position.x=10;update();stale.resolve(result(stale,99));await tick();update();
  for(const request of requests)request.resolve(result(request,4));await sdf.whenIdle();update();assert.notEqual(display.surface(b).geometry.getAttribute('position').getX(0),99);
  objects.length=0;update();sdf.dispose();display.dispose();assert.equal(display.snapshotCount,0);
});

test('selection outlines and click identity follow the displayed surface rather than the live pose', async()=>{
  const { createSelection }=await load('selection');
  const a=model(),b=model(),objects=[a,b],display=setup(objects);
  display.update([{members:objects,ready:true}]);
  const events=new Map(), canvas={dataset:{},clientWidth:100,clientHeight:100,setAttribute(){},addEventListener(name,fn){events.set(name,fn);},getBoundingClientRect(){return {left:0,top:0,width:100,height:100};}};
  const camera=new THREE.PerspectiveCamera(45,1,.01,100);camera.position.z=1;camera.updateMatrixWorld();let selected=[];
  const selection=createSelection(objects,canvas,()=>camera,meshes=>selected=meshes,()=>false,()=>false,()=>false,()=>{},display);
  selection.select(a);a.position.x=2;display.update([{members:objects,ready:false}]);selection.update();
  const proxy=display.surface(a);assert.equal(proxy.children.length,2);assert.equal(a.children.length,0);
  for(const child of proxy.children)assert.equal(child.geometry.getAttribute('position'),proxy.geometry.getAttribute('position'));
  selection.select(null);
  const event={pointerId:1,clientX:50,clientY:50,button:0,shiftKey:false,ctrlKey:false,metaKey:false};
  events.get('pointerdown')(event);events.get('pointerup')(event);assert.equal(selected[0],a);
  selection.release(a);display.dispose();
});

test('signed and singular transforms recover without modifying authoritative buffers',()=>{
  const a=model(),b=model(),objects=[a,b],display=setup(objects);
  display.update([{members:objects,ready:true}]);const point=world(display.surface(a)),geometry=a.geometry;
  a.scale.x=-1;display.update([{members:objects,ready:false}]);close(world(display.surface(a)),point);
  a.scale.x=0;display.update([{members:objects,ready:false}]);close(world(display.surface(a)),point);
  a.scale.x=1;display.update([{members:objects,ready:true}]);assert.equal(a.geometry,geometry);close(world(display.surface(a)),point);display.dispose();
});

test('stationary Boolean cutters prevent falsely treating additive movement as a common transform',()=>{
  for(const operation of ['subtract','intersect']){
    const a=model(),cutter=model();cutter.userData.sdf.operation=operation;
    const objects=[a,cutter],display=setup(objects),group={members:[a],dependencies:objects,ready:true};
    display.update([group]);const before=world(display.surface(a));
    a.position.x=.2;display.update([{...group,ready:false}]);close(world(display.surface(a)),before);
    cutter.position.x=.2;display.update([{...group,ready:false}]);close(world(display.surface(a)),before.clone().add(new THREE.Vector3(.2,0,0)));display.dispose();
  }
});

test('render suppression restores layers even on failure and clipboard clones remain visible',()=>{
  const a=model(),objects=[a],display=setup(objects);display.update([{members:objects,ready:true}]);
  assert.equal(a.layers.mask,1);const copy=a.clone(false);assert.equal(copy.layers.mask,1);
  assert.throws(()=>display.render(()=>{assert.equal(a.layers.mask,0);assert.equal(display.surface(a).layers.mask,1);throw Error('render failed');}),/render failed/);
  assert.equal(a.layers.mask,1);objects.push(copy);display.update([{members:objects,ready:true}]);assert.equal(display.surface(copy).layers.mask,1);display.dispose();
});

test('display proxies preserve conservative affine bounds for picking and frustum culling',()=>{
  const a=model();a.geometry=new THREE.SphereGeometry(1,64,32);a.matrixAutoUpdate=false;
  a.matrix.set(1,1.5,0,0,0,1,0,0,0,0,1,0,0,0,0,1);a.matrixWorldNeedsUpdate=true;
  const display=setup([a]);display.update([{members:[a],ready:true}]);
  const ray=new THREE.Raycaster(new THREE.Vector3(1.75,.875,3),new THREE.Vector3(0,0,-1));assert(ray.intersectObject(display.surface(a)).length>0);
  const frustum=new THREE.Frustum(new THREE.Plane(new THREE.Vector3(2,1,0).normalize(),-1.9),...Array.from({length:5},()=>new THREE.Plane(new THREE.Vector3(1,0,0),100)));
  assert(frustum.intersectsObject(display.surface(a)));display.dispose();
});

test('buried additive guides remain selectable separately from empty display surfaces',async()=>{
  const { setupSDFGuide, disposeSDFGuide }=await load('sdf-guide');const { createSelection }=await load('selection');
  const a=model('sdf-cube');a.geometry=sdfSeed();const objects=[a],display=setup(objects);
  const events=new Map(),canvas={dataset:{},clientWidth:600,clientHeight:600,setAttribute(){},addEventListener(n,f){events.set(n,f);},getBoundingClientRect(){return {left:0,top:0,width:600,height:600};}};
  setupSDFGuide(a,canvas);display.update([{members:objects,ready:true}]);
  const camera=new THREE.PerspectiveCamera(50,1,.1,100);camera.position.z=5;camera.updateMatrixWorld();let selected=[];
  const selection=createSelection(objects,canvas,()=>camera,meshes=>selected=meshes,()=>false,()=>false,()=>false,()=>{},display);
  const point=new THREE.Vector3(1/Math.sqrt(3),0,1/Math.sqrt(3)).project(camera);
  const event={pointerId:1,button:0,clientX:(point.x+1)*300,clientY:(1-point.y)*300};events.get('pointerdown')(event);events.get('pointerup')(event);
  assert.equal(selected[0],a);selection.release(a);disposeSDFGuide(a);display.dispose();
});

test('cutter deformation frames also constrain common-transform presentation',()=>{
  const a=model(),cutter=model(),field=model('field'),objects=[a,cutter,field];
  const display=setup(objects,mesh=>mesh===cutter?[field]:[]),group={members:[a],dependencies:[a,cutter],ready:true};
  display.update([group]);const before=world(display.surface(a));a.position.x=cutter.position.x=.3;
  display.update([{...group,ready:false}]);close(world(display.surface(a)),before);
  field.position.x=.3;display.update([{...group,ready:false}]);close(world(display.surface(a)),before.clone().add(new THREE.Vector3(.3,0,0)));display.dispose();
});

test('point and surface snapping query frozen displayed coordinates and exclude moving model identities',async()=>{
  const previous=globalThis.document;
  const element=()=>({style:{},setAttribute(){},append(){},after(){},getBoundingClientRect(){return {left:0,top:0};}});
  globalThis.document={createElement:element,querySelector:()=>null};
  try{
    const { createSnapping }=await load('snapping');const a=model(),b=model(),objects=[a,b],display=setup(objects);b.position.x=4;
    display.update([{members:objects,ready:true}]);a.position.x=2;display.update([{members:objects,ready:false}]);
    const canvas={parentElement:element(),getBoundingClientRect(){return {left:0,top:0,width:600,height:600};}},camera=new THREE.PerspectiveCamera(45,1,.01,100);camera.position.z=1;camera.updateMatrixWorld();let moving=[];
    const snap=createSnapping({canvas,getCamera:()=>camera,getObjects:()=>objects,getMoving:()=>moving,getWorkplane:()=>({position:new THREE.Vector3(),orientation:new THREE.Quaternion()}),displaySurface:display.surface});
    snap.setEnabled('surface',true);const hit=snap.snap(new THREE.Vector3(9,9,9),{x:300,y:300});close(hit.position,new THREE.Vector3(0,0,.05));
    moving=[a];const miss=snap.snap(new THREE.Vector3(9,9,9),{x:300,y:300});close(miss.position,new THREE.Vector3(9,9,9));
    moving=[];snap.setEnabled('surface',false);snap.setEnabled('point',true);const corner=world(display.surface(a)),screen=corner.clone().project(camera);
    close(snap.snap(new THREE.Vector3(),{x:(screen.x+1)*300,y:(1-screen.y)*300}).position,corner);display.dispose();
  }finally{globalThis.document=previous;}
});

// An Undo makes the scene's objects anew, each under the id it had, and the mesher begins again with nothing. Its first evaluation
// leaves to the GPU all that the GPU drew before, and gives out for the rest what stands in until it is meshed. (Wrong versions
// seen to fail here: what stands in put in the place of a surface on show, or kept as if it had been made; kept out also where the
// GPU had drawn the shape, or where an import was all that had shown it; what the GPU drew over taken for what was seen; the
// surfaces still known by the objects before the Undo, so that a click found those; the frames of a surface known by them, so
// that it stayed behind when all was moved; a surface left in the scene for an object that is gone.)
test('over an Undo a surface on show stays until its shape is meshed again, and is the new object\'s; one the GPU drew over does not',()=>{
  const captured=(geometry,meshes,more={})=>new Map(meshes.map(mesh=>{mesh.updateMatrixWorld(true); return [mesh,{geometry:geometry(mesh),pose:mesh.matrixWorld.clone(),frames:new Map(frames(mesh,meshes).map(frame=>[frame,frame.matrixWorld.clone()])),...more}];}));
  // (What a surface was made with: the second one with the shape that goes, the first without it.)
  const frames=(mesh,meshes)=>mesh===shown?meshes.filter(frame=>frame!==gone):meshes;
  const again=mesh=>{const now=model(); now.uuid=mesh.uuid; now.position.copy(mesh.position); return now;};
  const shown=model(),drawn=model(),gone=model(),objects=[shown,drawn,gone],scene=new THREE.Scene(); scene.add(...objects); const display=createDisplaySnapshots(scene,objects);
  const made=new Map(objects.map(mesh=>[mesh,new THREE.BoxGeometry(.3,.3,.3)])),released=new Set(); for (const [mesh,geometry] of made) geometry.addEventListener('dispose',()=>released.add(mesh));
  display.update([{members:[...objects],ready:false,captured:captured(mesh=>made.get(mesh),objects)}]); display.render(()=>{},[drawn]); for (const geometry of made.values()) retireGeometry(geometry); assert.equal(released.size,0);
  const [one,two]=[again(shown),again(drawn)]; scene.remove(...objects); scene.add(one,two); objects.splice(0,3,one,two); display.renew();
  assert.equal(display.snapshotCount,2); assert.deepEqual([...released],[gone]); assert.equal(scene.children.length,4); assert.equal(display.model(display.surface(one)),one); assert.equal(display.surface(one).geometry,made.get(shown));
  // Nothing told of them yet, and moved whole: the first goes along; the second, made with a shape that is gone, waits.
  for (const mesh of objects) mesh.position.y=2; display.update([{members:[one],ready:false},{members:[two],ready:false}]); close(world(display.surface(one)),new THREE.Vector3(.15,2.15,.15)); close(world(display.surface(two)),new THREE.Vector3(.15,.15,.15));
  const stands=new Map(objects.map(mesh=>[mesh,new THREE.BoxGeometry(.5,.5,.5)])); display.update([{members:[...objects],ready:false,captured:captured(mesh=>stands.get(mesh),objects,{unmade:true})}]);
  assert.equal(display.surface(one).geometry,made.get(shown),'on show, it stays'); assert.equal(display.surface(two).geometry,stands.get(two),'drawn over, it does not'); assert.deepEqual([...released],[gone,drawn]);
  // (Nor does what only stands in, which makes way for the next that does, nor an import that a new shape was shown with first.)
  const added=model(); scene.add(added); objects.push(added); display.update([{members:[...objects],ready:false}]); assert.equal(display.surface(added).geometry,added.geometry); display.render(()=>{});
  const others=new Map(objects.map(mesh=>[mesh,new THREE.BoxGeometry(.6,.6,.6)])); display.update([{members:[...objects],ready:false,captured:captured(mesh=>others.get(mesh),objects,{unmade:true})}]);
  assert.deepEqual(objects.map(mesh=>display.surface(mesh).geometry===others.get(mesh)),[false,true,true]); assert.equal(display.surface(one).geometry,made.get(shown)); scene.remove(added); objects.pop();
  // Meshed again, or without a form of its own after all (a Cage whose form is cut away or not to be made), it is what was made.
  const anew=new Map(objects.map(mesh=>[mesh,new THREE.BufferGeometry()])); display.update([{members:[...objects],ready:false,captured:captured(mesh=>anew.get(mesh),objects)}]);
  assert.deepEqual(objects.map(mesh=>display.surface(mesh).geometry===anew.get(mesh)),[true,true]); assert.deepEqual([...released],[gone,drawn,shown]); display.dispose();
});
