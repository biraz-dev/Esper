// Hostile volume and SDF jobs against the real kernels: nonfinite and
// singular transforms, unknown kinds and operations, bad parameters,
// degenerate meshes, extreme budgets and resolutions. Every job must finish
// within 30 s with either output (all finite) or a refusal, and leave the
// module's state intact. Prints anything else; the last line is a tally.
// Usage: npm run fuzz -- [jobs=300] [seed=1]
import { Worker } from 'node:worker_threads';
const N = +process.argv[2] || 300, SEED = +process.argv[3] || 1, TIMEOUT = 30000;
let s = SEED; const r = () => (s = (s * 16807) % 2147483647) / 2147483647;
const pick = a => a[Math.floor(r() * a.length)];
const nasty = [0, -0, NaN, Infinity, -Infinity, 1e-30, 1e30, -1, 1e-7, 1e7, 3.4e38];
const num = (normal) => r() < .25 ? pick(nasty) : normal;
const kinds = ['sdf-sphere','sdf-cube','sdf-cone','sdf-cylinder','sdf-torus','sdf-polygon','sdf-bogus'];
function matrix() {
  const m = [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  if (r() < .5) { const sc = num(.3 + r()); m[0] = sc; m[5] = r() < .5 ? sc : num(.5); m[10] = num(.5 + r()); }
  if (r() < .3) { m[1] = num(r() - .5); m[4] = num(r() - .5); }
  m[12] = num(r() - .5); m[13] = num(r() - .5); m[14] = num(r() - .5);
  if (r() < .05) m[15] = num(1);
  return m;
}
function params() {
  const p = { blend: num(r() * .3), operation: pick(['union','union','subtract','intersect','bogus']) };
  for (const k of ['width','height','depth','bevel','majorRadius','tubeRadius','bottomRadius','topRadius','radius','sides']) if (r() < .2) p[k] = num(r());
  if (r() < .1) p.hardCut = true;
  if (r() < .1) p.points = Array.from({ length: Math.floor(r() * 6) }, () => [num(r()), num(r())]);
  return p;
}
function field() { return { id: 'f' + Math.floor(r()*3), matrix: matrix(), data: { radius: num(1), strength: num(.5), translation: [num(.1), num(0), num(0)], rotation: [num(0), 0, num(0)], scale: [num(1), 1, num(1)] } }; }
function job() {
  const objects = []; const volume = r() < .35;
  if (volume) objects.push({ id: 'v', kind: 'sdf-volume', matrix: matrix(), parameters: params(), volume: { source: { key: pick(['k1','k2']), positions: r() < .7 ? 'SUZ' : Float32Array.from({ length: pick([0, 9, 18, 30]) }, () => num(r())) },
    fields: r() < .4 ? [field()] : [], settings: { voxelSize: num(2/96), previewVoxelSize: num(2/48), exportVoxelSize: num(2/96), bandVoxels: num(4), memoryLimitMB: pick([1024, 64, 0, NaN, 4096]) } } });
  const n = Math.floor(r() * 4) + (volume ? 0 : 1);
  for (let i = 0; i < n; i++) { const o = { id: 'o' + i, kind: pick(kinds), matrix: matrix(), parameters: params() };
    if (r() < .1) o.deformation = [{ id: 'd', kind: 'field', matrix: matrix(), data: field().data }];
    if (r() < .05) o.deformation = [{ id: 'l', kind: 'lattice', matrix: matrix(), offsets: Array.from({ length: pick([0, 24, 81]) }, () => num(0)) }];
    objects.push(o); }
  const j = { objects, settings: { resolution: num(pick([1,2])), decimation: num(r() < .5 ? 0 : r()) }, indexed: r() < .5, quality: pick(['preview','export']), useSuzanne: true };
  if (r() < .3) j.interactive = num(pick([1.5, 2, 3]));
  if (r() < .1 && objects.length > 1) j.cut = { cutter: objects.pop(), inside: r() < .5 };
  return j;
}
const jobs = Array.from({ length: N }, job);
let worker, i = 0, timer; const tally = {};
function start() {
  worker = new Worker(new URL('./worker.mjs', import.meta.url), { resourceLimits: { maxOldGenerationSizeMb: 4096 } });
  worker.on('message', m => {
    if (m.baseline) { if (!globalThis.base) { globalThis.base = m.baseline; console.log('baseline', JSON.stringify(m.baseline)); } return next(); }
    clearTimeout(timer);
    const key = m.outcome.replace(/-?\d+(\.\d+)?(e[+-]?\d+)?/g, '#');
    tally[key] = (tally[key] ?? 0) + 1;
    if (/TypeError|Cannot read|destructure|is not/.test(m.outcome) || !m.outcome.startsWith('ok') && !m.outcome.startsWith('threw') || m.poisoned || m.ms > 10000) console.log(`#${m.n} ${m.outcome} ${m.ms.toFixed(0)}ms${m.poisoned ? ' POISONED ' + JSON.stringify(m.poisoned) : ''}`);
    if (m.poisoned) { worker.terminate(); i++; return start(); }
    i++; next();
  });
  worker.on('error', e => { clearTimeout(timer); console.log(`#${i} WORKER-CRASH ${e.message.slice(0,120)}`); tally['CRASH'] = (tally['CRASH']??0)+1; i++; start(); });
}
function next() {
  if (i >= jobs.length) { console.log(JSON.stringify(tally, null, 1)); worker.terminate(); return; }
  const n = i; timer = setTimeout(() => { console.log(`#${n} TIMEOUT`); tally.TIMEOUT = (tally.TIMEOUT ?? 0) + 1; worker.terminate(); i++; start(); }, TIMEOUT);
  worker.postMessage({ job: jobs[n], n });
}
export { jobs };
if (process.argv[1].endsWith('kernels.mjs')) start();
