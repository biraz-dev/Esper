import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { load } from './load-typescript.mjs';
import { converted, createVolumeKernel, sphere, wasm } from './slice-kit.mjs';
import { pull } from './pulled-kit.mjs';

// A form is meshed within its RAM allowance, less what the two modules and the page's own caches hold. What an earlier
// job had left there for later ones (the volumes it read, what its fields had worked out, the source normals found for
// its corners, the surface it had split and the grid it had bent) counted as held: the same form came out of a session's
// second export a step coarser than out of its first, or was refused (found on 31 December, on pulled forms at the two
// finest Details). Now every place that finds memory short lets go of all that before it refuses or samples more
// coarsely, and a job whose triangles leave Esper begins with nothing kept (src/volume.ts letGo).
//
// Wrong cures that these tests were seen to fail on, twenty of them. A conversion short of memory that does not let go,
// that lets go for its allowance and not for the kernel's own two gigabytes, or that lets go and does not reckon again.
// A lattice that lets go of the fields' work alone, as before, of nothing, or without reckoning again. The split of a
// surface refused with what is kept still held. Letting go of the kernel's alone, of the page's alone, of all but the
// surface the page split, of all but the grid it bent, or in the kernel of the fields' work alone. A file's job that
// begins as any other; every job beginning with nothing kept; a job that finds more kept than its whole allowance refused
// as it begins. And a kernel that keeps its volumes, that drops them and goes on listing them, that forgets them and
// does not drop them, that keeps what its fields worked out, or that keeps the source normals it found (the engine built
// without the line that clears them, rust/src/field.rs clear_caches).
//
// And a view is no file: where its lattice does not fit, it clears what the fields worked out, as it always did, and
// keeps the volumes (the last test but two; wrong versions seen to fail there: a view that lets go of all that is kept,
// as what stays does, whether in the check of the memory itself or for want of being told by the ladder that it is a
// view; and one that clears nothing). And a conversion short of memory that lets go of the grid its own job has bent
// (the last test but one: until it was written, 1 January, that wrong version passed every test here). And the check of
// a lattice's memory that lets go and does not reckon again, which the tests of the two forms saw until the ladder of
// steps came to begin with the Detail's own: the next rung then reckons for it, and only a thin pull's finer step comes
// out a hair coarser for it, the second time (the last test).
const { executeVolumeJob, clearVolumeCaches } = await load('volume');
const { meshSDFAsync } = await load('sdf');
const engine = new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)));
const MiB = 1024 * 1024, KEPT = 600;

/** A converted ball `samples` steps across with a RAM allowance of `memory` MB, a horn pulled out of its top: its scene.
 * (The same ids each time: shapes fold in the order of their ids.) */
function ball(samples, memory) {
  const mesh = converted(`Ball ${samples}`), step = 2 / samples; mesh.uuid = `ball-${samples}`;
  mesh.geometry = mergeVertices(new THREE.BufferGeometry().setAttribute('position', new THREE.IcosahedronGeometry(1, 12).getAttribute('position')));
  mesh.userData.volume = { voxelSize: step, previewVoxelSize: step, exportVoxelSize: step, bandVoxels: 4, memoryLimitMB: memory };
  const bend = pull(mesh, null, { at: [0, 1, 0], move: [0, .6, 0], radius: .6 }); bend.uuid = `pull-${samples}`; bend.userData.parentId = mesh.uuid;
  return [mesh, bend];
}
/** What the page's own job for `objects` at export detail comes to on `kernel`: its triangles, how much coarser than asked
 * they are, a digest of the mesh and what the job tells of itself; or why it was refused. `file`: as Export STL asks (src/main-files.ts), so that its
 * triangles leave Esper; without it, as Slice and Make Panels ask; `quality` 'preview' as the view asks while the form is
 * worked on. (As on the page, a converted mesh keeps the grid that its first job makes, and hands it to its later ones.) */
