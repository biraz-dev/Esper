import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// A Cage's points dragged where meshes are drawn (Settings, Troubleshooting, "Draw SDF shapes as meshes"; or the GPU
// display stood down). The mesh is made from the drag's previews, and a preview comes from the cage helper a moment
// after the pose it is of, with nothing the meshing's key reads changing. So the meshing took a preview up only at the
// hand's next pose, or as its own helper answered. With the hand held still there is no next pose: the mesh stayed at
// the preview meshed last, a preview or more behind what the Cage showed, until the point was let go (and was then
// made once more from that older preview, at the settled quality, before the settled form came).
//
// Now the preview of the hand's newest pose counts as it comes, and no other preview does (progressive-sdf.ts update,
// cage-volumes.ts cageShowsNewest). These tests count what the meshing's helper is sent, in a rig that drives the
// meshing and the Cage's grids as the page does (`stage`):
//   - through a drag that keeps moving, a newer pose behind every preview that comes, the meshing is asked what it
//     was asked before: the same jobs at the same moments, the same looks taken up, the same redraws, the same forms
//     asked of the cage helper (the lines under BEFORE, taken on the code before);
//   - held still, one job more, from the newest pose's preview, and none after it; let go, as many jobs as before;
//   - where a preview comes before the next pose (a slow hand, or one that rests), the pose rested at is meshed from
//     its own preview as that comes, and an older pose's preview that comes meanwhile is not;
//   - where the GPU draws the Cage, or shows what moves, nothing changes at all: the lines of the code before again.
// What it costs where a preview comes before the next pose: no job more (the job that was sent at the next pose is
// sent as the preview comes), but for each such pose one more pass through the meshing, which finds nothing to mesh:
// the six slow poses take twelve passes where they took six.
//
// Seen failing on the code before: held still it sent no job, the Cage showing pose 32 (30, 30) and the mesh that of
// 29 (29, 27), which it then meshed once more as the point was let go; the six slow poses gave 1p 2p 3p 4p 5p, each
// a pose late and the sixth never; the four rests gave 2p 3a 4a 5a 6a 7a 8a, the older poses' previews among them.
//
// Wrong cures tried, and the tests that fail on each (the others pass on it):
//   - the cure first offered, every preview that comes counting (a count of them all in the key): the moving drag,
//     the rests and the GPU's. What it adds through a moving drag is a look taken up for every preview that comes,
//     with meshes drawn or without: 52, 52 and 50 looks answered yes for 36, 34 and 36, the 16, 18 and 14 more being
//     the previews that came (in the GPU display 54, 54 and 50 for 37, 35 and 35). The jobs sent to the meshing's
//     helper are as many as before (9, 8 and 8; with a helper that keeps up 16 for 15, the one more being the last
//     preview to come, which the code before left to the next pose), the first of them, or with that helper each of
//     them, sent as its preview comes and not at the next pose. And at a rest the older pose's preview is meshed as
//     well (8 jobs for 4 in the four rests);
//   - that count kept only for a Cage that is meshed, and not held: the moving drag and the rests;
//   - a count of the newest poses' previews alone, but in the key wherever a Cage is: the GPU's (a look taken up,
//     and where nothing is held a pass through the meshing, for a Cage that needs no mesh);
//   - the mark also for a Cage the GPU draws: the GPU's, nothing held (36 passes for 35);
//   - the mark also while the GPU shows what moves: the GPU's, held;
//   - the mark while the Cage shows any preview, the newest pose's or not: the moving drag, held still (no job),
//     the slow drag and the rests;
//   - the mark while no preview is being made, whatever the Cage shows: the moving drag (a pass more at the first
//     pose, which the page looks at before its preview is asked for);
//   - the newest pose's preview started on at once, the job under way set aside (as a drag's first job sets a settled
//     one aside): held still while the helper is at work (a job as the preview comes).
// Two that are not wrong and pass every test: the mark left out of the key an evaluation carries (the meshing looks
// again by itself as its helper answers), and the mark for the newest pose's preview alone, not also its settled
// grid shown (during a drag the two fall together).

