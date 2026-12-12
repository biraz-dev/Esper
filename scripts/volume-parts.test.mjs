import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// A converted mesh's tighter boxes (src/volume-parts.ts), and the culls the
// display makes of them (src/sdf-raymarch.ts previewGroup): together they hold
// all of its solid, grown by the blends' reach, and leave out the empty air.
const wasm = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).exports;
const { volumeParts, partsFor, PART_FLOATS, VOLUME_PARTS } = await load('volume-parts');
const { previewGroup, previewProgram, PREVIEW_CULLS } = await load('sdf-raymarch');
const { sdfPreviewShapes, sdfSeed } = await load('sdf');

// A near texture as the kernel lays one out (volume-texture.ts): `distance`
// over the band at each node of a lattice about `low` to `high`, as half floats.
function nearOf(distance, low, high, spacing = .025, bandVoxels = 4) {
  const band = bandVoxels * spacing, pad = band + 2 * spacing;
  const origin = low.map(value => value - pad), counts = high.map((value, axis) => Math.ceil((value + pad - origin[axis]) / spacing) + 1);
  const texels = new Uint16Array(counts[0] * counts[1] * counts[2]);
  for (let k = 0, i = 0; k < counts[2]; k++) for (let j = 0; j < counts[1]; j++) for (let h = 0; h < counts[0]; h++, i++) {
    texels[i] = THREE.DataUtils.toHalfFloat(Math.max(-1, Math.min(1, distance([origin[0] + h * spacing, origin[1] + j * spacing, origin[2] + k * spacing]) / band)));
  }
  return { origin, spacing, counts, band, texels };
}
const ball = (centre, radius) => p => Math.hypot(p[0] - centre[0], p[1] - centre[1], p[2] - centre[2]) - radius;
const union = (...solids) => p => Math.min(...solids.map(solid => solid(p)));
// A head with ears, like Suzanne: little of its box is filled.
const head = union(ball([0, 0, 0], .5), ball([-.75, .1, 0], .15), ball([.75, .1, 0], .15));
const headLow = [-.9, -.5, -.5], headHigh = [.9, .5, .5];
// Every node inside the solid, or no farther outside it than `beyond` spacings (half a cell's diagonal: the
// nodes that count as within, volume-parts.ts), as its lattice position.
function within(near, beyond = Math.sqrt(3) / 2) {
  const nodes = [];
  for (let k = 0, i = 0; k < near.counts[2]; k++) for (let j = 0; j < near.counts[1]; j++) for (let h = 0; h < near.counts[0]; h++, i++) {
    if (THREE.DataUtils.fromHalfFloat(near.texels[i]) * near.band <= beyond * near.spacing) nodes.push([near.origin[0] + h * near.spacing, near.origin[1] + j * near.spacing, near.origin[2] + k * near.spacing]);
  }
  return nodes;
}
// A stage's boxes: low corner, high corner, radius.
const stage = (parts, room) => partsFor(parts, room).map(at => ({ low: [...parts.subarray(at, at + 3)], high: [...parts.subarray(at + 3, at + 6)], radius: parts[at + 6] }));
const holds = (box, p, slack = 1e-5) => p.every((value, axis) => value >= box.low[axis] - slack && value <= box.high[axis] + slack)
  && Math.hypot(...p.map((value, axis) => value - (box.low[axis] + box.high[axis]) / 2)) <= box.radius + slack;
// The eight corners of the cells about a node: the surface in them is the node's to hold.
const about = (p, reach) => Array.from({ length: 8 }, (_, c) => [p[0] + (c & 1 ? reach : -reach), p[1] + (c & 2 ? reach : -reach), p[2] + (c & 4 ? reach : -reach)]);
const faces = boxes => boxes.reduce((sum, { low, high }) => { const [a, b, c] = high.map((value, axis) => value - low[axis]); return sum + 2 * (a * b + b * c + c * a); }, 0);

