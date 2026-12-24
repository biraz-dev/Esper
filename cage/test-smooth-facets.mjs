// A cage's surface reaches the kernel as flat triangles, eight by eight to a face or finer. Its
// distances must be those of the smooth surface the triangles stand for: between the middle of a
// tile and its corner their slope is that surface's own, so that no tile shows, and on the whole
// the surface stands where the triangles do, so that no form grows or shrinks. Settled and while a
// point is dragged, at both ends of Esper's Detail, in both kernels. (With the triangles' own flat
// distances the slope is off there by 1.28 degrees on the box and 1.11 on the curl, in the middle
// of all places, and by 1.9 and 2.75 at the worst hundredth.)
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=n=>readFileSync(new URL(n,import.meta.url),'utf8'),html=read('index.html');
const {Cage,Subdivision}=vm.runInNewContext(read('cage.js')+read('subdivision.js')+';({Cage,Subdivision})');
const kernels=['kernel','kernel-portable'].map(id=>{
  const bytes=Buffer.from(html.match(new RegExp('id="'+id+'"[^>]*>([^<]+)<'))[1],'base64');
  return new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;
});
const add=(a,b,t=1)=>a.map((x,i)=>x+t*b[i]),dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=a=>{const l=Math.hypot(...a);return l?a.map(x=>x/l):a;};
const sorted=list=>list.sort((a,b)=>a-b),at=(list,q)=>list[Math.floor(q*(list.length-1))];
/** The triangles of a smooth cage, each with its corners, their smooth normals and its area. */
function facets({data,triangles}){
  const fans=new Map(),all=[];
  for(let t=0;t<triangles;t++){
    const p=[0,1,2].map(c=>[...data.slice(10*t+1+3*c,10*t+4+3*c)]);
    const n=cross(add(p[1],p[0],-1),add(p[2],p[0],-1)),facet={p,area:Math.hypot(...n)/2};
    facet.fans=p.map((q,c)=>{
      const [e,f]=[1,2].map(k=>unit(add(p[(c+k)%3],q,-1))),angle=Math.acos(Math.max(-1,Math.min(1,dot(e,f))));
      const key=q.join();fans.set(key,add(fans.get(key)??[0,0,0],unit(n),angle));return key;
    });
    all.push(facet);
  }
  for(const f of all)f.normals=f.fans.map(key=>unit(fans.get(key)));
  return all;
}
const mix=(of,w)=>w.reduce((sum,x,c)=>add(sum,of[c],x),[0,0,0]);
function look(w,m,editing){
  const packed=Cage.pack(m),s=Subdivision.samples(packed),address=w.input_ptr(s.data.length);
  new Float32Array(w.memory.buffer,address,s.data.length).set(s.data);
  (editing?w.prepare_exact_edit:w.prepare)(s.triangles,packed.contacts.length,m.blend);
  const h=w.grid_spacing(),turns=[];let volume=0,area=0;
  for(const {p,normals,area:own} of facets(s))for(let c=0;c<3;c++){
    // Between the middle of a tile and its corner, where a flat tile leans the most from the surface.
    const near=[.15,.15,.15];near[c]=.7;
    const q=mix(p,near),n=unit(mix(normals,near)),r=.75*h;
    const slope=unit([0,1,2].map(a=>{const d=[0,0,0];d[a]=r;return w.field(...add(q,d))-w.field(...add(q,d,-1));}));
    turns.push(Math.acos(Math.min(1,dot(slope,n)))*180/Math.PI);
    // The mean of a parabola over a triangle is that of these three places of it.
    const third=[1/6,1/6,1/6];third[c]=2/3;
    volume+=own/3*w.field(...mix(p,third));area+=own/3;
  }
  sorted(turns);return {middle:at(turns,.5),most:at(turns,.99),moved:volume/area/h};
}
const drag=(m,id,by)=>{const k=structuredClone(m);delete k.frozen;k.freeform=true;k.verts[id]=add(k.verts[id],by);return k;};
for(const [name,m,id] of [['box',Cage.box(),7],['curl',Cage.curl(),1]])for(const w of kernels)for(const detail of [1,2]){
  w.set_detail(detail);
  const poses=[['settled',m,false],...[.05,.1].map(k=>['dragged by '+k,drag(m,id,[0,k,k/2]),true])];
  for(const [pose,record,editing] of poses){
    const {middle,most,moved}=look(w,record,editing),what=`${name}, Detail ${detail}, ${pose}`;
    assert.ok(middle<.45,`${what}: the slope is off by ${middle} degrees`);
    assert.ok(most<1.2,`${what}: at one place in a hundred the slope is off by ${most} degrees`);
    assert.ok(Math.abs(moved)<.02,`${what}: the surface has moved by ${moved} of a step`);
  }
}
console.log('Distances follow the smooth surface that the triangles of a cage stand for, and stay in their place.');
