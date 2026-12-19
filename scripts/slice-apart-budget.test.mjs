import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { page, sphere, group, wasm } from './slice-kit.mjs';

// What a Slice's marks cost (docs/slice-pieces-apart.md, "Limits"). One connected form tells at most 24 groups apart
// (each a bit of a mask that must stay exact in a float), and the display nests its groups at most 8 deep. A Slice
// keeps every group's own cutter, so a Slice across a whole form copies each group that has a cutter of its own into
// both pieces: that is the form's own count, and the same with the marks taken off. The marks add nothing to it where
// that can be said exactly: a set of pieces that holds every shape of the group just round it is folded by that group
// (no group and no level of its own), and a set whose pieces are each a group is named by its pieces' bits together
// (no group of its own).
//
// Wrong cures these tests were run against: the release as it was (a bit and a level for every set); folding a set
// into the group round it only (no naming by the pieces' bits: the knobs and the encodings below fail); naming sets by
// their pieces' bits only (no folding into the group round it: the levels below fail); folding a set into a group
// that holds other shapes too, or into a Shell; naming a set by the bits of only those pieces that have one; no check
// on the rows Rust reads.
const { sdfScopeEncode } = await load('sdf-scope');
const { meshSDF, sdfFormParts, sdfGroups, sdfPreviewShapes } = await load('sdf');
const { previewProgram } = await load('sdf-raymarch');
// (A material the display draws, as the page's shapes have.)
const drawable = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() });

/** A ball sliced `count` times across everything, nothing selected (an upright line, one across, one aslant). */
const LINES = [[[0.1, 2.9], [0.1, -2.9]], [[-3.9, -0.15], [3.9, -0.15]], [[-2.5, -2.45], [2.6, 2.65]]];
function slicedBall(count) {
  const objects = [sphere(0, 'Ball', 1.5)], tools = page(objects);
  for (const line of LINES.slice(0, count)) slice(tools, [], line);
  return objects;
}
function slice(tools, selected, [a, b]) { tools.selection.select(selected); tools.cut(tools.pixel(...a), tools.pixel(...b)); }
/** Knobs round the ball: each a small ball with a hole (a hard Subtract), in a group of its own. */
function addKnobs(objects, count) {
  for (let i = 0; i < count; i++) {
    const angle = 0.4 + i * (2 * Math.PI / count), at = new THREE.Vector3(Math.cos(angle) * 1.45, Math.sin(angle) * 1.45, -0.1);
    const knob = sphere(0, `Knob ${i + 1}`, .3), hole = sphere(0, `Hole ${i + 1}`, .12);
    knob.position.copy(at); hole.position.copy(at).multiplyScalar(1.15);
    for (const mesh of [knob, hole]) mesh.updateMatrixWorld();
    hole.userData.sdf = { blend: 0, operation: 'subtract', hardCut: true };
    objects.push(group(`Knob group ${i + 1}`, [knob, hole]), knob, hole);
  }
  return objects;
}
/** `run` on the same objects with the Slices' marks taken off (as the live site has them), put back afterwards. */
function unmarked(objects, run) {
  const kept = objects.map(mesh => [mesh, mesh.userData.sliceId, mesh.userData.sliceFirst]);
  for (const mesh of objects) { delete mesh.userData.sliceId; delete mesh.userData.sliceFirst; }
  try { return run(objects); } finally {
    for (const [mesh, id, first] of kept) { if (id !== undefined) mesh.userData.sliceId = id; if (first !== undefined) mesh.userData.sliceFirst = first; }
  }
}
const ones = n => { let count = 0; for (; n; n >>>= 1) count += n & 1; return count; };
const encoded = form => sdfScopeEncode(form.map(entry => ({ groups: entry.groups, operator: entry.operation !== 0, assemblies: entry.assemblies, shells: entry.shells })));
/** Each form's groups as the mesher tells them apart (the bits its masks and rows use), or its refusal. */
function groupsUsed(objects) {
  return sdfGroups(sdfFormParts(objects), objects, objects).map(form => {
    try {
      const { masks, assemblies } = encoded(form);
      return ones([...masks, ...assemblies.map(([bit]) => bit)].reduce((all, bit) => all | bit, 0));
    } catch (error) { return error.message; }
  });
}
/** How deep each drawn form's display program nests, or null for a form the display leaves to its mesh. */
function levels(objects) {
  const kept = objects.map(mesh => mesh.material);
  for (const mesh of objects) mesh.material = drawable;
  try {
    return sdfPreviewShapes(objects, new Set(objects), new Set(), undefined, undefined, []).map(source => {
      const program = source && previewProgram(wasm, source);
      if (!program) return null;
      let deepest = 0, open = 0;
      for (let step = 0; step < program.length; step += 4) {
        const op = Math.round(program[step]);
        if (op === 0) deepest = Math.max(deepest, ++open); else if (op === 2 || op === 4 || op === 6) open--;
      }
      return deepest;
    });
  } finally { objects.forEach((mesh, i) => { mesh.material = kept[i]; }); }
}

