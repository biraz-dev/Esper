import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { icosphereTriangles } from './volume-experiment-fixtures.mjs';

// Crisp edges (a converted object's tick, off unless ticked; display only).
// A converted mesh's sharp edges were drawn stepped: the display blends the
// grid's values across each cell in straight lines, which cannot follow the
// fold an edge makes, so each cell cut the edge off at its own depth (a
// third of a cell on a right angle, anywhere from a sixth to a half along
// it). With the tick the near texture keeps the two faces' distances apart
// beside a crease (rust/src/volume/crisp.rs) and the shader joins them after
// its one read (crispJoin). Here the texture is read as the GPU's linear
// filter reads it and joined as the shader joins it, and the drawn surface
// is measured against the source's true edges; the picture itself needs a
// graphics card (the GPU display comparison).

const { volumeTextureData, nearValues, CRISP_DEGREES } = await load('volume-texture');
const { instantiateVolumeKernel } = await load('volume-wasi');
const { createVolumeKernel, crispJoin } = await load('volume-kernel');
const { volumeParts } = await load('volume-parts');
const { SMOOTH_DEGREES } = await load('smooth-source');
const nano = createVolumeKernel(await instantiateVolumeKernel(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url))));

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s], dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = a => Math.hypot(a[0], a[1], a[2]), unit = a => mul(a, 1 / (len(a) || 1));
function turn(x, y, z) {
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(x * Math.PI / 180, y * Math.PI / 180, z * Math.PI / 180));
  return p => new THREE.Vector3(...p).applyMatrix4(m).toArray();
}
/** A box turned off the grid's axes: welded corners, outward triangles. */
function turnedBox() {
  const size = [100, 70, 50], corner = i => [0, 1, 2].map(axis => (i >> axis & 1 ? .5 : -.5) * size[axis]);
  const faces = [[0, 4, 6, 2], [1, 3, 7, 5], [0, 1, 5, 4], [2, 6, 7, 3], [0, 2, 3, 1], [4, 5, 7, 6]];
  return { vertices: Array.from({ length: 8 }, (_, i) => corner(i)).map(turn(25, 35, 15)), triangles: faces.flatMap(([a, b, c, d]) => [[a, b, c], [a, c, d]]) };
}
/** A thrown form, tilted: a crisp flat rim, a crisp foot and a crisp inside corner (concave), its walls curved. */
function crispCup(segments = 96) {
  const profile = [[0, 0], [45, 0], [60, 120], [53, 120], [40, 8], [0, 8]], vertices = [], triangles = [], ring = [];
  profile.forEach(([r, y], i) => {
    if (r === 0) { ring[i] = [vertices.length]; vertices.push([0, y, 0]); return; }
    ring[i] = Array.from({ length: segments }, (_, s) => { const a = s / segments * 2 * Math.PI; vertices.push([r * Math.cos(a), y, r * Math.sin(a)]); return vertices.length - 1; });
  });
  for (let i = 0; i + 1 < profile.length; i++) for (let s = 0; s < segments; s++) {
    const t = (s + 1) % segments, a = ring[i], b = ring[i + 1];
    if (a.length === 1) triangles.push([a[0], b[t], b[s]]);
    else if (b.length === 1) triangles.push([a[s], a[t], b[0]]);
    else triangles.push([a[s], a[t], b[t]], [a[s], b[t], b[s]]);
  }
  const mesh = { vertices: vertices.map(turn(15, 0, 10)), triangles };
  let volume = 0;
  for (const [a, b, c] of mesh.triangles) volume += dot(mesh.vertices[a], cross(mesh.vertices[b], mesh.vertices[c]));
  if (volume < 0) mesh.triangles = mesh.triangles.map(([a, b, c]) => [a, c, b]);
  return mesh;
}
/** The mesh's sharp edges (faces more than `degrees` apart), each with its faces' normals and whether it is convex; and its corners. */
function sharpEdges(mesh, degrees) {
  const { vertices, triangles } = mesh, limit = Math.cos(degrees * Math.PI / 180);
  const normals = triangles.map(([a, b, c]) => unit(cross(sub(vertices[b], vertices[a]), sub(vertices[c], vertices[a]))));
  const edges = new Map(), sharp = [], degree = new Map();
  triangles.forEach((t, index) => { for (let k = 0; k < 3; k++) { const a = t[k], b = t[(k + 1) % 3], key = a < b ? `${a},${b}` : `${b},${a}`; (edges.get(key) ?? edges.set(key, []).get(key)).push(index); } });
  for (const [key, [s, t]] of edges) {
    if (dot(normals[s], normals[t]) >= limit) continue;
    const [a, b] = key.split(',').map(Number), opposite = triangles[t].find(v => v !== a && v !== b);
    for (const v of [a, b]) degree.set(v, (degree.get(v) ?? 0) + 1);
    sharp.push({ pa: vertices[a], pb: vertices[b], na: normals[s], nb: normals[t], convex: dot(normals[s], sub(vertices[opposite], vertices[a])) < 0 });
  }
  return { sharp, corners: [...degree].filter(([, count]) => count >= 3).map(([v]) => vertices[v]) };
}
/** Points along the sharp edges, `step` apart, none within `clear` of a corner. */
function edgePoints({ sharp, corners }, step, clear) {
  const points = [];
  for (const edge of sharp) {
    const span = sub(edge.pb, edge.pa), count = Math.max(1, Math.floor(len(span) / step));
    for (let i = 0; i < count; i++) {
      const p = add(edge.pa, mul(span, (i + .37) / count));
      if (!corners.some(c => len(sub(c, p)) < clear)) points.push({ p, edge, along: unit(span) });
    }
  }
  return points;
}
/** What the GPU's linear filter reads of one channel of a near texture (`step` values a texel, the channel at `offset`), over its band. */
function filtered(near, step = 1, offset = 0) {
  const [nx, ny, nz] = near.counts, { origin, spacing, texels } = near, value = at => THREE.DataUtils.fromHalfFloat(texels[at * step + offset]);
  return p => {
    const x = Math.min(Math.max((p[0] - origin[0]) / spacing, 0), nx - 1.000001), y = Math.min(Math.max((p[1] - origin[1]) / spacing, 0), ny - 1.000001),
      z = Math.min(Math.max((p[2] - origin[2]) / spacing, 0), nz - 1.000001);
    const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z), u = x - i, v = y - j, w = z - k, at = (k * ny + j) * nx + i, up = nx * ny;
    const c00 = value(at) * (1 - u) + value(at + 1) * u, c10 = value(at + nx) * (1 - u) + value(at + nx + 1) * u;
    const c01 = value(at + up) * (1 - u) + value(at + up + 1) * u, c11 = value(at + up + nx) * (1 - u) + value(at + up + nx + 1) * u;
    return (c00 * (1 - v) + c10 * v) * (1 - w) + (c01 * (1 - v) + c11 * v) * w;
  };
}
/** The field the display draws from a near texture, in its own units: one filtered read, and with two channels the shader's join. */
function drawnField(near) {
  if (near.channels !== 2) { const read = filtered(near); return p => near.band * read(p); }
  const first = filtered(near, 2, 0), second = filtered(near, 2, 1);
  return p => near.band * crispJoin(first(p), second(p));
}
function zeroAlong(field, p, direction, reach, level = 0) {
  let low = -reach, high = reach, fl = field(add(p, mul(direction, low))) - level;
  if (!(fl * (field(add(p, mul(direction, high))) - level) <= 0)) return NaN;
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2, fm = field(add(p, mul(direction, mid))) - level;
    if (fm * fl <= 0) high = mid; else { low = mid; fl = fm; }
  }
  return (low + high) / 2;
}
const TETRA = [[1, -1, -1], [-1, -1, 1], [-1, 1, -1], [1, 1, 1]];
/** The gradient the display shades by (sdf-raymarch.ts surfaceGradient): a broad reading `h` wide, the fine one where the broad samples do not lie on the field. */
function shadingGradient(field, p, fine, h) {
  const at = field(p), wide = TETRA.map(e => field(add(p, mul(e, h))));
  let broad = [0, 0, 0];
  TETRA.forEach((e, c) => { broad = add(broad, mul(e, wide[c])); });
  broad = mul(broad, 1 / (4 * h));
  if (Math.abs(.25 * (wide[0] + wide[1] + wide[2] + wide[3]) - at) <= .025 * h * len(broad)) return broad;
  let sharp = [0, 0, 0];
  for (const e of TETRA) sharp = add(sharp, mul(e, field(add(p, mul(e, fine)))));
  sharp = mul(sharp, 1 / (4 * fine));
  let off = 0;
  TETRA.forEach((e, c) => { off = Math.max(off, Math.abs(wide[c] - at - dot(sharp, e) * h)); });
  const x = Math.min(Math.max((off / (h * Math.max(len(sharp), 1e-6)) - .1) / .2, 0), 1), t = x * x * (3 - 2 * x);
  return add(mul(broad, 1 - t), mul(sharp, t));
}
const summary = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b), at = q => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
  return { n: sorted.length, median: at(.5), p95: at(.95), max: sorted[sorted.length - 1] };
};
/** How a field draws the sharp edges, in cells: at each edge point, how far the drawn surface (or the level `level` of it, a
 * wall's inner side) stands back from the true edge along the bisector of its faces; and, in degrees, how far the shading
 * normal is from the face's own half a cell from the edge. */