const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cageShown, cageKey, isCagePreviewKey, startCageDrag, endCageDrag } = await load('cage-volumes');
const { createProgressiveSDF } = await load('progressive-sdf');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());
const material = new THREE.MeshMatcapMaterial();
const turns = async () => { for (let i = 0; i < 4; i++) await new Promise(resolve => setImmediate(resolve)); };
/** The same numbers for the same seed, each from 0 up to 1. */
const seeded = seed => () => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) / 2 ** 32; };

/** A Cage on the page, its points dragged, driven as the page drives it: the hand makes a pose and the page looks, at
 * the meshing (main.ts modifiers.update) and then at the Cage, as its points' handles do (cage-handles.ts); the cage
 * helper's forms come when the script lets them, the page told of each and looking again (the grid maker's onChange);
 * the meshing's helper answers when the script lets it; and after each of these the page draws a frame, looking again,
 * where the meshing asked for one.
 * `gpu`: the GPU display draws the Cage, so it needs no mesh (main.ts meshlessModels); otherwise meshes are drawn.
 * `hold`: the GPU shows what moves, so a gesture makes no drag meshes (main.ts previewHolds).
 *
 * What it keeps, in `said`: each job the meshing's helper is sent, by the pose whose form of the Cage's it holds (that
 * pose's preview, or after `grid` its settled grid) and a letter for what brought it (p a pose, c a form's coming, a an
 * answer of the meshing's helper, f a frame, l the point let go), then `!` for a job at the settled quality or `w` for
 * the warm-up that follows one (sdf.ts warmDrag); each look's answer (1 where the meshing took something up or had
 * something new, else 0); how often the meshing asked for the page to be drawn again; and each form the cage helper is
 * asked for, by its pose (`!` after a settled grid's). */