test('every stage\'s boxes hold all of the solid and the cells its surface crosses, each within its sphere', () => {
  const near = nearOf(head, headLow, headHigh), parts = volumeParts(near), nodes = within(near);
  assert(nodes.length > 1000);
  assert.equal(parts.length % PART_FLOATS, 0);
  for (let room = 1; room <= VOLUME_PARTS; room++) {
    const boxes = stage(parts, room);
    assert(boxes.length >= 1 && boxes.length <= room, `at most ${room} boxes: ${boxes.length}`);
    for (const node of nodes) {
      const box = boxes.find(box => holds(box, node));
      assert(box, `a node within at ${node} lies in no box of the stage of ${room}`);
      // (The surface about it is blended from the nodes one spacing away: all in the same box.)
      for (const corner of about(node, near.spacing)) assert(holds(box, corner), `the cells about ${node} reach out of its box`);
    }
  }
  // The first is the one box about all of it, a spacing beyond the farthest nodes within: no looser.
  const [whole] = stage(parts, 1);
  for (let axis = 0; axis < 3; axis++) {
    const values = nodes.map(node => node[axis]);
    assert(Math.abs(whole.low[axis] - (Math.min(...values) - near.spacing)) < 1e-5 && Math.abs(whole.high[axis] - (Math.max(...values) + near.spacing)) < 1e-5);
  }
  // Every node below nought is among them, and some just outside the surface are too.
  assert(within(near, 0).length > 1000 && within(near, 0).length < nodes.length);
});

test('a part of the source too thin for the grid has no node inside it, and is held all the same', () => {
  // A ball with a wire a fifth of a spacing thick standing out of it, between the lattice's rows: a blend can swell about the wire.
  const spacing = .025, off = .4 * spacing, wire = p => Math.hypot(p[0] - Math.max(0, Math.min(.9, p[0])), p[1] - off, p[2] - off) - .1 * spacing;
  const near = nearOf(union(ball([0, 0, 0], .3), wire), [-.3, -.3, -.3], [.9, .3, .3], spacing), parts = volumeParts(near);
  const inside = within(near, 0), tip = inside.reduce((far, node) => Math.max(far, node[0]), -Infinity);
  assert(tip < .35, `no node inside the wire: the farthest inside is at ${tip}`);
  for (let room = 1; room <= VOLUME_PARTS; room++) {
    const boxes = stage(parts, room);
    for (let x = 0; x <= .9; x += spacing / 3) assert(boxes.some(box => holds(box, [x, off, off])), `the wire at ${x} is in a box of the stage of ${room}`);
  }
  // And the air beside the wire, away from the ball, is in none of the last stage's.
  assert(!stage(parts, VOLUME_PARTS).some(box => holds(box, [.7, .25, .25])));
});

test('a head with ears is divided: the ears have boxes of their own, and the air beside them is in none', () => {
  const near = nearOf(head, headLow, headHigh), parts = volumeParts(near), boxes = stage(parts, VOLUME_PARTS);
  assert(boxes.length >= 3, `${boxes.length} boxes`);
  // Above and below an ear, and in a corner of the one box: empty, and marched no more.
  for (const air of [[.75, .42, 0], [.75, -.3, 0], [-.75, .1, .4], [.85, .45, .45], [-.85, -.45, -.45]]) {
    assert(holds(stage(parts, 1)[0], air) || Math.abs(air[1]) > .4, 'in the one box (or its sphere cut it off)');
    assert(!boxes.some(box => holds(box, air)), `${air} is in a box`);
  }
  // Each division frees faces: the boxes' faces together shrink with every stage.
  let before = Infinity;
  for (let room = 1; room <= boxes.length; room++) {
    const area = faces(stage(parts, room));
    assert(area < before, `the stage of ${room} frees faces: ${area} against ${before}`);
    before = area;
  }
  assert(faces(boxes) < .85 * faces(stage(parts, 1)));
});

