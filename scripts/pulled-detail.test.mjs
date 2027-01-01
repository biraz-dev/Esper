import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { load } from './load-typescript.mjs';
import { converted, createVolumeKernel, group, isSDF, sdfJobObjects, sphere, volumeFieldAt, wasm } from './slice-kit.mjs';
import { pull } from './pulled-kit.mjs';
import { enlarged } from './slice-export-kit.mjs';

// How finely a pulled form is sampled for its mesh (src/volume.ts volumeJob, bentMemory). A plain shape that a Field bends
// had 1,024 MB at every Detail, and a form too large for its Detail went to the next of four fixed rungs (1.5, 2, 3 and 4
// times coarser). So a finer Detail could give a coarser file, and nothing said so: a ball with two broad pulls came out
// at 0.67 mm at Detail 4 and at 0.625 at Detail 3, and a body with a knob pulled on it at 0.59 mm at Details 2 and 4 and
// at 0.62 at Detail 3 (1 January). Now such a form has To SDF's allowance at its Detail, and where its own Detail does
// not fit, its mesh is sampled as finely as does.
//
// Wrong versions seen to fail here (WRONG in the comments below names them):
//  1. no search for the finest step: the rung as before
//  2. the search goes finer than the form's own Detail, as far as the step a thin shape beside it asks
//  3. a step that did not fit is kept when the search misses
//  4. the search stops within a fifth of the finest step, or after two turns
//  5. the search is for a file alone, not for what Slice and Make Panels keep
//  6. previews are searched too
//  7. the allowance is 1,024 MB at every Detail; or 2,048 at the finest; or larger at the first two
//  8. Matrix's pass keeps 1,024 MB
//  9. a form that was given a finer step than its Detail's is told as coarser than asked once that does not fit
// 10. the rungs counted from the finer step that a pull asks, not from the Detail's own (the draft as it first was)
// 11. the search made for the first form of a job alone
// 12. a pull that takes hold of another shape of its group counted for this one
// 13. a preview's sides parted as a file's are
// 14. no way back to the sides unparted where they do not fit parted
// 15. the search asks only whether a lattice fits the allowance, not whether a thin one fits as a surface does
// 16. the part of a cutter that a pull carries counted as asking the finer step that a pull gave its solids (the draft as
//     it stood until a reader's question, 1 January); or the Details of its solids told by their finer steps, or without
//     their size; or the lesser of its own step and theirs
// 17. such a part counted as asking nothing of its own
// 18. such a part counted as asking what its solids ask where its own Detail's step is the finer (a reader's, 1 January)
// (And a form with a converted mesh in it keeps the rungs: scripts/export-again.test.mjs holds one at twice its step.)
const { executeVolumeJob } = await load('volume');
const { sdfFormParts } = await load('sdf');
const engine = new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)));
const MiB = 1024 * 1024, SAMPLES = [40, 56, 80, 112], TIMES = 25;
const fresh = () => createVolumeKernel(new WebAssembly.Instance(engine).exports);

/** A plain shape with a name for its id (shapes fold in the order of their ids), and a soft pull beneath `owner`. */
function shape(kind, sdf, name, at = [0, 0, 0]) {
  const mesh = sphere(0, name); mesh.userData.kind = `sdf-${kind}`; mesh.userData.sdf = { blend: 0, operation: 'union', ...sdf };
  mesh.position.set(...at); mesh.uuid = `id-${name}`; mesh.updateMatrixWorld(); return mesh;
}
function pulled(owner, name, options) {
  const bend = pull(owner, null, { ...options, name }); bend.uuid = `id-${name}`; bend.userData.parentId = owner.uuid; return bend;
}
/** A body 80 mm across, a knob on it (`knob` its radius in the scene's units of 25 mm) with a small pull at its top, and a
 * rod 4 mm thin out of the body's side, which asks for a step of a seventh of a millimetre at every Detail. One form: its
 * lattice spans all three at the knob's step. */
