import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
const {createProgressiveSDF}=await load('progressive-sdf');
const {createSDFWorkerQueue}=await load('sdf-worker-queue');
const {createModifiers}=await load('modifiers');
const {createDisplaySnapshots}=await load('display-snapshots');
const {sdfSeed}=await load('sdf');
const tick=async()=>{for(let i=0;i<24;i++)await Promise.resolve();};
const model=(kind='sdf-sphere')=>{const mesh=new THREE.Mesh(sdfSeed());mesh.userData={kind,sdf:{blend:.25,operation:'union'}};return mesh;};
const buffers=job=>job.objects.map(object=>({id:object.id,limited:false,index:new Uint16Array([0,1,2]),vertices:new Float32Array([0,0,0,0,0,1,.1,0,0,0,0,1,0,.1,0,0,0,1])}));
function deferred(){const requests=[];return {requests,run(job,key){return new Promise((resolve,reject)=>requests.push({job,key,resolve,reject}));},cancel(){}};}
function setup(objects,runner){const scene=new THREE.Scene();scene.add(...objects);const sdf=createProgressiveSDF({},objects,()=>{},runner,()=>{}),mods=createModifiers(objects,()=>{},sdf.geometry,sdf.sharedEvaluation),display=createDisplaySnapshots(scene,objects,mods.frames);return {sdf,mods,display,update(drag=true){sdf.update(drag);mods.update();display.update(sdf.displayGroups);},dispose(){sdf.dispose();display.dispose();mods.dispose();}};}
const world=(mesh,i=0)=>new THREE.Vector3().fromBufferAttribute(mesh.geometry.getAttribute('position'),i).applyMatrix4(mesh.matrixWorld);

test('continuous 16ms input with 40ms jobs publishes increasing captured revisions before release and converges exactly',async t=>{
 let now=0,events=[],dispatches=0,workers=0;
 class Worker{postMessage(message){if(message.type==='init')events.push({at:now,run:()=>this.onmessage({data:{type:'ready'}})});else{dispatches++;events.push({at:now+40,run:()=>this.onmessage({data:{type:'result',id:message.id,buffers:buffers(message.job)}})});}}terminate(){events=[];}}
 const runner=createSDFWorkerQueue(new Uint8Array([1]),()=>{workers++;return new Worker();},()=>{});
 const a=model(),b=model(),system=setup([a,b],runner);b.position.x=.5;
 async function advance(end){while(events.some(e=>e.at<=end)){events.sort((a,b)=>a.at-b.at);const event=events.shift();now=event.at;event.run();await tick();}now=end;}
 const revisions=[],positions=[];let maxPending=0;
 for(let i=0;i<60;i++){await advance(i*16);a.position.x=i*.002;system.update();maxPending=Math.max(maxPending,system.sdf.pendingInputs);const revision=system.sdf.publishedRevision;if(revision&&revisions.at(-1)!==revision){revisions.push(revision);positions.push(world(system.display.surface(a)).x);}}
 assert(revisions.length>10);assert(revisions.every((n,i)=>i===0||n>revisions[i-1]));assert(positions.every((n,i)=>i===0||n>=positions[i-1]));assert(maxPending<=2);assert.equal(workers,1);assert(dispatches<35);
 const waiting=system.sdf.whenIdle();for(let i=0;i<20&&events.length;i++)await advance(Math.max(...events.map(e=>e.at)));await waiting;system.update(false);
 assert(Math.abs(world(system.display.surface(a)).x-a.position.x)<1e-7);assert.equal(system.sdf.pendingInputs,0);t.diagnostic(JSON.stringify({duringDragPublications:revisions.length,dispatches,workers,maxPending,lastPublished:system.sdf.publishedRevision}));system.dispose();runner.dispose();
});

