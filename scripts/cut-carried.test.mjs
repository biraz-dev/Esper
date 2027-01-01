import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { coarse, createVolumeKernel, group, isSDF, lattice, page, sdfJobObjects, sphere, wasm } from './slice-kit.mjs';
import { carried, cutterOf, form, pull, spread } from './pulled-kit.mjs';
import { enlarged, exportedSTL, openEdges, printReady, stlTriangles, volumeOf } from './slice-export-kit.mjs';

// A cut across a pulled form, and then a pull that carries the cut's own face along (volume.ts deformPrimitive, cutter-part.ts).
// A bent shape is meshed, bent corner by corner, and its distances kept in a grid as fine as its size says; and a cut
// tool's cutter is as long as the whole scene. A face 440 mm wide in steps of 8 mm came out of the file saw-toothed, up
// to 3 mm off and more, where the screen showed it smooth (31 December). So of a cutter that is bent, only what its
// solids can feel is made, as finely as they are.
//
// (Wrong versions planted, each of which fails here. The cutter made whole, as it was. Drawn in with no room to spare, or
// room for the blends and walls alone, or none for them; to the solids it cuts alone, so that the two sides of a Slice are
// drawn in differently; to where the solids lie now, and not to where a pull can bring it from; by a box in the world's
// frame, or fine in the world's frame where a bend takes hold. Kept as finely as its own width asks, which makes the whole
// file four times as large; as coarsely as the whole cutter, or as the coarsest solid; by a step not in the cutter's own
// units; as finely as asked where the converter cannot take it. In as many triangles as the whole cutter has, or in as many
// while a hand drags as at rest. Without normals, which a Lattice asks for. Told as large as it is drawn in.)

const { sdfFormParts } = await load('sdf');
const { executeVolumeJob } = await load('volume');
const { latticeGeometry } = await load('modifier-math');

const TIMES = 25; // (The scenes are laid out small, as the kit's are, and exported at this many millimetres to one.)
/** A ball drawn out upwards into a horn 2.4 high, and the page about it. */
function horn(options) {
  const ball = sphere(0, 'Ball'); ball.userData.sdf.blend = 0;
  const objects = [ball, pull(ball, null)], tools = page(objects, { slice: false, ...options });
  tools.selection.select([ball]); return { ball, objects, tools };
}
/** A second pull, of `parent` (the ball, or a group that holds it). */
const again = (parent, at, move, radius) => pull(parent, null, { at, move, radius, name: 'Soft move 2' });
/** Where `bend` carries the points of `points` (x, y, z), in millimetres. */
const taken = (points, bend) => { const at = carried(points.flat(), bend); return points.map((_, i) => new THREE.Vector3().fromArray(at, i * 3).multiplyScalar(TIMES)); };
/** How far each of `points` lies from the file's surface, the farthest last. */
function strays(triangles, points) {
  const [a, b, c, near] = Array.from({ length: 4 }, () => new THREE.Vector3()), triangle = new THREE.Triangle();
  return points.map(point => {
    let least = Infinity;
    for (let t = 0; t < triangles.length; t += 9) {
      // (Only those that can lie closer than the closest yet.)
      let far = 0; for (let axis = 0; axis < 3; axis++) { const p = point.getComponent(axis), low = Math.min(triangles[t + axis], triangles[t + 3 + axis], triangles[t + 6 + axis]), high = Math.max(triangles[t + axis], triangles[t + 3 + axis], triangles[t + 6 + axis]); far = Math.max(far, low - p, p - high); }
      if (far >= least) continue;
      triangle.set(a.fromArray(triangles, t), b.fromArray(triangles, t + 3), c.fromArray(triangles, t + 6)).closestPointToPoint(point, near); least = Math.min(least, near.distanceTo(point));
    }
    return least;
  }).sort((x, y) => x - y);
}
const round = (radius, count, at) => Array.from({ length: count }, (_, i) => { const r = radius * Math.sqrt((i + .5) / count), turn = i * 2.39996; return at(r * Math.cos(turn), r * Math.sin(turn)); });
const written = async (objects, resolution = 1) => { const file = await exportedSTL(enlarged(objects, TIMES), [], { resolution }), triangles = stlTriangles(file.stl); return { triangles, count: triangles.length / 9, ready: printReady(triangles), told: file.told }; };

