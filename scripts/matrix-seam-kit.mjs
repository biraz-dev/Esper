// The seam test kit (docs/matrix-design.md section 11): two plaster test
// pieces that meet at a seam with a joggle (a broad, low, rounded wave), a
// bearing land at the cavity's edge and relief beyond it, around a small
// dome cavity to slip cast; and for each piece the printed cup and lid it is
// poured in. Variants side by side change one thing at a time.
//
//   node scripts/matrix-seam-kit.mjs [folder]   (default: kits/seam-test)
//
// Every printed part is meshed from its distance field (marching
// tetrahedra), decimated by Mesh Master's decimator and passed through the
// print check, as Esper's exports are. Millimetres throughout.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { load } from './load-typescript.mjs';

const { prepareDecimation } = await load('mesh-master');
const { printCheck } = await load('print-check');

// The coupon: a dome cavity 20 mm across the seam, opening downward through
// the base (the cast's opening); each piece 40 mm deep behind the seam, 90 mm
// wide and 60 mm tall at the seam, every side tapered 5 degrees so the cup
// releases it; cups and lids 2.4 mm thick.
const BASE = { radius: 20, half: 45, top: 50, bottom: -10, depth: 40, taper: 5, wall: 2.4, wave: 3, waves: 4, land: 6, relief: .15, voxel: .5, triangles: 80000 };
const VARIANTS = [
  ['default', {}],
  ['wave-1.5', { wave: 1.5 }],
  ['land-3', { land: 3 }],
  ['relief-0', { relief: 0 }],
  ['relief-0.3', { relief: .3 }],
];

const smooth = (u, width) => u <= 0 ? 0 : u >= width ? 1 : (u / width) ** 2 * (3 - 2 * u / width);

/** The kit's fields for one set of settings. `side` +1 is piece A (pulling
 * +x), -1 piece B; u is depth into the piece from the seam's plane. */
function kit(s) {
  const t = Math.tan(s.taper * Math.PI / 180);
  const cavity = (x, y, z) => z >= 0 ? Math.hypot(x, y, z) - s.radius : Math.hypot(x, y) - s.radius;
  // In the seam's plane: how far from the cavity's edge.
  const fromEdge = (y, z) => z >= 0 ? Math.hypot(y, z) - s.radius : Math.abs(y) - s.radius;
  // The joggle: ridges running out from the cavity, repeating round it,
  // rising gently from the land's outer edge; relief beyond the land.
  const wave = (y, z) => s.wave * Math.sin(s.waves * Math.atan2(z, y)) * smooth(fromEdge(y, z) - s.land, 3);
  const relief = (y, z) => s.relief * smooth(fromEdge(y, z) - s.land, 1);
  const seam = (side, y, z) => side * (wave(y, z) + side * relief(y, z) / 2);
  // The piece's outline without the cavity: from the seam to its back.
  const envelope = (side, x, y, z, grow = 0) => {
    const u = side * x;
    return Math.max(seam(side, y, z) - grow - u, u - s.depth - grow, Math.abs(y) - (s.half + u * t) - grow,
      (s.bottom - u * t) - grow - z, z - (s.top + u * t) - grow);
  };
  const piece = side => (x, y, z) => Math.max(envelope(side, x, y, z), -cavity(x, y, z));
  // The cup: a tray round the piece, open at the back, its floor a solid
  // copy of the cast's surface there, flat underneath so it prints open side
  // up on the bed: the walls lean out by the taper, the dome rises from the
  // floor, nothing overhangs.
  const floor = -(s.wave + s.relief / 2 + s.wall);
  const cup = side => (x, y, z) => {
    const u = side * x;
    const outside = Math.max(floor - u, u - s.depth, Math.abs(y) - (s.half + u * t) - s.wall,
      (s.bottom - u * t) - s.wall - z, z - (s.top + u * t) - s.wall);
    return Math.max(outside, -piece(side)(x, y, z));
  };
  // The lid: a plate over the back with a pour hole and a vent.
  const lid = side => (x, y, z) => {
    const u = side * x, back = s.depth;
    const plate = Math.max(back - u, u - back - s.wall, Math.abs(y) - (s.half + back * t + s.wall),
      (s.bottom - back * t - s.wall) - z, z - (s.top + back * t + s.wall));
    const pour = 8 - Math.hypot(y, z - s.top * .55), vent = 2.5 - Math.hypot(y - s.half * .7, z - s.top * .9);
    return Math.max(plate, pour, vent);
  };
  const reach = s.depth + s.wall + 2, wide = s.half + reach * t + s.wall + 2;
  const box = side => ({
    min: [side > 0 ? -s.wave - s.relief - s.wall - 2 : -reach, -wide, s.bottom - reach * t - s.wall - 2],
    max: [side > 0 ? reach : s.wave + s.relief + s.wall + 2, wide, s.top + reach * t + s.wall + 2],
  });
  return { piece, cup, lid, box };
}