test('captured modifiers and linked instances do not use a newer live pose or dispose live materials',async()=>{
 const a=model(),b=model(),radial=model('radial'),instance=model('instance');radial.userData.radial={count:2,radius:0};a.userData.parentId=radial.uuid;b.userData.parentId=radial.uuid;instance.userData.parentId=a.uuid;
 a.position.x=1;b.position.x=1.5;instance.position.x=5;const objects=[radial,a,b,instance],runner=deferred(),system=setup(objects,runner);system.mods.update();let materialDisposals=0;objects.forEach(m=>m.material.addEventListener('dispose',()=>materialDisposals++));
 system.update();const first=runner.requests[0];a.position.x=1.1;radial.userData.radial.count=3;system.update();first.resolve(buffers(first.job));await tick();system.update();
 const shown=system.display.surface(a);assert.equal(shown.geometry.getAttribute('position').count,6);assert(Math.abs(world(shown).x-1)<1e-7);assert(Math.abs(world(shown,3).x+1)<1e-7);
 assert.equal(system.display.surface(instance).geometry.getAttribute('position').count,6);assert.equal(materialDisposals,0);
 const last=runner.requests.at(-1);last.resolve(buffers(last.job));await tick();system.update();assert.equal(system.display.surface(a).geometry.getAttribute('position').count,9);assert.equal(materialDisposals,0);system.dispose();assert.equal(materialDisposals,0);
});

test('explicit cancel, deletion and same-UUID scene replacement fence late completions by epoch',async()=>{
 const a=model(),b=model(),objects=[a,b],runner=deferred(),system=setup(objects,runner);
 system.update();const obsolete=runner.requests[0];system.sdf.invalidate();objects.splice(0,1);system.update();const afterDelete=runner.requests.at(-1);
 obsolete.resolve(buffers(obsolete.job));await tick();system.update();assert.equal(system.sdf.publishedRevision,0);assert.equal(system.sdf.geometry(a),undefined);
 const replacement=model();replacement.uuid=b.uuid;objects.splice(0,1,replacement);system.update();const current=runner.requests.at(-1);
 afterDelete.resolve(buffers(afterDelete.job));await tick();assert.equal(system.sdf.publishedRevision,0);
 current.resolve(buffers(current.job));await tick();system.update();assert(system.sdf.geometry(replacement));assert.equal(system.sdf.geometry(b),undefined);assert.equal(system.display.model(system.display.surface(replacement)),replacement);system.dispose();
});

test('failure retains completed surfaces, pending latest motion recovers, and retry is explicit at rest',async()=>{
 const a=model(),b=model(),runner=deferred(),system=setup([a,b],runner);
 system.update(false);runner.requests[0].resolve(buffers(runner.requests[0].job));await tick();system.update(false);const first=system.display.surface(a).geometry;
 a.position.x=.1;system.update(false);runner.requests.at(-1).reject(Error('failed'));await tick();await assert.rejects(system.sdf.whenIdle(),/failed/);assert.equal(system.display.surface(a).geometry,first);
 const count=runner.requests.length;system.update(false);assert.equal(runner.requests.length,count);
 system.sdf.retry();system.update(false);runner.requests.at(-1).resolve(buffers(runner.requests.at(-1).job));await system.sdf.whenIdle();system.update(false);assert.notEqual(system.display.surface(a).geometry,first);system.dispose();
});

test('split components finish together while the latest rejoin queues, without resurrecting split results',async()=>{
 const a=model(),b=model(),runner=deferred(),system=setup([a,b],runner);b.position.x=.5;
 system.update();runner.requests[0].resolve(buffers(runner.requests[0].job));await tick();system.update();const original=system.sdf.publishedRevision;
 b.position.x=10;system.update();const split=runner.requests.slice(1);assert.equal(split.length,2);
 b.position.x=.6;system.update();split[0].resolve(buffers(split[0].job));await tick();system.update();assert.equal(system.sdf.publishedRevision,original);
 split[1].resolve(buffers(split[1].job));await tick();system.update();const splitRevision=system.sdf.publishedRevision;assert(splitRevision>original);assert.equal(world(system.display.surface(b)).x,10);
 const rejoin=runner.requests.at(-1);assert.equal(rejoin.job.objects.length,2);rejoin.resolve(buffers(rejoin.job));await tick();system.update();assert(system.sdf.publishedRevision>splitRevision);assert(Math.abs(world(system.display.surface(b)).x-.6)<1e-7);system.dispose();
});