function body(knob, aside = 0, tag = '') {
  const made = [shape('sphere', { radius: 1.6 }, `Body${tag}`, [aside, 0, 0]), shape('sphere', { radius: knob }, `Knob${tag}`, [aside, 1.5, 0]), shape('cube', { width: .16, height: .16, depth: 1.2 }, `Rod${tag}`, [aside, 0, 1.6])];
  return [...made, pulled(made[1], `Soft move 1${tag}`, { at: [aside, 1.5 + knob, 0], move: [0, .1, 0], radius: .3 })];
}
/** A block (200 mm each way, or `width` and `height` in the scene's units of 25 mm) with a knob 5 mm across half sunk in
 * its top, and a pull out of the knob half a millimetre wide, drawn 2.5 mm. */
function knobbed(width = 8, height = 8) {
  const block = shape('cube', { width, height, depth: width }, 'Block'), knob = shape('sphere', { radius: .1 }, 'Knob', [0, height / 2, 0]);
  return [block, knob, pulled(knob, 'Soft move 1', { at: [0, height / 2 + .1, 0], move: [0, .1, 0], radius: .02 })];
}
/** A group of `members`, with a name for its id. */
function held(name, members) {
  const set = group(name, members); set.uuid = `id-${name}`; for (const mesh of members) mesh.userData.parentId = set.uuid; return set;
}
/** `kernel`, noting in `log` how many triangles each conversion is handed. */
const counting = (kernel, log) => new Proxy(kernel, { get(target, key) {
  if (key === 'convert') return (positions, settings, external) => { log.push(positions.length / 9); return target.convert(positions, settings, external); };
  const value = Reflect.get(target, key, target);
  return typeof value === 'function' ? value.bind(target) : value;
} });
/** A ball 50 mm across, turned a little, with two broad pulls aslant. */
function turned() {
  const ball = shape('sphere', { radius: 1 }, 'Ball', [-.052, -.084, -.084]); ball.rotation.set(-.5845, -.3049, -.0208); ball.updateMatrixWorld();
  return [ball, pulled(ball, 'Soft move 1', { at: [.712, -.16, -.452], move: [.4406, -.0106, -.2791], radius: .9046 }),
    pulled(ball, 'Soft move 2', { at: [1.112, -.388, -.612], move: [-.7, -.4871, -.1847], radius: .8353 })];
}
/** The job for `objects` (as made above, 25 times as large) at `detail`: `file` as Export STL asks, so that its triangles
 * leave Esper; without it, as Slice and Make Panels ask; `quality` 'preview' as the view asks while the form is worked on. */
function job(objects, detail, { quality = 'export', file = true } = {}) {
  enlarged(objects, TIMES); for (const object of objects) object.updateMatrixWorld(true);
  const models = sdfFormParts(objects).filter(isSDF);
  return { objects: sdfJobObjects(models, objects), settings: { resolution: detail, decimation: 0 }, indexed: true, quality, ...(quality === 'export' && file ? { outgoing: true } : {}) };
}
/** The step that a form was sampled at (mm), and the cells that a lattice of that step has over the box of its mesh. */
function sampled(objects, detail, options) {
  const out = executeVolumeJob(wasm, options?.kernel ?? fresh(), job(objects, detail, options)), box = new THREE.Box3(), corner = new THREE.Vector3();
  const steps = [...new Set(out.filter(buffer => buffer.vertices.length).map(buffer => buffer.step))];
  assert.equal(steps.length, 1, `one lattice for the form: ${steps}`);
  for (const buffer of out) {
    const matrix = objects.find(object => object.uuid === buffer.id).matrixWorld;
    for (let i = 0; i < buffer.vertices.length; i += 6) box.expandByPoint(corner.fromArray(buffer.vertices, i).applyMatrix4(matrix));
  }
  const size = box.getSize(new THREE.Vector3());
  return { step: steps[0], cells: size.x * size.y * size.z / steps[0] ** 3, out };
}
const own = (across, detail) => across / SAMPLES[detail - 1];
const at = (step, looked, what) => assert(Math.abs(step / looked - 1) < 1e-6, `${what}: sampled at ${step.toFixed(5)} mm, where ${looked.toFixed(5)} was looked for`);