test('a Line cut\'s face, pulled again from its middle, comes out of the file where the pull carries it', async () => {
  for (const [radius, up] of [[.6, .5], [1, .8]]) {
    const { objects, ball, tools } = horn(), uncut = await written([...horn().objects]);
    tools.cut(tools.pixel(-3, 1.7), tools.pixel(3, 1.7)); const bend = again(ball, [0, 1.7, 0], [0, up, 0], radius); objects.push(bend);
    const face = taken(round(.3, 40, (x, z) => [x, 1.7, z]), bend), { triangles, count, ready } = await written(objects), off = strays(triangles, face);
    let top = -Infinity; for (let i = 1; i < triangles.length; i += 3) top = Math.max(top, triangles[i]);
    assert(Math.abs(top - (1.7 + up) * TIMES) < .05, `its top stands at ${top}, for ${(1.7 + up) * TIMES} mm`);
    assert(off.at(-1) < .15, `the face lies ${off.at(-1)} mm off at most`); assert(ready.passes, ready.said);
    assert(count < 1.3 * uncut.count, `${count} triangles, and ${uncut.count} for the horn uncut`);
  }
});

test('a Circle\'s wall, drawn in perspective, comes out there too; and the file is no larger for the cut', async () => {
  const { objects, ball, tools } = horn({ perspective: true }), uncut = await written([...horn().objects]);
  tools.circle(tools.screen(new THREE.Vector3(0, 1.2, 0)), 25);
  const cutter = cutterOf(objects), { bottomRadius, topRadius, height } = cutter.userData.sdf;
  assert(Math.abs(bottomRadius - topRadius) > .2 * bottomRadius, 'a cone, as the view has perspective');
  // The right-hand wall of the hole, through the middle of the horn, and a pull at it to the right.
  cutter.updateMatrixWorld(true); const wall = [], inverse = cutter.matrixWorld.clone().invert(), forward = new THREE.Vector3(0, 0, 1);
  for (let z = -.2; z <= .21; z += .1) for (let turn = -.8; turn <= .81; turn += .2) {
    // (Along the ray from the cutter's own axis: its radius is found by a few steps.)
    const at = new THREE.Vector3(0, 1.2, z), out = new THREE.Vector3(Math.cos(turn), Math.sin(turn), 0), local = new THREE.Vector3(); let low = 0, high = 1;
    for (let i = 0; i < 40; i++) { const r = (low + high) / 2; local.copy(at).addScaledVector(out, r).applyMatrix4(inverse); if (Math.hypot(local.x, local.z) < bottomRadius + (topRadius - bottomRadius) * (local.y / height + .5)) low = r; else high = r; }
    wall.push(at.addScaledVector(out, low).toArray());
  }
  const bend = again(ball, wall[wall.length >> 1], [.5, .1, 0], .6); objects.push(bend);
  const face = taken(wall, bend), { triangles, count, ready } = await written(objects), off = strays(triangles, face);
  assert(face.some((point, i) => point.x > wall[i][0] * TIMES + 10), 'the wall was carried');
  assert(off.at(-1) < .4 && off[off.length >> 1] < .05, `the wall lies ${off.at(-1)} mm off at most, ${off[off.length >> 1]} in the middle`);
  assert(ready.passes, ready.said); assert(count < 1.3 * uncut.count, `${count} triangles, and ${uncut.count} for the horn uncut`);
});

test('the two sides of a Slice, pulled again as one, still lie against each other: nothing lost between them, and nothing doubled', async () => {
  for (const [a, b, at] of [[[-3, 1.7], [3, 1.7], [0, 1.7, 0]], [[-.25, 3], [.1, -3], [0, .9, .55]]]) {
    const { objects, tools } = horn({ slice: true }); tools.cut(tools.pixel(...a), tools.pixel(...b));
    const pieces = objects.filter(mesh => mesh.userData.sliceId), both = group('Both', pieces); objects.unshift(both); assert.equal(pieces.length, 2);
    objects.push(again(both, at, [.5, .2, .1], .7)); const whole = horn(); whole.objects.push(again(whole.ball, at, [.5, .2, .1], .7));
    const sliced = await written(objects), uncut = await written(whole.objects);
    const share = volumeOf(sliced.triangles) / volumeOf(uncut.triangles); assert(Math.abs(share - 1) < .001, `${share} of the uncut form's clay`);
    assert.equal(openEdges(sliced.triangles), 0); assert(sliced.ready.passes, sliced.ready.said);
    assert(sliced.count < 1.3 * uncut.count, `${sliced.count} triangles, and ${uncut.count} for the horn uncut`);
  }
});