test('returning to the active input drains the coalesced snapshot without extra work',async()=>{
 const a=model(),runner=deferred(),system=setup([a],runner);system.update(false);
 a.position.x=1;system.update(false);a.position.x=0;system.update(false);assert.equal(system.sdf.pendingInputs,2);
 runner.requests[0].resolve(buffers(runner.requests[0].job));await system.sdf.whenIdle();system.update(false);
 assert.equal(runner.requests.length,1);assert.equal(system.sdf.pendingInputs,0);system.dispose();
});

test('captured source pins release after cancellation and disposal, including late successful results',async()=>{
 const a=model(),runner=deferred(),system=setup([a],runner),{retireGeometry}=await load('geometry-leases');
 const source=a.geometry;let releases=0;source.addEventListener('dispose',()=>releases++);
 system.update();retireGeometry(source);a.position.x=.1;system.update();assert.equal(releases,0);
 system.sdf.invalidate();assert.equal(releases,0);system.display.dispose();assert.equal(releases,1);const pending=runner.requests[0];pending.resolve(buffers(pending.job));await tick();assert.equal(system.sdf.publishedRevision,0);system.dispose();
});

 test('completion notifies UI once even without another input change',async()=>{
 const a=model(),runner=deferred(),system=setup([a],runner);system.update(false);assert.equal(system.sdf.update(false),false);
 runner.requests[0].resolve(buffers(runner.requests[0].job));await tick();assert.equal(system.sdf.update(false),true);assert.equal(system.sdf.update(false),false);system.dispose();
 });

test('repeated revisions release superseded output buffers and retain one displayed revision',async t=>{
 const a=model(),b=model(),runner=deferred(),system=setup([a,b],runner);b.position.x=.5;
 const tracked=new Map();let peak=0,total=0;
 for(let i=0;i<60;i++){
  a.position.x=i*.001;system.update(false);
  const request=runner.requests.at(-1);request.resolve(buffers(request.job));await tick();system.update(false);
  for(const mesh of [a,b]){
   const geometry=system.display.surface(mesh).geometry;
   if(!tracked.has(geometry)){
    const arrays=new Set([...Object.values(geometry.attributes).map(attribute=>attribute.array.buffer),geometry.index.array.buffer]);
    const bytes=[...arrays].reduce((sum,array)=>sum+array.byteLength,0);tracked.set(geometry,bytes);total++;
    geometry.addEventListener('dispose',()=>tracked.delete(geometry));
   }
  }
  peak=Math.max(peak,[...tracked.values()].reduce((sum,bytes)=>sum+bytes,0));
  assert.equal(tracked.size,2);assert.equal(system.sdf.pendingInputs,0);
 }
 system.dispose();assert.equal(tracked.size,0);t.diagnostic(JSON.stringify({revisions:60,observedOutputs:total,peakPublishedBytes:peak,retainedAfterDispose:tracked.size}));
});

test('unchanged disconnected groups reuse their completed mesh while another group moves',async()=>{
 const a=model(),b=model(),runner=deferred(),system=setup([a,b],runner);b.position.x=10;
 system.update(false);assert.equal(runner.requests.length,2);for(const request of runner.requests)request.resolve(buffers(request.job));await tick();system.update(false);
 const stable=system.display.surface(b).geometry;a.position.x=.1;system.update(false);assert.equal(runner.requests.length,3);assert.equal(runner.requests.at(-1).job.objects[0].id,a.uuid);
 runner.requests.at(-1).resolve(buffers(runner.requests.at(-1).job));await tick();system.update(false);assert.equal(system.display.surface(b).geometry,stable);system.dispose();
});