test('a ball sliced across everything once, twice and three times tells apart only the groups its unmarked shapes have, at one level more', () => {
  for (const count of [1, 2, 3]) {
    const objects = slicedBall(count);
    const marked = groupsUsed(objects), plain = unmarked(objects, groupsUsed);
    assert.equal(marked.length, 1); assert.equal(plain.length, 1);
    assert.equal(marked[0], plain[0], `${count} Slices: as many groups as unmarked`);
    // (The pieces of the last Slice are a level of their own; every earlier set is folded by the group round it.)
    const [deep] = levels(objects), [flat] = unmarked(objects, levels);
    assert.ok(deep !== null && deep <= flat + 1, `${count} Slices: ${deep} levels marked, ${flat} unmarked`);
  }
});

test('three Slices across a ball with ten knob groups: meshed and drawn, as the same shapes unmarked (24 groups each)', () => {
  const objects = addKnobs(slicedBall(3), 10);
  assert.deepEqual(unmarked(objects, groupsUsed), [24]);
  assert.deepEqual(groupsUsed(objects), [24]);
  const made = meshSDF(wasm, sdfFormParts(objects), { resolution: 1 }, undefined, 1, false, objects);
  let triangles = 0;
  for (const geometry of made.values()) { triangles += (geometry.index?.count ?? geometry.getAttribute('position').count) / 3; geometry.dispose(); }
  assert.ok(triangles > 1000, `${triangles} triangles`);
  assert.ok(levels(objects).every(depth => depth !== null && depth <= 8), 'drawn');
});

test('a ball sliced three times, then hollowed by a Shell round its pieces in a group with a foot cut, is drawn (7 levels of 8)', () => {
  const objects = slicedBall(3), tops = objects.filter(mesh => !mesh.userData.parentId);
  const shell = group('Shell', tops); shell.userData.sdf = { blend: 0, operation: 'shell', wall: .08 };
  const footed = group('Footed', [shell]);
  const foot = sphere(0, 'Foot cut', 3); foot.position.set(0, -4.2, 0); foot.updateMatrixWorld();
  foot.userData.sdf = { blend: 0, operation: 'subtract', hardCut: true }; foot.userData.parentId = footed.uuid;
  objects.unshift(footed, shell); objects.push(foot);
  assert.deepEqual(unmarked(objects, levels), [6]);
  assert.deepEqual(levels(objects), [7]);
  assert.deepEqual(groupsUsed(objects), unmarked(objects, groupsUsed));
});

// Encodings by hand: paths as sdfScopeGroups makes them (outermost first), a set's made-up name with its first piece.
const SET = 'sliced 1 in G from A';
const cutter = id => ({ groups: [id], operator: true });

test('a set that holds every shape of the group just round it shares that group\'s bit and row; beside other shapes it is named by its pieces\' bits', () => {
  // G (a cutter of its own) round the set of pieces A and B, each with a cutter of its own.
  const pieces = [{ groups: ['G', SET, 'A'], operator: false }, { groups: ['G', SET, 'B'], operator: false }, cutter('G'), cutter('A'), cutter('B')];
  assert.deepEqual(sdfScopeEncode(pieces), { masks: [3, 5, 1, 2, 4], assemblies: [[1, 1, 5, 0]] });
  // A shape of G's own beside the set: G holds more than the set, so the set is its pieces' bits together (2 | 4).
  const beside = [...pieces.slice(0, 2), { groups: ['G'], operator: false }, ...pieces.slice(2)];
  assert.deepEqual(sdfScopeEncode(beside), { masks: [3, 5, 1, 1, 2, 4], assemblies: [[6, 1, 5, 0]] });
  // G a Shell, not a cutter group: its row is its wall's, and the set keeps a row of its own on its pieces' bits.
  const shelled = pieces.map((entry, i) => i === 2 ? null : { ...entry, shells: entry.operator ? undefined : [{ id: 'G', wall: .1 }] }).filter(Boolean);
  assert.deepEqual(sdfScopeEncode(shelled), { masks: [3, 5, 2, 4], assemblies: [[1, 0, 4, .1], [6, 1, 5, 0]] });
});

test('a set with a piece that is a shape alone, and no group round it that holds only the set, keeps a bit of its own', () => {
  // Piece A has a cutter; the other piece is a shape alone (its made-up name means nothing here); G holds a third shape.
  const entries = [{ groups: ['G', SET, 'A'], operator: false }, { groups: ['G', SET, 'piece X'], operator: false },
    { groups: ['G'], operator: false }, cutter('G'), cutter('A')];
  assert.deepEqual(sdfScopeEncode(entries), { masks: [7, 3, 1, 1, 4], assemblies: [[2, 1, 5, 0]] });
});

test('rows are counted too: a set whose pieces fill the 24 groups is refused, not handed to Rust as a 25th row', () => {
  // 24 pieces, each a Shell of one shape: 24 bits, and the set's row a 25th.
  const entries = Array.from({ length: 24 }, (_, i) => ({ groups: ['sliced 1 in the scene from P0', `P${i}`], operator: false, shells: [{ id: `P${i}`, wall: .1 }] }));
  assert.throws(() => sdfScopeEncode(entries), /^Error: At most 24 groups with their own cutters can meet in one connected SDF shape \(this one has 25\)/);
});