test('and they touch everywhere on the cut, also where one of them holds a shape more', () => {
  // (Half a millimetre apart or a hundredth, a gap lets the mesher's samples fall between them, and leaves specks inside.)
  for (const [where, radius, side] of [[[0, -1.2, 0], .3, 1], [[-4, 0, 0], 3.2, 0]]) {
    const { objects, tools } = horn({ slice: true }); tools.cut(tools.pixel(-3, 1.7), tools.pixel(3, 1.7));
    const pieces = objects.filter(mesh => mesh.userData.sliceId), more = sphere(9, 'Ball 2', radius), both = group('Both', pieces);
    more.position.set(...where); more.userData.sdf.blend = 0; more.userData.parentId = pieces[side].uuid; more.updateMatrixWorld();
    const bend = again(both, [0, 1.7, 0], [0, .6, 0], .5); objects.unshift(both); objects.push(more, bend);
    const cut = taken(round(.3, 4000, (x, z) => [x, 1.7, z]), bend).flatMap(point => point.toArray()), open = form(enlarged(objects, TIMES), Float32Array.from(cut)).reduce((count, value) => count + (value > 1e-4 ? 1 : 0), 0);
    assert.equal(open, 0, `${open} of 4000 points on the cut lie in neither side`);
  }
});

test('it is the form that a small box with the same face would cut: hollow, cut softly, or cut where it is widest; and so is a drag\'s preview', () => {
  // More than the clay's own outside is measured from a cutter: a wall's depth, a soft cut's round. And at a ball's widest the
  // face ends where the box about the clay does. (The wall and the blend in millimetres: enlarged leaves them as they are.)
  const kernel = new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)));
  const scenes = {
    'a Shell': [1.7, [0, 1.7, 0], [.3, .5, 0], (ball, objects) => { const set = group('Set', [ball]); set.userData.sdf = { operation: 'shell', wall: 7.5, blend: 0 }; objects.unshift(set); }],
    'a soft cut': [1.5, [0, 1.5, 0], [.2, .5, 0], (ball, objects, cutter) => { cutter.userData.sdf = { ...cutter.userData.sdf, blend: 6.25 }; delete cutter.userData.sdf.hardCut; }],
    'the ball\'s widest': [0, [.9, 0, 0], [.5, .3, 0], () => {}],
  };
  for (const [name, [height, at, move, make]] of Object.entries(scenes)) {
    const samples = spread(20000, [-1.2, -.2, -1.1].map(value => value * TIMES), [1.6, 2.9, 1.1].map(value => value * TIMES));
    const [whole, small] = [false, true].map(boxed => {
      const { objects, ball, tools } = horn(); tools.cut(tools.pixel(-3, height), tools.pixel(3, height)); const cutter = cutterOf(objects);
      if (boxed) {
        // (Its face looks down, as a Line's does that is drawn from left to right.)
        cutter.updateMatrixWorld(true); const face = new THREE.Vector3(-1, 0, 0).applyMatrix4(cutter.matrixWorld); assert(Math.abs(face.y - height) < 1e-6 && cutter.scale.x > 3);
        cutter.scale.setScalar(2); cutter.position.set(0, height + 2, 0); cutter.updateMatrixWorld(true);
      }
      make(ball, objects, cutter); objects.push(again(ball, at, move, .7)); enlarged(objects, TIMES); return { objects, values: form(objects, samples) };
    });
    let clay = 0, wrong = 0, apart = 0;
    for (let k = 0; k < whole.values.length; k++) { const [p, q] = [whole.values[k], small.values[k]]; if (q < 0) clay++; if (p < 0 !== q < 0 && Math.max(Math.abs(p), Math.abs(q)) > .05) wrong++; if (Math.abs(q) < 2) apart = Math.max(apart, Math.abs(p - q)); }
    assert(clay > 300, `${name}: ${clay} samples lie in the clay`); assert.equal(wrong, 0, `${name}: samples on the other side`); assert(apart < .1, `${name}: ${apart} mm apart near its surface`);
    const { objects } = whole, models = sdfFormParts(objects).filter(isSDF), corner = new THREE.Vector3(), corners = [];
    const made = executeVolumeJob(wasm, createVolumeKernel(new WebAssembly.Instance(kernel).exports), { objects: sdfJobObjects(models, objects), settings: { resolution: 2, decimation: 0 }, indexed: true, quality: 'preview', interactive: 2 });
    for (const part of made) for (let i = 0, model = models.find(mesh => mesh.uuid === part.id); i < part.vertices.length; i += 6) corners.push(...corner.fromArray(part.vertices, i).applyMatrix4(model.matrixWorld).toArray());
    const off = form(objects, Float32Array.from(corners)).reduce((far, value) => Math.max(far, Math.abs(value)), 0);
    assert(corners.length > 3000 && off < 3, `${name}: a corner of the preview lies ${off} mm off the settled form`);
  }
});