test('modifier target changes evaluate newly included geometry without another graph mutation',()=>{
 const a=model(),b=model(),ga=new THREE.BoxGeometry(),gb=new THREE.SphereGeometry();const mods=createModifiers([a,b],()=>{},mesh=>mesh===a?ga:gb);
 mods.update([a]);assert.equal(a.geometry,ga);assert.notEqual(b.geometry,gb);mods.update([b]);assert.equal(b.geometry,gb);mods.dispose();ga.dispose();gb.dispose();
});

test('shared current output avoids duplicate radial buffers and keeps source definitions immutable',async()=>{
 const a=model(),radial=model('radial');radial.userData.radial={count:8,radius:0};a.userData.parentId=radial.uuid;
 const runner=deferred(),system=setup([radial,a],runner),source=a.geometry;system.update(false);
 runner.requests[0].resolve(buffers(runner.requests[0].job));await tick();system.update(false);
 assert.equal(a.geometry,system.display.surface(a).geometry);assert.equal(a.geometry,system.sdf.sharedEvaluation(a).output);
 const {sourceGeometry}=await load('modifiers');assert.equal(sourceGeometry(a),source);
 const held=a.geometry;let disposed=0;held.addEventListener('dispose',()=>disposed++);
 for(let i=0;i<20;i++){a.position.x+=.01;system.update();assert.equal(a.geometry,held);}
 assert.equal(disposed,0);system.dispose();assert.equal(disposed,1);
});

test('Drop to Floor and cage bounds wait for the exact post-drag geometry before a single mutation',async()=>{
 const {dropToFloor}=await load('floor');const a=model(),runner=deferred(),system=setup([a],runner);
 a.position.y=5;system.update();a.position.y=7;system.update();let commits=0,bounds;
 const command=system.sdf.withCurrent(()=>{system.mods.update();bounds=new THREE.Box3().setFromObject(a);assert.equal(bounds.min.y,7);dropToFloor([[a]],{position:new THREE.Vector3(),orientation:new THREE.Quaternion()},[a]);commits++;});
 assert.equal(commits,0);runner.requests[0].resolve(buffers(runner.requests[0].job));await tick();assert.equal(commits,0);
 runner.requests.at(-1).resolve(buffers(runner.requests.at(-1).job));await command;
 assert.equal(commits,1);assert.equal(a.position.y,0);assert(bounds.max.y>bounds.min.y);system.dispose();
});

for(const reason of ['abort','invalidate','delete','replace','edit','failure'])test(`current geometry command cannot mutate after ${reason}`,async()=>{
 const a=model(),objects=[a],runner=deferred(),system=setup(objects,runner),controller=new AbortController();let mutations=0;
 const command=system.sdf.withCurrent(()=>{mutations++;},controller.signal);const rejected=assert.rejects(command);
 if(reason==='abort')controller.abort();
 else if(reason==='invalidate')system.sdf.invalidate();
 else if(reason==='delete'){objects.length=0;system.update(false);}
 else if(reason==='replace'){const replacement=model();replacement.uuid=a.uuid;objects[0]=replacement;system.update(false);}
 else if(reason==='edit'){a.position.x=2;system.update(false);}
 if(reason==='failure')runner.requests[0].reject(Error('worker failed'));
 else {runner.requests[0].resolve(buffers(runner.requests[0].job));await tick();if(runner.requests.length>1)runner.requests.at(-1).resolve(buffers(runner.requests.at(-1).job));}
 await rejected;assert.equal(mutations,0);system.dispose();
});

