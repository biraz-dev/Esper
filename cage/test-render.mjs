// Run with node test-render.mjs after building the standalone editor.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read=name=>readFileSync(new URL(name,import.meta.url),'utf8');
const {Cage,Subdivision}=vm.runInNewContext(read('cage.js')+read('subdivision.js')+';({Cage,Subdivision})');
const bytes=Buffer.from(read('index.html').match(/id="kernel"[^>]*>([^<]+)</)[1],'base64');
const wasm=new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports;

function prepare(model){
  const packed=Cage.pack(model),samples=Subdivision.samples(packed);
  const ptr=wasm.input_ptr(samples.data.length);
  new Float32Array(wasm.memory.buffer,ptr,samples.data.length).set(samples.data);
  wasm.prepare(samples.triangles,packed.contacts.length,model.blend);
}
function readRows(ptr,width,start,end){
  const memory=wasm.memory.buffer;
  return {
    rgba:new Uint8Array(memory,ptr+4*width*start,4*width*(end-start)).slice(),
    depths:new Float32Array(memory,wasm.depth_ptr()+4*width*start,width*(end-start)).slice(),
  };
}
function frame(view){
  return readRows(wasm.render(...view),view[0],0,view[1]);
}
function stitched(view){
  const [width,height]=view,rgba=new Uint8Array(width*height*4),depths=new Float32Array(width*height);
  // Unequal strips include a single first row and boundaries inside render tiles.
  let start=0;
  for(const end of [1,19,Math.floor(height/2),height]){
    const ptr=wasm.render_rows(...view,start,end);
    const strip=readRows(ptr,width,start,end);
    rgba.set(strip.rgba,4*width*start);depths.set(strip.depths,width*start);start=end;
  }
  return {rgba,depths};
}

const front=[157,113,0,0,2.6,0,0,0];
const rotated=[457,137,.58,-.23,2.8,.12,-.14,.22];
prepare(Cage.box());
const first=frame(front),second=frame(rotated);
const center=(front[0]*front[1]-1)/2;
assert.equal(first.rgba[center*4+3],255);
assert.ok(Math.abs(wasm.field(0,0,first.depths[center]))<.003,'depth lands on the front surface');
assert.equal(first.depths[0],-Infinity);
assert.equal(first.rgba[3],0);
assert.notEqual(first.rgba.length,second.rgba.length);

// A pan may leave complete rows empty, including part of a progressive strip.
// Clear their previous image and picking depth before displaying those rows.
const away=[...rotated.slice(0,5),30,0,0];
const empty=stitched(away);
assert.ok(empty.rgba.every(v=>v===0)&&empty.depths.every(z=>z===-Infinity));
assert.deepEqual(stitched(rotated),second,'panning back restores the same surface and picking depth');

wasm.render_rows(...front,0,57);
assert.deepEqual(stitched(rotated),second,'a new-size, new-camera pass discards interrupted work');
assert.deepEqual(stitched(front),first,'returning to the original view reproduces colors and depths');
assert.deepEqual(frame(front),first,'identical idle frames have deterministic shading');
// A host can change lights between row calls. Its next strip must shade
// the previously traced guard row again, including fully covered pixels.
for(const change of [()=>wasm.set_material(2),()=>wasm.set_light_angle(67)]){
  wasm.render_rows(...front,0,56);
  change();
  const ptr=wasm.render_rows(...front,56,58);
  const actual=readRows(ptr,front[0],56,58);
  const expected=readRows(wasm.render(...front),front[0],56,58);
  assert.deepEqual(actual,expected,'progressive strip follows the new studio light');
}
wasm.set_light_angle(0);wasm.set_material(0);

// Switching the studio leaves the field and its picking depth intact.
const gray=frame(rotated);
const studioMask=gray.rgba.filter((_,i)=>i%4===3);
for(const material of [1,2,3]){
  wasm.set_material(material);
  const shot=frame(rotated);
  assert.deepEqual(shot.rgba.filter((_,i)=>i%4===3),studioMask);
  assert.deepEqual(shot.depths,gray.depths);
  assert.notDeepEqual(shot.rgba,gray.rgba);
}
const verticalLines=frame(rotated);
wasm.set_light_angle(90);
const horizontalLines=frame(rotated);
assert.notDeepEqual(horizontalLines.rgba,verticalLines.rgba);
assert.deepEqual(horizontalLines.depths,verticalLines.depths);
wasm.set_light_angle(0);assert.deepEqual(frame(rotated),verticalLines);
wasm.set_material(0);
assert.deepEqual(frame(rotated),gray,'switching back reproduces the studio view');