function edgeMeasure(field, points, voxel, extent, level = 0) {
  const stand = [], angles = [], fine = .5 * extent / 1000;
  for (const { p, edge, along } of points) {
    const bisector = unit(add(edge.na, edge.nb)), q = level === 0 ? p : add(p, mul(bisector, level / dot(bisector, edge.na)));
    stand.push(Math.abs(zeroAlong(field, q, bisector, 2.5 * voxel, level)) / voxel);
    if (level !== 0) continue;
    for (const [normal, other] of [[edge.na, edge.nb], [edge.nb, edge.na]]) {
      let inward = unit(cross(normal, along));
      if (dot(inward, other) > 0 === edge.convex) inward = mul(inward, -1);
      const on = add(p, mul(inward, .5 * voxel)), s = zeroAlong(field, on, normal, 1.5 * voxel);
      if (!Number.isFinite(s)) continue;
      const g = unit(shadingGradient(field, add(on, mul(normal, s)), fine, Math.max(fine, .75 * voxel)));
      angles.push(Math.acos(Math.min(1, Math.max(-1, dot(g, normal)))) * 180 / Math.PI);
    }
  }
  return { stand: summary(stand), shading: summary(angles) };
}
/** A mesh converted `samples` cells across, with its textures built plain and with Crisp edges. */
function converted(mesh, samples, band = 4) {
  const positions = Float32Array.from(mesh.triangles.flatMap(t => t.flatMap(i => mesh.vertices[i])));
  const extent = Math.max(...new THREE.Box3().setFromArray(positions).getSize(new THREE.Vector3()).toArray()), voxel = extent / samples;
  const grid = nano.convert(positions, { voxelSize: voxel, previewVoxelSize: voxel, exportVoxelSize: voxel, bandVoxels: band, memoryLimitMB: 2048 }, true);
  const plain = volumeTextureData(nano, grid, positions, 4 * voxel, 2048), started = performance.now();
  const crisp = volumeTextureData(nano, grid, positions, 4 * voxel, 2048, undefined, undefined, true);
  return { positions, grid, voxel, extent, plain, crisp, ms: performance.now() - started, edges: sharpEdges(mesh, CRISP_DEGREES) };
}
const two = value => value.toFixed(2);

