import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { page, sphere } from './slice-kit.mjs';
import { exportedSTL, stlTriangles, shellsOf, openEdges, taken, volumeOf, enlarged, firstDifference } from './slice-export-kit.mjs';
import { rng, seeded } from './slice-search-kit.mjs';
import { load } from './load-typescript.mjs';

// Esper's blend carries forward: each fold takes the largest Blend met so far, in the order of the shapes' ids. So
// the fillet between a piece of a Slice and a handle of small Blend is drawn with the largest Blend of the shapes
// before it, wherever those stand, the other piece's handles too. Both pieces written as solids of their own must be
// written as they are drawn, piece by piece: until now each later piece was meshed in a job of its own that left the
// other piece's shapes out, so a large Blend on one piece no longer reached the other's handle, and the file's fillets
// were not the ones on screen (a reviewer's probe: -3% of the volume, or +0.2%, by how the ids fell).
//
// Asked here, for the scene drawn with Blends of 0.6 and 0.02 on either piece and both on one: the file is two solids,
// closed; its volume is the drawn form's, less the film the set-back takes at the cut; and the mesher's own triangles
// (before the writer cleans each solid, whose welds follow each solid's own size) are the drawn form's, bit for bit,
// farther than 4 mm from the cut, each in the solid of its side, and nothing else is there: each piece is the form as
// drawn, cut at its own side of the Slice.
const SIZE = 40;
const CASES = {
  'a large Blend on one piece, a small one on the other': [['Z', [-.85, .13, -.07], .3, .6], ['H', [1.25, .13, -.07], .25, .02]],
  'a large Blend and a small one on the same piece': [['Z', [1.25, .55, -.07], .3, .6], ['H', [1.25, -.35, -.07], .25, .02]],
};
function scene(handles, seed) {
  return seeded(rng(seed), () => {
    const shape = sphere(.21, 'Ball'); shape.position.set(.21, .13, -.07); shape.updateMatrixWorld();
    const objects = [shape], tools = page(objects);
    tools.selection.select([shape]); tools.cut(tools.pixel(.2, 2), tools.pixel(.35, -2));
    assert.match(tools.reports.at(-1), /is two pieces now/);
    for (const [name, at, radius, blend] of handles) {
      const handle = sphere(at[0], name, radius); handle.position.set(...at); handle.userData.sdf.blend = blend; handle.updateMatrixWorld(); objects.push(handle);
    }
    enlarged(objects, SIZE);
    for (const object of objects) if (handles.some(([name]) => name === object.name)) object.userData.sdf.blend *= SIZE;
    return objects;
  });
}
// How far a point lies from the Line slice's cut: the face of its box that crosses the form (the box's other faces lie
// far outside it).
function fromCut(objects) {
  const box = objects.find(object => object.userData.kind === 'sdf-cube' && object.userData.sdf.operation === 'subtract');
  const inverse = box.matrixWorld.clone().invert(), scale = box.matrixWorld.getMaxScaleOnAxis(), point = new THREE.Vector3();
  return (x, y, z) => { point.set(x, y, z).applyMatrix4(inverse); return Math.abs(Math.max(Math.abs(point.x), Math.abs(point.y), Math.abs(point.z)) - 1) * scale; };
}
// The triangles whose corners all lie at least `far` mm from the cut, each as the text of its nine numbers.
function awayFromCut(triangles, distance, far) {
  const kept = new Map();
  for (let at = 0; at < triangles.length; at += 9) {
    let near = false;
    for (let corner = 0; corner < 9; corner += 3) if (distance(triangles[at + corner], triangles[at + corner + 1], triangles[at + corner + 2]) < far) near = true;
    if (near) continue;
    const key = Array.from(triangles.subarray(at, at + 9)).join(' ');
    kept.set(key, (kept.get(key) ?? 0) + 1);
  }
  return kept;
}
// Whether a point lies inside the Line slice's box.
function inside(objects) {
  const box = objects.find(object => object.userData.kind === 'sdf-cube' && object.userData.sdf.operation === 'subtract');
  const inverse = box.matrixWorld.clone().invert(), point = new THREE.Vector3();
  return (x, y, z) => { point.set(x, y, z).applyMatrix4(inverse); return Math.max(Math.abs(point.x), Math.abs(point.y), Math.abs(point.z)) < 1; };
}
// Lists of triangles as one.
function joined(lists) {
  const out = new Float32Array(lists.reduce((sum, list) => sum + list.length, 0));
  let at = 0; for (const list of lists) { out.set(list, at); at += list.length; }
  return out;
}
// (Counts only: two long lists are never handed to assert.)
function unmatched(a, b) {
  let missing = 0;
  for (const [key, count] of a) missing += Math.max(0, count - (b.get(key) ?? 0));
  return missing;
}