test('a pulled form is sampled at its own Detail where that fits, at the two finest Details too', { timeout: 300_000 }, () => {
  // (WRONG 7: with 1,024 MB at every Detail the ball came out at 0.670 mm at Detail 4, and the body at 0.741 at Detail 3.)
  for (const detail of [3, 4]) at(sampled(turned(), detail).step, own(50, detail), `a turned ball with two broad pulls, Detail ${detail}`);
  for (const detail of [2, 3]) at(sampled(body(.79), detail).step, own(39.5, detail), `a body with a knob 39.5 mm across, Detail ${detail}`);
});

test('where its own Detail does not fit, a pulled form is sampled as finely as does: no coarser at a finer Detail', { timeout: 300_000 }, () => {
  // The knob is 33 mm across. Its steps at Details 1 and 2 fit (the rod's does not: the form is sampled at its own Detail,
  // as it was; WRONG 2 made both files as heavy as the allowance takes, at 0.55 mm). At Details 3 and 4 the lattice is
  // past the mesher's 8 million cells, and the same step fits at both.
  const [first, second, third, fourth] = [1, 2, 3, 4].map(detail => sampled(body(.66), detail));
  at(first.step, own(33, 1), 'Detail 1'); at(second.step, own(33, 2), 'Detail 2');
  for (const [detail, made] of [[3, third], [4, fourth]]) {
    assert(made.step > own(33, detail) * 1.05 && made.step < second.step * .85, `Detail ${detail}: sampled at ${made.step.toFixed(4)} mm; its own step is ${own(33, detail).toFixed(4)}, Detail 2's ${second.step.toFixed(4)}`);
    // (WRONG 1: 5.2 and 6.0 million at the rungs; WRONG 4: fewer than 7 million. The lattice itself has 8: it reaches past the mesh.)
    assert(made.cells > 7.2e6 && made.cells < 8e6, `Detail ${detail}: ${(made.cells / 1e6).toFixed(2)} million cells over the box of its mesh, of the 8 million the mesher takes`);
  }
  assert(Math.abs(fourth.step / third.step - 1) < .01, `${fourth.step.toFixed(5)} mm at Detail 4, ${third.step.toFixed(5)} at Detail 3`);
  // (WRONG 5.) What Slice and Make Panels keep is a mesh that stays, and is sampled as a file is.
  at(sampled(body(.66), 3, { file: false }).step, third.step, 'Detail 3, as a command asks');
});

test('what is meshed while a pulled form is worked on keeps the rungs', { timeout: 300_000 }, () => {
  // (WRONG 6. A preview is made again at every change: it is not searched.)
  at(sampled(body(.66), 3, { quality: 'preview' }).step, own(33, 3) * 1.5, 'Detail 3');
  at(sampled(body(.66), 4, { quality: 'preview' }).step, own(33, 4) * 2, 'Detail 4');
  // (WRONG 13.) And it is converted from the mesher's own triangles, bent: only a file has its sides parted where a pull
  // takes hold of them (a ball with a needle: 56,314 triangles where 45,076). So a view of the needle is handed as many
  // as a view of the same ball with a broad pull, which parts nothing.
  const handed = (quality, options = { move: [0, 1, 0], radius: .1 }) => { const ball = shape('sphere', { radius: 1 }, 'Ball'), log = [];
    executeVolumeJob(wasm, counting(fresh(), log), job([ball, pulled(ball, 'Soft move 1', { at: [0, 1, 0], ...options })], 1, { quality })); assert.equal(log.length, 1); return log[0]; };
  const [view, file, broad] = [handed('preview'), handed('export'), handed('preview', { move: [0, .3, 0], radius: 2 })];
  assert(view > 1000 && view === broad, `${view} triangles are converted for a view of a ball with a needle, ${broad} for one with a broad pull`);
  assert(file > view * 1.1, `${view} triangles are converted for a view, ${file} for a file`);
});