async function stage({ gpu = false, hold = false } = {}) {
  clearCageGrids();
  const c = Object.assign(newCageMesh(cageForm('box'), material, 'white'), { name: 'Cage 1' }), objects = [c];
  c.updateMatrixWorld();
  new THREE.Scene().add(c);
  const poses = new Map([[cageKey(c.userData.cage), 0]]), gates = [], requests = [];
  const said = { jobs: [], looks: '', drawn: 0, asked: [] };
  let meshing, interacting = false, now = 'p', pose = 0, due = false;
  const look = () => { due = false; said.looks += meshing.update(interacting, interacting && hold) ? '1' : '0'; cageShown(c); };
  /** What is under way runs on, until the meshing waits for its helper or for nothing. */
  const calm = async () => { await turns(); for (let i = 0; i < 50 && meshing.busy && !requests.length; i++) await turns(); };
  /** The frame the page draws where the meshing asked for one. */
  const frames = async () => { await calm(); if (due) { now = 'f'; look(); await calm(); } };
  setCageGridMaker({ build: (model, pixel, ask) => new Promise(resolve => {
    const of = poses.get(cageKey(model));
    said.asked.push(`${of}${pixel ? '' : '!'}`);
    gates.push({ pose: of, come: () => resolve(builder.build(model, pixel, ask)) });
  }) }, () => look());
  const named = key => `${isCagePreviewKey(key) ? '' : 'grid '}${[...poses].find(([of]) => key.includes(of))?.[1] ?? '?'}`;
  const runner = { run: job => new Promise((resolve, reject) => {
    const mine = job.objects.find(object => object.id === c.uuid);
    said.jobs.push(`${mine ? named(mine.volume.source.key) : 'none'}${now}${job.warm ? 'w' : job.interactive ? '' : '!'}`);
    requests.push({ job, resolve, reject });
  }), cancel() {} };
  meshing = createProgressiveSDF({}, objects, () => {}, runner, () => { said.drawn++; due = true; });
  if (gpu) meshing.setDrawn(() => new Set(objects));
  const drag = {
    gates,
    /** The number of the pose the hand made last. */
    get pose() { return pose; },
    /** What the Cage shows now, as a job is named. */
    get shown() { const shown = cageShown(c); return shown ? named(shown.key) : 'nothing'; },
    /** Where what is said stands now, for `since` and `jobs`. */
    mark: () => ({ jobs: said.jobs.length, looks: said.looks.length, drawn: said.drawn, asked: said.asked.length }),
    /** What has been said since `mark` (by default, since the drag began), as one line: the jobs, each look's answer,
     * the redraws asked for, and the forms the cage helper was asked for. */
    since: (mark = { jobs: 0, looks: 0, drawn: 0, asked: 0 }) =>
      `${drag.jobs(mark)} | ${said.looks.slice(mark.looks)} | ${said.drawn - mark.drawn} | ${said.asked.slice(mark.asked).join(' ') || 'none'}`,
    /** The jobs the meshing's helper has been sent since `mark`. */
    jobs: (mark = { jobs: 0 }) => said.jobs.slice(mark.jobs).join(' ') || 'no job',
    async begins() { startCageDrag(c, .01); interacting = true; now = 'p'; look(); await frames(); },
    /** The hand makes a new pose, and the page looks. */
    async moves() {
      const record = c.userData.cage;
      c.userData.cage = { ...record, verts: record.verts.map((p, n) => n ? p : [p[0] + .002, p[1], p[2]]), freeform: true };
      poses.set(cageKey(c.userData.cage), ++pose); now = 'p'; look(); await frames();
    },
    /** The oldest form the cage helper was asked for comes; the page is told and looks. */
    async comes() { const gate = gates.shift(); now = 'c'; gate.come(); await frames(); return gate.pose; },
    /** The meshing's helper answers what it has been sent, each job with a triangle. (Each said to have taken it 42 ms:
     * slower than a group that is dragged at its settled quality, and neither so slow nor so quick that the drag's
     * level changes, sdf.ts. So every job asked for while the point is held is a drag preview, as a Cage's are.) */
    async answers() {
      now = 'a';
      for (const { job, resolve } of requests.splice(0)) resolve(job.objects.map(object => ({ id: object.id, limited: false, index: new Uint16Array([0, 1, 2]),
        vertices: new Float32Array([0, 0, 0, 0, 0, 1, .1, 0, 0, 0, 0, 1, 0, .1, 0, 0, 0, 1]), elapsedMs: 42 })));
      await frames();
    },
    /** A frame with nothing new. */
    async frame() { now = 'f'; look(); await frames(); },
    /** Everything asked for comes and is answered, until nothing is under way. */
    async settles() {
      for (let round = 0; round < 50 && (gates.length || requests.length || meshing.busy); round++) { if (gates.length) await drag.comes(); await drag.answers(); }
    },
    async letGo() { endCageDrag(c); interacting = false; now = 'l'; look(); await frames(); await drag.settles(); },
    ends() { meshing.dispose(); setCageGridMaker(undefined); },
  };
  // The Cage as it starts: its grid come and meshed.
  look(); await drag.settles();
  said.jobs.length = 0; said.looks = ''; said.drawn = 0; said.asked.length = 0;
  return drag;
}

/** A drag that keeps moving: a newer pose waits behind every preview that comes (one to three poses made between one
 * preview's coming and the next), with now and then a frame with nothing new. The meshing's helper answers before a
 * preview comes as often as `answering` says (.5: half the time, a helper that falls behind; 1: each time, one that
 * keeps up). `poses`: how many, about. */
async function moving(drag, random, answering = .5, poses = 30) {
  await drag.begins(); await drag.moves();
  while (drag.pose < poses) {
    for (let more = 1 + Math.floor(random() * 3); more > 0; more--) await drag.moves();
    if (random() < answering) await drag.answers();
    await drag.comes();
    if (random() < .3) await drag.frame();
  }
}
/** The hand stops: the meshing's helper answers all it was sent, so that nothing is under way. */
async function stops(drag) { await drag.answers(); await drag.answers(); }
/** The point held still: every form asked for comes, the newest pose's last, the meshing's helper answers, and frames
 * pass. */