const box = converted(turnedBox(), 96), cup = converted(crispCup(), 96);

test('creases are judged as Smooth judges a hard edge', () => { assert.equal(CRISP_DEGREES, SMOOTH_DEGREES); });

test('a box: with Crisp edges the drawn surface meets the true edge and is shaded as its faces, where today it stands a third of a cell back', () => {
  const { plain, crisp, voxel, extent, edges } = box;
  assert.equal(plain.near.channels, undefined); assert.equal(crisp.near.channels, 2);
  assert.equal(crisp.near.texels.length, 2 * plain.near.texels.length, 'two half floats a texel');
  assert.equal(edges.sharp.length, 12);
  // (Five cells clear of the corners, where three faces meet: those stay as they are.)
  const points = edgePoints(edges, .23 * voxel, 5 * voxel), today = edgeMeasure(drawnField(plain.near), points, voxel, extent), kept = edgeMeasure(drawnField(crisp.near), points, voxel, extent);
  console.log(`box, 96 across, ${points.length} points along its edges: stands back ${two(today.stand.median)} cells typically, ${two(today.stand.max)} at most; with Crisp edges ${today.stand.n === kept.stand.n ? '' : '(fewer found) '}${kept.stand.median.toFixed(3)}, ${kept.stand.max.toFixed(3)} at most`);
  console.log(`  shading half a cell from the edge, degrees off the face: ${today.shading.median.toFixed(1)} typically, ${today.shading.p95.toFixed(1)} for one in twenty; with Crisp edges ${kept.shading.median.toFixed(1)}, ${kept.shading.p95.toFixed(1)}`);
  assert.ok(today.stand.median > .25 && today.stand.max > .4, 'today: cut back, by a depth that changes along the edge');
  assert.equal(kept.stand.n, points.length, 'the surface is found at every point');
  assert.ok(kept.stand.median < .01, `typically ${kept.stand.median}`); assert.ok(kept.stand.max < .03, `at most ${kept.stand.max}`);
  assert.ok(today.shading.median > 10 && today.shading.p95 > 30);
  assert.ok(kept.shading.median < .5 && kept.shading.p95 < 2, `shading ${kept.shading.median}, ${kept.shading.p95}`);
  // A wall's inner side two and a half cells in (a Shell, whose grid is stored with the band that holds its wall: six cells): its edge too.
  // (Its own corners lie two and a half cells nearer: eight cells clear of the box's.)
  const walled = converted(turnedBox(), 96, 6), inner = edgePoints(edges, .23 * voxel, 8 * voxel);
  const inToday = edgeMeasure(drawnField(walled.plain.near), inner, voxel, extent, -2.5 * voxel).stand, inKept = edgeMeasure(drawnField(walled.crisp.near), inner, voxel, extent, -2.5 * voxel).stand;
  console.log(`  a wall's inner side, 2.5 cells in: ${two(inToday.median)} typically, ${two(inToday.max)} at most; with Crisp edges ${inKept.median.toFixed(3)}, ${inKept.max.toFixed(3)} at most`);
  assert.ok(inToday.median > .25); assert.ok(inKept.median < .01 && inKept.max < .03, `inner ${inKept.median}, ${inKept.max}`);
  // Near the corners nothing is worse than it was.
  const corners = edgePoints(edges, .23 * voxel, 0).filter(({ p }) => edges.corners.some(c => len(sub(c, p)) < 3 * voxel));
  const cornerToday = edgeMeasure(drawnField(plain.near), corners, voxel, extent).stand, cornerKept = edgeMeasure(drawnField(crisp.near), corners, voxel, extent).stand;
  console.log(`  within three cells of a corner: ${two(cornerToday.median)} typically, ${two(cornerToday.max)} at most; with Crisp edges ${two(cornerKept.median)}, ${two(cornerKept.max)}`);
  assert.ok(cornerKept.median <= cornerToday.median + .02 && cornerKept.max <= cornerToday.max + .05);
});