async function meshed(kernel, objects, file = false, quality = 'export') {
  let told;
  const runner = { async run(job) {
    const out = executeVolumeJob(wasm, kernel, job), [buffer] = out, digest = createHash('sha256');
    for (const array of [buffer.vertices, buffer.index]) if (array) digest.update(new Uint8Array(array.buffer, array.byteOffset, array.byteLength));
    // (A plain shape's buffer tells of no job: only a converted mesh's carries the job's figures.)
    told = { triangles: (buffer.index?.length ?? buffer.vertices.length / 6) / 3, coarsened: buffer.volume?.metrics.coarsened ?? 1, digest: digest.digest('hex'),
      metrics: buffer.volume?.metrics, step: buffer.step };
    return out;
  } };
  try { await meshSDFAsync(objects, { resolution: 1, decimation: 0 }, undefined, runner, false, quality, quality, objects, 0, file); }
  catch (error) { return { refused: error.message }; }
  return told;
}
/** A kernel on an engine of its own; with `calls`, noting there each volume that it hands to the engine anew ('volume'),
 * and each time that it asks the engine to let go of all it keeps, the normals found for the last form's corners too
 * ('normals'; an engine from before that call has none to note). */
function fresh(calls) {
  const { exports } = new WebAssembly.Instance(engine);
  if (!calls) return createVolumeKernel(exports);
  const noted = { nv_volume_add: { value: (...given) => { calls.push('volume'); return exports.nv_volume_add(...given); } } };
  if (exports.nv_field_let_go) noted.nv_field_let_go = { value: () => { calls.push('normals'); return exports.nv_field_let_go(); } };
  return createVolumeKernel(Object.create(exports, noted));
}
/** The kernel of a session that has made nothing yet, with nothing kept here either. (What was bent last stays kept here
 * whatever is cleared, src/volume.ts clearVolumeCaches: so a form of a few steps is bent first, on a kernel of its own.) */
async function session(calls) {
  const small = await meshed(fresh(), ball(16, 1024));
  assert(small.triangles > 100, `the small form: ${small.refused ?? small.triangles}`);
  clearVolumeCaches();
  return fresh(calls);
}
/** `kernel`, noting in `calls` when it is asked to let go, to clear what its fields worked out ('fields') and to convert. With `held`, it says that it holds that many
 * bytes more, from earlier work, until it lets go, and refuses a conversion beside them as the engine does, which counts
 * what it holds besides against its own two gigabytes whatever it is allowed (rust/src/volume.rs prepare_conversion).
 * (In place of an earlier job that had left as much: no test may hold two gigabytes.) */