async function heldStill(drag) {
  while (drag.gates.length) await drag.comes();
  await drag.answers(); await drag.frame(); await drag.answers(); await drag.frame();
}
/** A whole drag: it keeps moving, the hand stops, the point is held still, and is let go. What was said in each part
 * and in all, and the number of the newest pose. */
async function wholeDrag(options, seed, answering) {
  const drag = await stage(options);
  try {
    await moving(drag, seeded(seed), answering);
    const moved = drag.since();
    let mark = drag.mark();
    await stops(drag);
    const stopped = drag.jobs(mark);
    mark = drag.mark();
    await heldStill(drag);
    const held = `${drag.jobs(mark)}, the Cage showing ${drag.shown}`;
    mark = drag.mark();
    await drag.letGo();
    return { moved, stopped, held, letGo: drag.jobs(mark), all: drag.since(), newest: drag.pose };
  } finally { drag.ends(); }
}
/** Fails, with `what` and what was said, unless `got` is `wanted`. */
const same = (got, wanted, what) => assert.ok(got === wanted, `${what}:\n  said   ${got}\n  wanted ${wanted}`);

// What the code before said, taken on it. With meshes drawn, while the hand moves: the meshing's helper falling
// behind (`moving`, a line for each seed) and keeping up (`keepingUp`, the first seed); and its jobs as the hand stops
// (`stopped`). Through a whole drag, held still and let go: in the GPU display, which draws the Cage and shows what
// moves (`gpu`, a line for each seed); with meshes drawn and the GPU showing what moves (`held`: the settled grid is
// meshed once the point is let go, nothing before); and with the Cage drawn by the GPU and nothing held (`gpuUnheld`).
// A line is the jobs | each look's answer | the redraws asked for | the forms asked of the cage helper (see `stage`).
const SEEDS = [0x9e3779b9, 0x7f4a7c15, 0x2545f491];
const BEFORE = {
  moving: [
    '1p 3a 6a 9a 12a 13a 22a 25a 26a | 1111110101110111011001010110011101011101110010110101110 | 3 | 1 2 3 6 9 11 12 13 15 18 19 22 25 26 28 29 32',
    '1p 4a 7a 10a 14a 17a 22a 25a | 1111110010100111011101010110110100110010011011010110011010 | 3 | 1 2 3 4 7 10 11 12 14 16 17 19 20 22 24 25 27 29 30',
    '1p 4a 5a 14a 15a 17a 20a 22a | 111111111101011010110011100101011001110110110011101110 | 5 | 1 4 5 7 8 10 13 14 15 17 20 22 24 27 30',
  ],
  keepingUp: '1p 2p 3p 6p 9p 11p 12p 13p 15p 18p 19p 22p 25p 26p 28p | 1111110110111101111011100110110111001111011011110111100110111011011110 | 27 | 1 2 3 6 9 11 12 13 15 18 19 22 25 26 28 29 32',
  stopped: ['29a', '29a', '27a'],
  gpu: [
    'no job | 11101011101110110010101100111010111011100101101011100001111 | 2 | 1 2 3 6 9 11 12 13 15 18 19 22 25 26 28 29 32 32!',
    'no job | 11100101001110111010101101101001100100110110101100110100001111 | 2 | 1 2 3 4 7 10 11 12 14 16 17 19 20 22 24 25 27 29 30 30!',
    'no job | 11111010110101100111001010110011101101100111011100001111 | 2 | 1 4 5 7 8 10 13 14 15 17 20 22 24 27 30 30!',
  ],
  held: 'grid 32c! grid 32aw | 11101011101110110010101100111010111011100101101011100001111 | 2 | 1 2 3 6 9 11 12 13 15 18 19 22 25 26 28 29 32 32!',
  gpuUnheld: 'no job | 11111101101111110111111011110011011011110011111101101111110111111001101111011011111100001111 | 35 | 1 2 3 6 9 11 12 13 15 18 19 22 25 26 28 29 32 32!',
};
let drawn;
/** The three drags with meshes drawn, each made once. */
const meshesDrawn = () => drawn ??= (async () => { const drags = []; for (const seed of SEEDS) drags.push(await wholeDrag({}, seed)); return drags; })();

