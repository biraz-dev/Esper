import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { load } from './load-typescript.mjs';
import { figure, meshFigure } from './figure-fixture.mjs';

// Smooth shading (a converted object's tick): where the converted mesh alone
// decides the surface, its normal is read from the near texture by a rule
// that follows the cubic through the stored values (volume-shading.ts), in
// place of the crease rule's pixel-wide reading, which shows every grid cell
// as a facet. The shader's rule is written twice, in GLSL and here in
// TypeScript (shadedSlope), from the same numbers: these tests are of the
// second, the browser's spec of the first.
const { shadedGradientGLSL, shadedSlope, shadingTexture, SHADE_READS, volumeShadeGLSL } = await load('volume-shading'), { PREVIEW_VOLUMES_MORE } = await load('grid-slots');

/** A near texture of `counts` nodes whose node (i, j, k) holds value(i, j, k), over a band of 1: one channel, or two (Crisp edges). */
function texture(counts, value, second) {
  const [nx, ny, nz] = counts, channels = second ? 2 : 1, values = new Float32Array(nx * ny * nz * channels);
  for (let k = 0, at = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, at += channels) {
    values[at] = value(i, j, k);
    if (second) values[at + 1] = second(i, j, k);
  }
  return { origin: [0, 0, 0], spacing: 1, counts, band: 1, values, channels };
}
/** The texture read as the GPU's filter reads it, at a point in nodes. */
function filtered(near, x, y, z, channel = 0) {
  const [nx, ny] = near.counts, i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), u = x - i, v = y - j, w = z - k, c = near.channels;
  const at = (a, b, d) => near.values[(((k + d) * ny + j + b) * nx + i + a) * c + channel];
  const row = (b, d) => at(0, b, d) * (1 - u) + at(1, b, d) * u;
  return (row(0, 0) * (1 - v) + row(1, 0) * v) * (1 - w) + (row(0, 1) * (1 - v) + row(1, 1) * v) * w;
}
const close = (a, b, tolerance, message) => assert.ok(Math.abs(a - b) <= tolerance, `${message ?? ''} ${a} against ${b}`);

test('on a flat field the slope is exact; on a curved one it is the cubic through the values at the nodes and half way between them; from fifteen reads', () => {
  // Flat: the same slope everywhere.
  const flat = texture([12, 12, 12], (i, j, k) => .03 * i - .02 * j + .05 * k - .3);
  for (const q of [[5, 5, 5], [5.3, 6.7, 4.1], [6.5, 5.5, 5.25]]) {
    const found = shadedSlope(flat, q, filtered(flat, ...q));
    assert.equal(found.reads, SHADE_READS); assert.equal(found.reads, 15);
    [.03, -.02, .05].forEach((slope, axis) => close(found.slope[axis], slope, 1e-6));
  }
  // Curved along one axis only: any values, alike in every row.
  const line = [0, .31, .5, .52, .2, -.1, -.6, -.5, -.1, .4, .7, .2], curved = texture([12, 12, 12], i => .25 * line[i]);
  for (let i = 3; i < 8; i++) {
    // At a node: the cubic through the values (Catmull-Rom) leaves it with the slope of its two neighbours.
    const node = shadedSlope(curved, [i, 5.3, 6.6], filtered(curved, i, 5.3, 6.6));
    close(node.slope[0], .25 * (line[i + 1] - line[i - 1]) / 2, 1e-6, `node ${i}`);
    close(node.slope[1], 0, 1e-6); close(node.slope[2], 0, 1e-6);
    // Half way to the next: its weights there are 1/8, -11/8, 11/8, -1/8.
    const half = shadedSlope(curved, [i + .5, 5.3, 6.6], filtered(curved, i + .5, 5.3, 6.6));
    close(half.slope[0], .25 * (1.375 * (line[i + 1] - line[i]) - .125 * (line[i + 2] - line[i - 1])), 1e-6, `half way past ${i}`);
  }
  // In the mesh's own units: a band of 3 over a spacing of 2 scales the slope by 3 / 2, and the origin moves the point.
  const scaled = { ...flat, origin: [10, 20, 30], spacing: 2, band: 3 }, q = [10 + 2 * 5.3, 20 + 2 * 6.7, 30 + 2 * 4.1];
  [.03, -.02, .05].forEach((slope, axis) => close(shadedSlope(scaled, q, 3 * filtered(flat, 5.3, 6.7, 4.1)).slope[axis], 1.5 * slope, 1e-6));
});