test('a form that fills its box keeps the one box; two far apart take one each and skip the empty corners; none at all gives none', () => {
  const brick = p => Math.max(Math.abs(p[0]) - .5, Math.abs(p[1]) - .3, Math.abs(p[2]) - .2);
  assert.equal(volumeParts(nearOf(brick, [-.5, -.3, -.2], [.5, .3, .2])).length, PART_FLOATS, 'no division frees enough');
  const apart = union(ball([-.5, -.5, -.5], .25), ball([.5, .5, .5], .25)), near = nearOf(apart, [-.75, -.75, -.75], [.75, .75, .75]);
  const parts = volumeParts(near), boxes = stage(parts, VOLUME_PARTS);
  assert.equal(boxes.length, 2, 'one box a ball');
  for (const corner of [[.5, -.5, -.5], [-.5, .5, .5], [0, 0, 0], [.5, .5, -.5]]) assert(!boxes.some(box => holds(box, corner)), `the empty corner ${corner} is skipped`);
  for (const node of within(near)) assert(boxes.some(box => holds(box, node)));
  const nothing = nearOf(() => 1, [-.2, -.2, -.2], [.2, .2, .2]);
  assert.equal(volumeParts(nothing).length, 0);
  assert.deepEqual(partsFor(volumeParts(nothing), 8), []);
});

test('the same texels give the same boxes, and fewer are asked for by taking the first divisions only', () => {
  const near = nearOf(head, headLow, headHigh), parts = volumeParts(near);
  assert.deepEqual(volumeParts({ ...near, texels: near.texels.slice() }), parts);
  assert.deepEqual(volumeParts(near, 2), parts.subarray(0, 3 * PART_FLOATS).map((value, i) => i % PART_FLOATS === 7 && value > 1 ? 0 : value), 'asked for two: the first division');
  assert.deepEqual(partsFor(parts, 1), [0]);
  assert.deepEqual(partsFor(parts, 2), [PART_FLOATS, 2 * PART_FLOATS]);
  assert.deepEqual(partsFor(parts, 0), [0], 'never fewer than the one box');
  assert.deepEqual(partsFor(parts, 99), partsFor(parts, VOLUME_PARTS));
});

// The display's culls (previewGroup): a converted mesh whose source's box is `low` to `high`, drawn from `near`.
const white = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() });
function converted(near, low, high, { position = [0, 0, 0], rotation = [0, 0, 0], scale = [1, 1, 1], blend = 0, parent = null, parts = true } = {}) {
  const size = high.map((value, axis) => value - low[axis]);
  const geometry = new THREE.BoxGeometry(...size).toNonIndexed().translate(...low.map((value, axis) => value + size[axis] / 2));
  const mesh = new THREE.Mesh(geometry, white);
  mesh.userData = { kind: 'sdf-volume', sdf: { operation: 'union', blend }, volume: { voxelSize: near.spacing, bandVoxels: 4 }, parentId: parent?.uuid ?? null };
  mesh.position.fromArray(position); mesh.rotation.fromArray(rotation); mesh.scale.fromArray(scale); mesh.updateMatrixWorld();
  return { mesh, volume: { cap: 1, nearSpacing: near.spacing, ...(parts ? { parts: volumeParts(near) } : {}) } };
}
function shape(kind, { position = [0, 0, 0], scale = [1, 1, 1], operation = 'union', blend = 0, parent = null } = {}) {
  const mesh = new THREE.Mesh(sdfSeed(), white);
  mesh.userData = { kind: `sdf-${kind}`, sdf: { operation, blend }, parentId: parent?.uuid ?? null };
  mesh.position.fromArray(position); mesh.scale.fromArray(scale); mesh.updateMatrixWorld();
  return mesh;
}
function grouped(objects, volumes, tight = true, of = volumes[0].mesh) {
  const textures = new Map(volumes.map(({ mesh, volume }) => [mesh, volume])), shapes = objects.filter(mesh => mesh.userData.kind?.startsWith('sdf-'));
  const source = sdfPreviewShapes(objects, new Set(shapes), undefined, mesh => textures.get(mesh) ?? null).find(group => group?.shapes.some(entry => entry.mesh === of));
  return previewGroup(source, previewProgram(wasm, source), undefined, true, false, tight);
}
const culls = group => Array.from({ length: group.cullCount }, (_, i) => ({ low: [...group.cullLow.subarray(i * 4, i * 4 + 3)], high: [...group.cullHigh.subarray(i * 4, i * 4 + 3)], radius: group.cullLow[i * 4 + 3] }));
const world = (mesh, p) => new THREE.Vector3(...p).applyMatrix4(mesh.matrixWorld).toArray();
// Sixteen directions: along the axes and the diagonals.
const directions = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], ...about([0, 0, 0], 1 / Math.sqrt(3))];

