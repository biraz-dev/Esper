// A six-cell tip used to disappear as an unrelated control moved half a grid
// interval. Check the actual field in edit, settled, pick and both export paths.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const read = f => readFileSync(new URL(f, import.meta.url), 'utf8');
const {Cage:C, Subdivision:S} = vm.runInNewContext(
  read('cage.js') + read('subdivision.js') + ';({Cage,Subdivision})');
const html = read('index.html');

function needle(delta, slope) {
  const m = C.box();
  m.freeform = true;
  m.blend = 0;
  for (const z of [.76, .82, 1.12, 1.32, 1.39]) {
    const k = m.verts.length, shift = (z - .72) * slope;
    m.verts.push(...m.verts.slice(4, 8).map(([x, y]) => [.01*x + shift, .01*y + .5*shift, z]));
    m.cells.push([...m.cells.at(-1).slice(4), k, k+1, k+2, k+3]);
  }
  for (const i of [0, 2, 4, 6]) m.verts[i][0] += delta;
  return m;
}

for (const tag of ['kernel', 'kernel-portable']) {
  const bytes = html.match(new RegExp('id="' + tag + '"[^>]*>([^<]+)<'))[1];
  const w = new WebAssembly.Instance(new WebAssembly.Module(Buffer.from(bytes, 'base64'))).exports;
  C.setKernel(w);
  S.setKernel(w);
  function prepare(m, editing) {
    const s = S.samples(C.pack(m)), ptr = w.input_ptr(s.data.length);
    new Float32Array(w.memory.buffer, ptr, s.data.length).set(s.data);
    if (editing) w.prepare_for_view(s.triangles, s.pairs, m.blend, .025);
    else w.prepare(s.triangles, s.pairs, m.blend);
    return Math.max(...s.guide.vertices.map(p => p[2]));
  }
  function field() {
    const nodes = w.grid_size(0) * w.grid_size(1) * w.grid_size(2);
    assert.ok(nodes < 3_000_000);
    return Buffer.from(new Uint8Array(w.memory.buffer, w.orbit_distances(), nodes*4));
  }
  for (const slope of [0, .25]) {
    for (const delta of [0, .005, .01, .015]) {
      const m = needle(delta, slope);
      prepare(m, true);
      const edit = field();
      const z = prepare(m, false);
      assert.ok(edit.equals(field()), 'preview and release must keep the same supported surface');
      const h = w.grid_spacing();
      assert.ok(h > .01 && h < .016);
      assert.ok(w.grid_refined_cells() > 0 && w.grid_refined_cells() <= 6);
      const count = w.grid_risk_count();
      assert.ok(count > 0 && count <= 128);
      const markers = new Float32Array(w.memory.buffer, w.grid_risk_ptr(), count*3);
      assert.ok(markers.every(Number.isFinite));
      assert.ok(markers.some((v, i) => i%3 === 2 && v > 1.3));
      for (let at = .9; at < 1.345; at += .003) {
        const x = (at-.72)*slope;
        assert.ok(w.field(x, x/2, at) < 0, 'broken spine at ' + at);
        assert.ok(Number.isFinite(w.pick_depth(x, 0, at, 0, 1, 0)));
      }
      if (delta !== 0) continue;
      for (const fine of [false, true]) {
        const len = w.export_obj_density(fine);
        const obj = Buffer.from(w.memory.buffer, w.obj_ptr(), len).toString();
        let end = -Infinity;
        for (const match of obj.matchAll(/^v [^ ]+ [^ ]+ (\S+)/gm)) end = Math.max(end, +match[1]);
        assert.ok(Math.abs(end-z) < h, 'export tip misses guide by more than one interval');
        w.release_obj();
      }
    }
  }
  prepare(C.box(), false);
  assert.equal(w.grid_refined_cells(), 0);
  assert.equal(w.grid_risk_count(), 0);
}
console.log('Thin tips keep field continuity, picks and both export densities across small edits.');