test('a large form with a small pulled shape on it is written as it always was, or finer', { timeout: 300_000 }, () => {
  // The knob's Detail asks an eighth of a millimetre at Detail 1 and 0.089 at Detail 2, and the block is 200 mm long: the
  // form fitted twelve and sixteen times coarser (1.5 and 1.43 mm), the coarsest rungs there are, and was written so.
  // (WRONG 10: counted from the sixteenth of a millimetre that the pull asks, the coarsest rung is 1 mm, which does not
  // fit: "Volume sampling exceeds the 1024 MiB processing budget", at both.) Now it is as fine as fits, 1.18 mm at both.
  for (const [detail, rung] of [[1, 12], [2, 16]]) {
    const made = sampled(knobbed(), detail), was = own(5, detail) * rung;
    assert(made.step > 1 && made.step < was * .95, `Detail ${detail}: sampled at ${made.step.toFixed(4)} mm, where it was written at ${was.toFixed(4)}`);
  }
  // (And refused at Detail 3, as it was: at the coarsest rung, 1 mm, its lattice is past the mesher's 8 million cells.)
  assert.throws(() => sampled(knobbed(), 3), /processing budget/, 'Detail 3');
  // The same knob on a slab 300 mm wide and 12 thick, which was written at 0.857 mm at every Detail (fourteen steps across
  // the slab). Its lattice is thin, and of a thin one the surface is what takes the memory: it must fit as a surface does
  // too. (WRONG 15: asked of the allowance alone, the search came to a step near 0.74 mm, and the slab was refused:
  // "Volume sampling exceeds the 1024 MiB processing budget".) Now it is 0.82 mm.
  for (const detail of [1, 2, 3]) {
    const made = sampled(knobbed(12, .48), detail);
    assert(made.step > .78 && made.step < 12 / 14 * .99, `the slab, Detail ${detail}: sampled at ${made.step.toFixed(4)} mm, where it was written at ${(12 / 14).toFixed(4)}`);
  }
});

test('every form of a job is sampled as finely as fits, not the first alone', { timeout: 300_000 }, () => {
  // Two bodies 300 mm apart in one file, each past the mesher's cells at its own Detail 3. (WRONG 11: the second stayed
  // at the rung, one and a half times its Detail's step.)
  const out = executeVolumeJob(wasm, fresh(), job([...body(.66), ...body(.66, 12, ' 2')], 3));
  const steps = ['id-Knob', 'id-Knob 2'].map(id => out.find(buffer => buffer.id === id).step);
  for (const [i, step] of steps.entries()) assert(step > own(33, 3) * 1.05 && step < own(33, 3) * 1.45, `form ${i + 1}: sampled at ${step.toFixed(4)} mm; its own step is ${own(33, 3).toFixed(4)}, the rung ${(own(33, 3) * 1.5).toFixed(4)}`);
  assert(Math.abs(steps[1] / steps[0] - 1) < .02, `${steps[0].toFixed(5)} and ${steps[1].toFixed(5)} mm`);
});

test('a pull that takes hold of another shape of its group asks nothing of this one', { timeout: 300_000 }, () => {
  // Two balls 50 mm across, 150 mm apart, in one group. A needle is pulled out of the first by a pull on the group, which
  // bends both and takes hold of the first alone; the second has a broad pull of its own, which asks no finer step.
  // (WRONG 12: the second ball at 0.45 mm too, where its Detail asks 1.25.)
  const a = shape('sphere', { radius: 1 }, 'Ball A'), b = shape('sphere', { radius: 1 }, 'Ball B', [6, 0, 0]), set = held('Set', [a, b]);
  const objects = [set, a, b, pulled(set, 'Soft move 1', { at: [0, 1, 0], move: [0, 1, 0], radius: .1 }), pulled(b, 'Soft move 2', { at: [6, 1, 0], move: [0, .3, 0], radius: .6 })];
  const out = executeVolumeJob(wasm, fresh(), job(objects, 1)), step = id => out.find(buffer => buffer.id === id).step;
  at(step('id-Ball B'), own(50, 1), 'the ball that the needle was not pulled out of');
  at(step('id-Ball A'), own(50, 4), 'the ball with the needle');
});

