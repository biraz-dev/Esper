import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=n=>readFileSync(new URL(n,import.meta.url),'utf8');
const {Cage,Subdivision,projectSurfaceCage}=vm.runInNewContext(read('cage.js')+read('subdivision.js')+read('surface-overlay.js')+
  ';({Cage,Subdivision,projectSurfaceCage})',{Path2D:class {moveTo(){} lineTo(){}}});
const html=read('index.html');
for(const tag of ['kernel','kernel-portable']){
  const bytes=Buffer.from(html.match(new RegExp('id="'+tag+'"[^>]*>([^<]+)<'))[1],'base64');
  const w=new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
  Cage.setKernel(w);Subdivision.setKernel(w);
  const arm=Cage.curl(),p=Cage.pack(arm),s=Subdivision.samples(p),ptr=w.input_ptr(s.data.length);
  new Float32Array(w.memory.buffer,ptr,s.data.length).set(s.data);w.prepare(s.triangles,p.contacts.length,arm.blend);
  const yaw=.53,pitch=.37,cols=320,rows=240,span=4,cam=[yaw,pitch,span,0,0,0],pixel=span/rows;
  const r=[Math.cos(yaw),0,-Math.sin(yaw)],f=[Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),Math.cos(yaw)*Math.cos(pitch)],u=Cage.cross(f,r);
  w.render_preview(cols,rows,...cam);
  const old=new Float32Array(w.memory.buffer,w.depth_ptr(),cols*rows).slice(),earlier=[],exact=[];
  let crossings=0;
  for(let y=1;y<rows;y+=4)for(let x=1;x<cols;x+=3){
    const plane=Cage.add(r.map(a=>a*(x+.09-cols/2)*pixel),u,(rows/2-y-.93)*pixel);
    const point=z=>Cage.add(plane,f,z);
    const z=w.pick_depth(...plane,...f);
    if(Number.isFinite(z)){
      crossings++;
      const residual=Math.abs(w.field(...point(z)));
      assert.ok(residual<2e-6,'cursor hit lies on the stored zero set: '+residual);
      exact.push(residual);
      if(Number.isFinite(old[y*cols+x]))earlier.push(Math.abs(w.field(...point(old[y*cols+x]))));
    }
    if(((x+y)%19)===0){
      let last=3,inside=false;
      for(let depth=last-.01;depth>=-3;depth-=.01){
        if(w.field(...point(depth))<0){
          assert.ok(Number.isFinite(z)&&z>=depth-1e-5,'nearest exact hit precedes the first material sample');
          // Well away from a tangency the first sampled entry brackets the returned depth.
          if(z<=last+1e-5)assert.ok(Math.abs(w.field(...point(z)))<2e-6);
          inside=true;break;
        }
        last=depth;
      }
      if(!inside&&Number.isFinite(z))assert.ok(Math.abs(w.field(...point(z)))<2e-6);
    }
  }
  assert.ok(crossings>350&&earlier.length>crossings*.95,'both paths hit the visible arm on most of the same rays: '+crossings);
  const p99=a=>a.sort((a,b)=>a-b)[Math.floor(a.length*.99)];
  console.log(tag+': '+crossings+' surface hits. 99th percentile field residual at cursor '+p99(earlier).toPrecision(3)+' → '+p99(exact).toPrecision(3));
}
// Both clicks land in the same rendered pixel. The chart split at x=41.5
// stays independently selectable on either side, including a small overlap.
const faces=[{ids:[0,1,2,3]},{ids:[1,4,5,2]}],points=[[0,30,0],[41.5,30,0],[41.5,0,0],[0,0,0],[90,30,0],[90,0,0]];
const cage={points,n:1,faces:new Map(faces.map(f=>[Cage.key(f.ids),[f.ids[0],f.ids[1],f.ids[3],f.ids[2]]])),vertices:new Map(),edges:new Map()};
const rect=projectSurfaceCage(cage,{surface:faces,edges:[]},p=>p,{width:90,height:30,cols:9,rows:3,span:1,depth:new Float32Array(27)});
assert.equal(rect.pick('face',41.49,12).item,faces[0],'hover follows the precise pointer across a shared pixel');
assert.equal(rect.pick('face',41.51,12).item,faces[1]);
assert.equal(rect.pick('face',41.49,12,0).item,faces[0]);
assert.equal(rect.pick('face',41.51,12,0).item,faces[1]);
assert.equal(rect.pick('face',41.5,12,-Infinity),null);
assert.equal(rect.pick('face',41.5,12,10),null);
console.log('Subpixel face-border picking and foreground depth occlusion passed.');

