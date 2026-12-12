// Reproduce the first live reflection on an older, saved reentrant inset.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const js=['cage.js','subdivision.js','project-file.js'].map(read).join('\n')+';({Cage,Subdivision,CageProject})';
const html=read('index.html'),legacy=read('review/concave-inset-after.esper');
for(const tag of ['kernel','kernel-portable']){
  const {Cage:C,Subdivision:S,CageProject:P}=vm.runInNewContext(js);
  const b64=html.match(new RegExp('id="'+tag+'"[^>]*>([^<]+)<'))[1];
  const w=new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(b64,'base64'))).exports;
  C.setKernel(w);S.setKernel(w);
  const {model,selectedItems,workspace}=P.read(legacy);
  function prepare(m){
    const pack=C.pack(m),s=S.samples(pack),ptr=w.input_ptr(s.data.length);
    new Float32Array(w.memory.buffer,ptr,s.data.length).set(s.data);
    w.prepare(s.triangles,pack.contacts.length,m.blend);
  }
  function picture(material){
    w.set_material(material);w.set_light_angle(34);
    const width=320,height=300,ptr=w.render(width,height,.162,.09,2,0,0,0);
    return Buffer.from(new Uint8Array(w.memory.buffer,ptr,4*width*height));
  }
  function difference(a,b){
    let energy=0,pixels=0;
    for(let i=0;i<a.length;i+=4)if(a[i+3]===255&&b[i+3]===255){
      energy+=Math.abs(a[i]-b[i]);pixels++;
    }
    return energy/pixels;
  }
  prepare(model);
  const frozen=picture(3),clay=picture(1);
  delete model.frozen;
  for(const id of new Set(selectedItems.flatMap(f=>f.ids)))model.verts[id][2]+=.00001;
  prepare(model);
  const live=picture(3);
  assert.ok(difference(clay,picture(1))<.65,'clay stays continuous through the first move');
  const file=P.write(model,workspace,'face',selectedItems,selectedItems[0]);
  const reopened=P.read(file).model;prepare(reopened);
  assert.ok(live.equals(picture(3)),'transported reflection survives reopening an edited file');
  delete reopened.detail.tangents;prepare(reopened);
  const error=difference(frozen,live),faceted=difference(frozen,picture(3));
  assert.ok(error<.45*faceted,`inherited reflection error ${error}, retessellated error ${faceted}`);
  console.log(tag,'mean first-edit reflection difference',error.toFixed(3),'without tangent transfer',faceted.toFixed(3));
}