test('where another shape decides the surface, or beside a crease Crisp edges keeps, the rule stands aside for the crease rule', () => {
  const ball = texture([14, 14, 14], (i, j, k) => (Math.hypot(i - 6.4, j - 6.6, k - 6.5) - 3.2) / 4), q = [6.4 + 3.2, 6.6, 6.5];
  const own = filtered(ball, ...q);
  assert.equal(shadedSlope(ball, q, own).share, 1);
  // The form's value there is not the mesh's own: a cutter's face, a blend with another shape, a shell's inner skin.
  assert.equal(shadedSlope(ball, q, own + .06), null); assert.equal(shadedSlope(ball, q, -own - .2), null);
  assert.equal(shadedSlope(ball, q, own + .0005).share, 1, 'within a thousandth of a texel: the same value, however it was rounded');
  // Crisp edges: two values a texel, the second the first itself except beside a crease, where the two are joined
  // (the larger of the first and the second less one, here). At such a point the crease rule is today's.
  const first = (i, j, k) => (j - 6.3) / 4, other = (i, j, k) => (i - 6.3) / 4;
  const crisp = texture([14, 14, 14], first, (i, j, k) => Math.abs(i - 6.3) < 2 && Math.abs(j - 6.3) < 2 ? other(i, j, k) + 1 : first(i, j, k));
  const joined = (x, y, z) => { const a = filtered(crisp, x, y, z, 0), b = filtered(crisp, x, y, z, 1); return Math.min(Math.max(a, b - 1), b + 1); };
  assert.equal(shadedSlope(crisp, [5.5, 6.3, 7], joined(5.5, 6.3, 7)), null, 'beside the crease');
  // Away from it the second value is the first: the first's slope, as without Crisp edges.
  const away = shadedSlope(crisp, [10.5, 6.3, 7], joined(10.5, 6.3, 7));
  close(away.slope[0], 0, 1e-6); close(away.slope[1], .25, 1e-6);
  // And a reading that reaches a marked texel from a plain point takes the two joined, as the surface is drawn:
  // the same face here, by the join, though the second value alone is another face's.
  const reaching = shadedSlope(crisp, [9.2, 9.5, 7], joined(9.2, 9.5, 7));
  assert.ok(reaching); close(reaching.slope[0], 0, 1e-6); close(reaching.slope[1], .25, 1e-6);
});

// Where a blend begins the form's value leaves the mesh's own little by little, and the light went from the rule to the
// crease rule at a thousandth of a texel, all at once: a line along the blend's edge, up to 13 shades of 255 from one
// pixel to the next (in the test browser, 24 scenes with a ball or a block blended in; since, no more than the crease
// rule alone shows). (Seen failing on that; with the rule's light taken whole wherever it has a share; and with its
// slope left unset where it has none, which a graphics card may take for anything.)
test('where a blend with another shape begins, the light passes from the rule to the crease rule by degrees', () => {
  // Along the edge of a blend: how far the form's value lies off the mesh's own, in texels, and the rule's share there.
  const ball = texture([14, 14, 14], (i, j, k) => (Math.hypot(i - 6.4, j - 6.6, k - 6.5) - 3.2) / 4), q = [6.4 + 3.2, 6.6, 6.5], own = filtered(ball, ...q);
  for (const nearest of [false, true]) for (const side of [1, -1]) {
    const shares = Array.from({ length: 61 }, (_, i) => shadedSlope(ball, q, own + side * i / 1000, nearest)?.share ?? 0);
    assert.equal(shares[0], 1); assert.equal(shares[1], 1); assert.ok(shares[50] < 1e-9 && shares[60] === 0);
    close(shares[25], .5, .05, 'half and half half way');
    for (let i = 1; i < shares.length; i++) assert.ok(shares[i] <= shares[i - 1] && shares[i - 1] - shares[i] < .04, `an even step from ${i - 1} to ${i} thousandths: ${shares[i - 1]}, ${shares[i]}`);
    // Its slope is the mesh's own whatever its share.
    assert.deepEqual(shadedSlope(ball, q, own + .03, nearest).slope, shadedSlope(ball, q, own, nearest).slope);
  }
  // The shader's: the same share, no slope but its own, and the two lights joined by it, the crease rule asked in one place.
  for (const nearest of [false, true]) {
    const code = volumeShadeGLSL(0, false, nearest);
    assert.match(code, /\{\s+slope = vec3\(0\.0\);[\s\S]+float off = abs\(volumeRange0\.x \* at - own\) \/ near\.w;\s+if \(off > 0\.05\) return 0\.0;/);
    assert.match(code, /return 1\.0 - smoothstep\(0\.001, 0\.05, off\);\s+\}$/);
    const whole = shadedGradientGLSL(nearest ? 1 << PREVIEW_VOLUMES_MORE : 1, 0);
    assert.match(whole, /float took = litSlope\(p, value, lit\);\s+if \(took > 0\.9999\) return lit;\s+return mix\(surfaceGradient\(p, fine, h, value\.x\), lit, took\);\s+\}$/);
    assert.equal(whole.match(/surfaceGradient\(/g).length, 1);
  }
});

