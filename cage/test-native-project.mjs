// Compare the new public native project API to the shipped editor, including
// legacy files whose live tangent frames must be recovered from a frozen guide.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {closeSync,mkdtempSync,openSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
const root=fileURLToPath(new URL('.',import.meta.url));
const read=name=>readFileSync(path.join(root,name),'utf8');
const api=vm.runInNewContext(['cage.js','subdivision.js','project-file.js'].map(read).join('\n')+';({Cage,Subdivision,CageProject})');
const {Cage:C,Subdivision:S,CageProject:P}=api;
const bytes=read('index.html').match(/id="kernel-portable"[^>]*>([^<]+)</)[1];
const w=new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(bytes,'base64'))).exports;
C.setKernel(w);S.setKernel(w);
const tmp=mkdtempSync(path.join(tmpdir(),'esper-project-')),file=path.join(tmp,'input.esper');
function output(command,args){
  const name=path.join(tmp,'output'),fd=openSync(name,'w');
  try{execFileSync(command,args,{cwd:root,stdio:['ignore',fd,'inherit']});}finally{closeSync(fd);}
  return readFileSync(name);
}
let executable,editor;
let total=0,checked=0,maxGeometry=0,maxVolume=0,maxNormal=0,words=0;
const workspace={preset:'box',show:true,onSurface:true,material:1,camera:{target:[0,0,0],pitch:.3,yaw:.5,span:3.4}};
const encode=m=>P.write(m,workspace,'face',[],null);
function compare(name,text,{live=false,volume=false,mesh=false,reference=text}={}){
  const model=P.read(reference).model;
  if(live)delete model.frozen;
  const packed=C.pack(model),samples=S.samples(packed),{data,triangles,pairs}=samples;
  writeFileSync(file,text);
  const args=[file,...(live?['--live']:[])];
  const run=(args)=>output(executable,args);
  const rows=run(args);
  if(samples.origin.some(Boolean))assert.deepEqual(JSON.parse(run([...args,'--origin'])),Array.from(samples.origin),name+' world placement');
  const base=10*triangles,tangents=data.subarray(base+2*pairs);
  assert.equal(rows.length,(base+tangents.length)*4,name+' row counts');
  for(let i=0;i<base;i++){
    const error=Math.abs(rows.readFloatLE(i*4)-data[i]);
    if(i%10===0)assert.equal(error,0,name+' owner index');
    assert.ok(error<2e-6,name+' geometry difference at '+i+': '+error);
    maxGeometry=Math.max(maxGeometry,error);
  }
  for(let i=0;i<tangents.length;i++)assert.equal(rows.readUInt32LE(4*(base+i)),tangents[i],name+' tangent word '+i);
  words+=tangents.length;
  if(volume){
    const ptr=w.input_ptr(data.length);
    new Float32Array(w.memory.buffer,ptr,data.length).set(data);
    w.prepare(triangles,pairs,model.blend);
    const count=w.export_in_frame(2,false,...samples.origin);
    const browser=Buffer.from(new Uint8Array(w.memory.buffer,w.export_buffer_ptr(),count)),native=run([...args,'--nrrd']);
    const start=browser.indexOf('\n\n')+2;
    assert.ok(start>2 && browser.subarray(0,start).equals(native.subarray(0,start)),name+' grid metadata');
    assert.equal(native.length,browser.length);
    for(let i=start;i<native.length;i+=4){
      const error=Math.abs(native.readFloatLE(i)-browser.readFloatLE(i));
      assert.ok(error<2e-5,name+' field sample difference '+error);
      maxVolume=Math.max(maxVolume,error);
    }
    if(mesh){
      const count=w.export_in_frame(1,false,...samples.origin);
      const web=Buffer.from(new Uint8Array(w.memory.buffer,w.export_buffer_ptr(),count));
      const glb=run([...args,'--glb']);
      const unpack=b=>{
        const jsonSize=b.readUInt32LE(12),doc=JSON.parse(b.subarray(20,20+jsonSize));
        return [doc,...doc.bufferViews.map(v=>b.subarray(28+jsonSize+(v.byteOffset||0),28+jsonSize+(v.byteOffset||0)+v.byteLength))];
      };
      const [doc,p,n,idx]=unpack(glb),[other,wp,wn,wi]=unpack(web);
      assert.deepEqual(doc,other,name+' GLB layout');
      assert.ok(idx.equals(wi),name+' GLB indices');
      assert.ok(p.length>0 && n.length===p.length && idx.length>0);
      let dp=0,dn=0;
      for(let i=0;i<p.length;i+=4){
        dp=Math.max(dp,Math.abs(p.readFloatLE(i)-wp.readFloatLE(i)));
        dn=Math.max(dn,Math.abs(n.readFloatLE(i)-wn.readFloatLE(i)));
      }
      maxNormal=Math.max(maxNormal,dn);
      assert.ok(dp<2e-6 && dn<1e-4,name+' GLB positions and normals');
    }
  }
  total+=triangles;checked++;
}
try{
  execFileSync('cargo',['build','--locked','--release','--features','project','--examples'],{cwd:root,stdio:'inherit'});
  const metadata=JSON.parse(output('cargo',['metadata','--format-version','1','--no-deps']));
  executable=path.join(metadata.target_directory,'release','examples','project_samples');
  editor=path.join(metadata.target_directory,'release','examples','project_edit');
  compare('legacy frozen reentrant inset',read('review/concave-inset-after.esper'));
  compare('legacy rebound reentrant inset',read('review/concave-inset-after.esper'),{live:true,volume:true});
  // Read a live file written by the native host, then compare the recovered
  // tangent words and guide positions with the browser's original live pose.
  const nativeSave=output(executable,[file,'--save-live']).toString();
  const nativeDoc=JSON.parse(nativeSave),legacy=P.read(read('review/concave-inset-after.esper')).model;
  assert.equal(nativeDoc.model.frozen,undefined);
  assert.deepEqual(nativeDoc.model.detail.tangents,JSON.parse(JSON.stringify(legacy.detail.tangents)));
  compare('native save in browser',nativeSave,{volume:true,mesh:true});
  compare('extruded inherited chart',read('review/concave-inset-extruded.esper'),{volume:true});
  compare('contact',read('test-fixtures/three-closed.esper'),{volume:true});
  const pinch=C.box();
  pinch.freeform=true;
  pinch.creases={'2/6':.75,'3/7':.75};
  for(const id of [3,7])pinch.verts[id][0]=-1.35;
  compare('crossed creased edge',encode(pinch));
  const savedPinch=output(executable,[file,'--save-live']).toString();
  assert.equal(P.read(savedPinch).model.freeform,true);
  compare('native crossover save in browser',savedPinch,{reference:encode(pinch)});
  const reversed=C.box();
  reversed.freeform=true;
  for(const v of reversed.verts)v[0]*=-1;
  compare('fully inverted shell',encode(reversed),{volume:true,mesh:true});
  const shells=C.copy(reversed);
  shells.verts.push(...C.box().verts.map(([x,y,z])=>[x+3,y,z]));
  shells.cells.push(shells.cells[0].map(i=>i+8));
  shells.detail={tangents:{'0/1/2/3':Array.from({length:1536},(_,i)=>i+4096*(i%8))}};
  compare('opposite shell windings and tangent directions',encode(shells));
  const m=C.box(),face=C.topology(m).surface[5],cap=C.inset(m,face,.28);
  compare('fresh single cap frozen',encode(m));compare('fresh single cap live',encode(m),{live:true});
  delete m.frozen;for(const id of cap.ids)m.verts[id][2]+=.48;
  compare('single cap pull',encode(m),{volume:true});
  m.creases[C.key(cap.ids.slice(0,2))]=.76;
  compare('single cap pull and crease',encode(m));
  const foldedCap=C.copy(m);
  foldedCap.freeform=true;
  for(const id of cap.ids.slice(0,2))foldedCap.verts[id][2]-=2.8;
  compare('crossed inset preserving fitted chart',encode(foldedCap));
  // Reopening an older chart with a different dyadic resolution interpolates
  // its residuals and drops incompatible tangent rows exactly as the editor does.
  const dup=C.copy(m),data=dup.detail[C.key(cap.ids)],n=Math.sqrt(data.length/3)-1;
  const coarse=[];for(let y=0;y<=8;y++)for(let x=0;x<=8;x++){
    const offset=3*(y*n/8*(n+1)+x*n/8);coarse.push(...data.slice(offset,offset+3));
  }
  if(n===16)dup.detail[C.key(cap.ids)]=coarse;
  compare('mixed resolution chart',encode(dup));
  function topology(label,start,command,args,fn){
    const nativeInput=typeof start==='string'?start:start.native;
    const browser=P.read(typeof start==='string'?start:start.expected),source=JSON.parse(nativeInput);
    const frozen=S.samples(C.pack(browser.model)).data.slice();
    const [mode,selected,active]=fn(browser.model);
    const expected=P.write(browser.model,browser.workspace,mode,selected,selected[active]);
    writeFileSync(file,nativeInput);
    const native=output(editor,[file,command,...args.map(String)]).toString(),saved=JSON.parse(native);
    assert.deepEqual(saved.workspace,source.workspace,label+' workspace');
    assert.deepEqual(saved.model.cells,JSON.parse(expected).model.cells,label+' cell topology');
    assert.deepEqual(saved.model.creases,JSON.parse(expected).model.creases,label+' remapped creases');
    assert.deepEqual(saved.selected,JSON.parse(expected).selected,label+' selection');
    assert.equal(saved.mode,mode);assert.equal(saved.active,active);
    const live=P.read(native);
    assert.deepEqual(S.samples(C.pack(live.model)).data,frozen,label+' exact previous display');
    compare(label+' frozen',native,{reference:expected});
    compare(label+' live',native,{reference:expected,live:true});
    return {native,expected};
  }
  function cut(label,start,ids,fraction){
    return topology(label,start,'loop',[fraction,...ids],m=>{
      const id=C.split(m,{ids},fraction,w);
      return ['vertex',[{ids:[id]}],0];
    });
  }
  function inset(label,start,faces,fraction,active=0){
    return topology(label,start,'inset',[fraction,active,...faces.flat()],m=>{
      const picked=faces.map(([ci,fi])=>C.topology(m).surface.find(q=>q.ci===ci&&q.fi===fi));
      const caps=C.insetRegion(m,picked,fraction);
      return ['face',caps,active];
    });
  }
  function edited(text){
    const {model,selectedItems,selection,workspace,mode}=P.read(text);
    delete model.frozen;
    for(const id of new Set(selectedItems.flatMap(q=>q.ids)))model.verts[id][2]+=.026;
    return P.write(model,workspace,mode,selectedItems,selection);
  }
  const newProject=output(editor,['box']).toString();
  // Bridge on opposite faces should reopen with the same tunnel in both hosts,
  // including its selected bore walls, signed distance samples and exported mesh.
  function tunnelThroughColumn(label,source,axis){
    const input=P.read(source);
    const ends=C.topology(input.model).surface.filter(face=>Math.floor(face.fi/2)===axis);
    assert.equal(ends.length,2);
    const tunnel=C.bridgeFaces(input.model,ends);
    const reference=P.write(tunnel.model,input.workspace,'face',tunnel.walls,tunnel.walls[0]);
    writeFileSync(file,source);
    const native=output(editor,[file,'bridge',...ends.flatMap(face=>[String(face.ci),String(face.fi)])]).toString();
    assert.deepEqual(JSON.parse(native).selected,JSON.parse(reference).selected,label+' wall selection');
    compare(label,native,{reference,volume:true,mesh:true});
  }
  tunnelThroughColumn('opposite-face tunnel',newProject,2);
  const start=P.read(newProject).model;
  compare('new native box',newProject,{reference:encode(C.box())});
  start.creases['0/1']=.62;
  const firstCut=cut('native first cut',encode(start),[1,0],.42);
  tunnelThroughColumn('tunnel through a creased, loop-cut box',firstCut.native,0);
  const sheared=C.box();
  sheared.verts=sheared.verts.map(([x,y,z])=>[1.13*x+.21*y+.12*z,.92*y+.06*z,1.03*z+.04*x]);
  inset('sheared face tangent quantization',encode(sheared),[[0,5]],.22818378537893297);
  const grid=cut('native second cut on frozen cage',firstCut,[0,2],.54);
  const top=C.topology(P.read(grid.native).model).surface.filter(q=>q.fi===5).slice(0,3).map(q=>[q.ci,q.fi]);
  const region=inset('native reentrant L inset',grid,top,.24,1);
  compare('native reentrant L after control pull',edited(region.native),{reference:edited(region.expected),volume:true});
  const curve=C.curl();curve.creases['8/9']=.45;
  const curlRegion=inset('native curved region inset',encode(curve),[[3,2],[2,2]],.31,1);
  const nested=inset('native single inset of moved curved region',{native:edited(curlRegion.native),expected:edited(curlRegion.expected)},[[3,2]],.3);
  compare('native nested curved inset pulled',edited(nested.native),{reference:edited(nested.expected),volume:true,mesh:true});
  const oldFile=read('review/concave-inset-after.esper');
  // Legacy files store controls, rest controls and panel centers in world space.
  // Patch residuals, rest deltas, frame axes and tangent codes are relative.
  for(const offset of [[2e6,-1e6,5e5],[-5e8,2.5e8,-1.25e8]]){
    const doc=JSON.parse(oldFile),add=p=>p.map((x,i)=>x+offset[i]);
    doc.workspace.camera.target=add(doc.workspace.camera.target);
    doc.model.verts=doc.model.verts.map(add);
    doc.model.frozen.vertices=doc.model.frozen.vertices.map(add);
    for(const d of [doc.model.detail,doc.model.frozen.detail])if(d?.restVertices){
      d.restVertices=d.restVertices.map(add);
      for(const panel of d.panels)if(panel.frame)panel.frame.center=add(panel.frame.center);
    }
    const remote=JSON.stringify(doc);
    compare('distant frozen legacy guide',remote,{volume:true,mesh:true});
    compare('distant legacy tangent rebind',remote,{live:true,volume:true});
  }
  const reopened=P.read(oldFile);
  const rail=C.topology(reopened.model).edges.find(e=>e.ids.every(i=>i<8)).ids;
  cut('legacy frozen inset and native cut',oldFile,rail,.5);
  function extrusion(label,start,faces,distance,active,volume=false){
    const browser=P.read(start),m=browser.model,top=C.topology(m);
    const picked=faces.map(([ci,fi])=>top.surface.find(f=>f.ci===ci&&f.fi===fi));
    function solve(model,frame,d){
      const n=frame.corners.length,c=frame.cells.length,len=6*n+8*c;
      const ptr=w.region_extrude_input(len),input=new Float64Array(w.memory.buffer,ptr,len);
      frame.corners.forEach(({source,dir},i)=>{input.set(model.verts[source],i*6);input.set(dir,i*6+3);});
      frame.cells.forEach((cell,i)=>input.set(cell,n*6+i*8));
      assert.ok(w.region_extrude_at(n,c,d),label+' valid layer');
      const result=new Float64Array(w.memory.buffer,ptr,len);
      return frame.corners.map((_,i)=>Array.from(result.subarray(6*i,6*i+3)));
    }
    const layer=C.beginExtrusion(m,picked,solve);
    if(distance!==null&&distance!==layer.distance){
      const frame=layer.frame,capPositions=solve(m,frame,distance),rest=m.detail?.restVertices?.slice();
      frame.corners.forEach(({source,cap},i)=>{
        m.verts[cap]=capPositions[i];
        if(rest)rest[cap]=C.add(rest[source],C.add(m.verts[cap],m.verts[source],-1));
      });
      if(rest)m.detail=frame.detailAt(distance/layer.initialDistance,rest);
    }
    const expected=P.write(m,browser.workspace,'face',layer.caps,layer.caps[active]);
    writeFileSync(file,start);
    const native=output(editor,[file,'extrude',String(distance??'auto'),String(active),...faces.flat().map(String)]).toString();
    const got=P.read(native),saved=JSON.parse(native),ref=JSON.parse(expected);
    assert.deepEqual(saved.model.cells,ref.model.cells);assert.deepEqual(saved.model.creases,ref.model.creases);
    assert.deepEqual(saved.selected,ref.selected);assert.equal(saved.active,active);assert.ok(!saved.model.frozen);
    assert.deepEqual(saved.workspace,ref.workspace);assert.equal(got.model.verts.length,m.verts.length);
    for(let i=0;i<m.verts.length;i++)for(let a=0;a<3;a++)assert.ok(Math.abs(m.verts[i][a]-got.model.verts[i][a])<2e-12,label+' cap precision');
    compare(label,native,{reference:expected,volume});
    if(m.detail)compare(label+' continued cap edit',edited(native),{reference:edited(expected)});
    return {native,expected};
  }
  extrusion('ordinary precision extrusion',newProject,[[0,5]],.48765432176,0);
  extrusion('disconnected two-face extrusion',newProject,[[0,1],[0,0]],null,1);
  const regionFile=P.read(region.native),sideIds=regionFile.selectedItems.map(f=>[f.ci,f.fi]);
  for(const distance of [null,.16,.83])extrusion('reentrant extrusion '+distance,region.native,sideIds,distance,1,true);
  const curvedFile=P.read(curlRegion.native),curvedSides=curvedFile.selectedItems.map(f=>[f.ci,f.fi]);
  extrusion('curved fitted region extrusion',edited(curlRegion.native),curvedSides,.32,0,true);
  extrusion('fitted creased single panel',encode(m),[[cap.ci,cap.fi]],.44,0);
  // The standalone sampler reproduces the historical binding on this
  // distant inset. A frozen project may contain those words or an intentional
  // variation. Recover only the exact binding that matches its saved pose.
  const branchText=read('test-fixtures/subdivision-saddle.esper');
  const legacyCage=vm.runInNewContext(read('cage.js')+read('subdivision.js')+';Cage');
  function saddleInset(cage){
    const model=JSON.parse(branchText).model;
    cage.inset(model,cage.topology(model).surface.find(f=>f.ci===4&&f.fi===3),.3);
    return model;
  }
  const oldInset=saddleInset(legacyCage),newInset=saddleInset(C);
  const oldWords=JSON.stringify(oldInset.detail.tangents),newWords=JSON.stringify(newInset.detail.tangents);
  assert.notEqual(oldWords,newWords);
  const recovered=P.read(encode(oldInset)).model;
  assert.equal(JSON.stringify(recovered.detail.tangents),newWords);
  assert.equal(JSON.stringify(P.read(encode(recovered)).model.detail.tangents),newWords);
  const firstKey=Object.keys(oldInset.detail.tangents)[0],custom=JSON.parse(JSON.stringify(oldInset));
  custom.detail.tangents[firstKey][0]^=257;
  for(const [label,model] of [['recover the old saddle',oldInset],['keep a custom saddle binding',custom]]){
    const frozen=encode(model),expected=model===oldInset?newInset.detail.tangents:custom.detail.tangents;
    assert.equal(JSON.stringify(P.read(frozen).model.detail.tangents),JSON.stringify(expected));
    compare(label,frozen,{live:true,volume:true,mesh:true});
    const accepted=JSON.parse(output(executable,[file,'--save-live']));
    assert.deepEqual(accepted.model.detail.tangents,JSON.parse(JSON.stringify(expected)));
  }
  const miniature=C.box();miniature.blend=0;
  miniature.verts=miniature.verts.map(p=>p.map((v,i)=>[16,-8,4][i]+v/64));
  const miniatureText=encode(miniature);
  compare('small translated saved cage',miniatureText,{volume:true});
  extrusion('small translated automatic extrusion',miniatureText,[[0,5]],null,0,true);
  console.log(checked+' native project comparisons, '+total+' triangles, '+words+' matching tangent words, max position error '+maxGeometry+', max SDF error '+maxVolume+', max GLB normal difference '+maxNormal);
}finally{rmSync(tmp,{recursive:true,force:true});}