test('current command invalidates on an edit round trip and line-cut guards reject a newer scene',async()=>{
 const a=model(),runner=deferred(),system=setup([a],runner);let mutations=0;
 const command=system.sdf.withCurrent(()=>mutations++);const rejected=assert.rejects(command);
 a.position.x=1;system.update(false);a.position.x=0;system.update(false);
 runner.requests[0].resolve(buffers(runner.requests[0].job));await rejected;assert.equal(mutations,0);
 const guard=system.sdf.currentGuard();assert.equal(guard(),true);a.position.x=2;assert.equal(guard(),false);system.dispose();
});

test('failed command creates no edit and explicit retry permits a fresh exact command',async()=>{
 const a=model(),runner=deferred(),system=setup([a],runner);let commits=0;
 const failed=system.sdf.withCurrent(()=>commits++),rejected=assert.rejects(failed);runner.requests[0].reject(Error('failed'));await rejected;assert.equal(commits,0);
 system.sdf.retry();const retried=system.sdf.withCurrent(()=>commits++);runner.requests.at(-1).resolve(buffers(runner.requests.at(-1).job));await retried;assert.equal(commits,1);system.dispose();
});

test('explicit hidden edited SDF targets obtain current geometry for alignment and cage measurements',async()=>{
 const a=model(),b=model(),runner=deferred(),system=setup([a,b],runner);a.visible=false;a.userData.hidden=true;b.position.x=10;a.scale.setScalar(2);
 let measured=false;const command=system.sdf.withCurrent(()=>{system.mods.update();assert.equal(a.geometry.getAttribute('position').count,3);const bounds=new THREE.Box3().setFromObject(a);assert(Math.abs(bounds.max.x-.2)<1e-7);measured=true;},undefined,[a]);
 assert(runner.requests.some(request=>request.job.objects.some(object=>object.id===a.uuid)));
 for(const request of runner.requests)request.resolve(buffers(request.job));await command;assert(measured);assert.equal(a.visible,false);assert.equal(a.userData.hidden,true);system.dispose();
});

test('same-buffer shared publication refreshes evaluation metadata without reallocating or disposing',async()=>{
 const {evaluatedGeometry}=await load('modifiers');const a=model(),modifier=model('radial'),output=new THREE.BoxGeometry();let disposed=0;output.addEventListener('dispose',()=>disposed++);
 let supplied={source:a.geometry,output,owned:false,applied:new Set(),key:'first',frames:[],arrays:[]};
 const mods=createModifiers([a,modifier],()=>{},()=>undefined,mesh=>mesh===a?supplied:undefined);mods.update();
 supplied={...supplied,key:'second',frames:[modifier]};mods.update();assert.equal(evaluatedGeometry(a).key,'second');assert.deepEqual(mods.frames(a),[modifier]);assert.equal(a.geometry,output);assert.equal(disposed,0);
 mods.dispose();assert.equal(disposed,0);output.dispose();
});

test('marquee candidates retain model identities and the displayed pose during pending connected movement',async()=>{
 const a=model(),b=model(),runner=deferred(),system=setup([a,b],runner);b.position.x=.5;system.update(false);
 runner.requests[0].resolve(buffers(runner.requests[0].job));await tick();system.update(false);a.position.x=.2;system.update(false);
 const candidate=system.display.selectionCandidate(a);assert.equal(candidate.id,a.uuid);assert.equal(candidate.position.x,0);assert.equal(candidate.bounds.min.x,0);assert.equal(a.position.x,.2);system.dispose();
});

test('marquee candidates preserve the live selectable cage of a buried empty SDF',async()=>{
 const {setupSDFGuide,disposeSDFGuide}=await load('sdf-guide');const a=model('sdf-cube'),b=model(),scene=new THREE.Scene();scene.add(a,b);setupSDFGuide(a,{clientHeight:600});
 const display=createDisplaySnapshots(scene,[a,b]);display.update([{members:[a,b],ready:true}]);a.position.x=2;display.update([{members:[a,b],ready:false}]);
 const candidate=display.selectionCandidate(a);assert.equal(candidate.id,a.uuid);assert.equal(candidate.position.x,2);assert.equal(candidate.bounds.isEmpty(),false);assert(candidate.bounds.min.x>0);
 display.dispose();disposeSDFGuide(a);
});

