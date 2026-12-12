import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { load } from './load-typescript.mjs';
import { sphereForm, grooveForm, finForm } from './matrix-forms.mjs';

// Matrix's release classifier (src/matrix-release.ts, rust/src/matrix.rs):
// milestone 1 of docs/matrix-design.md, section 18. Each test is one of its
// acceptance criteria on a form whose answer is known exactly.
const { classifyRelease, prepareRelease, classifyPrepared, pullSet, withOpposites, twoBlocks, PULL, STATE, Superseded,
  holdPrepared, castRays, overlapsAt, overlapsHeld, pairOverlaps, releaseParams, savedMesh } = await load('matrix-release');
const bytes = readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url));
const instance = async () => (await WebAssembly.instantiate(bytes)).instance.exports;
const wasm = await instance();
const upDown = Float32Array.from([0, 0, 1, 0, 0, -1]);
const point = (release, i) => release.points.subarray((release.range[0] + i) * 6, (release.range[0] + i) * 6 + 6);

test('a sphere: two halves release everything, low draft only in the band within 3 degrees of the parting line', async () => {
  const r = await classifyRelease(wasm, sphereForm(50), { pulls: upDown, spacing: 2 });
  const count = r.range[1] - r.range[0];
  assert(count > 7000, `${count} points`);
  for (let i = 0; i < count; i++) {
    const p = point(r, i), latitude = Math.asin(Math.max(-1, Math.min(1, p[2] / 50))) * 180 / Math.PI;
    const [up, down] = [r.codes[i * 2], r.codes[i * 2 + 1]];
    assert(up === PULL.clear || up === PULL.lowDraft || down === PULL.clear || down === PULL.lowDraft, `released at ${latitude}°`);
    // Away from each threshold by more than the arithmetic's share.
    if (latitude > 3.05) assert.equal(up, PULL.clear, `${latitude}°`);
    if (latitude > .55 && latitude < 2.95) assert.equal(up, PULL.lowDraft, `${latitude}°`);
    if (latitude < -.55) assert.equal(up, PULL.notFacing, `${latitude}°`);
    if (latitude < -3.05) assert.equal(down, PULL.clear, `${latitude}°`);
    assert(r.states[i] === STATE.clear || r.states[i] === STATE.lowDraft, 'nothing trapped or unresolved');
  }
  // With every tested pull, the best pair of halves leaves nothing out.
  const { pulls, opposite } = pullSet(1);
  const all = await classifyRelease(wasm, sphereForm(50), { pulls, spacing: 4 });
  const best = twoBlocks(all, opposite);
  assert.equal(best.blocked + best.unresolved, 0);
});

for (const depth of [3, .5, .2]) {
  test(`a groove ${depth} mm deep, pulled up and down: trapped where it is, its overlap its depth, and ${depth <= .3 ? 'tolerated' : 'trapped'} as a whole`, async () => {
    const form = grooveForm(depth), { z0, z1, radius } = form.groove;
    const r = await classifyRelease(wasm, form, { pulls: upDown, spacing: 1 });
    const count = r.range[1] - r.range[0];
    let inGroove = 0, worst = 0;
    for (let i = 0; i < count; i++) {
      const p = point(r, i), rr = Math.hypot(p[0], p[1]), z = p[2];
      const released = r.states[i] === STATE.clear || r.states[i] === STATE.lowDraft;
      const corners = [[radius, z0], [radius, z1], [radius - depth, z0], [radius - depth, z1]];
      const nearCorner = corners.some(([cr, cz]) => Math.hypot(rr - cr, z - cz) < .3);
      const inside = z > z0 - 1e-3 && z < z1 + 1e-3 && rr < radius - 1e-3;
      if (nearCorner) continue;
      if (!inside) {
        assert(released, `outside the groove, released: r ${rr} z ${z}`);
        continue;
      }
      inGroove++;
      assert(!released, `in the groove, not released: r ${rr} z ${z}`);
      const expected = form.expected(p[0], p[1], p[2]), measured = r.overlaps[i];
      assert(Math.abs(measured - expected) <= Math.max(.05, .1 * depth), `overlap ${measured} for ${expected} at r ${rr} z ${z}`);
      worst = Math.max(worst, measured);
      assert.equal(r.states[i], measured <= .3 ? STATE.tolerated : STATE.trapped);
    }
    assert(inGroove > 20, `${inGroove} points in the groove`);
    // The groove as a whole: its largest overlap decides.
    assert(Math.abs(worst - depth) <= Math.max(.05, .1 * depth), `largest overlap ${worst}`);
    assert.equal(worst <= .3, depth <= .3);
  });
}