test('a cup: its rim, its foot and its inside corner (concave) are crisp, its curved walls as they were', () => {
  // At Fine (128 across: its wall and floor six or seven cells thick).
  const { plain, crisp, voxel, extent, edges } = converted(crispCup(), 128);
  assert.equal(crisp.near.channels, 2);
  assert.ok(edges.sharp.some(edge => edge.convex) && edges.sharp.some(edge => !edge.convex), 'creases of both kinds');
  const points = edgePoints(edges, .23 * voxel, 3 * voxel), today = edgeMeasure(drawnField(plain.near), points, voxel, extent), kept = edgeMeasure(drawnField(crisp.near), points, voxel, extent);
  console.log(`cup, 128 across, ${points.length} points along its edges: stands back ${two(today.stand.median)} cells typically, ${two(today.stand.max)} at most; with Crisp edges ${kept.stand.median.toFixed(3)}, ${kept.stand.p95.toFixed(3)} for one in twenty, ${kept.stand.max.toFixed(3)} at most`);
  console.log(`  shading half a cell from the edge, degrees off the face: ${today.shading.median.toFixed(1)} typically, ${today.shading.p95.toFixed(1)} for one in twenty; with Crisp edges ${kept.shading.median.toFixed(1)}, ${kept.shading.p95.toFixed(1)}`);
  assert.ok(today.stand.median > .25);
  assert.equal(kept.stand.n, points.length);
  assert.ok(kept.stand.median < .01, `typically ${kept.stand.median}`); assert.ok(kept.stand.max < .05, `at most ${kept.stand.max}`);
  assert.ok(kept.shading.median < 1 && kept.shading.p95 < 5, `shading ${kept.shading.median}, ${kept.shading.p95}`);
  for (const kind of [true, false]) {
    const some = points.filter(point => point.edge.convex === kind), stand = edgeMeasure(drawnField(crisp.near), some, voxel, extent).stand;
    assert.ok(stand.max < .05, `${kind ? 'convex' : 'concave'} creases: ${stand.max}`);
  }
});