test('a converted mesh alone is culled by its tighter boxes; the group\'s box, and the tick off, are as they were', () => {
  const near = nearOf(head, headLow, headHigh), one = converted(near, headLow, headHigh);
  const tight = grouped([one.mesh], [one]), plain = grouped([one.mesh], [one], false), before = grouped([one.mesh], [converted(near, headLow, headHigh, { parts: false })].map(entry => ({ mesh: one.mesh, volume: entry.volume })));
  assert.equal(tight.cullCount, partsFor(one.volume.parts, VOLUME_PARTS).length); assert.equal(tight.partCulls, tight.cullCount);
  assert(tight.cullCount >= 3 && tight.cullCount <= PREVIEW_CULLS);
  // Off, and with no boxes to hand (textures made before): the one cull, the very same numbers.
  for (const group of [plain, before]) { assert.equal(group.cullCount, 1); assert.equal(group.partCulls, 0); }
  assert.deepEqual(plain.cullLow, before.cullLow); assert.deepEqual(plain.cullHigh, before.cullHigh);
  // What everything else reads (shadows, occlusion, Matrix's ray along a pull) is the whole box still.
  assert.deepEqual(tight.bounds.min.toArray(), plain.bounds.min.toArray()); assert.deepEqual(tight.bounds.max.toArray(), plain.bounds.max.toArray());
  const [whole] = culls(plain);
  for (const box of culls(tight)) for (let axis = 0; axis < 3; axis++) assert(box.low[axis] >= whole.low[axis] && box.high[axis] <= whole.high[axis], 'no box reaches past the one box');
  // All of the solid within the one box is in a box (the ears' tips, a hair past the source's box in this lattice, are in neither).
  let checked = 0;
  for (const node of within(near)) {
    if (!holds({ ...whole, radius: Infinity }, node, 0)) continue;
    checked++;
    assert(culls(tight).some(box => holds(box, node)), `${node} is culled`);
  }
  assert(checked > 1000);
});

test('moved, turned and stretched, the boxes still hold the solid where it stands', () => {
  const near = nearOf(head, headLow, headHigh);
  const one = converted(near, headLow, headHigh, { position: [3, -1, 2], rotation: [.4, 1.1, -.7], scale: [1.5, .6, 2] });
  const group = grouped([one.mesh], [one]), boxes = culls(group), [whole] = culls(grouped([one.mesh], [one], false));
  assert(group.partCulls >= 3);
  const local = new THREE.Box3(new THREE.Vector3(...headLow), new THREE.Vector3(...headHigh));
  for (const node of within(near)) {
    if (!local.containsPoint(new THREE.Vector3(...node))) continue;
    const p = world(one.mesh, node);
    assert(holds(whole, p, 1e-4)); assert(boxes.some(box => holds(box, p, 1e-4)), `${p} is culled`);
  }
});

test('blended with a live shape, each box grows by the blend\'s reach; a cutter adds none and cuts inside the boxes', () => {
  const near = nearOf(head, headLow, headHigh), blend = .3;
  const one = converted(near, headLow, headHigh, { blend }), sphere = shape('sphere', { position: [0, .7, 0], scale: [.3, .3, .3], blend });
  const group = grouped([one.mesh, sphere], [one]), boxes = culls(group);
  assert.equal(group.cullCount, group.partCulls + 1, 'the sphere keeps its one cull beside the boxes');
  const both = culls(grouped([one.mesh, sphere], [one], false)), whole = both.reduce((a, b) => a.low[0] < b.low[0] ? a : b), ball = both.find(cull => cull !== whole);
  assert.equal(both.length, 2);
  assert(Math.abs(whole.low[0] - (headLow[0] - blend)) < 1e-3, 'the one box grew by the blend');
  // A blend reaches at most its length beyond a solid: every point that far from the solid is in a box.
  const local = new THREE.Box3(new THREE.Vector3(...headLow), new THREE.Vector3(...headHigh));
  for (const node of within(near)) {
    if (!local.containsPoint(new THREE.Vector3(...node))) continue;
    for (const d of directions) {
      const p = node.map((value, axis) => value + blend * d[axis]);
      assert(boxes.some(box => holds(box, p, 1e-4)), `${p}, a blend from the solid, is culled`);
    }
  }
  assert(boxes.some(box => Math.abs(box.radius - ball.radius) < 1e-9), 'the sphere\'s own cull is among them');
  // A cutter is no solid: the boxes alone, not grown, and what it opens lies inside the solid they hold.
  const cutter = shape('sphere', { position: [0, 0, .5], scale: [.3, .3, .3], operation: 'subtract' }), cut = grouped([one.mesh, cutter], [one]);
  const alone = grouped([one.mesh], [converted(near, headLow, headHigh)].map(entry => ({ mesh: one.mesh, volume: entry.volume })));
  assert.equal(cut.cullCount, cut.partCulls);
  assert.equal(cut.cullCount, alone.cullCount);
});