test('worker decode failure releases a waiting geometry command and explicit retry commits once', async () => {
 const workers=[];
 class Worker {messages=[];postMessage(message){this.messages.push(message);}terminate(){}emit(data){this.onmessage?.({data});}}
 const runner=createSDFWorkerQueue(new Uint8Array([1]),()=>{const worker=new Worker();workers.push(worker);return worker;},()=>{});
 const a=model(),system=setup([a],runner);let mutations=0;
 const command=system.sdf.withCurrent(()=>mutations++);const rejected=assert.rejects(command,/decode/);
 workers[0].emit({type:'ready'});workers[0].onmessageerror({});await rejected;
 assert.equal(mutations,0);assert.equal(system.sdf.busy,false);
 system.sdf.retry();const retry=system.sdf.withCurrent(()=>mutations++);
 workers[1].emit({type:'ready'});const request=workers[1].messages.at(-1);
 workers[1].emit({type:'result',id:request.id,buffers:buffers(request.job)});await retry;
 assert.equal(mutations,1);system.dispose();runner.dispose();
});

test('200 edits across 20 resets settle commands and release displayed outputs through mixed failures', { timeout: 15000 }, async t => {
  const tracked = new Map(); let peakBytes = 0, peakOutputs = 0, observed = 0, createdWorkers = 0, terminatedWorkers = 0;
  let commands = 0, settled = 0, mutations = 0, maxPending = 0;
  const watch = system => {
    for (const mesh of system.objects) {
      const geometry = system.display.surface(mesh)?.geometry;
      if (!geometry || tracked.has(geometry) || !geometry.getAttribute('position')?.count) continue;
      const arrays = new Set(Object.values(geometry.attributes).map(attribute => attribute.isInterleavedBufferAttribute ? attribute.data.array.buffer : attribute.array.buffer));
      if (geometry.index) arrays.add(geometry.index.array.buffer);
      tracked.set(geometry, [...arrays].reduce((sum, array) => sum + array.byteLength, 0)); observed++;
      geometry.addEventListener('dispose', () => tracked.delete(geometry));
    }
    peakOutputs = Math.max(peakOutputs, tracked.size);
    peakBytes = Math.max(peakBytes, [...tracked.values()].reduce((a, b) => a + b, 0));
    maxPending = Math.max(maxPending, system.sdf.pendingInputs);
  };
  for (let reset = 0; reset < 20; reset++) {
    const workers = []; let fault;
    class Worker {
      messages = []; terminated = false;
      postMessage(message) { this.messages.push(message); }
      terminate() { if (!this.terminated) terminatedWorkers++; this.terminated = true; }
      emit(data) { this.onmessage?.({ data }); }
    }
    const runner = createSDFWorkerQueue(new Uint8Array([1]), () => { const worker = new Worker(); workers.push(worker); createdWorkers++; return worker; }, () => {});
    const a = model(), b = model(); b.position.x = .5;
    const system = setup([a, b], runner); system.objects = [a, b];
    async function drain() {
      for (let step = 0; step < 100; step++) {
        for (const worker of workers) {
          const message = worker.messages.shift(); if (!message) continue;
          if (message.type === 'init') worker.emit({ type: 'ready' });
          else {
            const result = buffers(message.job), mode = worker.terminated ? undefined : fault;
            if (!worker.terminated) fault = undefined;
            if (mode === 'protocol') worker.emit(null);
            else { if (mode === 'batch') result.pop(); worker.emit({ type: 'result', id: message.id, buffers: result }); }
          }
        }
        await tick(); system.update(false); watch(system);
        if (!system.sdf.pendingInputs && workers.every(worker => !worker.messages.length)) return;
      }
      assert.fail('bounded drain did not settle');
    }
    function command(signal) {
      commands++;
      return system.sdf.withCurrent(() => { mutations++; }, signal).then(() => { settled++; return true; }, () => { settled++; return false; });
    }
    for (let edit = 0; edit < 10; edit++) {
      a.position.x = edit * .01; system.update(false); watch(system);
      const controller = new AbortController();
      if (edit === 2) fault = 'batch';
      if (edit === 4) fault = 'protocol';
      const pending = command(controller.signal), before = mutations;
      if (edit === 6) controller.abort();
      if (edit === 8) { system.sdf.invalidate(); a.position.x += .001; system.update(false); }
      await drain(); const success = await pending;
      if ([2, 4, 6, 8].includes(edit)) {
        assert.equal(success, false); assert.equal(mutations, before);
        system.sdf.retry(); const retry = command(); await drain(); assert.equal(await retry, true);
      } else assert.equal(success, true);
      assert.equal(system.sdf.pendingInputs, 0); assert.equal(tracked.size, 2);
    }
    // Dispose with work and a geometry command outstanding, then deliver late messages.
    a.position.x += 1; system.update(false); const abandoned = command();
    system.dispose(); runner.dispose();
    for (const worker of workers) worker.emit(null);
    assert.equal(await abandoned, false); assert.equal(tracked.size, 0);
    for (const mesh of [a, b]) { mesh.geometry.dispose(); mesh.material.dispose(); }
  }
  assert.equal(commands, settled); assert.equal(mutations, 200); assert.equal(createdWorkers, terminatedWorkers);
  assert(maxPending <= 2); assert(peakOutputs <= 4);
  t.diagnostic(JSON.stringify({ edits: 200, resets: 20, commands, settled, mutations, createdWorkers, terminatedWorkers, maxPending, observedOutputs: observed, peakObservedOutputBytes: peakBytes, peakOutputs, retainedAfterDisposal: tracked.size }));
});