test('a thin fin the mesh left out still blocks the ledge beneath it; an upright fin blocks nothing beside it', async () => {
  const r = await classifyRelease(wasm, finForm(), { pulls: upDown, spacing: 1, doubtStep: 2 });
  assert(r.doubtfulCells > 0, 'the lost fins were found');
  const count = r.range[1] - r.range[0];
  let under = 0, beside = 0;
  for (let i = 0; i < count; i++) {
    const [x, y, z, , , nz] = point(r, i), up = r.codes[i * 2];
    if (Math.abs(z - 20) > 1e-3 || nz < .99) continue;
    if (x > -9 && x < 14 && Math.abs(y) < 4) {
      under++;
      assert.equal(up, PULL.blocked, `under the fin at ${x}, ${y}`);
    } else if (x > 5.5 && x < 14.5 && Math.abs(y - 10.4) > 1 && Math.abs(y - 10.4) < 4) {
      beside++;
      assert.equal(up, PULL.clear, `beside the upright fin at ${x}, ${y}`);
    }
  }
  assert(under > 100 && beside > 20, `${under} under, ${beside} beside`);
});

test('the same input gives the same bytes, whole or split between workers', async () => {
  const { pulls } = pullSet(1), form = grooveForm(3);
  const hash = r => createHash('sha256').update(r.codes).update(new Uint8Array(r.states.buffer)).update(new Uint8Array(r.overlaps.buffer)).digest('hex');
  const whole = await classifyRelease(wasm, form, { pulls, spacing: 3 });
  assert.equal(hash(await classifyRelease(await instance(), form, { pulls, spacing: 3 })), hash(whole));
  const count = whole.range[1], half = Math.floor(count / 2);
  const parts = [await classifyRelease(await instance(), form, { pulls, spacing: 3, range: [0, half] }),
    await classifyRelease(await instance(), form, { pulls, spacing: 3, range: [half, count] })];
  const joined = { codes: new Uint8Array([...parts[0].codes, ...parts[1].codes]), states: new Uint8Array([...parts[0].states, ...parts[1].states]),
    overlaps: Float32Array.from([...parts[0].overlaps, ...parts[1].overlaps]) };
  assert.equal(hash(joined), hash(whole));
});

test('prepared once, shared between workers: each loads it and classifies its share, the same bytes as one run', async () => {
  const { pulls } = pullSet(1), form = grooveForm(3);
  const hash = r => createHash('sha256').update(r.codes).update(new Uint8Array(r.states.buffer)).update(new Uint8Array(r.overlaps.buffer)).digest('hex');
  const whole = await classifyRelease(await instance(), form, { pulls, spacing: 3 });
  // One worker prepares; the prepared edit is plain numbers (it survives
  // being copied between workers); two others load it.
  const prepared = structuredClone(await prepareRelease(await instance(), form, { spacing: 3 }));
  const parts = await Promise.all([0, 1].map(async k => classifyPrepared(await instance(), prepared, form.field, { pulls, share: [k, 2] })));
  const joined = { codes: new Uint8Array([...parts[0].codes, ...parts[1].codes]), states: new Uint8Array([...parts[0].states, ...parts[1].states]),
    overlaps: Float32Array.from([...parts[0].overlaps, ...parts[1].overlaps]) };
  assert.equal(hash(joined), hash(whole));
  // A prepared mesh that is not one is refused.
  await assert.rejects(classifyPrepared(await instance(), { ...prepared, mesh: prepared.mesh.slice(0, 20) }, form.field, { pulls }));
});

// Helpers as chunk-helpers.ts gives them, here each an instance of the module
// in this thread, answering a moment later; `failing` helpers cannot answer.
async function fakeSpread(count, failing = []) {
  const instances = await Promise.all(Array.from({ length: count }, instance));
  const later = value => new Promise(resolve => setTimeout(() => resolve(value), 1));
  const asked = new Array(count).fill(0);
  return { count, asked,
    open(prepared, pulls, params) {
      for (const helper of instances) holdPrepared(helper, structuredClone(prepared));
      const answered = new Set(); let open = true;
      const answer = (h, value) => { asked[h]++; if (!open || failing.includes(h)) return later(null); answered.add(h); return later(value()); };
      return { count, pulls, params, answered: () => answered.size,
        rays: (h, points) => answer(h, () => castRays(instances[h], points, pulls, params)),
        overlaps: (h, points, index, ways, most) => answer(h, () => overlapsAt(instances[h], points, index, pulls, params, ways, most)),
        close() { if (open) for (const helper of instances) helper.nv_matrix_release(); open = false; } };
    } };
}