for (const [label, handles] of Object.entries(CASES)) {
  test(`both pieces written as solids are the form as drawn, piece by piece: ${label}`, async () => {
    // (Four sets of ids: the shapes fold in another order in each.)
    for (const seed of [1, 2, 3, 4]) {
      const objects = scene(handles, seed);
      const asked = await exportedSTL(objects, [], { surfaces: true }), plain = await exportedSTL(objects, [], { apart: false, surfaces: true });
      const drawn = stlTriangles(plain.stl);
      const written = stlTriangles(asked.stl);
      assert.equal(asked.told.solids, 2, `seed ${seed}: two solids`);
      const shells = shellsOf(written);
      assert.equal(shells.length, 2, `seed ${seed}: the file holds two shells`);
      for (const faces of shells) assert.equal(openEdges(taken(written, faces)), 0, `seed ${seed}: each solid is closed`);
      const off = (volumeOf(written) - volumeOf(drawn)) / volumeOf(drawn);
      // (The set-back takes a film 0.01 mm thick off the later solid's cut face, up to 0.03 mm at a corner of the cut, and
      // a narrow ring where its rim corners slide along the ball's surface: measured here (15 December), 60 to 79 mm³ over
      // a cut of 4,970 mm², a film 0.012 to 0.016 mm thick, 0.020 to 0.028% of the volume; no bevel is left along the rim
      // (docs/slice-pieces-apart.md). The bound allows a film of about 0.02 mm.)
      assert.ok(off <= 0 && off > -4e-4, `seed ${seed}: the volume written is the volume drawn, less the film at the cut (${(off * 100).toFixed(3)}% off)`);
      const handed = asked.surfaces, whole = plain.surfaces;
      const distance = fromCut(objects), theirs = awayFromCut(joined(whole.map(surface => surface.triangles)), distance, 4);
      const mine = [1, 2].map(solid => awayFromCut(joined(handed.filter(surface => surface.solid === solid).map(surface => surface.triangles)), distance, 4));
      assert.ok(theirs.size > 1000, `seed ${seed}: the drawn form has triangles away from the cut`);
      const both = new Map([...mine[0]]); for (const [key, count] of mine[1]) both.set(key, (both.get(key) ?? 0) + count);
      assert.equal(unmatched(theirs, both), 0, `seed ${seed}: every triangle the mesher draws away from the cut is written, bit for bit`);
      assert.equal(unmatched(both, theirs), 0, `seed ${seed}: and nothing else is written away from the cut`);
      // Each solid holds one side of the cut only: the piece that was there outside the Line's box, the other inside it.
      const sides = mine.map(kept => new Set([...kept.keys()].map(key => { const [x, y, z] = key.split(' ').map(Number); return inside(objects)(x, y, z); })));
      assert.ok(sides.every(side => side.size === 1) && [...sides[0]][0] !== [...sides[1]][0], `seed ${seed}: each solid keeps one side of the cut`);
    }
  });
}

// A piece moved a hair into the other (0.012 mm, and half a hundredth of its cutter's size): the two still meet at one
// cut, the one cutter that stands for the pair, and nothing is written twice. (A cure that cut each part at its own piece's cutter wrote the overlap in both:
// each solid then crosses the other's cut by the whole move. Corners on a cut lie on it to a thousandth of a millimetre,
// placed by the mesher between its samples.)
test('a piece moved a hair into the other: both solids meet at one cut, and nothing lies in both', async () => {
  for (const [seed, hair] of [[1, .012], [2, .012], [1, 'half a hundredth']]) {
    const objects = scene(CASES['a large Blend on one piece, a small one on the other'], seed);
    const first = objects.find(object => object.name === 'Ball'), other = objects.find(object => object.name === 'Ball · other side');
    const boxes = [first, other].map(piece => objects.find(object => object.userData.parentId === piece.uuid && object.userData.kind === 'sdf-cube'));
    // Into the first piece: square to the cut, towards the side the first keeps.
    const local = other.position.clone().applyMatrix4(boxes[0].matrixWorld.clone().invert()), axis = [local.x, local.y, local.z].map(Math.abs);
    const face = axis.indexOf(Math.max(...axis)), towards = new THREE.Vector3().setComponent(face, Math.sign([local.x, local.y, local.z][face]))
      .transformDirection(boxes[0].matrixWorld);
    const move = hair === 'half a hundredth' ? boxes[1].matrixWorld.getMaxScaleOnAxis() * .005 : hair;
    for (const object of objects) if (object === other || object.userData.parentId === other.uuid) { object.position.addScaledVector(towards, move); object.updateMatrixWorld(true); }
    const asked = await exportedSTL(objects, [], { surfaces: true });
    assert.equal(asked.told.solids, 2, `seed ${seed}, moved ${move.toFixed(4)} mm: two solids`);
    // Each box's signed depth (outside it: positive, the first piece's side); a solid's corners on its own side of one of them.
    const depth = boxes.map(box => {
      const inverse = box.matrixWorld.clone().invert(), scale = box.matrixWorld.getMaxScaleOnAxis(), point = new THREE.Vector3();
      return (x, y, z) => { point.set(x, y, z).applyMatrix4(inverse); return (Math.max(Math.abs(point.x), Math.abs(point.y), Math.abs(point.z)) - 1) * scale; };
    });
    const solids = [1, 2].map(solid => joined(asked.surfaces.filter(surface => surface.solid === solid).map(surface => surface.triangles)));
    const outside = solids.map(triangles => { const d = depth[0]; let x = 0; for (let at = 0; at < triangles.length; at += 3) x += d(triangles[at], triangles[at + 1], triangles[at + 2]) > 0; return x > triangles.length / 6; });
    const across = depth.map(d => Math.max(...solids.map((triangles, i) => {
      let most = 0;
      for (let at = 0; at < triangles.length; at += 3) most = Math.max(most, (outside[i] ? -1 : 1) * d(triangles[at], triangles[at + 1], triangles[at + 2]));
      return most;
    })));
    assert.ok(outside[0] !== outside[1], `seed ${seed}: one solid on each side`);
    assert.ok(Math.min(...across) < .003, `seed ${seed}: both solids keep to their sides of one cut (the farthest across, by either piece's cutter: ${across.map(v => v.toFixed(5)).join(', ')} mm)`);
  }
});

