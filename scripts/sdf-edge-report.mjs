// Sharp-edge benchmark: true edge points of cubes and cylinders (7 orientations,
// 3 grid sizes) measured against the mesh, in approximate grid cells (the
// smaller box side over the sample count; the real cell is somewhat larger, so
// these read a little high), plus mesh vertices that stray off the true surface.
// Build first, then: node scripts/sdf-edge-report.mjs [-v] [-w]
import * as THREE from 'three';
import { readFileSync } from 'node:fs';
const { load } = await import('./load-typescript.mjs');
const { meshSDF, sdfSeed } = await load('sdf');
const { primitiveEvaluator } = await load('sdf-primitives');
const wasm = (await WebAssembly.instantiate(readFileSync(process.argv[2] && !process.argv[2].startsWith('-') ? process.argv[2] : new URL('../src/generated/sphere.wasm', import.meta.url)))).instance.exports;
const verbose = process.argv.includes('-v');
const S = 1.6, R = .75, H = 2;
function cubeEdges() { // 12 edges, local
  const h = S / 2, out = [];
  for (const a of [0, 1, 2]) for (const s1 of [-1, 1]) for (const s2 of [-1, 1]) {
    const [b, c] = [0, 1, 2].filter(i => i !== a);
    for (let k = 0; k <= 40; k++) { const p = [0, 0, 0]; p[a] = -h + S * k / 40; p[b] = s1 * h; p[c] = s2 * h; out.push(p); }
  }
  return out;
}
function cylEdges() { const out = []; for (let k = 0; k < 200; k++) for (const y of [1, -1]) { const t = k / 200 * Math.PI * 2; out.push([R * Math.cos(t), y * H / 2, R * Math.sin(t)]); } return out; }
const rotations = [[0, 0, 0], [.3, 0, .5], [.7, .2, .1], [.15, .9, .4], [1.1, .35, .8], [.05, .03, .02], [.45, .45, 0]];
const kinds = [['cube', { width: S, height: S, depth: S }, cubeEdges], ['cylinder', { bottomRadius: R, topRadius: R, height: H }, cylEdges]];
function pointTri(p, a, b, c) { // Ericson closest point
  const ab = b.clone().sub(a), ac = c.clone().sub(a), ap = p.clone().sub(a);
  const d1 = ab.dot(ap), d2 = ac.dot(ap); if (d1 <= 0 && d2 <= 0) return a.distanceTo(p);
  const bp = p.clone().sub(b), d3 = ab.dot(bp), d4 = ac.dot(bp); if (d3 >= 0 && d4 <= d3) return b.distanceTo(p);
  const vc = d1 * d4 - d3 * d2; if (vc <= 0 && d1 >= 0 && d3 <= 0) return a.clone().addScaledVector(ab, d1 / (d1 - d3)).distanceTo(p);
  const cp = p.clone().sub(c), d5 = ab.dot(cp), d6 = ac.dot(cp); if (d6 >= 0 && d5 <= d6) return c.distanceTo(p);
  const vb = d5 * d2 - d1 * d6; if (vb <= 0 && d2 >= 0 && d6 <= 0) return a.clone().addScaledVector(ac, d2 / (d2 - d6)).distanceTo(p);
  const va = d3 * d6 - d5 * d4; if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return b.clone().addScaledVector(c.clone().sub(b), (d4 - d3) / ((d4 - d3) + (d5 - d6))).distanceTo(p);
  const den = 1 / (va + vb + vc); return a.clone().addScaledVector(ab, vb * den).addScaledVector(ac, vc * den).distanceTo(p);
}
let totals = { over: 0, n: 0, stray: 0 };
for (const [kind, params, edges] of kinds) for (const res of [1, 2, 3]) for (const rot of rotations) {
  const mesh = new THREE.Mesh(sdfSeed()); mesh.uuid = 'a'; mesh.rotation.set(...rot); mesh.position.set(.0123, -.0217, .0311);
  mesh.userData = { kind: `sdf-${kind}`, sdf: { blend: 0, operation: 'union', ...params } }; mesh.updateMatrixWorld(true);
  const surfaces = meshSDF(wasm, [mesh], { resolution: res });
  const [[owner, geometry]] = [...surfaces];
  const pos = geometry.getAttribute('position'), idx = geometry.index;
  const tris = [], cell = new Map(), B = .15;
  const v = i => new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(owner.matrixWorld);
  const count = idx ? idx.count : pos.count;
  for (let i = 0; i < count; i += 3) {
    const t = [0, 1, 2].map(k => v(idx ? idx.getX(i + k) : i + k)); tris.push(t);
    const c = t[0].clone().add(t[1]).add(t[2]).divideScalar(3), key = [c.x, c.y, c.z].map(x => Math.floor(x / B)).join();
    if (!cell.has(key)) cell.set(key, []); cell.get(key).push(t);
  }
  const bm = new THREE.Mesh(new THREE.BoxGeometry(...(kind === 'cube' ? [S, S, S] : [2 * R, H, 2 * R]))); bm.applyMatrix4(mesh.matrixWorld); bm.updateMatrixWorld(true); const box = new THREE.Box3().setFromObject(bm);
  const size = box.getSize(new THREE.Vector3()); const step = Math.min(size.x, size.y, size.z) / [40, 56, 80, 112][res - 1];
  const dist = p => { let best = Infinity; const k0 = [p.x, p.y, p.z].map(x => Math.floor(x / B));
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) for (const t of cell.get([k0[0] + dx, k0[1] + dy, k0[2] + dz].join()) ?? []) best = Math.min(best, pointTri(p, ...t)); return best; };
  const d = edges().map(p => dist(new THREE.Vector3(...p).applyMatrix4(mesh.matrixWorld)) / step);
  const bad = d.filter(x => x > .1).length;
  if (process.argv.includes('-w')) { const L = edges(); const where = d.map((x, i) => [x, i]).filter(([x]) => x > .1).map(([x, i]) => kind === 'cube' ? `${(i % 41)}` : `${i % 2 ? 'b' : 't'}${(i >> 1)}`); console.log('   where', where.join(' ')); }
  // Stray vertices: mesh vertices off the true surface by more than 0.05 cell.
  const evaluate = primitiveEvaluator(`sdf-${kind}`, mesh.userData.sdf), inv = mesh.matrixWorld.clone().invert();
  let stray = 0, worstStray = 0; for (let i = 0; i < pos.count; i++) { const q = v(i).applyMatrix4(inv); const r = Math.abs(evaluate(q.x, q.y, q.z)) / step; worstStray = Math.max(worstStray, r); if (r > .05) stray++; }
  d.sort((a, b) => a - b);
  totals.over += bad; totals.n += d.length; totals.stray += stray;
  if (verbose || bad || stray) console.log(`${kind} res${res} rot${rot}: ${bad}/${d.length} over .1 (max ${d.at(-1).toFixed(3)}, mean ${(d.reduce((s, x) => s + x, 0) / d.length).toFixed(4)}), stray verts ${stray} (worst ${worstStray.toFixed(3)})`);
  geometry.dispose();
}
console.log('TOTAL', JSON.stringify(totals));