test('shared with helpers that cast the rays and measure overlaps, the bytes are those of one worker; a helper that fails costs nothing but time', async () => {
  const { pulls } = pullSet(1), form = finForm();
  const hash = r => createHash('sha256').update(r.codes).digest('hex');
  const options = { pulls, spacing: 1, doubtStep: 2, chunk: 256 };
  const whole = await classifyRelease(await instance(), form, options);
  assert(whole.codes.includes(PULL.blocked) && whole.timings.settle > 0, 'the form has blocked pairs and close calls to settle');
  for (const failing of [[], [1], [0, 1, 2]]) {
    const main = await instance(), prepared = await prepareRelease(main, form, { ...options, share: false }), pool = await fakeSpread(3, failing);
    const mesh = savedMesh(main);
    const spread = pool.open({ mesh, area: prepared.area, doubt: prepared.doubt }, pulls, releaseParams(prepared));
    const shared = await classifyPrepared(main, prepared, form.field, { ...options, spread, states: false, keep: true }, true);
    assert.equal(hash(shared), hash(whole), `failing ${failing}`);
    assert(pool.asked.every(n => n > 0), `every helper was asked: ${pool.asked}`);
    assert.equal(spread.answered(), 3 - failing.length, 'the helpers that answered are counted');
    assert.equal(shared.states.length, 0, 'no states were asked for');
    // Overlaps, shared the same way, are those measured alone.
    const count = prepared.points.length / 6, pairs = Array.from({ length: 700 }, (_, k) => ({ point: (k * 37) % count, pull: k % (pulls.length / 3) }));
    const together = await overlapsHeld(main, prepared, pairs, pulls, 16, 20, spread);
    main.nv_matrix_release(); spread.close();
    assert.deepEqual([...together], [...pairOverlaps(await instance(), { ...prepared, mesh }, pairs, pulls, 16, 20)]);
  }
});

test('helpers handed other pulls than the caller classifies with are refused; a share that stops leaves no loop running', async () => {
  const { pulls } = pullSet(1), form = finForm(), options = { pulls, spacing: 1, doubtStep: 2, chunk: 256 };
  const main = await instance(), prepared = await prepareRelease(main, form, { ...options, share: false }), pool = await fakeSpread(2);
  const mesh = savedMesh(main);
  const other = pool.open({ mesh, area: prepared.area, doubt: prepared.doubt }, pullSet(0).pulls, releaseParams(prepared));
  await assert.rejects(classifyPrepared(main, prepared, form.field, { ...options, spread: other, states: false, keep: true }, true), /other pulls or settings/);
  other.close();
  // Stopped by a newer edit part of the way: the run rejects once, and nothing is asked of the helpers after it has.
  holdPrepared(main, { mesh, area: prepared.area, doubt: prepared.doubt });
  const spread = pool.open({ mesh, area: prepared.area, doubt: prepared.doubt }, pulls, releaseParams(prepared));
  let checks = 0;
  await assert.rejects(classifyPrepared(main, prepared, form.field, { ...options, spread, states: false, current: () => ++checks < 9 }, true), Superseded);
  const asked = pool.asked.reduce((sum, n) => sum + n, 0);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(pool.asked.reduce((sum, n) => sum + n, 0), asked, 'no helper was asked again after the stop');
  spread.close();
});

test('a rough pass uses the lighter mesh it is given, and says so', async () => {
  const fine = sphereForm(50, 6), lighter = sphereForm(50, 3).triangles;
  const r = await classifyRelease(wasm, fine, { pulls: upDown, spacing: 4, lighter });
  assert.equal(r.rough, true);
  // The coarse ball lies further from the true one: its measured error, and the tolerance, are larger.
  const full = await classifyRelease(wasm, fine, { pulls: upDown, spacing: 4 });
  assert.equal(full.rough, false);
  assert(r.meshError > full.meshError && r.tolerance >= full.tolerance, `${r.meshError} against ${full.meshError}`);
});

test('a newer revision stops a run at its next chunk', async () => {
  let chunks = 0;
  await assert.rejects(classifyRelease(wasm, sphereForm(50), { pulls: upDown, spacing: 2, chunk: 256, current: () => ++chunks < 6 }), Superseded);
  assert(chunks <= 7, `${chunks} checks`);
  // And the module is left ready for the next run.
  const r = await classifyRelease(wasm, sphereForm(50), { pulls: upDown, spacing: 4 });
  assert(r.states.every(s => s === STATE.clear || s === STATE.lowDraft));
});

test('opposite pulls pair up, the six square views among them', () => {
  const { pulls, opposite } = pullSet(2);
  assert.equal(pulls.length / 3, 162);
  for (const axis of [[0, 0, 1], [1, 0, 0], [0, -1, 0]]) assert([...Array(162).keys()].some(i => Math.abs(pulls[i * 3] - axis[0]) + Math.abs(pulls[i * 3 + 1] - axis[1]) + Math.abs(pulls[i * 3 + 2] - axis[2]) < 1e-6));
  for (let i = 0; i < opposite.length; i++) assert.equal(opposite[opposite[i]], i);
  assert.deepEqual([...withOpposites(Float32Array.from([1, 0, 0, 0, 1, 0])).opposite], [-1, -1]);
});