test('a pulled form that is short of memory with its sides parted is converted as it was before they were', { timeout: 300_000 }, () => {
  // A plate 60 mm long with a hair pulled out of it, at Detail 1. Its sides parted are more triangles, and their
  // conversion takes more memory (114 MB where 108): with 784 to 792 MiB held beside it the plate was refused ("Converting
  // this mesh at this detail needs about 114 MB, and its RAM allowance leaves 113 MB"), where it had always been written.
  // (WRONG 14.) So with the most held beside it that still lets it be written (792 MiB), it is converted from the mesher's
  // own triangles, as a view is: 173,152 of them, where its parted sides are 184,636.
  const plate = () => { const made = shape('cube', { width: 2.4, height: .5, depth: 2 }, 'Plate'); return [made, pulled(made, 'Soft move 1', { at: [0, .25, 0], move: [0, .3, 0], radius: .04 })]; };
  const handed = (megabytes, quality = 'export') => { const log = [];
    try { executeVolumeJob(wasm, counting(holding(fresh(), megabytes * MiB), log), job(plate(), 1, { quality })); } catch (error) { return { refused: error.message }; }
    return { triangles: log[0] }; };
  const file = handed(0), view = handed(0, 'preview');
  assert(view.triangles > 1000 && file.triangles > view.triangles * 1.05, `${view.triangles} triangles are converted for a view, ${file.triangles} for a file`);
  let fits = 0, over = 1024;
  assert(handed(over).refused, 'refused beside 1,024 MiB');
  while (over - fits > 2) { const middle = Math.round((fits + over) / 2); if (handed(middle).refused) over = middle; else fits = middle; }
  assert(fits > 600, `written beside ${fits} MiB at the most`);
  assert.equal(handed(fits).triangles, view.triangles, `beside ${fits} MiB, the most that it is written with: the triangles converted`);
  assert.equal(handed(fits - 40).triangles, file.triangles, `and beside ${fits - 40} MiB`);
});

/** `kernel`, saying that it holds `bytes` more than it does, whatever it lets go of: as where the job's own volumes weigh so much. */
const holding = (kernel, bytes) => new Proxy(kernel, { get(target, key) {
  if (key === 'memoryBytes') return target.memoryBytes + bytes;
  const value = Reflect.get(target, key, target);
  return typeof value === 'function' ? value.bind(target) : value;
} });

test('a plain shape that is bent has To SDF\'s RAM allowance at its Detail, in Matrix\'s pass too', { timeout: 300_000 }, () => {
  const ball = () => { const made = shape('sphere', { radius: 1 }, 'Ball'); return [made, pulled(made, 'Soft move 1', { at: [0, 1, 0], move: [0, .3, 0], radius: .6 })]; };
  // (WRONG 7.) A job that holds more than any allowance says which it had.
  for (const [detail, megabytes] of [[1, 1024], [2, 1024], [3, 2048], [4, 4096]])
    assert.throws(() => executeVolumeJob(wasm, holding(fresh(), 5000 * MiB), job(ball(), detail)), new RegExp(`exceeds the ${megabytes} MiB processing budget`), `Detail ${detail}`);
  // (WRONG 8.) Matrix asks the form's distances of the same kernel: with all but a gigabyte of its allowance taken it
  // still answers, and with more than 1,024 MB taken at the first Detail it does not.
  // (Distances are told as far as the reach asked, 50 mm.)
  const asked = (detail, megabytes) => volumeFieldAt(wasm, holding(fresh(), megabytes * MiB), job(ball(), detail), new Float32Array([0, 0, 0, 0, 200, 0]), 50);
  for (const [detail, megabytes] of [[3, 1024], [4, 3072]]) {
    const [inside, outside] = asked(detail, megabytes);
    assert(inside < -20 && inside > -30 && outside > 45, `Detail ${detail} beside ${megabytes} MB: ${inside} at the ball's middle, ${outside} far above it`);
  }
  assert.throws(() => asked(1, 1100), /RAM allowance|processing budget/, 'Detail 1 beside 1,100 MB');
});