test('scaled down, evenly or not, each box still grows by the whole of the blend\'s reach in the world', () => {
  const near = nearOf(head, headLow, headHigh), blend = .3;
  const local = new THREE.Box3(new THREE.Vector3(...headLow), new THREE.Vector3(...headHigh));
  for (const scale of [[.5, .5, .5], [.4, 1.2, .7]]) {
    const one = converted(near, headLow, headHigh, { blend, scale, rotation: [.3, -.8, .5] }), sphere = shape('sphere', { position: [0, .4, 0], scale: [.2, .2, .2], blend });
    const group = grouped([one.mesh, sphere], [one]), boxes = culls(group);
    assert(group.partCulls >= 3);
    // (A blend's reach is a length in the world: a box grown by it in the mesh's own smaller units would fall short.)
    for (const node of within(near)) {
      if (!local.containsPoint(new THREE.Vector3(...node))) continue;
      const at = world(one.mesh, node);
      for (const d of directions) {
        const p = at.map((value, axis) => value + blend * d[axis]);
        assert(boxes.some(box => holds(box, p, 1e-4)), `scale ${scale}: ${p}, a blend from the solid, is culled`);
      }
    }
  }
});

test('under a mirror the boxes are halved in number and reflected; with no room the one box as before; two converted meshes share the room', () => {
  const near = nearOf(head, headLow, headHigh);
  const mirror = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  mirror.userData = { kind: 'symmetry', parentId: null }; mirror.position.set(-2, 0, 0); mirror.updateMatrixWorld();
  const one = converted(near, headLow, headHigh, { parent: mirror });
  const group = grouped([mirror, one.mesh], [one]), boxes = culls(group);
  assert.equal(group.mirrorCount, 1);
  assert(group.cullCount <= PREVIEW_CULLS && group.cullCount % 2 === 0 && group.cullCount >= 4, `${group.cullCount} culls`);
  assert.equal(group.partCulls, group.cullCount);
  const local = new THREE.Box3(new THREE.Vector3(...headLow), new THREE.Vector3(...headHigh));
  for (const node of within(near)) {
    if (!local.containsPoint(new THREE.Vector3(...node))) continue;
    assert(boxes.some(box => holds(box, node, 1e-4)));
    assert(boxes.some(box => holds(box, [-4 - node[0], node[1], node[2]], 1e-4)), 'and its reflection');
  }
  // Seven other solids beside it: one slot left, so its one box.
  const others = Array.from({ length: 7 }, (_, i) => shape('sphere', { position: [0, .2 + .05 * i, 0], scale: [.2, .2, .2] })), alone = converted(near, headLow, headHigh);
  const crowded = grouped([alone.mesh, ...others], [alone]);
  assert.equal(crowded.cullCount, 8); assert.equal(crowded.partCulls, 0);
  // Two converted meshes share the slots alike.
  const a = converted(near, headLow, headHigh), b = converted(near, headLow, headHigh, { position: [.5, 0, 0] });
  const pair = grouped([a.mesh, b.mesh], [a, b]);
  assert(pair.cullCount <= PREVIEW_CULLS && pair.partCulls === pair.cullCount && pair.cullCount >= 6, `${pair.cullCount} culls for two`);
});