test('a pull that reaches the cutter beside the clay, and none of the clay, changes nothing of it', () => {
  // (Of such a cutter too a part alone is made. With no room beyond the clay, the part's side lay against the ball where it is
  // widest; and an Intersect's own depth is measured, as far down as its blend goes.)
  const samples = spread(20000, [-28, -28, -28], [28, 28, 28]);
  for (const blend of [0, 12]) {
    const [plain, reached] = [false, true].map(pulled => {
      const ball = sphere(0, 'Ball'), objects = [ball], tools = page(objects, { slice: false }); ball.userData.sdf.blend = 0; tools.selection.select([ball]);
      tools.cut(tools.pixel(-3, 0), tools.pixel(3, 0)); const cutter = cutterOf(objects);
      if (blend) { cutter.userData.sdf = { ...cutter.userData.sdf, operation: 'intersect', blend }; delete cutter.userData.sdf.hardCut; }
      if (pulled) objects.push(pull(ball, null, { at: [1.25, 0, 0], move: [0, .1, 0], radius: .25 }));
      return form(enlarged(objects, TIMES), samples);
    });
    let clay = 0, wrong = 0, apart = 0;
    for (let k = 0; k < plain.length; k++) { if (plain[k] < 0) clay++; if (plain[k] < 0 !== reached[k] < 0) wrong++; if (Math.abs(plain[k]) < 2) apart = Math.max(apart, Math.abs(plain[k] - reached[k])); }
    assert(clay > 3000, `${clay} samples lie in the clay`); assert.equal(wrong, 0, `with a blend of ${blend}: samples on the other side`); assert(apart < .2, `with a blend of ${blend}: ${apart} mm apart near the surface`);
  }
});

test('what a pull brings into the clay from beside it cuts there', () => {
  // The cutter pulled by itself: what now lies at the horn lay, when it was cut, a horn's width to the right.
  const { objects, ball, tools } = horn(), whole = [...objects]; tools.cut(tools.pixel(-3, 1.7), tools.pixel(3, 1.7));
  const bend = pull(cutterOf(objects), null, { at: [1.3, 1.9, 0], move: [-1.2, 0, 0], radius: 1, name: 'Soft move 2' }), rest = spread(40000, [-1, 1.4, -.6], [2.4, 2.6, .6]), now = carried(rest, bend);
  objects.push(bend); const uncut = form(whole, now), cut = form(objects, now); let clay = 0, wrong = 0; assert.equal(whole[0], ball);
  // (Judged where the horn is, a hair from its surface and from the face.)
  for (let k = 0; k < uncut.length; k++) if (uncut[k] < -.02 && Math.abs(rest[k * 3 + 1] - 1.7) > .03) { clay++; if (cut[k] < 0 !== rest[k * 3 + 1] < 1.7) wrong++; }
  assert(clay > 3000, `${clay} samples lie in the horn`); assert.equal(wrong, 0, `${wrong} of ${clay} are cut where they should stay, or stay where they are cut`);
});

