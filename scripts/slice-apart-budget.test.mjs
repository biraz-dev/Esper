import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { page, sphere, group, wasm, withDescendants } from './slice-kit.mjs';

// What a Slice's marks cost (docs/slice-pieces-apart.md, "Limits"). One connected form tells at most 24 groups apart
// (each a bit of a mask that must stay exact in a float), and the display nests its groups at most 8 deep. A Slice
// keeps every group's own cutter, so a Slice across a whole form copies each group that has a cutter of its own into
// both pieces: that is the form's own count, and the same with the marks taken off. The marks add nothing to it where
// that can be said exactly: a set of pieces that holds every shape of the group just round it is folded by that group
// (no group and no level of its own), and a set whose pieces are each a group is named by its pieces' bits together
// (no group of its own). Where a form still holds too many, the refusal says what helps.
//
// Wrong cures these tests were run against: the release as it was (a bit and a level for every set); folding a set
// into the group round it only (no naming by the pieces' bits: the knobs and the encodings below fail); naming sets by
// their pieces' bits only (no folding into the group round it: the levels below fail); folding a set into a group
// that holds other shapes too, or into a Shell; naming a set by the bits of only those pieces that have one; no check
// on the rows Rust reads; the new words for every refused form, or for every form a Slice's mark reaches, a piece
// alone too.
const { sdfScopeEncode } = await load('sdf-scope');
const { meshSDF, sdfFormParts, sdfGroups, sdfPreviewShapes } = await load('sdf');
const { previewProgram } = await load('sdf-raymarch');
// (A material the display draws, as the page's shapes have.)
const drawable = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() });