// The back half of this edge lies behind a foreground lip. The next row
// of the depth image sees past the lip along the full length of the edge.
const edge={ids:[0,1]},layers=new Float32Array(40*20),edgeCage={
  points:[[2,10,0],[38,10,0]],vertices:new Map(),edges:new Map([['0/1',[0,1]]])
};
layers.fill(1,10*40,11*40);
const clipped=projectSurfaceCage(edgeCage,{surface:[],edges:[edge]},p=>p,{
  cols:40,rows:20,width:40,height:20,span:.2,depth:layers,exactDepth:x=>x<20?0:1
});
const kept=clipped.curves.get('0/1').segments;
assert.equal(kept.length,1);
assert.ok(Math.abs(kept[0].ex-20)<1,'the edge ends at the foreground lip');
assert.equal(clipped.pick('edge',8,10).item,edge);
assert.equal(clipped.pick('edge',35,10),null,'the hidden part cannot be selected through the foreground');

// Both projected strokes pass through the same pixel. Equal-distance hits
// keep the first edge; a fractional move can choose the crossing edge.
const crossingEdges=[{ids:[0,1]},{ids:[2,3]}];
const crossingCage={points:[[2,20,0],[86,20,0],[47,2,0],[47,38,0]],vertices:new Map(),
  edges:new Map(crossingEdges.map(edge=>[Cage.key(edge.ids),edge.ids]))};
const crossingView=projectSurfaceCage(crossingCage,{surface:[],edges:crossingEdges},p=>p,{
  cols:90,rows:40,width:90,height:40,span:2,depth:new Float32Array(90*40)
});
assert.equal(crossingView.pick('edge',47,20).item,crossingEdges[0]);
const nearCrossing=crossingView.pick('edge',47,20.25);
assert.equal(nearCrossing.item,crossingEdges[1]);
assert.ok(Math.abs(nearCrossing.anchor[1][1]-18.25/36)<1e-12);
assert.equal(crossingView.pick('edge',8,30.999).item,crossingEdges[0]);
assert.equal(crossingView.pick('edge',8,31),null,'the pick radius remains strictly smaller than 11 pixels');

// Overlapping outer cage faces can twist out of plane. At this point both
// planes through the quad centers give the wrong frontmost face.
const controlView=vm.runInNewContext(read('control-cage-view.js')+';projectControlCage',{Cage});
const outerFaces=[{ids:[0,1,2,3]},{ids:[4,5,6,7]}];
const verts=[[0,0,2],[10,0,-2],[10,10,2],[0,10,-2],[0,0,.5],[10,0,.5],[10,10,.5],[0,10,.5]];
const outer=controlView({verts},{surface:outerFaces,edges:[]},{project:p=>p,span:2});
assert.equal(outer.pick('face',5,5),outerFaces[0]);
assert.equal(outer.pick('face',9,1),outerFaces[1]);

// A contact chart can project in front of the SDF on a grazing ray. Both
// charts cover this point. The second is closest to its original material.
// A coarse preview has larger depth texels but the same CSS coordinates.
const overlapFaces=[{ci:0,ids:[0,1,2,3]},{ci:1,ids:[4,5,6,7]}];
const seated=[.014,.005].flatMap(z=>[[10,80,z],[80,80,z],[80,10,z],[10,10,z]]);
const overlapCage={points:seated,materialPoints:seated.map(([x,y,z],i)=>[x,y,z-(i<4?.006:.003)]),n:1,
  faces:new Map(overlapFaces.map(f=>[Cage.key(f.ids),[f.ids[0],f.ids[1],f.ids[3],f.ids[2]]]))};
for(const size of [100,20]){
  const view=projectSurfaceCage(overlapCage,{surface:overlapFaces},p=>p,{
    width:100,height:100,cols:size,rows:size,span:.1,depth:new Float32Array(size*size)
  });
  assert.equal(view.pick('face',35,40,0).item,overlapFaces[1]);
  assert.deepEqual([...view.inBox('face',{left:34,top:39,right:36,bottom:41})],[overlapFaces[1]]);
  assert.equal(view.pick('face',35,40,undefined,new Set()).item,overlapFaces[0],
    'Auto Bridge keeps the nearest seated target through excluded source cells');
}
