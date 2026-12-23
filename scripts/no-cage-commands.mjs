// One tree's answers, in seeded scenes without a Cage, from the commands that wait for the current geometry
// (progressive-sdf.ts withCurrent: Drop to Floor, Align, Add modifier and the rest), driven as the page drives the
// meshing: whether each command ran or was cancelled, what had been meshed for it when it ran, and every job sent. To
// compare with another tree's (scripts/no-cage-compare.mjs), as the proof that stage 1c's waits for a Cage's newest
// form leave such scenes as they were (docs/cage-in-esper.md, stage 1c). Run by hand, as scripts/no-cage-run.mjs is;
// not by the tests. A tree is a copy of the repository at a commit, outside it, with its node_modules.
//
// Each seed: two to four balls (some set to Subtract, some in a group), the GPU display or meshes drawn, and forty
// steps drawn at random: a ball moved or edited, an update (still or while dragging), the jobs answered or one failed,
// a command begun (on a ball, a group or the whole scene; some with a signal of their own, later aborted), a retry.
// Usage: node scripts/no-cage-commands.mjs <tree> <out.json> <first> <last>
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const [root, out, firstArg, lastArg] = process.argv.slice(2);
const first = Number(firstArg ?? 1), last = Number(lastArg ?? 20);
// (Seeded, and set again before each scene: both trees deal the same ids, and draw the same steps.)
let state = 1;
Math.random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 4294967296; };
const THREE = await import(`${root}/node_modules/three/build/three.module.js`);
const { load } = await import(`${root}/scripts/load-typescript.mjs`);
const { createProgressiveSDF } = await load('progressive-sdf');
const { NEW_SDF, sdfSeed } = await load('sdf');
const material = new THREE.MeshMatcapMaterial();
const tick = () => new Promise(resolve => setImmediate(resolve));
const hash = text => createHash('sha256').update(text).digest('hex').slice(0, 16);

const results = {};
for (let seed = first; seed <= last; seed++) {
  state = seed * 7919;
  // (A stream of its own for the steps, so that the ids three.js deals do not move them.)
  let steps = seed * 104729 + 1;
  const pick = n => { steps = (Math.imul(steps, 1103515245) + 12345) >>> 0; return Math.floor((steps / 4294967296) * n); };
  const objects = [], names = new Map();
  const group = new THREE.Mesh(sdfSeed(), material);
  group.userData = { kind: 'null', shading: 'white', parentId: null }; group.name = 'Group';
  const balls = 2 + pick(3), grouped = pick(2) === 1;
  if (grouped) objects.push(group);
  for (let i = 0; i < balls; i++) {
    const mesh = new THREE.Mesh(sdfSeed(), material);
    mesh.userData = { kind: 'sdf-sphere', shading: 'white', parentId: grouped && i % 2 ? group.uuid : null,
      sdf: { ...NEW_SDF, radius: 5 + pick(10), operation: i && pick(3) === 0 ? 'subtract' : 'union' } };
    mesh.position.set(pick(60) - 30, pick(20) - 10, 0); mesh.updateMatrixWorld(); mesh.name = `Ball ${i + 1}`;
    objects.push(mesh);
  }
  for (const mesh of objects) names.set(mesh.uuid, mesh.name);
  const requests = [], runner = { run: job => new Promise((resolve, reject) => requests.push({ job, resolve, reject })), cancel() {} };
  const meshing = createProgressiveSDF({}, objects, () => {}, runner, () => {});
  const gpu = pick(2) === 1;
  if (gpu) meshing.setDrawn(() => new Set(objects.filter(mesh => mesh.userData.kind === 'sdf-sphere')));
  const sent = [], commands = [], said = [];
  const answer = (fail = false) => {
    const jobs = requests.splice(0, fail ? 1 : requests.length);
    for (const { job, resolve, reject } of jobs) {
      sent.push(job.objects.map(object => names.get(object.id) ?? '?').join('+'));
      if (fail) { reject(new Error('The worker stopped.')); continue; }
      resolve(job.objects.map(object => ({ id: object.id, limited: false, index: new Uint16Array([0, 1, 2]),
        vertices: new Float32Array([0, 0, 0, 0, 0, 1, .1, 0, 0, 0, 0, 1, 0, .1, 0, 0, 0, 1]) })));
    }
  };
  let controller;
  try {
    for (let step = 0; step < 40; step++) {
      const what = pick(10), ball = objects.filter(mesh => mesh.userData.kind === 'sdf-sphere')[pick(balls)];
      if (what === 0) { ball.position.x += 1 + pick(3); ball.updateMatrixWorld(); said.push(`move ${ball.name}`); }
      else if (what === 1) { ball.userData.sdf = { ...ball.userData.sdf, radius: 5 + pick(10) }; said.push(`edit ${ball.name}`); }
      else if (what === 2) { meshing.update(false); said.push('update'); }
      else if (what === 3) { meshing.update(true); said.push('update dragging'); }
      else if (what === 4 || what === 5) { answer(); said.push('answer'); }
      else if (what === 6) { answer(true); said.push('fail one'); }
      else if (what === 7) {
        const target = [[], [ball], grouped ? [group] : [ball]][pick(3)], own = pick(3) === 0;
        if (own) controller = new AbortController();
        const index = commands.length, label = target.length ? target[0].name : 'scene';
        commands.push('pending');
        let seen = '';
        meshing.withCurrent(() => { seen = sent.length ? hash(sent.join('|')) : 'nothing'; }, own ? controller.signal : undefined, target)
          .then(() => { commands[index] = `${label} ran after ${seen}`; }, error => { commands[index] = `${label} ${error?.name === 'AbortError' ? 'cancelled' : `failed: ${error?.message}`}`; });
        said.push(`command on ${label}${own ? ' (own signal)' : ''}`);
      } else if (what === 8) { if (pick(2)) { meshing.retry(); said.push('retry'); } else { controller?.abort(); said.push('abort'); } }
      for (let i = pick(3); i >= 0; i--) await tick();
    }
    for (let round = 0; round < 30 && (requests.length || meshing.busy || commands.includes('pending')); round++) { meshing.update(false); answer(); await tick(); await tick(); }
  } catch (error) { commands.push(`threw ${error?.message}`); }
  finally { meshing.dispose(); }
  results[seed] = { commands: commands.join('; ') || 'none', jobs: hash(sent.join('|')), steps: hash(said.join('|')) };
}
writeFileSync(out, JSON.stringify(results));
const all = Object.values(results).flatMap(result => result.commands.split('; '));
console.log(`seeds ${first} to ${last}: ${all.length} commands, ${all.filter(text => / ran /.test(text)).length} ran, ${all.filter(text => /cancelled/.test(text)).length} cancelled, ${all.filter(text => /pending/.test(text)).length} pending, ${all.filter(text => /failed|threw/.test(text)).length} failed`);