/** A ball sliced `count` times across everything, nothing selected (an upright line, one across, one aslant). */
const LINES = [[[0.1, 2.9], [0.1, -2.9]], [[-3.9, -0.15], [3.9, -0.15]], [[-2.5, -2.45], [2.6, 2.65]]];
const pages = new WeakMap();
function slicedBall(count) {
  const objects = [sphere(0, 'Ball', 1.5)], tools = page(objects);
  for (const line of LINES.slice(0, count)) slice(tools, [], line);
  pages.set(objects, tools);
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

test('refused, a sliced form is told what helps; any other form is told what it always was', () => {
  // 25 groups, each with a cutter of its own.
  const plain = Array.from({ length: 25 }, (_, i) => [{ groups: [`G${i}`], operator: false }, cutter(`G${i}`)]).flat();
  const always = 'At most 24 groups with their own cutters can meet in one connected SDF shape (this one has 25). Ungroup some cutters or move the groups apart.';
  assert.throws(() => sdfScopeEncode(plain), error => error.message === always);
  // One of them a piece of a Slice whose other pieces are elsewhere (moved off, a form of their own): no set here,
  // and what it holds too many of is its own.
  const lone = plain.map(entry => entry.operator || entry.groups[0] !== 'G0' ? entry : { ...entry, groups: ['sliced 1 in the scene from G0', ...entry.groups] });
  assert.throws(() => sdfScopeEncode(lone), error => error.message === always);
  // The same 25 groups as pieces of one Slice in place (each a set's piece in the scene).
  const sliced = plain.map(entry => entry.operator ? entry : { ...entry, groups: ['sliced 1 in the scene from G0', ...entry.groups] });
  // (Short, as the footer shows one line: the review of 19 December.)
  assert.throws(() => sdfScopeEncode(sliced), error => error.message === 'At most 24 groups with their own cutters can meet in one connected SDF shape (this one has 25). '
    + SLICE_MADE);
});

// The Slice's words only where a Slice is what made too many (the review of 19 December): they were given for any
// refused form a set stood in, too full before its Slice or not, and they spoke of a Slice across the whole form and
// of selecting only the pieces to cut, though a Slice of one selected shape had done it. Now: where the form would
// fit with any one piece of a set gone (moved away, or the Slice undone), and only for the groups. Wrong cures
// tried, each failing a test: the words wherever a set is in place (as before); only where a set holds every shape of
// the form (a Slice across everything reaches only some knobs, and a Slice of one shape none); one piece gone judged
// to fit only below 24, not at it; the words for the rows refusal too.
const SLICE_MADE = 'Slicing made them too many: undo, or move one piece away by more than the form\'s width and Blend.';
const refusal = (count, words) => `At most 24 groups with their own cutters can meet in one connected SDF shape (this one has ${count}). ${words}`;
const ANY_FORM = 'Ungroup some cutters or move the groups apart.';
test('refused, a form a Slice made too full is told to undo or move a piece away, whether it sliced one shape or everything', () => {
  // A ball with 23 knob groups round it (each a small ball and a hard hole); the ball alone selected and sliced: 25.
  const objects = [sphere(0, 'Ball', 1.5)], tools = page(objects);
  addKnobs(objects, 23);
  slice(tools, [objects[0]], LINES[0]);
  assert.ok(objects.some(mesh => mesh.name === 'Ball · other side'), tools.reports.at(-1));
  assert.deepEqual(groupsUsed(objects), [refusal(25, SLICE_MADE)]);
  // The same form sliced with nothing selected: the knobs the Slice reaches are copied too (37).
  const across = [sphere(0, 'Ball', 1.5)];
  addKnobs(across, 23);
  slice(page(across), [], LINES[0]);
  assert.deepEqual(groupsUsed(across), [refusal(37, SLICE_MADE)]);
  // With 25 knobs it was too full before its Slice: what helps any form.
  const full = [sphere(0, 'Ball', 1.5)], again = page(full);
  addKnobs(full, 25);
  slice(again, [full[0]], LINES[0]);
  assert.deepEqual(groupsUsed(full), [refusal(27, ANY_FORM)]);
});

test('refused, a form sliced across that was too full before is told what any form is; one that fitted before, what to undo', () => {
  // One Slice in place, its two pieces each a group with one cutter (the Slice's) holding `inner` groups of their own.
  const form = inner => ['A', 'B'].flatMap(piece => [cutter(piece),
    ...Array.from({ length: inner }, (_, i) => [{ groups: [`sliced 1 in the scene from A`, piece, `${piece}${i}`], operator: false }, cutter(`${piece}${i}`)]).flat()]);
  // 2 + 2 × 23 groups: with one piece gone 24 (23 and the group the Slice's cutter made), and the Slice's words.
  assert.throws(() => sdfScopeEncode(form(23)), error => error.message === refusal(48, SLICE_MADE));
  // 2 + 2 × 25: 26 with one piece gone.
  assert.throws(() => sdfScopeEncode(form(25)), error => error.message === refusal(52, ANY_FORM));
  // Refused for the rows Rust reads (24 pieces each a Shell, and the set's row), what helps any form: a piece moved
  // away takes only its own rows.
  const shells = Array.from({ length: 24 }, (_, i) => ({ groups: ['sliced 1 in the scene from P0', `P${i}`], operator: false, shells: [{ id: `P${i}`, wall: .1 }] }));
  assert.throws(() => sdfScopeEncode(shells), error => error.message === refusal(25, ANY_FORM));
});

// A cutter whose group holds no shape of the form (an empty group's, or one about shapes of another form) costs the
// form a bit of its own ("nobody"'s), and the refusal counts it: "(this one has 24)" under "At most 24" was told
// before, and a form too full before its Slice by that bit was told the Slice made them too many (the review of 19
// December). Wrong cures tried, each failing: the bit counted in the words only, or in the Slice's judgement only.
test('a cutter of an empty group costs a bit: counted in what the refusal says, and in whether a Slice made too many', () => {
  const form = inner => ['A', 'B'].flatMap(piece => [cutter(piece),
    ...Array.from({ length: inner }, (_, i) => [{ groups: [`sliced 1 in the scene from A`, piece, `${piece}${i}`], operator: false }, cutter(`${piece}${i}`)]).flat()]);
  // One piece alone: 23 groups of its own and its cutter's, 24, fits; with the empty group's cutter too, 25.
  const lone = form(23).filter(entry => !(entry.groups[0] === 'B' || /^B\d/.test(entry.groups[0]) || entry.groups[1] === 'B'));
  assert.doesNotThrow(() => sdfScopeEncode(lone));
  assert.throws(() => sdfScopeEncode([...lone, cutter('Empty')]), error => error.message === refusal(25, ANY_FORM));
  // Both pieces with it: one piece gone, still 25: what helps any form.
  assert.throws(() => sdfScopeEncode([...form(23), cutter('Empty')]), error => error.message === refusal(49, ANY_FORM));
  // With 22 groups in each piece, one piece gone leaves 24 with it: the Slice made them too many.
  assert.throws(() => sdfScopeEncode([...form(22), cutter('Empty')]), error => error.message === refusal(47, SLICE_MADE));
});

test('what the refusal tells: a Slice of one selected piece copies that piece alone; a Slice across everything copies every group', () => {
  const across = slicedBall(2), one = slicedBall(2);
  slice(pages.get(across), [], LINES[2]);
  slice(pages.get(one), [one.find(mesh => mesh.name === 'Ball')], LINES[2]);
  const counts = [groupsUsed(across), groupsUsed(one), unmarked(one, groupsUsed)];
  assert.deepEqual(counts, [[14], [7], [7]]);
});

test('what the refusal tells: a piece moved well apart, farther than the whole form is wide, is a form of its own; moved less, it is not', () => {
  // (Each piece holds the whole shapes, so their boxes are the whole form's; the Blend reaches a little beyond.)
  for (const [by, forms] of [[0.5, 1], [2.5, 1], [3.1, 1], [3.6, 2]]) {
    const objects = slicedBall(1), other = objects.find(mesh => mesh.name === 'Ball · other side');
    for (const mesh of withDescendants([other], objects)) { mesh.position.x += by; mesh.updateMatrixWorld(); }
    assert.equal(sdfGroups(sdfFormParts(objects), objects, objects).length, forms, `moved ${by} (the ball is 3 wide, Blend 0.25)`);
  }
});