// A wall's outer edge and its inner corner lie either side of the wall, and
// a plain node between them can carry the kind of one only (the nearer the
// surface). Where the wall is under about six cells thick, the inner corner
// keeps fewer of its nodes: partly crisp, and never worse than today.
test('a cup at Balanced, its floor five cells thick: the outer edges are crisp, the inside corner mostly', () => {
  const { plain, crisp, voxel, extent, edges } = cup, points = edgePoints(edges, .23 * voxel, 3 * voxel);
  const measure = (near, convex) => edgeMeasure(drawnField(near), points.filter(point => point.edge.convex === convex), voxel, extent).stand;
  const outer = measure(crisp.near, true), inner = measure(crisp.near, false), innerToday = measure(plain.near, false);
  console.log(`cup, 96 across (its rim 4.6 cells wide, its floor 5.2 thick): its outer edges stand back ${outer.median.toFixed(3)} cells typically, ${outer.max.toFixed(3)} at most; its inside corner ${inner.median.toFixed(3)}, ${inner.p95.toFixed(3)} for one in twenty, ${inner.max.toFixed(3)} at most (today ${two(innerToday.median)}, ${two(innerToday.max)})`);
  assert.ok(outer.median < .01 && outer.max < .05, `outer ${outer.median}, ${outer.max}`);
  assert.ok(inner.median < .03 && inner.p95 < .15, `inner ${inner.median}, ${inner.p95}`);
  assert.ok(inner.max < innerToday.median, `its worst (${inner.max}) is better than today's typical (${innerToday.median})`);
});

// A rim's top is a narrow face between two creases. The smaller of a
// crease's two faces goes in the first channel, so the rim's top is the first
// of both its creases and their nodes can stand side by side. (With the lower
// patch first, as first tried, both edges of a rim under five cells and a
// half wide came out as stepped as today: 0.36 and 0.28 at three cells.)
test('a thin rim: both its edges are crisp where the rim is three cells wide', () => {
  const coarse = converted(crispCup(), 64), { plain, crisp, voxel, extent, edges } = coarse;
  const rim = edgePoints(edges, .23 * voxel, 3 * voxel).filter(({ edge }) => len(edge.pa) > 125);
  const today = edgeMeasure(drawnField(plain.near), rim, voxel, extent).stand, kept = edgeMeasure(drawnField(crisp.near), rim, voxel, extent).stand;
  console.log(`cup, 64 across (its rim ${two(7 / voxel)} cells wide), ${rim.length} points along the rim's two edges: stands back ${two(today.median)} cells typically, ${two(today.max)} at most; with Crisp edges ${kept.median.toFixed(3)}, ${kept.max.toFixed(3)} at most`);
  assert.ok(rim.length > 1000 && 7 / voxel < 3.2);
  assert.ok(today.median > .25); assert.ok(kept.median < .01 && kept.max < .05, `rim ${kept.median}, ${kept.max}`);
});

