// A ring with open ends approaches head-on. Subdivision determines the
// physical clearance, so even overlapping coarse caps can enclose empty air.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const read=file=>readFileSync(new URL(file,import.meta.url),'utf8');
const {Cage,Subdivision}=vm.runInNewContext(read('cage.js')+read('subdivision.js')+';({Cage,Subdivision})');
const html=read('index.html');
function rotate([x,y,z],a,b){
  const u=Math.cos(a)*x-Math.sin(a)*y,v=Math.sin(a)*x+Math.cos(a)*y;
  return [u,Math.cos(b)*v-Math.sin(b)*z,Math.sin(b)*v+Math.cos(b)*z];
}
function ring(gap,a,b){
  const m={verts:[],cells:[],creases:{},blend:.24},radius=1.55,offset=gap/(2*radius);
  for(let i=0;i<=32;i++){
    const angle=offset+(2*Math.PI-2*offset)*i/32;
    for(let j=0;j<4;j++){
      const r=radius+((j&1)?.24:-.24);
      m.verts.push(rotate([r*Math.cos(angle),r*Math.sin(angle),(j&2)?-.25:.25],a,b));
    }
    if(i)m.cells.push(Array.from({length:8},(_,j)=>4*(i-1)+j));
  }
  return Cage.pack(m);
}
function prepare(w,p,blend){
  const s=Subdivision.samples(p),ptr=w.input_ptr(s.data.length);
  new Float32Array(w.memory.buffer,ptr,s.data.length).set(s.data);
  w.prepare(s.triangles,p.contacts.length,blend);
}
function componentEuler(w, fine=false) {
  const len = w.export_obj_density(fine);
  const obj = Buffer.from(w.memory.buffer, w.obj_ptr(), len).toString();
  w.release_obj();
  const parents = [], euler = [];
  function root(i) {
    while (parents[i] !== i) {
      parents[i] = parents[parents[i]];
      i = parents[i];
    }
    return i;
  }
  for (const line of obj.split('\n')) {
    if (line.startsWith('v ')) {
      parents.push(parents.length);
      euler.push(1);
    } else if (line.startsWith('f ')) {
      const ids = line.slice(2).split(' ').map(id => parseInt(id, 10) - 1);
      const first = root(ids[0]);
      for (const id of ids) {
        const r = root(id);
        if (r !== first) {
          parents[r] = first;
          euler[first] += euler[r];
        }
      }
      euler[first] += 1 - ids.length / 2;
    }
  }
  return euler.filter((_, i) => parents[i] === i);
}
function oblique(turn) {
  const a = 0.56 * turn, b = 0.72 * turn, c = 0.64 * turn;
  return ([x,y,z]) => {
    const u = x*Math.cos(a) + z*Math.sin(a), v = z*Math.cos(a) - x*Math.sin(a);
    const t = y*Math.cos(b) - v*Math.sin(b);
    return [u*Math.cos(c) - t*Math.sin(c), u*Math.sin(c) + t*Math.cos(c), y*Math.sin(b) + v*Math.cos(b)];
  };
}
function checkBars(w, m, gap) {
  for (const {ids} of Cage.topology(m).edges) m.creases[Cage.key(ids)] = 1;
  prepare(w, Cage.pack(m), m.blend);
  const expected = gap > 0 ? [2, 2] : [2];
  for (const fine of [false, true]) {
    assert.deepEqual(componentEuler(w, fine), expected, 'oblique creased bars at clearance '+gap);
  }
}
// The two planar faces pass closer than one voxel over a rectangular area.
function checkCreasedBars(w, turn, gap) {
  const orient = oblique(turn);
  const m = {verts: [], cells: [], creases: {}, blend: .24};
  for (const [center, half] of [[[0,0,0], [1.2,.29,.29]], [[0,.095,.405+gap], [.115,1.05,.115]]]) {
    const first = m.verts.length;
    m.cells.push(Array.from({length: 8}, (_, corner) => {
      m.verts.push(orient(center.map((v, k) => v + (corner & (1 << k) ? half[k] : -half[k]))));
      return first + corner;
    }));
  }
  checkBars(w, m, gap);
  for (const offset of gap > 0 ? [0] : [0, -.0038]) {
    for (let i = -10; i <= 10; i++) {
      for (let j = -24; j <= 24; j++) {
        const p = orient([i*.0104, j*.0108, .29+gap/2+offset]);
        assert.equal(w.field(...p) > 0, gap > 0, 'wrong field sign within the contact footprint');
      }
    }
  }
}
// Rolling the upper bar leaves a tapered air wedge beside the intersection.
function checkRolledBars(w, angle, roll, gap, turn) {
  const yaw = angle*Math.PI/180, tilt = roll*Math.PI/180, orient = oblique(turn);
  const m = {verts: [], cells: [], creases: {}, blend: .24};
  for (let bar = 0; bar < 2; bar++) {
    m.cells.push(Array.from({length: 8}, (_, corner) => {
      const u = corner & 1 ? 1 : -1, v = corner & 2 ? 1 : -1, t = corner & 4 ? 1 : -1;
      let point = [1.22*u, .38*v, .34*t];
      if (bar === 1) {
        const x = 1.05*u, y = .227*v*Math.cos(tilt) - .133*t*Math.sin(tilt);
        const center = .34 + .227*Math.abs(Math.sin(tilt)) + .133*Math.cos(tilt) + gap;
        point = [.085 + x*Math.cos(yaw) - y*Math.sin(yaw), -.035 + x*Math.sin(yaw) + y*Math.cos(yaw),
          center + .227*v*Math.sin(tilt) + .133*t*Math.cos(tilt)];
      }
      m.verts.push(orient(point));
      return m.verts.length - 1;
    }));
  }
  checkBars(w, m, gap);
}
// Intersect a vertical ray with the authored Catmull–Clark sample triangles.
function authoredRoof(samples, x, y) {
  let top = -Infinity;
  for (let i = 0; i < samples.triangles; i++) {
    const at = i * 10 + 1;
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = samples.data.subarray(at, at + 9);
    const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(det) < 1e-12) continue;
    const a = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / det;
    const b = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / det;
    const c = 1 - a - b;
    if (Math.min(a,b,c) >= -1e-7) top = Math.max(top, a*az + b*bz + c*cz);
  }
  assert.ok(Number.isFinite(top), 'authored roof ray intersects the ring');
  return top;
}
function roof(w, y, x = Math.sqrt(1.55**2 - y*y)) {
  let lo=0,hi=.5;
  for(let i=0;i<20;i++){
    const z=(lo+hi)/2;
    if(w.field(x,y,z)<0)lo=z;else hi=z;
  }
  return (lo+hi)/2;
}
// A 0.006-unit gap at this angle puts two incident facets nearly
// equidistant from a voxel. The winning guide determines slit preservation.
let referenceField, referenceMesh;
for(const tag of ['kernel','kernel-portable']){
  const binary=html.match(new RegExp('id="'+tag+'"[^>]*>([^<]+)<'))[1];
  const w=new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(binary,'base64'))).exports;
  Cage.setKernel(w);Subdivision.setKernel(w);
  for(const [a,b] of [[0,0],[.4,0],[.64,.35],[1,.67]]){
    const open=ring(-.04,a,b);
    prepare(w,open,.24);
    assert.equal(open.contacts.length,0);
    assert.ok(w.field(...rotate([1.55,0,0],a,b))>0,'the gap contains air');
    assert.deepEqual(componentEuler(w),[2],'the two separated ends stay separated in the OBJ');
    for(const [gap,blend] of [[-.046,0],[-.046,.24],[-.12,.24]]){
      const crossed=ring(gap,a,b);
      prepare(w,crossed,blend);assert.ok(crossed.contacts.length);
      assert.deepEqual(componentEuler(w),[0],'the crossing forms one handle at first contact and during overlap');
    }
  }
  checkCreasedBars(w, .873, .006);
  const nodes = [0, 1, 2].map(axis => w.grid_size(axis)).reduce((a, b) => a * b);
  const field = Buffer.from(new Uint8Array(w.memory.buffer, w.orbit_distances(), nodes * 4));
  const length = w.export_glb(false);
  const mesh = Buffer.from(new Uint8Array(w.memory.buffer, w.export_buffer_ptr(), length));
  w.release_obj();
  if (referenceField) {
    assert.ok(referenceField.equals(field), 'opposing creased faces have identical voxel distances on both kernels');
    assert.ok(referenceMesh.equals(mesh), 'the same slit produces the same GLB on both kernels');
  } else {
    referenceField = field;
    referenceMesh = mesh;
  }
  for (const turn of [1, 1.7]) {
    for (const gap of [.015, .006, -.004]) checkCreasedBars(w, turn, gap);
  }
  for (const [angle, roll, gap, turn] of [[37,.75,-.004,.81], [37,6.5,-.04,.81], [111,1.7,-.004,1.21], [68,-8,-.004,1.34], [37,30,.006,.81]]) {
    checkRolledBars(w, angle, roll, gap, turn);
  }
  for (const [name, expected] of [['three-open', [2]], ['three-closed', [0]], ['rounded-bars-oblique', [2,2]], ['partial-crossing', [0]]]) {
    const m = JSON.parse(read('test-fixtures/'+name+'.esper')).model;
    prepare(w, Cage.pack(m), m.blend);
    for (const fine of [false, true]) {
      assert.deepEqual(componentEuler(w, fine), expected, name+' component topology');
    }
    if (name === 'partial-crossing') {
      // The outer side of the lower tube stays visible beside its rounded join. (Once held at the first
      // place alone, .033 off the tube, to be in the air. The fillet now has five sixths of the width
      // asked for here and just covers it: -.002, .039 and .053. With all of that width, however slight
      // the overlap, -.010 and .032; at twice the overlap's depth in place of 1.6 times, -.006 and .036.)
      const beside = x => w.field(...oblique(1.32)([x,.25,.21]));
      assert.ok(beside(.14) > -.005, 'the partial weld covers the lower tube');
      assert.ok(beside(.24) > .037, 'the partial weld runs on over the lower tube');
      assert.ok(beside(.34) > .052, 'lower tube beside the partial weld');
    }
    if (name === 'three-closed') {
      // Coplanar crowns at a deeply overlapping elbow bound the contact fillet.
      m.cells.pop();
      const used = m.cells.flat().length;
      m.verts.length = used;
      for (const key of Object.keys(m.creases)) {
        if (key.split('/').some(id => Number(id)>=used)) delete m.creases[key];
      }
      prepare(w, Cage.pack(m), m.blend);
      for (const fine of [false, true]) assert.deepEqual(componentEuler(w, fine), [2], 'two-bar elbow');
      const orient = oblique(.91);
      for (let i=0; i<=20; i++) for (let j=0; j<=20; j++) {
        assert.ok(w.field(...orient([.62+i*.031,-.81+j*.03,.128])) > 0, 'common roof stays below the probe');
      }
    }
  }
  const smooth = JSON.parse(read('test-fixtures/smooth-hook.esper')).model;
  prepare(w, Cage.pack(smooth), smooth.blend);
  for (const fine of [false, true]) {
    assert.deepEqual(componentEuler(w, fine), [0], 'the curved arm has one handle and no enclosed air pocket');
  }
  // Bring the hook's return arm obliquely across the stationary shaft. A
  // corrected clearance sample beside that shaft can lie much deeper than
  // either real cap; it must not briefly activate a broad blend shoulder.
  const shaftX = -.125, shaftY = .1;
  const shaftRoofs = [];
  for (const lift of [-.01248, -.01230, -.01140, -.01086, -.01068]) {
    const pose = structuredClone(smooth);
    for (const [index, p] of pose.verts.entries()) {
      const t = Math.max(0, Math.min(1, (Math.floor(index / 4) - 9) / 6));
      const d = t*t*(3 - 2*t)*lift;
      p[0] += .12*d;
      p[1] -= .07*d;
      p[2] += d;
    }
    const packed = Cage.pack(pose);
    prepare(w, packed, pose.blend);
    const height = roof(w, shaftY, shaftX);
    const authored = authoredRoof(Subdivision.samples(packed), shaftX, shaftY);
    // A slight overlap has a slight fillet, .0046 over the shaft at most. (The join before it stood .002
    // over the shaft and was held to .003.) The width asked for at once stands .103 over it, and a width
    // of three times the overlap's depth .018.
    assert.ok(Math.abs(height - authored) < .006, 'near-contact hook shoulder follows the stationary shaft');
    shaftRoofs.push(height);
  }
  assert.ok(Math.max(...shaftRoofs) - Math.min(...shaftRoofs) < .002,
    'small oblique movements leave the contact shoulder continuous');
  // The independent three-cell arm has touched one tip. It still has
  // clearance from the moving tip of the handle as their shoulders pass.
  const triple = JSON.parse(read('test-fixtures/three-rounded-tips.esper'));
  const arm = new Set(triple.model.cells.slice(-3).flat());
  function threeTipPose(step) {
    const m = structuredClone(triple.model);
    for (const id of triple.selected[0]) {
      m.verts[id][0] += 2.1*step;
      m.verts[id][2] += .18*step;
    }
    for (const id of arm) {
      m.verts[id][0] += .06*step;
      m.verts[id][2] -= .94*step;
    }
    return m;
  }
  const air = [];
  for (const step of [0, .0001]) {
    const m = threeTipPose(step);
    const pack = Cage.pack(m);
    assert.equal(pack.contacts.length, 2, 'only two tip pairs have touched');
    prepare(w, pack, m.blend);
    air.push(w.field(.59865648, 1.4494073, .42152266));
  }
  assert.ok(air.every(d=>d>0) && Math.abs(air[1] - air[0]) < .0004,
    'an approaching third tip keeps the air gap stable');
  // Reverse cell labels without changing the triangle stream or its coordinates.
  // This permutes evaluation order at the now fully crossed three-tip junction.
  const cluster = threeTipPose(.85 - .66599686);
  const junction = Subdivision.samples(Cage.pack(cluster));
  assert.equal(junction.pairs, 3);
  const remapped = junction.data.slice();
  const reverse = id => cluster.cells.length - 1 - id;
  for (let i = 0; i < junction.triangles; i++) remapped[10*i] = reverse(remapped[10*i]);
  const pairOffset = 10 * junction.triangles;
  for (let i = pairOffset; i < pairOffset + 2 * junction.pairs; i++) remapped[i] = reverse(remapped[i]);
  function junctionExports(data) {
    const ptr = w.input_ptr(data.length);
    new Float32Array(w.memory.buffer, ptr, data.length).set(data);
    w.prepare(junction.triangles, junction.pairs, cluster.blend);
    const bytes = size => Buffer.from(new Uint8Array(w.memory.buffer, w.export_buffer_ptr(), size));
    return {field: bytes(w.export_nrrd()), mesh: bytes(w.export_glb(true))};
  }
  const original = junctionExports(junction.data), reversed = junctionExports(remapped);
  assert.ok(original.field.equals(reversed.field), 'owner relabeling preserves the three-tip field');
  assert.ok(original.mesh.equals(reversed.mesh), 'owner relabeling preserves Fine positions, normals, and triangles');
  const deep=ring(-.45,0,0);
  // The plain form (Junction blend 0) follows the authored roof as the blended
  // one does. The skins that lie buried under it used to draw it in, by up to
  // .012 at 21 of these 85 places; this fails on hidden skins healed only where
  // there is a blend.
  prepare(w,deep,0);
  const hard=Array.from({length:85},(_,i)=>roof(w,(i-42)*.01));
  prepare(w,deep,.24);
  const source = Subdivision.samples(deep);
  // Along the seam of the two caps the authored roof dips by .002. The fillet levels that dip and no
  // more: a cuff would stand over the roof on both sides of it. (Once held to within .001 of the dip
  // itself. It stands .0005 over that roof now; .006 with the width asked for at once, .025 where the
  // angle between the skins counts for nothing.)
  const across = hard.map((_, i) => (i - 42) * .01);
  const authored = across.map(y => authoredRoof(source, Math.sqrt(1.55**2 - y*y), y));
  const crown = Math.max(...authored);
  across.forEach((y, i) => {
    const soft = roof(w, y);
    assert.ok(Math.abs(hard[i] - authored[i]) < .001, 'plain outer roof follows the authored tangent skins at y=' + y);
    assert.ok(soft > authored[i] - .001 && soft < crown + .001, 'blended outer roof follows the authored tangent skins at y=' + y);
    assert.ok(soft - hard[i] < .003, 'tangent skins grow an unnecessary cuff at y=' + y);
  });
}
console.log('Oblique subvoxel slits stay open and tangent overlaps fuse without a raised cuff on both kernels.');