/** A converted ball far from the rest, with a small pull: in a file with other forms, where the page reads what it says of
 * the whole job (src/main-files.ts: "Volumes sampled 1.5× coarser to fit the RAM allowance"). */
function farOff() {
  const far = converted('Far'); far.uuid = 'id-Far'; far.position.x = 12; far.updateMatrixWorld();
  far.geometry = mergeVertices(new THREE.BufferGeometry().setAttribute('position', new THREE.IcosahedronGeometry(1, 12).getAttribute('position')));
  far.userData.volume = { voxelSize: 2 / 24, previewVoxelSize: 2 / 24, exportVoxelSize: 2 / 24, bandVoxels: 4, memoryLimitMB: 64 };
  return [far, pulled(far, 'Soft move 3', { at: [12, 1, 0], move: [0, .3, 0], radius: .6 })];
}
/** A ball 50 mm across with two thin horns 75 mm long out of its sides and a thicker one out of its top, which a block far
 * longer than the form cuts across: so only what the form can feel of the block is made (src/cutter-part.ts). A thin pull
 * on the group carries the cut. With `beside`, a ball 20 mm across between the horns, which the block cuts too. */
function carried(beside = false) {
  const ball = shape('sphere', { radius: 1 }, 'Ball'), small = beside ? [shape('sphere', { radius: .4 }, 'Small', [3, 2.3, 3])] : [];
  const cutter = shape('cube', { width: 20, height: 4, depth: 20, operation: 'subtract', hardCut: true }, 'Cut', [0, 4.3, 0]), set = held('Set', [ball, ...small, cutter]);
  return [set, ball, ...small, cutter, pulled(ball, 'Soft move 1', { at: [1, 0, 0], move: [3, 0, 0], radius: .14 }), pulled(ball, 'Soft move 2', { at: [0, 0, 1], move: [0, 0, 3], radius: .14 }),
    pulled(ball, 'Soft move 3', { at: [0, 1, 0], move: [0, 1.6, 0], radius: .3 }), pulled(set, 'Soft move 4', { at: [0, 2.3, 0], move: [0, .3, 0], radius: .1 })];
}
/** What a file's job for `objects` at `detail` tells: the step of the plain form named, and what the converted ball's part says of the job. */
function told(objects, name, detail = 1) {
  const out = executeVolumeJob(wasm, fresh(), job(objects, detail)), other = out.find(buffer => buffer.id === 'id-Far');
  assert(other.volume?.metrics && other.volume.metrics.triangles > 1000, 'the converted ball tells of the job');
  return { step: out.find(buffer => buffer.id === name).step, coarsened: other.volume.metrics.coarsened, why: other.volume.metrics.coarsenedFor };
}

test('a form given a finer step than its Detail\'s is not told as coarser than asked while it is as fine as its Detail', { timeout: 300_000 }, () => {
  // Two long thin horns out of a ball ask the finest Detail's step of its file (scripts/pulled-export.test.mjs), which at
  // Detail 1 does not fit the lattice that spans both. (WRONG 9: "Volumes sampled 1.0× coarser to fit the RAM allowance".)
  const ball = shape('sphere', { radius: 1 }, 'Ball');
  const horned = told([ball, pulled(ball, 'Soft move 1', { at: [1, 0, 0], move: [2, 0, 0], radius: .14 }), pulled(ball, 'Soft move 2', { at: [0, 1, 0], move: [0, 2, 0], radius: .14 }), ...farOff()], 'id-Ball');
  assert(horned.step > own(50, 4) * 1.01 && horned.step < own(50, 1) * .5, `the horned ball: sampled at ${horned.step.toFixed(4)} mm; the finest Detail's step is ${own(50, 4).toFixed(4)}, its own ${own(50, 1)}`);
  assert.equal(horned.coarsened, undefined, 'told as coarser than asked');
  assert.equal(horned.why, undefined, 'and why');
});