test('away from a crease the texture says what it said: the first channel is the plain texture\'s, and the join gives it back to the bit', () => {
  for (const { plain, crisp, voxel, edges, wide } of [{ ...box, wide: true }, cup]) {
    const one = plain.near.texels, both = crisp.near.texels, half = THREE.DataUtils.fromHalfFloat;
    let creased = 0, beside = 0, inBand = 0;
    for (let i = 0; i < one.length; i++) {
      if (Math.abs(half(one[i])) < .999) inBand++;
      if (both[i * 2] === one[i] && Math.abs(half(both[i * 2 + 1]) - half(one[i])) <= 1) {
        assert.equal(crispJoin(half(both[i * 2]), half(both[i * 2 + 1])), half(one[i]));
        if (both[i * 2 + 1] !== one[i]) beside++;
      } else creased++;
    }
    assert.ok(creased > 0 && beside > 0);
    assert.ok(creased < .25 * inBand, `${creased} of ${inBand} nodes in the band are a crease's`);
    // What reads where the solid lies (volume-parts.ts) is given one value a node.
    const values = nearValues(crisp.near);
    assert.equal(values.length, one.length); assert.equal(nearValues(plain.near), one);
    for (let i = 0; i < one.length; i += 7) assert.equal(half(values[i]), crispJoin(half(both[i * 2]), half(both[i * 2 + 1])));
    assert.ok(volumeParts({ ...crisp.near, texels: values }).length > 0);
    // On the flats, two to four cells from an edge, the drawn field is today's (the box's: the cup's faces are too narrow to have any).
    if (!wide) continue;
    const today = drawnField(plain.near), kept = drawnField(crisp.near);
    let worst = 0;
    for (const { p, edge, along } of edgePoints(edges, .9 * voxel, 5 * voxel)) for (const [normal, other] of [[edge.na, edge.nb], [edge.nb, edge.na]]) for (const offset of [2, 3, 4]) {
      let inward = unit(cross(normal, along));
      if (dot(inward, other) > 0 === edge.convex) inward = mul(inward, -1);
      const on = add(p, mul(inward, offset * voxel));
      worst = Math.max(worst, Math.abs(kept(on) - today(on)) / voxel);
    }
    assert.ok(worst < .01, `on the flats the two differ by ${worst} cells at most`);
  }
});