test('the shader reads the near texture as the rule does: once at the point, six times half a texel away, eight a texel away, and nothing else', () => {
  for (const crisp of [false, true]) {
    const code = volumeShadeGLSL(1, crisp);
    assert.equal(code.match(/textureLod\(/g).length, crisp ? 2 : 1, 'one lookup, called for every reading (two written with Crisp edges: the point\'s own keeps its two values apart)');
    assert.equal(/volumeFar/.test(code), false, 'the far texture is not read');
    assert.match(code, /for \(int a = 0; a < 3; a\+\+\) \{[^}]*volumeNearAt1\(c - e\)[^}]*volumeNearAt1\(c \+ e\)/);
    assert.match(code, /for \(int k = 0; k < 8; k\+\+\) \{[^}]*volumeNearAt1\(c \+ e \* texel\)/);
    assert.equal(code.match(/volumeNearAt1\(/g).length, crisp ? 4 : 5, 'its definition and its readings');
    assert.match(code, /slope = \(1\.5 \* \(high - low\) - 0\.0625 \* wide\) \* volumeRange1\.x \/ near\.w;/);
  }
});

// The figure of the comparison with MagicaCSG (figure-fixture.mjs), converted at the default Detail, and the measure
// taken there: how far each rule's normal is from the figure's own, and how many neighbouring pixels turn their
// shading two degrees or more beyond what the figure itself turns (the facets one sees). `today`: the crease rule
// (sdf-raymarch.ts surfaceGradient) as that comparison copied it; `through`: the cubic through the stored values,
// summed over its 64 texels (three times 27 reads on a GPU: too many to draw with).
test('on a figure at the default Detail the rule shades as the cubic through the stored values does, with a quarter of today\'s facets and no more reads', { timeout: 300_000 }, async () => {
  const THREE = await import('three');
  const { instantiateVolumeKernel } = await load('volume-wasi');
  const { createVolumeKernel } = await load('volume-kernel');
  const { volumeTextureData } = await load('volume-texture');
  const kernel = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));
  const mesh = meshFigure(.6), triangles = mesh.index.length / 3, positions = new Float32Array(triangles * 9);
  for (let t = 0; t < mesh.index.length; t++) positions.set(mesh.vertices.subarray(mesh.index[t] * 3, mesh.index[t] * 3 + 3), t * 3);
  const voxel = 200 / 96, grid = kernel.convert(positions, { voxelSize: voxel, previewVoxelSize: voxel, exportVoxelSize: voxel, bandVoxels: 4, memoryLimitMB: 4096 }, true);
  const near = shadingTexture(volumeTextureData(kernel, grid, positions, 4 * voxel, 2048).near);
  const { origin, spacing, counts: [nx, ny, nz], values, band } = near, PIXEL = .125;
  const linear = (x, y, z) => band * filtered(near, Math.min(Math.max((x - origin[0]) / spacing, 0), nx - 1.000001), Math.min(Math.max((y - origin[1]) / spacing, 0), ny - 1.000001), Math.min(Math.max((z - origin[2]) / spacing, 0), nz - 1.000001));
  // The cubic through the stored values (Catmull-Rom): its slope.
  const W = u => [(-(u ** 3) + 2 * u * u - u) / 2, (3 * u ** 3 - 5 * u * u + 2) / 2, (-3 * (u ** 3) + 4 * u * u + u) / 2, (u ** 3 - u * u) / 2];
  const D = u => [(-3 * u * u + 4 * u - 1) / 2, (9 * u * u - 10 * u) / 2, (-9 * u * u + 8 * u + 1) / 2, (3 * u * u - 2 * u) / 2];
  const through = ([px, py, pz]) => {
    const x = (px - origin[0]) / spacing, y = (py - origin[1]) / spacing, z = (pz - origin[2]) / spacing, i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
    const wx = W(x - i), wy = W(y - j), wz = W(z - k), dx = D(x - i), dy = D(y - j), dz = D(z - k), g = [0, 0, 0];
    for (let c = 0; c < 4; c++) for (let b = 0; b < 4; b++) for (let a = 0; a < 4; a++) {
      const v = values[(Math.min(nz - 1, Math.max(0, k - 1 + c)) * ny + Math.min(ny - 1, Math.max(0, j - 1 + b))) * nx + Math.min(nx - 1, Math.max(0, i - 1 + a))];
      g[0] += v * dx[a] * wy[b] * wz[c]; g[1] += v * wx[a] * dy[b] * wz[c]; g[2] += v * wx[a] * wy[b] * dz[c];
    }
    return g;
  };
  // Today's: the broad reading, the pixel-wide one, and the crease test between them; and how many readings of the field it took.
  const TETRA = [[1, -1, -1], [-1, -1, 1], [-1, 1, -1], [1, 1, 1]], smoothstep = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const today = (p, fine, h) => {
    const at = linear(...p), wide = TETRA.map(e => linear(p[0] + e[0] * h, p[1] + e[1] * h, p[2] + e[2] * h));
    const broad = [0, 1, 2].map(k => TETRA.reduce((s, e, c) => s + e[k] * wide[c], 0) / (4 * h));
    if (Math.abs(.25 * (wide[0] + wide[1] + wide[2] + wide[3]) - at) <= .025 * h * Math.hypot(...broad)) return { slope: broad, readings: 4 };
    const thin = TETRA.map(e => linear(p[0] + e[0] * fine, p[1] + e[1] * fine, p[2] + e[2] * fine)), sharp = [0, 1, 2].map(k => TETRA.reduce((s, e, c) => s + e[k] * thin[c], 0) / (4 * fine));
    let off = 0; TETRA.forEach((e, c) => { off = Math.max(off, Math.abs(wide[c] - at - (sharp[0] * e[0] + sharp[1] * e[1] + sharp[2] * e[2]) * h)); });
    const m = smoothstep(.1, .3, off / (h * Math.max(Math.hypot(...sharp), 1e-6)));
    return { slope: [0, 1, 2].map(k => broad[k] + (sharp[k] - broad[k]) * m), readings: 8 };
  };
  const unit = v => { const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
  const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * 180 / Math.PI;
  const normal = q => { const h = .02; return unit([figure(q[0] + h, q[1], q[2]) - figure(q[0] - h, q[1], q[2]), figure(q[0], q[1] + h, q[2]) - figure(q[0], q[1] - h, q[2]), figure(q[0], q[1], q[2] + h) - figure(q[0], q[1], q[2] - h)]); };
  // A point of the source brought onto the surface the display draws (the straight-line reading's zero).
  const onto = q => {
    let [x, y, z] = q, f = linear(x, y, z); const h = voxel / 16;
    for (let i = 0; i < 12 && Math.abs(f) >= 1e-4; i++) {
      const g = [(linear(x + h, y, z) - linear(x - h, y, z)) / (2 * h), (linear(x, y + h, z) - linear(x, y - h, z)) / (2 * h), (linear(x, y, z + h) - linear(x, y, z - h)) / (2 * h)], g2 = g[0] ** 2 + g[1] ** 2 + g[2] ** 2;
      if (g2 < 1e-6) return null;
      const s = Math.max(-2, Math.min(2, f / g2)); x -= g[0] * s; y -= g[1] * s; z -= g[2] * s; f = linear(x, y, z);
    }
    return Math.abs(f) < 2e-3 && Math.hypot(x - q[0], y - q[1], z - q[2]) < 2 ? [x, y, z] : null;
  };
  let seed = 777; const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const fine = PIXEL / 2, h = Math.max(fine, .75 * spacing);
  const ways = { today: p => today(p, fine, h), through: p => ({ slope: through(p) }), rule: p => shadedSlope(near, p, linear(...p)) };
  const off = { today: [], through: [], rule: [] }, steps = { today: 0, through: 0, rule: 0 }, reads = { today: 0, rule: 0 };
  let pairs = 0;
  while (pairs < 6000) {
    // Points on the body, away from the plinth (its flat faces are exact) and the hands (too thin for this Detail).
    const t = Math.floor(random() * triangles), p = positions.subarray(t * 9, t * 9 + 9); let a = random(), b = random(); if (a + b > 1) { a = 1 - a; b = 1 - b; }
    const q = [0, 1, 2].map(k => p[k] + (p[3 + k] - p[k]) * a + (p[6 + k] - p[k]) * b);
    if (q[1] < 14 || Math.abs(q[0]) > 60) continue;
    const x = onto(q); if (!x) continue;
    // The next pixel along the surface.
    const n = normal(q); let along = [random() - .5, random() - .5, random() - .5]; const d = along[0] * n[0] + along[1] * n[1] + along[2] * n[2];
    along = unit(along.map((v, k) => v - n[k] * d));
    const q2 = q.map((v, k) => v + along[k] * PIXEL), x2 = onto(x.map((v, k) => v + along[k] * PIXEL)); if (!x2) continue;
    const turn = angle(n, normal(q2));
    for (const [name, way] of Object.entries(ways)) {
      const here = way(x), next = way(x2);
      assert.ok(here && next, 'the mesh\'s own value at a point of its own surface: the rule applies');
      off[name].push(angle(unit(here.slope), n));
      if (angle(unit(here.slope), unit(next.slope)) > turn + 2) steps[name]++;
      // (A reading of the field is the far texture and the near one; the rule reads the near one alone.)
      if (name === 'today') reads.today += 2 * here.readings;
      if (name === 'rule') reads.rule += here.reads;
    }
    pairs++;
  }
  const typical = list => Float64Array.from(list).sort()[list.length >> 1], share = name => steps[name] / pairs;
  const found = { typical: { today: typical(off.today), through: typical(off.through), rule: typical(off.rule) }, steps: { today: share('today'), through: share('through'), rule: share('rule') },
    reads: { today: reads.today / pairs, rule: reads.rule / pairs } };
  console.log(JSON.stringify(found));
  // The facets: about one pixel pair in eleven today; a quarter of that by the rule, and no more than the cubic's own.
  assert.ok(found.steps.today > .07, `today ${found.steps.today}`);
  assert.ok(found.steps.rule < found.steps.today / 4 && found.steps.rule <= found.steps.through + .002, `the rule ${found.steps.rule}, the cubic ${found.steps.through}`);
  // Nearer the figure's own normal than today's, and within a third of a degree of the cubic's.
  assert.ok(found.typical.rule < found.typical.today - .8, `the rule ${found.typical.rule}, today ${found.typical.today}`);
  assert.ok(found.typical.rule < found.typical.through + .35, `the rule ${found.typical.rule}, the cubic ${found.typical.through}`);
  // Reads of a texture for each shaded pixel: 15, where today's takes 16 on most of such a form (and 8 on the rest).
  assert.equal(found.reads.rule, 15);
  assert.ok(found.reads.rule < found.reads.today, `the rule ${found.reads.rule}, today ${found.reads.today}`);
});