/** Marching tetrahedra (six per cube, sharing the main diagonal, so
 * neighbouring cubes agree): a closed, wound-outward mesh of where `field`
 * is negative inside `box`. */
function meshField(field, box, voxel) {
  const n = box.min.map((v, i) => Math.ceil((box.max[i] - v) / voxel) + 1);
  const [nx, ny, nz] = n, values = new Float32Array(nx * ny * nz);
  const at = (i, j, k) => i + nx * (j + ny * k);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let v = field(box.min[0] + i * voxel, box.min[1] + j * voxel, box.min[2] + k * voxel);
    if (i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) v = Math.max(v, voxel);
    // Kept a tenth of a voxel off zero, so no crossing falls on a grid point
    // (the slivers and touching triangles that would leave): the surface
    // moves by that much at most.
    values[at(i, j, k)] = Math.abs(v) < voxel / 10 ? (v < 0 ? -voxel / 10 : voxel / 10) : v;
  }
  const corners = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  const tets = [[0, 1, 2, 6], [0, 2, 3, 6], [0, 3, 7, 6], [0, 7, 4, 6], [0, 4, 5, 6], [0, 5, 1, 6]];
  const positions = [], index = [], vertexOf = new Map();
  const point = g => [box.min[0] + (g % nx) * voxel, box.min[1] + (Math.floor(g / nx) % ny) * voxel, box.min[2] + Math.floor(g / (nx * ny)) * voxel];
  const vertex = (a, b) => {
    const key = a < b ? a * values.length + b : b * values.length + a;
    let v = vertexOf.get(key);
    if (v === undefined) {
      const fa = values[a], fb = values[b], s = fa / (fa - fb), pa = point(a), pb = point(b);
      v = positions.length / 3; vertexOf.set(key, v);
      positions.push(pa[0] + (pb[0] - pa[0]) * s, pa[1] + (pb[1] - pa[1]) * s, pa[2] + (pb[2] - pa[2]) * s);
    }
    return v;
  };
  const triangle = (a, b, c, inside, outside) => {
    // Wound so its normal points from the inside corners to the outside.
    const p = [a, b, c].map(v => positions.slice(v * 3, v * 3 + 3));
    const e1 = p[1].map((x, i) => x - p[0][i]), e2 = p[2].map((x, i) => x - p[0][i]);
    const nrm = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const ci = inside.map(point).reduce((s, q) => s.map((x, i) => x + q[i] / inside.length), [0, 0, 0]);
    const co = outside.map(point).reduce((s, q) => s.map((x, i) => x + q[i] / outside.length), [0, 0, 0]);
    const dir = co.map((x, i) => x - ci[i]);
    if (nrm[0] * dir[0] + nrm[1] * dir[1] + nrm[2] * dir[2] >= 0) index.push(a, b, c); else index.push(a, c, b);
  };
  for (let k = 0; k + 1 < nz; k++) for (let j = 0; j + 1 < ny; j++) for (let i = 0; i + 1 < nx; i++) {
    const g = corners.map(([a, b, c]) => at(i + a, j + b, k + c));
    for (const tet of tets) {
      const v = tet.map(c => g[c]), inside = v.filter(x => values[x] < 0), outside = v.filter(x => values[x] >= 0);
      if (inside.length === 0 || inside.length === 4) continue;
      if (inside.length === 1 || inside.length === 3) {
        const [lone, others] = inside.length === 1 ? [inside[0], outside] : [outside[0], inside];
        triangle(vertex(lone, others[0]), vertex(lone, others[1]), vertex(lone, others[2]), inside, outside);
      } else {
        const [a, b] = inside, [c, d] = outside;
        const ac = vertex(a, c), ad = vertex(a, d), bc = vertex(b, c), bd = vertex(b, d);
        triangle(ac, ad, bd, inside, outside); triangle(ac, bd, bc, inside, outside);
      }
    }
  }
  return { positions: Float32Array.from(positions), index: Uint32Array.from(index) };
}