// Relighting uses the last preview's rays, including partly covered silhouette pixels.
assert.equal(wasm.relight_preview(),0,'a settled image cannot supply preview rays');
wasm.render_preview(...rotated);
for(const material of [3,1,2,0]){
  wasm.set_material(material);wasm.set_light_angle(material*33);
  const ptr=wasm.relight_preview();
  assert.ok(ptr);
  const changed=readRows(ptr,rotated[0],0,rotated[1]);
  assert.deepEqual(changed,readRows(wasm.render_preview(...rotated),rotated[0],0,rotated[1]));
}
prepare(Cage.box());
assert.equal(wasm.relight_preview(),0,'a rebuilt field invalidates the cached preview');
wasm.render_preview(...front);
wasm.orbit_ranges(...front);
assert.equal(wasm.relight_preview(),0,'preparing GPU readback replaces the cached CPU image');

const creased=Cage.box(),cap=Cage.topology(creased).surface.find(f=>f.fi===5);
cap.ids.forEach((id,i)=>creased.creases[Cage.key([id,cap.ids[(i+1)%4]])]=1);
prepare(creased);
const hard=frame(rotated);
assert.deepEqual(stitched(rotated),hard,'crease antialiasing agrees at progressive strip boundaries');
const partial=new Set(hard.rgba.filter((v,i)=>i%4===3&&v>0&&v<255));
assert.ok(partial.size>=6,'sharp silhouettes receive subpixel coverage');

// A convex guide gives an independent silhouette: intersect its projected
// edges with each scanline. Coverage locates the field outline below a pixel.
const guide=Subdivision.patches(Cage.pack(creased)),width=624,height=480,span=1.95;
for(const [yaw,pitch] of [[.56,.32],[1.11,.49],[2.76,.15]]){
  const projected=guide.vertices.map(([x,y,z])=>{
    const across=x*Math.cos(yaw)-z*Math.sin(yaw);
    const up=y*Math.cos(pitch)-(x*Math.sin(yaw)+z*Math.cos(yaw))*Math.sin(pitch);
    return [width/2+across*height/span,height/2-up*height/span];
  });
  const left=new Float64Array(height).fill(Infinity);
  for(const face of guide.quads)for(let i=0;i<4;i++){
    const [a,b]=[projected[face.ids[i]],projected[face.ids[(i+1)%4]]];
    const start=Math.ceil(Math.min(a[1],b[1])-.5),end=Math.ceil(Math.max(a[1],b[1])-.5);
    for(let y=Math.max(0,start);y<Math.min(height,end);y++){
      const t=(y+.5-a[1])/(b[1]-a[1]);
      left[y]=Math.min(left[y],a[0]+t*(b[0]-a[0]));
    }
  }
  const {rgba}=frame([width,height,yaw,pitch,span,0,0,0]),errors=[];
  for(let y=2;y<height-2;y++){
    // Near-horizontal tangents need a vertical scanline for subpixel accuracy.
    const slope=(left[y+2]-left[y-2])/4;
    if(!Number.isFinite(slope)||Math.abs(slope)>1)continue;
    let x=0,partial=0;
    for(;x<width;x++){
      const alpha=rgba[(y*width+x)*4+3];
      if(alpha===255)break;
      partial+=alpha/255;
    }
    errors.push(Math.abs(x-partial-left[y])/Math.hypot(1,slope));
  }
  assert.ok(errors.length>100);
  assert.ok(Math.max(...errors)<.95,'hard crease stays within one native pixel of the guide');
}

prepare(Cage.curl());
assert.deepEqual(stitched(rotated),frame(rotated),'row rendering after changing geometry');
// An interactive silhouette should carry nearly the same coverage as the
// settled output, even when its image is enlarged while orbiting.
const movingView=[400,300,.17,.2,3.8,-.1,.2,0];
const settled=frame(movingView);
const interactive=readRows(wasm.render_preview(...movingView),400,0,300);
let previewError=0,binaryError=0,partiallyCovered=0;
for(let i=0;i<interactive.depths.length;i++){
  const a=interactive.rgba[4*i+3],b=settled.rgba[4*i+3];
  previewError+=Math.abs(a-b);
  binaryError+=Math.abs((Number.isFinite(interactive.depths[i])?255:0)-b);
  if(a>0&&a<255)partiallyCovered++;
}
assert.ok(partiallyCovered>500);
assert.ok(previewError<.32*binaryError,'interactive edge coverage tracks the settled silhouette');
console.log('Progressive color, shading stability, surface depth, and interrupted camera passes passed.');