test('a drag that begins while a settled result is being made starts at once, without waiting for it',async()=>{
 const a=model(),runner=deferred(),system=setup([a],runner);
 system.update(false);const settled=runner.requests[0];assert.equal(settled.job.interactive,undefined);
 a.position.x=.2;system.update(true);
 assert.equal(runner.requests.length,2,'The drag job is requested before the settled job finishes.');
 const drag=runner.requests[1];assert(drag.job.interactive>0);
 // The queue rejects the superseded settled job; the drag result publishes.
 settled.reject(Object.assign(Error('Superseded SDF rebuild'),{name:'AbortError'}));
 drag.resolve(buffers(drag.job));await tick();system.update(true);
 assert(Math.abs(world(system.display.surface(a)).x-.2)<1e-7);
 // Letting go settles the final pose as usual.
 system.update(false);const final=runner.requests.at(-1);assert.equal(final.job.interactive,undefined);
 final.resolve(buffers(final.job));await system.sdf.whenIdle();system.update(false);
 assert.equal(system.sdf.pendingInputs,0);assert(Math.abs(world(system.display.surface(a)).x-.2)<1e-7);system.dispose();
});

test('a hold (the GPU drag preview drawing what changes) starts no drag meshing; the release meshes as usual',async()=>{
 const a=model(),b=model(),runner=deferred(),system=setup([a,b],runner);b.position.x=.5;
 system.sdf.update(false);runner.requests[0].resolve(buffers(runner.requests[0].job));await tick();system.update(false);
 const count=runner.requests.length,revision=system.sdf.publishedRevision;
 for(let i=1;i<=5;i++){a.position.x=i*.01;assert.equal(system.sdf.update(true,true),true);}
 assert.equal(runner.requests.length,count,'no drag meshing while held');assert.equal(system.sdf.busy,false);assert.equal(system.sdf.publishedRevision,revision);
 assert.equal(system.sdf.update(false),true);assert.equal(runner.requests.length,count+1,'the release meshes the final pose');
 assert.equal(runner.requests.at(-1).job.interactive,undefined,'at finished quality');
 runner.requests.at(-1).resolve(buffers(runner.requests.at(-1).job));await system.sdf.whenIdle();system.update(false);
 assert(Math.abs(world(system.display.surface(a)).x-.05)<1e-7);system.dispose();
});