// A rough form: a ball of facets two cells across, each corner moved in or
// out by up to a cell and a half, so that a third of its edges are over 60
// degrees, ridges and valleys side by side. A plain node beside a crease's
// carries that crease's kind; where one stood beside creases of both kinds
// (as first built), the cell blended the two and drew a sheet up to a whole
// cell from the form, on one ray in a thousand. Such nodes now go back to
// plain, and nothing is drawn farther from the form than it is today.
test('a rough form of ridges and valleys side by side is drawn no farther from itself than today', () => {
  const samples = 96, voxel = 2 / samples, positions = icosphereTriangles(1, 5);
  const noise = (x, y, z) => { let h = Math.imul(Math.round(x * 1e5), 73856093) ^ Math.imul(Math.round(y * 1e5), 19349663) ^ Math.imul(Math.round(z * 1e5), 83492791); h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; };
  for (let i = 0; i < positions.length; i += 3) { const [x, y, z] = positions.subarray(i, i + 3), r = 1 + (noise(x, y, z) * 2 - 1) * 1.5 * voxel; positions.set([x * r, y * r, z * r], i); }
  const grid = nano.convert(positions, { voxelSize: voxel, previewVoxelSize: voxel, exportVoxelSize: voxel, bandVoxels: 4, memoryLimitMB: 2048 }, true);
  const plain = nano.texture(grid, 33_554_432, 2048), crisp = nano.crispTexture(grid, 33_554_432, 2048, positions, CRISP_DEGREES);
  assert.equal(crisp.channels, 2, 'some of its creases are kept');
  // The exact distance to its triangles, found through cells two voxels wide.
  const cell = 2 * voxel, cells = new Map(), corner = (t, k) => [positions[t + k * 3], positions[t + k * 3 + 1], positions[t + k * 3 + 2]];
  for (let t = 0; t < positions.length; t += 9) {
    const low = [0, 1, 2].map(a => Math.floor(Math.min(positions[t + a], positions[t + 3 + a], positions[t + 6 + a]) / cell)), high = [0, 1, 2].map(a => Math.floor(Math.max(positions[t + a], positions[t + 3 + a], positions[t + 6 + a]) / cell));
    for (let x = low[0]; x <= high[0]; x++) for (let y = low[1]; y <= high[1]; y++) for (let z = low[2]; z <= high[2]; z++) { const key = `${x},${y},${z}`; (cells.get(key) ?? cells.set(key, []).get(key)).push(t); }
  }
  // (Ericson, Real-Time Collision Detection 5.1.5.)
  function nearestOn(p, a, b, c) {
    const ab = sub(b, a), ac = sub(c, a), ap = sub(p, a), d1 = dot(ab, ap), d2 = dot(ac, ap); if (d1 <= 0 && d2 <= 0) return a;
    const bp = sub(p, b), d3 = dot(ab, bp), d4 = dot(ac, bp); if (d3 >= 0 && d4 <= d3) return b;
    const vc = d1 * d4 - d3 * d2; if (vc <= 0 && d1 >= 0 && d3 <= 0) return add(a, mul(ab, d1 / (d1 - d3)));
    const cp = sub(p, c), d5 = dot(ab, cp), d6 = dot(ac, cp); if (d6 >= 0 && d5 <= d6) return c;
    const vb = d5 * d2 - d1 * d6; if (vb <= 0 && d2 >= 0 && d6 <= 0) return add(a, mul(ac, d2 / (d2 - d6)));
    const va = d3 * d6 - d5 * d4; if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) return add(b, mul(sub(c, b), (d4 - d3) / ((d4 - d3) + (d5 - d6))));
    const share = 1 / (va + vb + vc); return add(a, add(mul(ab, vb * share), mul(ac, vc * share)));
  }
  const exact = p => {
    const c = p.map(v => Math.floor(v / cell)); let best = Infinity;
    for (let x = c[0] - 1; x <= c[0] + 1; x++) for (let y = c[1] - 1; y <= c[1] + 1; y++) for (let z = c[2] - 1; z <= c[2] + 1; z++) for (const t of cells.get(`${x},${y},${z}`) ?? [])
      best = Math.min(best, len(sub(p, nearestOn(p, corner(t, 0), corner(t, 1), corner(t, 2)))));
    return best;
  };
  // Along 6,000 rays through the surface: how far each drawn surface is from the form.
  const kept = drawnField(crisp), today = drawnField(plain), offKept = [], offToday = [];
  let seed = 11; const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let n = 0; n < 6000; n++) {
    const direction = unit([random() - .5, random() - .5, random() - .5]);
    for (const [field, list] of [[kept, offKept], [today, offToday]]) { const t = zeroAlong(field, direction, direction, 2.5 * voxel); if (Number.isFinite(t)) list.push(exact(add(direction, mul(direction, t))) / voxel); }
  }
  const now = summary(offToday), then = summary(offKept);
  console.log(`rough ball, ${positions.length / 9} triangles, 96 across: the drawn surface is ${now.median.toFixed(3)} cells from the form typically, ${now.max.toFixed(3)} at most; with Crisp edges ${then.median.toFixed(3)}, ${then.max.toFixed(3)} at most`);
  assert.ok(then.n > 5900 && now.n > 5900);
  assert.ok(then.max <= now.max + .02, `at most ${then.max} cells from the form, against ${now.max} today`);
  assert.ok(then.p95 <= now.p95 + .01 && then.median <= now.median + .005);
});

test('without the tick the textures are what they were; a form with no crease gets the plain texture even with it', () => {
  const again = volumeTextureData(nano, box.grid, box.positions, 4 * box.voxel, 2048, undefined, undefined, false);
  assert.deepEqual(again.near.texels, box.plain.near.texels); assert.deepEqual(again.far.texels, box.plain.far.texels);
  assert.deepEqual(nano.texture(box.grid, 33_554_432, 2048).texels, box.plain.near.texels);
  // (The far texture does not change with the tick.)
  assert.deepEqual(box.crisp.far, box.plain.far);
  const ball = icosphereTriangles(1, 3), voxel = 2 / 40;
  const grid = nano.convert(ball, { voxelSize: voxel, previewVoxelSize: voxel, exportVoxelSize: voxel, bandVoxels: 4, memoryLimitMB: 1024 }, true);
  const plain = volumeTextureData(nano, grid, ball, .4), crisp = volumeTextureData(nano, grid, ball, .4, undefined, undefined, undefined, true);
  assert.equal(crisp.near.channels, undefined); assert.deepEqual(crisp.near, plain.near);
});