test('with meshes drawn, a drag that keeps moving asks of the meshing what it asked before, job for job', async () => {
  for (const [i, drag] of (await meshesDrawn()).entries()) same(drag.moved, BEFORE.moving[i], `seed ${SEEDS[i].toString(16)}, while moving`);
  // (And with a helper that keeps up, each preview meshed as the next pose is made.)
  same((await wholeDrag({}, SEEDS[0], 1)).moved, BEFORE.keepingUp, 'a helper that keeps up, while moving');
});

test('with meshes drawn, a point held still is meshed from its newest pose: one job more, and none after it', async () => {
  for (const [i, drag] of (await meshesDrawn()).entries()) {
    const seed = `seed ${SEEDS[i].toString(16)}`, n = drag.newest;
    same(drag.stopped, BEFORE.stopped[i], `${seed}, as the hand stops`);
    same(drag.held, `${n}c, the Cage showing ${n}`, `${seed}, held still`);
    // (Let go: as many jobs as before, the first now from the newest pose's preview.)
    same(drag.letGo, `${n}l! grid ${n}aw grid ${n}a! grid ${n}aw`, `${seed}, let go`);
  }
});

test('held still while the meshing\'s helper is at work, the newest pose is meshed as the helper answers, once, as before', async () => {
  const drag = await stage();
  try {
    await drag.begins(); await drag.answers();
    // Two poses, the first one's preview, a third pose (that preview is meshed: the helper is at work from here), then
    // the second pose's preview and the third's, the newest.
    await drag.moves(); await drag.moves(); await drag.comes(); await drag.moves();
    const mark = drag.mark();
    await drag.comes(); await drag.comes();
    same(drag.jobs(mark), 'no job', 'as the newest preview comes, the helper at work');
    await drag.answers(); await drag.frame(); await drag.answers(); await drag.frame();
    same(`${drag.jobs(mark)}, the Cage showing ${drag.shown}`, '3a, the Cage showing 3', 'as the helper answers');
  } finally { drag.ends(); }
});

test('a slow drag, each pose\'s preview come before the next pose, is meshed pose by pose, each from its own preview', async () => {
  const drag = await stage();
  try {
    await drag.begins(); await drag.answers();
    for (let i = 0; i < 6; i++) { await drag.moves(); await drag.answers(); await drag.comes(); await drag.answers(); }
    same(drag.jobs(), '1c 2c 3c 4c 5c 6c', 'six slow poses');
  } finally { drag.ends(); }
});

test('where the hand rests after two poses, the pose it rests at is meshed, and the older pose\'s preview that comes meanwhile is not', async () => {
  const drag = await stage();
  try {
    await drag.begins(); await drag.answers();
    for (let i = 0; i < 4; i++) { await drag.moves(); await drag.moves(); await drag.comes(); await drag.answers(); await drag.comes(); await drag.answers(); }
    same(drag.jobs(), '2c 4c 6c 8c', 'four rests');
  } finally { drag.ends(); }
});

test('drawn by the GPU, or with the GPU showing what moves, a drag asks of the meshing what it asked before: nothing changes', async () => {
  for (const [i, seed] of SEEDS.entries()) same((await wholeDrag({ gpu: true, hold: true }, seed)).all, BEFORE.gpu[i], `the GPU display, seed ${seed.toString(16)}`);
  same((await wholeDrag({ hold: true }, SEEDS[0])).all, BEFORE.held, 'meshes drawn, the GPU showing what moves');
  same((await wholeDrag({ gpu: true }, SEEDS[0])).all, BEFORE.gpuUnheld, 'the Cage drawn by the GPU, nothing held');
});