// A piece turned with its cutters (a tenth of a degree): its cutter no longer stands where its twin does,
// so the sides cannot be told. The form is written as one solid, as drawn, the very file the form makes unparted, and
// the export line says so.
const { slicedExportNote } = await load('export-selection');
test('a piece turned: its cut cannot be followed, so the form is one solid, as drawn, and the line says so', async () => {
  const objects = scene(CASES['a large Blend on one piece, a small one on the other'], 1);
  const other = objects.find(object => object.name === 'Ball · other side');
  const axis = new THREE.Vector3(0, 1, 0), angle = Math.PI / 1800, pivot = other.position.clone();
  for (const object of objects) if (object === other || object.userData.parentId === other.uuid) {
    object.position.sub(pivot).applyAxisAngle(axis, angle).add(pivot); object.rotateOnWorldAxis(axis, angle); object.updateMatrixWorld(true);
  }
  const asked = await exportedSTL(objects), drawn = await exportedSTL(objects, [], { apart: false });
  assert.equal(asked.told.solids, 0, 'no solids of their own');
  assert.equal(asked.told.whole, 1, 'one form written whole');
  const bytes = view => new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
  assert.equal(firstDifference(bytes(asked.stl), bytes(drawn.stl)), -1, 'the file of the form unparted, to the byte');
  assert.equal(slicedExportNote(asked.told), ' · Sliced pieces whose cut could not be followed are written as one solid, as drawn');
});

// On the cut, where the pieces tie, the triangles of one piece's side may belong to the other piece's shape (as the
// shapes' ids fall). They are given to the shape of this side that stands where that one stands (the pieces are copies
// in one place), so they keep their very corners. Given instead to this side's first shape by id, here a small handle
// 80 mm away, each corner went through that shape's frame and back: the corners along the rim no longer met, and the
// plug was written open (6 open edges, ids dealt from seeds 2 and 3; a third of all deals).
test('a handle on a Circle slice\'s plug: the plug is closed however the ids fall', async () => {
  for (const seed of [2, 3]) {
    const objects = seeded(rng(seed), () => {
      const shape = sphere(.21, 'Ball'); shape.position.set(.21, .13, -.07); shape.updateMatrixWorld();
      const made = [shape], tools = page(made); tools.selection.select([shape]); tools.circle(tools.pixel(.1, .05), 40);
      const handle = sphere(.1, 'Handle', .15); handle.position.set(.1, .05, 1.05); handle.userData.sdf.blend = .04; handle.updateMatrixWorld(); made.push(handle);
      return made;
    });
    enlarged(objects, 40); objects.find(object => object.name === 'Handle').userData.sdf.blend *= 40;
    const asked = await exportedSTL(objects), triangles = stlTriangles(asked.stl);
    assert.equal(asked.told.solids, 2, `seed ${seed}: two solids`);
    const open = shellsOf(triangles).map(faces => openEdges(taken(triangles, faces)));
    assert.ok(open.length === 2 && open.every(edges => edges === 0), `seed ${seed}: two shells, both closed (open edges: ${open.join(', ')})`);
  }
});