test('an update keeps its own copy of the shapes\' settings, while unchanged frames copy nothing', async () => {
  const shape = new THREE.Mesh(sdfSeed(), new THREE.MeshBasicMaterial());
  shape.userData = { kind: 'sdf-sphere', parentId: null, sdf: { blend: .25, operation: 'union', radius: 1 } };
  const runner = deferred(), system = setup([shape], runner);
  system.sdf.update(false);
  // Changed under it before the job is made: the job still has what was asked.
  shape.userData.sdf.radius = 3;
  for (let i = 0; i < 24; i++) await Promise.resolve();
  assert.equal(runner.requests.length, 1);
  assert.equal(runner.requests[0].job.objects[0].parameters.radius, 1);
  // An unchanged frame neither copies nor asks again (src/progressive-sdf.ts update).
  shape.userData.sdf.radius = 1;
  const clone = globalThis.structuredClone; let copies = 0;
  globalThis.structuredClone = value => { copies++; return clone(value); };
  try { system.sdf.update(false); system.sdf.update(false); } finally { globalThis.structuredClone = clone; }
  assert.equal(copies, 0);
  for (const request of runner.requests) request.resolve([]);
  system.dispose();
});

// After a converted mesh's update settles, a drag-quality update of it is made
// in the background and thrown away, to warm the worker's caches (sdf.ts
// warmDrag). One still waiting for the worker when a drag begins is dropped:
// the drag's own update must not wait behind it. (The scene's updates reach
// the worker through this file's revision keys, which did not pass the drop
// on: the warm-up stayed queued, and went first.)
test('a drag goes ahead of a warm-up still waiting for the worker, which is dropped', async () => {
  const workers = [];
  class Worker { messages = []; postMessage(message) { this.messages.push(message); } terminate() { this.terminated = true; } }
  const queue = createSDFWorkerQueue(new Uint8Array([1]), () => { const worker = new Worker(); workers.push(worker); return worker; }, () => {});
  const converted = new THREE.Mesh(new THREE.BoxGeometry());
  converted.userData = { kind: 'sdf-volume', sdf: { blend: 0, operation: 'union' } };
  const system = setup([converted], queue);
  system.update(false);
  workers[0].onmessage({ data: { type: 'ready' } });
  const sent = () => workers[0].messages.filter(message => message.type === 'mesh');
  const answer = message => workers[0].onmessage({ data: { type: 'result', id: message.id, buffers: buffers(message.job) } });
  assert.equal(sent().length, 1);
  // Other work on the same worker (as a converted mesh's grid made for the display, main.ts), queued behind it.
  const other = queue.run({ objects: [] }, 'display:other');
  answer(sent()[0]); await tick();
  assert.equal(sent().length, 2, 'the other work runs; the warm-up waits behind it');
  // A drag begins while the warm-up still waits.
  converted.position.x = .1; system.update(true); await tick();
  answer(sent()[1]); assert.deepEqual(await other, []); await tick();
  const next = sent()[2];
  assert.ok(next, 'the drag\'s update is sent');
  assert.equal(next.job.warm, undefined, 'the drag\'s own update, not the warm-up');
  assert.equal(next.job.objects[0].matrix[12], .1, 'at the dragged pose');
  answer(next); await tick();
  assert.ok(sent().every(message => !message.job.warm), 'the warm-up is never sent');
  system.dispose(); queue.dispose();
});