test('a Lattice put round a cut form bends the cut with it, before a pull or after', () => {
  for (const first of ['pull', 'lattice']) {
    const { objects, ball, tools } = horn(); tools.cut(tools.pixel(-3, 1.7), tools.pixel(3, 1.7)); const cut = [...objects];
    const cage = lattice(null, ball, [0, 0, 0]); cage.scale.setScalar(6); cage.userData.lattice.offsets = Array.from({ length: 81 }, (_, i) => .12 * Math.sin(i * 2.4)); cage.updateMatrixWorld(true);
    const bend = again(ball, [0, 1.7, 0], [.3, .5, 0], .7), rest = spread(40000, [-1.1, -1.1, -1.1], [1.1, 2.2, 1.1]);
    const bent = { pull: points => carried(points, bend), lattice: points => new Float32Array(latticeGeometry(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(points, 3)).setAttribute('normal', new THREE.BufferAttribute(new Float32Array(points.length), 3)), cage.matrixWorld.clone().invert(), cage.userData.lattice.offsets).getAttribute('position').array) };
    const then = first === 'pull' ? 'lattice' : 'pull', now = bent[then](bent[first](rest)); objects.push(...first === 'pull' ? [bend, cage] : [cage, bend]);
    const before = form(cut, rest), after = form(objects, now); let clay = 0, wrong = 0;
    for (let k = 0; k < before.length; k++) if (Math.abs(before[k]) > .03) { if (before[k] < 0) clay++; if (before[k] < 0 !== after[k] < 0) wrong++; }
    assert(clay > 5000, `${clay} samples lie in the clay`); assert.equal(wrong, 0, `the ${first} first: ${wrong} samples are not where the two carry them`);
  }
});

test('and a pull that draws the cut far out where there is no clay stops nothing', () => {
  // A flat ring cut through as a bagel is, and its middle, where nothing is, drawn down by 150 mm. The cut's face goes
  // along, and as finely as the ring asks it was more than the converter takes ("Voxel resolution exceeds…").
  const ring = sphere(0, 'Ring'), set = group('Set', [ring]), objects = [set, ring], tools = page(objects, { slice: false });
  Object.assign(ring.userData, { kind: 'sdf-torus', sdf: { blend: 0, operation: 'union', majorRadius: 2, tubeRadius: .35 } });
  tools.selection.select([set]); tools.cut(tools.pixel(-3, .05), tools.pixel(3, .05)); objects.push(again(set, [0, 0, 0], [0, -6, 0], 1.2));
  const at = Array.from({ length: 24 }, (_, i) => [2 * Math.cos(i * Math.PI / 12) * TIMES, 2 * Math.sin(i * Math.PI / 12) * TIMES]), values = form(enlarged(objects, TIMES), Float32Array.from(at.flatMap(([x, z]) => [x, .75, z, x, 1.75, z])));
  for (const [i, value] of values.entries()) assert(Math.abs(value - (i % 2 ? .5 : -.5)) < .05, `${value} at half a millimetre ${i % 2 ? 'above' : 'below'} the cut`);
});

test('a small shape beside a large one is cut as finely as it is made itself', () => {
  const large = sphere(0, 'Large', 4), small = sphere(5, 'Small', .3), set = group('Set', [large, small]), objects = [set, large, small], tools = page(objects, { slice: false });
  large.userData.sdf.blend = small.userData.sdf.blend = 0; tools.selection.select([set]); tools.cut(tools.pixel(-9, .1), tools.pixel(9, .1));
  // (The face as the pull carries it, 0.6 mm to either side of it, over the small ball.)
  const bend = again(set, [5, .1, 0], [0, .4, 0], .5), sides = [-.024, .024].map(off => taken(round(.24, 60, (x, z) => [5 + x, .1 + off, z]), bend).flatMap(point => point.toArray()));
  objects.push(bend); enlarged(objects, TIMES); const [under, over] = sides.map(points => form(objects, Float32Array.from(points)));
  assert.deepEqual([under.filter(value => value >= 0).length, over.filter(value => value <= 0).length], [0, 0], 'clay gone below the face, and clay left above it');
});

test('and a cut near the edge of a converted form is not named as a thin shape, as a tiny one beside it is', () => {
  const kernel = new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)));
  const ball = coarse('Ball', true), tiny = sphere(.95, 'Tiny', .06), set = group('Set', [ball, tiny]), objects = [set, ball, tiny], tools = page(objects, { slice: false });
  tiny.userData.sdf.blend = 0; tools.selection.select([set]); tools.cut(tools.pixel(-3, .85), tools.pixel(3, .85)); cutterOf(objects).position.y += .13;
  objects.push(again(set, [0, 1, 0], [.05, .05, 0], .15)); enlarged(objects, TIMES); for (const mesh of objects) mesh.updateMatrixWorld(true);
  const models = sdfFormParts(objects).filter(isSDF), made = executeVolumeJob(wasm, createVolumeKernel(new WebAssembly.Instance(kernel).exports), { objects: sdfJobObjects(models, objects), settings: { resolution: 2, decimation: 0 }, indexed: true, quality: 'preview' });
  const named = new Set(made.flatMap(part => part.volume?.metrics.softened?.ids ?? [])); assert.deepEqual([...named].map(id => objects.find(mesh => mesh.uuid === id)?.name), ['Tiny']);
});