function watched(kernel, calls, held = 0) {
  return new Proxy(kernel, { get(target, key) {
    if (key === 'letGo') return () => { calls.push('letGo'); held = 0; return target.letGo(); };
    if (key === 'clearFieldCaches') return () => { calls.push('fields'); return target.clearFieldCaches(); };
    if (key === 'memoryBytes') return target.memoryBytes + held;
    if (key === 'convert') return (positions, settings, external) => {
      calls.push('convert');
      if (held + target.memoryBytes + target.conversionBytes(positions, settings) > 2048 * MiB) throw new Error('Conversion needs more memory than the converter\'s two gigabytes leave free, whatever the RAM allowance.');
      return target.convert(positions, settings, external);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
}
const same = (later, first, what) => {
  assert(!later.refused, `${what}: ${later.refused}`);
  assert.equal(`${later.triangles} triangles, ${later.coarsened} times coarser`, `${first.triangles} triangles, ${first.coarsened} times coarser`, what);
  assert.equal(later.digest, first.digest, `${what}: the same mesh`);
};

// Two forms at the edge of their allowances, each after a larger one (120 steps across: it left 31 MiB in the kernel and
// 17 here). The first, 164 across with 128 MB, is converted with 5 MiB to spare when it comes first; after the other it
// was refused: "Converting this mesh at this detail needs about 112 MB, and its RAM allowance leaves 85 MB." The second,
// 93 across with 64 MB, has its own detail when it comes first (256,772 triangles); after the other it was sampled 1.5
// times more coarsely (114,156). Each both ways: meshed for a command, where what is kept is let go of only where memory
// is short, and written to a file, which begins with nothing kept. And each twice over, the second time with the grid its
// first job made, as the page hands it on.
const FORMS = [[164, 128, 2], [93, 64, 1]];
for (const file of [false, true]) {
  test(`a form ${file ? 'written to a file' : 'meshed for a Slice or for panels'} after another comes out as it does first in a session, neither refused nor coarser`, { timeout: 300_000 }, async () => {
    for (const [samples, memory, coarser] of FORMS) {
      const first = await meshed(await session(), ball(samples, memory), file);
      assert(!first.refused, `${samples} across, made first: ${first.refused}`);
      assert(Math.abs(first.coarsened - coarser) < 1e-9, `${samples} across, made first, is sampled ${first.coarsened} times more coarsely than asked`);
      const kernel = await session(), form = ball(samples, memory), before = await meshed(kernel, ball(120, 1024), file);
      assert(before.triangles > 100_000, `the form before it: ${before.refused ?? before.triangles}`);
      same(await meshed(kernel, form, file), first, `${samples} across, after another`);
      same(await meshed(kernel, form, file), first, `${samples} across, once more`);
    }
  });
}

test('a kernel that has let go holds what it held before it had made anything', { timeout: 300_000 }, async () => {
  const kernel = await session(), began = kernel.memoryBytes;
  assert(!(await meshed(kernel, ball(120, 1024))).refused);
  const kept = kernel.memoryBytes - began;
  assert(kept > 16 * MiB, `the job leaves ${kept} bytes kept`);
  kernel.letGo();
  assert(kernel.memoryBytes - began < MiB / 4, `${kernel.memoryBytes - began} bytes more than before`);
});

test('what is let go of is also what the page itself keeps: the surface it split and the grid it bent', { timeout: 300_000 }, async () => {
  const kernel = await session(), form = ball(60, 1024), [, bend] = form;
  assert(!(await meshed(kernel, form)).refused);
  // (Kept for the jobs of one command: the next job of the same form takes the grid that the first one bent, and one of
  // the same mesh pulled another way the surface that the first one split.)
  assert.equal((await meshed(kernel, form)).metrics.evaluatedCached, true, 'the grid bent before is taken');
  bend.userData.field.translation = [0, .5, 0];
  const pulled = await meshed(kernel, form);
  assert.equal(pulled.metrics.surfaceCached, true, 'the surface split before is taken');
  assert.equal((await meshed(kernel, form)).metrics.evaluatedCached, true, 'and its grid, the next time');
  // A file of a mesh that nothing bends: its job begins with nothing kept, and puts nothing of its own in their place.
  const plain = ball(16, 1024).slice(0, 1);
  assert(!(await meshed(kernel, plain, true)).refused);
  const later = await meshed(kernel, form);
  assert.notEqual(later.metrics.evaluatedCached, true, 'the bent grid was let go of');
  assert.equal(later.metrics.surfaceCached, false, 'the surface was let go of');
  same(later, pulled, 'made anew');
});

test('a form that is short of memory still takes the grid it bent before, and converts nothing anew', { timeout: 300_000 }, async () => {
  // 164 steps across with 128 MB: its lattice does not fit at its own detail, and each job of it lets go of what is kept
  // for later jobs before it samples twice as coarsely. Not of the bent surface and its distances that the job holds
  // itself: that frees nothing while it has them. (As it was: they were forgotten with the rest, and every view of such a
  // form converted its bent surface anew though nothing had changed, 1.1 s where 0.4.)
  for (const [samples, memory, coarser] of FORMS.slice(0, 1)) {
    const calls = [], kernel = watched(await session(), calls), form = ball(samples, memory), first = await meshed(kernel, form);
    assert(!first.refused, `${samples} across: ${first.refused}`);
    assert(Math.abs(first.coarsened - coarser) < 1e-9 && calls.includes('letGo'), `${samples} across is sampled ${first.coarsened} times more coarsely (${calls.join(', ')})`);
    for (const what of ['made again', 'and once more']) {
      calls.length = 0; const again = await meshed(kernel, form);
      same(again, first, `${samples} across, ${what}`);
      assert.equal(again.metrics.evaluatedCached, true, `${samples} across, ${what}: the grid bent before is taken`);
      assert(calls.includes('letGo') && !calls.includes('convert'), `${samples} across, ${what}: ${calls.join(', ')}`);
    }
  }
});

test('a job whose triangles leave Esper begins with nothing kept, and another lets go only where memory is short', { timeout: 300_000 }, async () => {
  for (const file of [true, false]) {
    const calls = [], kernel = watched(await session(), calls);
    assert(!(await meshed(kernel, ball(60, 1024), file)).refused);
    assert(calls.includes('convert'), 'the job converts');
    // (Kept between the jobs of a command: the grid a drag bent, which its release takes; the volumes that a sliced
    // form's two sides share; what a Matrix pass reads again.)
    assert.equal(calls.indexOf('letGo'), file ? 0 : -1, `${file ? 'leaving Esper' : 'for a command'}: ${calls.join(', ')}`);
  }
});

test('a conversion that the kernel\'s own two gigabytes would not hold beside what it keeps lets go of that first', { timeout: 300_000 }, async () => {
  const alone = await meshed(await session(), ball(60, 4096));
  assert(!alone.refused, alone.refused);
  // (The allowance, 4,096 MB, has room for both: only the kernel's ceiling is short.)
  const calls = [], beside = await meshed(watched(await session(), calls, 2040 * MiB), ball(60, 4096));
  same(beside, alone, `beside 2,040 MiB kept (${calls.join(', ')})`);
  assert.equal(calls[0], 'letGo', calls.join(', '));
});

test('a form whose grid is there already is not refused where its surface is split, nor one that finds more kept than its whole allowance', { timeout: 300_000 }, async () => {
  // The job of a form whose grid was made before converts nothing of its source: the first that it asks room for is the
  // split of its surface. With 236 MiB kept of its 256 there is none; with 300, none for the job at all, which was
  // refused as it began: "Volume sampling exceeds the 256 MiB processing budget."
  for (const kept of [236, 300]) {
    const form = ball(93, 64), alone = await meshed(await session(), form);
    assert(!alone.refused, alone.refused);
    const calls = [], again = await meshed(watched(await session(), calls, kept * MiB), form);
    same(again, alone, `with ${kept} MiB kept (${calls.join(', ')})`);
    assert.deepEqual(calls.slice(0, 2), ['letGo', 'convert'], `with ${kept} MiB kept: only its bent surface is converted`);
  }
});

test('a view of a form that is short of memory clears what the fields worked out, and keeps the volumes that it reads', { timeout: 300_000 }, async () => {
  // The same form as it is drawn while it is worked on: its job asks for no mesh that stays. Where its lattice does not
  // fit, it clears the fields' work alone, as it always did, and samples twice as coarsely. A view that let go of all that
  // is kept, as a file does, dropped the very volume it reads: every drawing of the form handed it to the engine anew,
  // and to each helper (0.29 s a view where 0.16, the mesh the same; found by a reader on 1 January). And one whose
  // clearing took the normals found for the form's corners with the fields' work found them anew at each drawing
  // (0.23 s; found by the next reader): the engine is asked to clear, and not to let go ('normals' below).
  const [samples, memory, coarser] = FORMS[0];
  const calls = [], kernel = watched(await session(calls), calls), form = ball(samples, memory), [, bend] = form, first = await meshed(kernel, form, false, 'preview');
  assert(!first.refused, `${samples} across: ${first.refused}`);
  assert(Math.abs(first.coarsened - coarser) < 1e-9, `${samples} across is drawn ${first.coarsened} times more coarsely`);
  assert(calls.includes('volume') && calls.includes('fields') && !calls.includes('letGo') && !calls.includes('normals'), `the first view: ${calls.join(', ')}`);
  for (const what of ['drawn again', 'and once more']) {
    calls.length = 0; const again = await meshed(kernel, form, false, 'preview');
    same(again, first, `${samples} across, ${what}`);
    assert.equal(again.metrics.evaluatedCached, true, `${samples} across, ${what}: the grid bent before is taken`);
    assert(calls.includes('fields'), `${samples} across, ${what}: the fields' work is cleared (${calls.join(', ')})`);
    assert.equal(calls.filter(call => call !== 'fields').join(', '), '', `${samples} across, ${what}: besides that`);
  }
  // And it keeps the surface that it split: pulled another way, the form takes that and splits nothing anew. (A wrong
  // version seen to fail here: a view short of memory that forgets the split surfaces with the fields' work.)
  // (This form has no room left to convert its newly bent surface beside what is kept: there it lets go of all, where
  // it was refused, and is drawn.)
  bend.userData.field.translation = [0, .5, 0];
  calls.length = 0; const pulled = await meshed(kernel, form, false, 'preview');
  assert(!pulled.refused, pulled.refused);
  assert.equal(pulled.metrics.surfaceCached, true, `pulled another way: the surface split before is taken (${calls.join(', ')})`);
});

test('a conversion that finds memory short keeps the grid that its own job has bent', { timeout: 300_000 }, async () => {
  // A small pulled ball, whose bent grid the job makes first, and a larger mesh of many triangles beside it, which is
  // converted after it with memory short (900 MiB are kept from earlier work, of an allowance of 1,024). What is kept for later jobs is let go of
  // there, but not the bent grid that this very job holds, which frees nothing: the next job of the scene takes it.
  // (A reader found on 1 January that nothing held this but one word of that call, and that no test failed without it:
  // each later job of such a scene would bend the ball anew.)
  const later = converted('Later'), step = 2 / 164; later.uuid = 'later'; later.position.x = 6; later.updateMatrixWorld();
  later.geometry = mergeVertices(new THREE.BufferGeometry().setAttribute('position', new THREE.IcosahedronGeometry(1, 60).getAttribute('position')));
  later.userData.volume = { voxelSize: step, previewVoxelSize: step, exportVoxelSize: step, bandVoxels: 4, memoryLimitMB: 1024 };
  const calls = [], kernel = watched(await session(), calls, 900 * MiB), form = [...ball(24, 1024), later], first = await meshed(kernel, form);
  assert(!first.refused, first.refused);
  assert.equal(calls.join(', '), 'convert, convert, letGo, convert', 'the ball and its bent surface are converted, and the larger mesh with memory short');
  calls.length = 0; const again = await meshed(kernel, form);
  assert(!again.refused, again.refused);
  assert.equal(again.metrics.evaluatedCached, true, `the grid bent before is taken (${calls.join(', ')})`);
  assert.equal(calls.join(', '), '', 'and nothing is converted anew');
});

test('a pulled plain form that a command meshes beside much kept comes out at the very step that it has first in a session', { timeout: 300_000 }, async () => {
  // A plain ball with a needle pulled out of it asks a finer step than its Detail's own (src/volume.ts deformPrimitive),
  // and has 1,024 MiB at this Detail. Beside what is kept from earlier work its bent surface is still converted, but its
  // lattice does not fit; what is kept is let go of there, and then it does, at the very step that it has in a session
  // that has made nothing.
  // (A wrong version seen to fail here, and on no other test since the ladder begins with the Detail's own step: the
  // check of the memory lets go and does not reckon again. The ladder's next rung then reckons for it, at the Detail's
  // own step, and the search for the finest step that fits ends within half a hundredth of the step that was asked and
  // not on it: the same form, a hair coarser the second time. And one that does not let go there at all.)
  const form = () => {
    const plain = sphere(0, 'Plain'), bend = pull(plain, null, { at: [0, 1, 0], move: [0, 2.4, 0], radius: .14 });
    plain.uuid = 'plain'; plain.userData.sdf.blend = 0; bend.uuid = 'pull-plain'; bend.userData.parentId = plain.uuid;
    return [plain, bend];
  };
  const first = await meshed(await session(), form());
  assert(!first.refused, first.refused);
  assert(first.step < 2 / 40 * .6, `the needle asks a finer step than the Detail's own, ${2 / 40}: ${first.step}`);
  const calls = [], kernel = watched(await session(), calls, KEPT * MiB), again = await meshed(kernel, form());
  assert(!again.refused, again.refused);
  assert.equal(calls.join(', '), 'convert, letGo', 'the bent surface is converted beside what is kept, and the lattice lets go of it');
  assert.equal(again.step, first.step, 'the step');
  same(again, first, `beside ${KEPT} MiB kept`);
});