test('a thin plain shape beside a pulled form is told as sampled more coarsely, as it was', { timeout: 300_000 }, () => {
  // A rod 14 mm thin asks for half a millimetre (28 steps across), finer than the knob's Detail, and is given 0.75 where
  // that does not fit. (WRONG 9, the other way: measured against the knob's Detail alone, nothing was told any more.)
  const made = body(.66); made[2].userData.sdf.width = made[2].userData.sdf.height = .56;
  const thick = told([...made, ...farOff()], 'id-Knob');
  at(thick.step, 14 / 28 * 1.5, 'the form with the rod');
  assert(Math.abs(thick.coarsened - 1.5) < 1e-6, `told as ${thick.coarsened} times coarser than asked`);
  assert.equal(thick.why, 'memory');
});

test('the face of a cut that a thin pull carries asks what the Details of its solids ask, not the finer step that a pull gave them', { timeout: 300_000 }, () => {
  // At Detail 3 the ball's own step is 0.625 mm. Its thin horns ask the finest Detail's, which is past the mesher's cells:
  // the form comes out at 0.58 mm, finer than its Detail, where it was written at 0.94 and told as 1.5 times coarser. The
  // cutter's part is made as finely as the finest of its solids (src/volume.ts prepareAll), and so follows that finer
  // step. (WRONG 16: what the part asks counted so too: "Sampled 1.2× coarser: one lattice spans the form, and the mesher
  // takes at most 8 million cells", of a file that is finer than its Detail.)
  const alone = told([...carried(), ...farOff()], 'id-Ball', 3);
  assert(alone.step > own(50, 4) * 1.05 && alone.step < own(50, 3) * .97, `sampled at ${alone.step.toFixed(4)} mm; the finest Detail's step is ${own(50, 4).toFixed(4)}, its own ${own(50, 3)}`);
  assert.equal(alone.coarsened, undefined, 'told as coarser than asked');
  assert.equal(alone.why, undefined, 'and why');
  // With a ball 20 mm across between the horns, which the same block cuts: the part asks what that ball's Detail asks, no
  // finer than its own length allows (0.44 mm), as it always did, and the form is told as coarser than that.
  // (WRONG 17: nothing told, where 1.6 times was told at 0.71 mm.)
  const beside = told([...carried(true), ...farOff()], 'id-Ball', 3);
  assert(beside.step > own(50, 4) * 1.05 && beside.step < own(50, 3) * .97, `with a small ball: sampled at ${beside.step.toFixed(4)} mm`);
  assert(beside.coarsened > 1.2 && beside.coarsened < 1.45, `with a small ball: told as ${beside.coarsened} times coarser than asked`);
  assert.equal(beside.why, 'cells');
});

test('a cutter thinner than its solids, whose part a pull carries, asks its own Detail\'s step as it always did', { timeout: 300_000 }, () => {
  // A ball 50 mm across with a box 20 mm square through its middle, both in one group, and a broad pull on the group that
  // takes hold at the cut, so that of the box only what the ball can feel is made. At Detail 4 that part's own step,
  // 0.22 mm, is finer than the ball's 0.45: the part asks it, as the whole cutter always did, and the form, which the
  // mesher's cells hold at 0.26 mm, is told as 1.15 times coarser than asked (on the page before: 1.5 times, at 0.33 mm).
  // (WRONG 18: nothing told, of a cutter whose own Detail asks more than the file has.)
  const ball = shape('sphere', { radius: 1 }, 'Ball'), cutter = shape('cube', { width: .8, height: .8, depth: 4, operation: 'subtract', hardCut: true }, 'Cut'), set = held('Set', [ball, cutter]);
  const thin = told([set, ball, cutter, pulled(set, 'Soft move 1', { at: [0, .4, 0], move: [0, .2, 0], radius: .6 }), ...farOff()], 'id-Ball', 4);
  assert(thin.step > own(50, 4) / 2 * 1.05 && thin.step < own(50, 4) / 2 * 1.3, `sampled at ${thin.step.toFixed(4)} mm; the part's own step is ${(own(50, 4) / 2).toFixed(4)}`);
  assert(thin.coarsened > 1.05 && thin.coarsened < 1.3, `told as ${thin.coarsened} times coarser than asked`);
  assert.equal(thin.why, 'cells');
});