test('a line drawn in the air above a pulled form leaves its file as it is', async () => {
  // (What the form could feel of that cutter is 2.5 mm thick. Meshed as finely as that asks, at the Detail a new scene has, it is more than the mesher takes.)
  const file = async height => {
    const { objects, ball, tools } = horn(); if (height) { tools.cut(tools.pixel(-3, 1.7), tools.pixel(3, 1.7)); cutterOf(objects).position.y += height - 1.7; }
    objects.push(again(ball, [0, 2.4, 0], [.1, .2, 0], .5)); return written(objects, 2);
  };
  const [uncut, above] = [await file(), await file(3)]; assert.equal(above.count, uncut.count); assert(above.ready.passes, above.ready.said);
});

test('what is made of a cutter: no more triangles than half of the whole one would have, and far fewer while a hand drags', () => {
  const engine = new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)));
  /** The triangles that the converter is given of the cutter, the last of the scene's shapes. */
  const triangles = (objects, resolution, interactive) => {
    const kernel = createVolumeKernel(new WebAssembly.Instance(engine).exports), given = [];
    const told = Object.create(kernel, { convert: { value: (positions, ...rest) => { given.push(positions.length / 9); return kernel.convert(positions, ...rest); } } });
    for (const mesh of enlarged(objects, TIMES)) mesh.updateMatrixWorld(true);
    const models = sdfFormParts(objects).filter(isSDF); assert.equal(models.at(-1), cutterOf(objects));
    executeVolumeJob(wasm, told, { objects: sdfJobObjects(models, objects), settings: { resolution, decimation: 0 }, ...interactive ? { interactive } : {}, indexed: true, quality: interactive ? 'preview' : 'export' });
    assert.equal(given.length, models.length); return given.at(-1);
  };
  // All of a wide face taken hold of, and cut as finely as a small ball beside it is made: more than it is to have.
  const wide = () => {
    const large = sphere(0, 'Large', 4), small = sphere(5, 'Small', .3), set = group('Set', [large, small]), objects = [set, large, small], tools = page(objects, { slice: false });
    large.userData.sdf.blend = small.userData.sdf.blend = 0; tools.selection.select([set]); tools.cut(tools.pixel(-9, .1), tools.pixel(9, .1)); objects.push(again(set, [0, .1, 0], [0, .5, 0], 5.5)); return objects;
  };
  for (const [resolution, samples] of [[1, 40], [2, 56]]) { const count = triangles(wide(), resolution), half = 24 * samples ** 2; assert(count > half * .8 && count <= half, `Detail ${resolution}: ${count} of at most ${half}`); }
  const pulled = () => { const { objects, ball, tools } = horn(); tools.cut(tools.pixel(-3, 1.7), tools.pixel(3, 1.7)); objects.push(again(ball, [0, 1.7, 0], [0, .8, 0], 1)); return objects; };
  const [rest, dragged] = [triangles(pulled(), 1), triangles(pulled(), 1, 2)]; assert(dragged < rest * .35, `${dragged} triangles in steps twice as wide, ${rest} at rest`);
  // A file's job parts the sides of a solid where a small pull takes hold of them (bent-triangles.ts). Not those of a
  // cutter's face, which is made in sides of half a step there already: for a file it is what it is for the view at rest.
  // A pull 3.75 mm wide in the middle of the face, which takes hold of none of the clay's own surface. (Wrong version seen
  // to fail here: a cutter's sides parted as a solid's are, 3,006 triangles where 506.)
  const sharp = () => { const { objects, ball, tools } = horn(); tools.cut(tools.pixel(-3, 1.7), tools.pixel(3, 1.7)); objects.push(again(ball, [0, 1.7, 0], [0, .5, 0], .15)); return objects; };
  const [file, view] = [triangles(sharp(), 1), triangles(sharp(), 1, 1)];
  assert(view > 300 && file === view, `${file} triangles of the cutter for a file, ${view} for the view at rest`);
});