/** A binary STL of an indexed mesh, its coordinates turned by `turn`. */
function stl(mesh, turn = p => p) {
  const count = mesh.index.length / 3, out = Buffer.alloc(84 + count * 50);
  out.write('Esper Matrix seam test kit', 0);
  out.writeUInt32LE(count, 80);
  for (let f = 0; f < count; f++) {
    const p = [0, 1, 2].map(c => turn([...mesh.positions.subarray(mesh.index[f * 3 + c] * 3, mesh.index[f * 3 + c] * 3 + 3)]));
    const e1 = p[1].map((x, i) => x - p[0][i]), e2 = p[2].map((x, i) => x - p[0][i]);
    const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]], l = Math.hypot(...n) || 1;
    const at = 84 + f * 50;
    n.forEach((v, i) => out.writeFloatLE(v / l, at + i * 4));
    p.flat().forEach((v, i) => out.writeFloatLE(v, at + 12 + i * 4));
  }
  return out;
}

/** Meshed, decimated and checked; the report's essentials. */
function part(field, box, s) {
  const raw = meshField(field, box, s.voxel);
  const decimation = prepareDecimation(raw.positions, raw.index, 10);
  try {
    const mesh = decimation.mesh(decimation.stepFor(Math.min(s.triangles, raw.index.length / 3)));
    const report = printCheck(mesh.positions, mesh.index);
    return { mesh, report };
  } finally { decimation.release(); }
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const folder = process.argv[2] ?? 'kits/seam-test';
  mkdirSync(folder, { recursive: true });
  const lines = [];
  for (const [name, change] of VARIANTS) {
    const s = { ...BASE, ...change }, k = kit(s);
    for (const [side, label] of [[1, 'A'], [-1, 'B']]) {
      for (const [kind, field, turn] of [
        // The plaster piece as it will come out, in place: for looking at.
        ['piece', k.piece(side), p => p],
        // The cup prints on its flat floor, open upward; the lid flat.
        ['cup', k.cup(side), ([x, y, z]) => [y, z, side * x + s.wave + s.relief / 2 + s.wall]],
        ['lid', k.lid(side), ([x, y, z]) => [y, z, side * x - s.depth]],
      ]) {
        const started = performance.now(), { mesh, report } = part(field, k.box(side), s);
        const file = `${name}-${label}-${kind}.stl`;
        writeFileSync(join(folder, file), stl(mesh, turn));
        const line = `${file}: ${mesh.index.length / 3} triangles, ${(report.volume / 1000).toFixed(1)} cm³, print check ${report.passes ? 'passes' : 'FAILS ' + JSON.stringify(report.counts)}, ${Math.round(performance.now() - started)} ms`;
        lines.push(line); console.log(line);
      }
    }
  }
  writeFileSync(join(folder, 'README.txt'), `Esper Matrix: seam test kit (docs/matrix-design.md, section 11)

Each variant is a pair of plaster pieces, A and B, that meet at a seam around
a small dome cavity (40 mm across, opening downward through the base: the
cast's opening). For each piece: its cup and lid to print, and the piece
itself, in place, for looking at.

  cup   print open side up, as exported; pour plaster into it.
  lid   print flat; it closes the cup. Pour through the large hole, the small
        one is the vent.
  piece the plaster piece the cup and lid make (do not print).

Variants (one change each from the default):
  default      joggle ${BASE.wave} mm, ${BASE.waves} waves; land ${BASE.land} mm; relief ${BASE.relief} mm
  wave-1.5     joggle 1.5 mm
  land-3       land 3 mm
  relief-0     no relief: the whole seam bears
  relief-0.3   relief 0.3 mm

What to look at and measure (design note, section 11):
  release        do cups and lids come off the plaster cleanly, and the pieces off a cast?
  registration   the step across the seam on the cast (feeler gauge or callipers)
  leakage        the width of the slip fin at the seam
  chipping       the joggle and the land after 20 openings
  repeatability  the same over several casts
  surface finish layer lines from the cup on the plaster and on the cast
  sizes          printed and plaster sizes against the design (callipers):
                 plaster's setting expansion and the printer's error

Parts:
${lines.join('\n')}
`);
}

export { kit, meshField, BASE, VARIANTS };
