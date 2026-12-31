import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { asCompiled, programName, standInRenderer, standInTimer } from './display-sources.mjs';

// A group's own compiled program (src/sdf-raymarch.ts specializedProgram)
// computes what the shader's interpreter computes: the interpreter is ported
// here line for line, the compiled code is run as JavaScript (its GLSL is
// JavaScript but for its declarations), and both are run on programs made
// as rust/src/sdf.rs preview_program makes them, with every shape's
// distance a number: the same values and owners, exactly.
const { specializedProgram, programKey, previewGroup, previewProgram, createRaymarchPreview } = await load('sdf-raymarch');
const { sdfPreviewShapes, sdfSeed } = await load('sdf');
const OPEN = 0, OPERAND = 1, CLOSE = 2, CUT = 3, CLOSE_CUT = 4, SHELL = 5, CLOSE_APART = 6, DEPTH = 10;
// Where two pieces of a Slice both read exactly nothing, their join is just inside (rust/src/sdf.rs apart_min).
const JUST_INSIDE = -1.17549435e-38;

// rust/src/sdf.rs smooth_min, as the shader has it.
function smoothMin(a, b, k) {
  if (k <= 0 || Math.abs(a - b) >= k) return a <= b ? { x: a, y: 1 } : { x: b, y: 0 };
  const h = Math.min(Math.max(0.5 + 0.5 * (b - a) / k, 0), 1);
  return { x: b + (a - b) * h - k * h * (1 - h), y: h >= 0.5 ? 1 : 0 };
}
// rust/src/sdf.rs round_max and cut_value, as the shader has them.
function roundMax(a, b, r) {
  if (a <= -r || b <= -r) return Math.max(a, b);
  return Math.hypot(a + r, b + r) - r;
}
const cutValue = (value, other, k, rim) => rim > 0 && k > 0 ? roundMax(value, other, Math.min(k, rim)) : -smoothMin(-value, -other, k).x;
const vec4s = (array, count) => Array.from({ length: count }, (_, i) => ({ x: array[i * 4], y: array[i * 4 + 1], z: array[i * 4 + 2], w: array[i * 4 + 3] }));

// The shader's runProgram (INTERPRETER), with shape i's distance
// `distance(i)`, and for a converted mesh how near its grid's box lies (in
// its own units, 0 within the box): `bound(i)`. One whose box lies strictly
// farther than the value and blend is left out (volumeSkips).
// (Step 6: a piece of a Slice closes into the pieces as a close does, but
// with no blend.)
function interpret(program, steps, head, distance, bound = () => 0) {
  const skips = (i, value, k) => bound(i) * head[i].w > Math.max(value, 0) + k;
  const values = Array(DEPTH).fill(0), owners = Array(DEPTH).fill(0), blends = Array(DEPTH).fill(0), empty = Array(DEPTH).fill(false);
  let top = -1;
  for (let k = 0; k < steps; k++) {
    const { x, y, z, w } = program[k];
    if (x < 0.5) { top = Math.min(top + 1, DEPTH - 1); empty[top] = true; values[top] = 0; owners[top] = 0; blends[top] = 0; continue; }
    let value, owner = 0, blend = 0, operation = 0, own = 0, rim = 0, folds;
    if (x < 1.5) {
      const i = Math.trunc(y + 0.5);
      if (!empty[top] && head[i].x > 5.5 && skips(i, values[top], Math.max(blends[top], head[i].z))) { blends[top] = Math.max(blends[top], head[i].z); continue; }
      value = distance(i); owner = y; blend = head[i].z; folds = true;
    }
    else if (x < 2.5 || x > 5.5) { const none = empty[top]; value = values[top]; owner = owners[top]; blend = blends[top]; top--; if (none) continue; folds = true; }
    else if (x < 3.5) {
      const i = Math.trunc(y + 0.5);
      operation = z;
      const subtracts = operation < 1.5 || (operation > 2.5 && operation < 3.5);
      if (!empty[top] && subtracts && head[i].x > 5.5 && skips(i, -values[top], Math.max(operation > 2.5 ? 0 : Math.max(blends[top], head[i].z), w))) continue;
      value = distance(i); own = head[i].z; rim = w; folds = false;
    }
    else if (x > 4.5) { if (!empty[top]) values[top] = Math.max(values[top], -values[top] - w); continue; }
    else { const none = empty[top]; value = values[top]; top--; if (none) continue; operation = z; own = w; rim = y; folds = false; }
    if (folds) {
      if (empty[top]) { values[top] = value; owners[top] = owner; blends[top] = blend; empty[top] = false; }
      else {
        const kk = Math.max(blends[top], blend), m = smoothMin(values[top], value, x > 5.5 ? 0 : kk);
        values[top] = x > 5.5 && value === 0 && m.x === 0 && m.y > 0.5 ? JUST_INSIDE : m.x; blends[top] = kk; if (m.y < 0.5) owners[top] = owner;
      }
    } else if (!empty[top]) {
      const kk = operation > 2.5 ? 0 : Math.max(blends[top], own);
      const other = operation < 1.5 || (operation > 2.5 && operation < 3.5) ? -value : value;
      values[top] = cutValue(values[top], other, kk, rim);
    }
  }
  return empty[0] ? [1, 0] : [values[0], owners[0]];
}

// The compiled code as a JavaScript function of the shapes' distances. A
// converted mesh calls its texture slot's lookup, with the point alone.
const KINDS = ['sphereDistance', 'boxDistance', 'coneShapeDistance', 'torusDistance', 'polygonShapeDistance', 'volumeShapeDistance'];
const SLOTS = ['volumeDistance0', 'volumeDistance1', 'volumeDistance2'], BOUNDS = ['volumeBound0', 'volumeBound1', 'volumeBound2'];
// A sphere's and a box's shortcuts are read at the world point, already scaled (sphereAt, planeAt).
const WORLD = ['sphereAt', 'planeAt'];
function compiledFunction(code) {
  const body = code.slice(code.indexOf('{') + 1, code.lastIndexOf('}'))
    .replace(/#ifdef WARPED[\s\S]*?#endif/g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\bfloat |\bvec2 |\bvec3 /g, 'let ');
  return new Function('p', 'head', 'program', 'vec2', 'max', 'smoothMin', 'cutValue', 'shapePoint', ...KINDS, ...SLOTS, ...BOUNDS, ...WORLD, body);
}
// `slots`: which slot's lookup each converted mesh may call (all by
// default); `bound`: how near its grid's box lies (interpret).
function runCompiled(code, head, program, distance, slots = () => true, bound = () => 0) {
  const kind = (i, q) => distance(q) / head[q].w;  // the shape's own distance: the code scales it
  const lookup = slot => q => { assert.ok(slots(q, slot), `shape ${q} read slot ${slot}`); return kind(q, q); };
  const near = slot => q => { assert.ok(slots(q, slot), `shape ${q} read slot ${slot}'s box`); return bound(q); };
  const result = compiledFunction(code)(null, head, program, (x, y) => ({ x, y: y ?? x }), Math.max, smoothMin, cutValue,
    i => i, ...KINDS.map(() => kind), ...SLOTS.map((_, slot) => lookup(slot)), ...BOUNDS.map((_, slot) => near(slot)), ...WORLD.map(() => i => distance(i)));
  return [result.x, result.y];
}

// Programs as preview_program emits them: a group's operands and inner
// groups, for a shell its wall, then by operation (1 to 4) its cuts and the
// assemblies that cut it, each cut carrying the group's rim: half the
// thinnest shell wall in it or its inner groups (0 for none).
// `sliced`: some groups are the pieces of a Slice: each member, a shape among them in a group of its own, closes
// with no blend, and such a group has no shell and no cuts of its own.
function randomProgram(random, shapes, sliced = false) {
  const program = [[OPEN, 0, 0, 0]];
  const pick = () => Math.floor(random() * shapes);
  function group(depth) {
    const items = Math.floor(random() * 4);
    let rim = Infinity;
    if (sliced && depth < 6 && random() < .35) {
      for (let n = 0; n < 2 + Math.floor(random() * 2); n++) {
        program.push([OPEN, 0, 0, 0]);
        if (random() < .6) rim = Math.min(rim, group(depth + 1)); else program.push([OPERAND, pick(), 0, 0]);
        program.push([CLOSE_APART, 0, 0, 0]);
      }
      return rim;
    }
    for (let n = 0; n < items; n++) {
      if (depth < 6 && random() < .3) { program.push([OPEN, 0, 0, 0]); rim = Math.min(rim, group(depth + 1)); program.push([CLOSE, 0, 0, 0]); }
      else program.push([OPERAND, pick(), 0, 0]);
    }
    if (random() < .25) {
      const wall = Math.round(1 + random() * 59) / 100;
      program.push([SHELL, 0, 0, wall]); rim = Math.min(rim, wall / 2);
    }
    const carried = Number.isFinite(rim) ? rim : 0;
    for (let operation = 1; operation <= 4; operation++) {
      if (random() < .35) program.push([CUT, pick(), operation, carried]);
      if (depth < 6 && random() < .15) { program.push([OPEN, 0, 0, 0]); group(depth + 1); program.push([CLOSE_CUT, carried, operation, Math.round(random() * 40) / 100]); }
    }
    return rim;
  }
  group(1);
  return program;
}
function seeded(seed) {
  let state = seed >>> 0;
  return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
}

test('a compiled program gives the values and owners the interpreter gives, on programs of every shape', () => {
  const random = seeded(20261104);
  let checked = 0, empties = 0;
  for (let trial = 0; trial < 400; trial++) {
    const shapes = 1 + Math.floor(random() * 16), steps = randomProgram(random, shapes);
    if (steps.length > 48) continue;
    const head = new Float32Array(16 * 4), program = new Float32Array(48 * 4), sizes = new Float32Array(16 * 4), shortcuts = new Uint8Array(16);
    for (let i = 0; i < shapes; i++) {
      head.set([Math.floor(random() * 7), 0, Math.round(random() * 50) / 100, .5 + random() * 1.5], i * 4);
      // A converted mesh's first size is its texture slot.
      if (head[i * 4] === 6) sizes[i * 4] = Math.floor(random() * 3);
      // Some spheres and boxes take their shortcuts.
      if (head[i * 4] <= 1 && random() < .5) shortcuts[i] = head[i * 4] + 1;
    }
    steps.forEach((step, k) => program.set(step, k * 4));
    const { code } = specializedProgram({ head, program, steps: steps.length, sizes, shortcuts });
    const heads = vec4s(head, 16), instructions = vec4s(program, 48);
    for (let sample = 0; sample < 6; sample++) {
      const distances = Array.from({ length: shapes }, () => (random() - .5) * 4);
      const distance = i => distances[i] * heads[i].w;
      // A grid's box lies no farther than its surface: within it (0, as for
      // a point inside), as far, or anywhere between.
      const bounds = distances.map(own => { const pick = random(); return own <= 0 || pick < .3 ? 0 : pick < .6 ? own : own * random(); });
      const bound = i => bounds[i];
      const expected = interpret(instructions, steps.length, heads, distance, bound);
      const got = runCompiled(code, heads, instructions, distance, (i, slot) => heads[i].x === 6 && sizes[i * 4] === slot, bound);
      assert.deepEqual(got, expected, `trial ${trial}, sample ${sample}:\n${code}`);
      // What is left out changes nothing: the same values and owners as every shape read.
      assert.deepEqual(expected, interpret(instructions, steps.length, heads, distance), `trial ${trial}, sample ${sample}: skipping changed the field`);
      if (expected[0] === 1 && expected[1] === 0) empties++;
      checked++;
    }
  }
  assert.ok(checked > 1500, `${checked} programs run`);
  assert.ok(empties < checked / 2, 'most programs have a surface');
});

test('a compiled program that holds the pieces of a Slice gives the values and owners its interpreter gives: the pieces join with no blend', () => {
  const random = seeded(20261214);
  let checked = 0, held = 0, zeros = 0;
  for (let trial = 0; trial < 600; trial++) {
    const shapes = 1 + Math.floor(random() * 16), steps = randomProgram(random, shapes, true);
    if (steps.length > 48) continue;
    const pieces = steps.some(step => step[0] === CLOSE_APART);
    const head = new Float32Array(16 * 4), program = new Float32Array(48 * 4), sizes = new Float32Array(16 * 4), shortcuts = new Uint8Array(16);
    for (let i = 0; i < shapes; i++) {
      head.set([Math.floor(random() * 7), 0, Math.round(random() * 50) / 100, .5 + random() * 1.5], i * 4);
      if (head[i * 4] === 6) sizes[i * 4] = Math.floor(random() * 3);
      if (head[i * 4] <= 1 && random() < .5) shortcuts[i] = head[i * 4] + 1;
    }
    steps.forEach((step, k) => program.set(step, k * 4));
    const group = { head, program, steps: steps.length, sizes, shortcuts }, { code, key } = specializedProgram(group);
    assert.equal(key.split(' ').includes('6.0'), pieces, 'the key tells the step apart');
    const heads = vec4s(head, 16), instructions = vec4s(program, 48);
    for (let sample = 0; sample < 6; sample++) {
      // (Some distances exactly nothing, and some shapes the same distance: a cut face shared by two pieces.)
      const distances = Array.from({ length: shapes }, () => random() < .15 ? 0 : (random() - .5) * 4);
      const distance = i => distances[i] * heads[i].w;
      const bounds = distances.map(own => { const pick = random(); return own <= 0 || pick < .3 ? 0 : pick < .6 ? own : own * random(); });
      const expected = interpret(instructions, steps.length, heads, distance, i => bounds[i]);
      const got = runCompiled(code, heads, instructions, distance, (i, slot) => heads[i].x === 6 && sizes[i * 4] === slot, i => bounds[i]);
      assert.deepEqual(got, expected, `trial ${trial}, sample ${sample}:\n${code}`);
      if (pieces) held++;
      if (Object.is(expected[0], JUST_INSIDE)) zeros++;
      checked++;
    }
  }
  assert.ok(checked > 2000 && held > 800, `${checked} programs run, ${held} with a Slice's pieces`);
  assert.ok(zeros > 10, `${zeros} joins of two pieces at exactly nothing`);
});

test('two pieces of a Slice with nothing else: the program is the lesser of the two, with no blend, whatever their Blends', () => {
  // OPEN; the pieces: OPEN, [OPEN shape 0 CLOSE_APART] [OPEN shape 1 CLOSE_APART], CLOSE.
  const head = new Float32Array(16 * 4), program = new Float32Array(48 * 4), sizes = new Float32Array(16 * 4);
  head.set([0, 0, .4, 1, 0, 0, .4, 1, 0, 0, .1, 1], 0);
  const steps = [[OPEN, 0, 0, 0], [OPEN, 0, 0, 0], [OPEN, 0, 0, 0], [OPERAND, 0, 0, 0], [CLOSE_APART, 0, 0, 0], [OPEN, 0, 0, 0], [OPERAND, 1, 0, 0], [CLOSE_APART, 0, 0, 0], [CLOSE, 0, 0, 0], [OPERAND, 2, 0, 0]];
  steps.forEach((step, k) => program.set(step, k * 4));
  const group = { head, program, steps: steps.length, sizes }, { code } = specializedProgram(group), heads = vec4s(head, 16), instructions = vec4s(program, 48);
  assert.doesNotMatch(code, /\bfor\b|\[top\]/, 'no loop and no stack');
  const run = distances => { const got = runCompiled(code, heads, instructions, i => distances[i]); assert.deepEqual(got, interpret(instructions, steps.length, heads, i => distances[i])); return got; };
  // Near each other, well within their Blend of 0.4: the plain lesser, and its owner. The third shape is far.
  assert.deepEqual(run([.05, .1, 9]), [.05, 0]);
  assert.deepEqual(run([.1, .05, 9]), [.05, 1]);
  // Both exactly nothing: just inside. One nothing, the other not: the lesser as it is.
  assert.ok(Object.is(run([0, 0, 9])[0], JUST_INSIDE));
  assert.deepEqual(run([0, .2, 9]), [0, 0]);
  // The third shape blends with the pair as one, by the largest Blend in it (0.4, as the shader holds it), as it would with either alone.
  const alone = smoothMin(.05, .2, heads[0].z);
  assert.deepEqual(run([.05, .1, .2]), [alone.x, alone.y < .5 ? 2 : 0]);
});

test('a compiled program\'s key names its structure, not its values: a drag, a blend or a size changes no code', () => {
  const head = new Float32Array(16 * 4), program = new Float32Array(48 * 4), sizes = new Float32Array(16 * 4);
  head.set([0, 0, .25, 1, 1, 0, .25, 1], 0);
  sizes.set([.5, 0, 0, 0, 1, 1, 1, 0], 0);
  program.set([OPEN, 0, 0, 0, OPERAND, 0, 0, 0, OPERAND, 1, 0, 0, CUT, 1, 1, 0], 0);
  const base = specializedProgram({ head, program, steps: 4, sizes });
  const blended = head.slice(); blended[2] = .6; blended[3] = 2;
  assert.equal(specializedProgram({ head: blended, program, steps: 4, sizes }).key, base.key, 'blend and scale are uniforms');
  const sized = sizes.slice(); sized[0] = 2; sized[5] = 3;
  assert.equal(specializedProgram({ head, program, steps: 4, sizes: sized }).key, base.key, 'a primitive\'s sizes are uniforms');
  const kinds = head.slice(); kinds[4] = 4;
  assert.notEqual(specializedProgram({ head: kinds, program, steps: 4, sizes }).key, base.key, 'a shape of another kind');
  const cuts = program.slice(); cuts[14] = 2;
  assert.notEqual(specializedProgram({ head, program: cuts, steps: 4, sizes }).key, base.key, 'another operation');
  assert.notEqual(specializedProgram({ head, program, steps: 3, sizes }).key, base.key, 'fewer steps');
  // A shell's rim rounds the cut: other code, though not for another rim.
  const rounded = program.slice(); rounded[15] = .1;
  const shelled = specializedProgram({ head, program: rounded, steps: 4, sizes });
  assert.notEqual(shelled.key, base.key, 'a rounded cut');
  assert.match(shelled.code, /cutValue\(v0, other, k, program\[3\]\.w\)/);
  const wider = rounded.slice(); wider[15] = .3;
  assert.equal(specializedProgram({ head, program: wider, steps: 4, sizes }).key, shelled.key, 'the rim is a uniform');
  assert.match(base.code, /sphereDistance\(0, q\)/);
  assert.match(base.code, /boxDistance\(1, q\)/);
  // A shortcut is code of its own: another key, no transform.
  const quick = specializedProgram({ head, program, steps: 4, sizes, shortcuts: Uint8Array.from([1, 2]) });
  assert.notEqual(quick.key, base.key, 'a shortcut');
  assert.match(quick.code, /d = sphereAt\(0, p\)/); assert.match(quick.code, /d = planeAt\(1, p\)/);
  assert.doesNotMatch(base.code, /\bfor\b|\[top\]/, 'no loop and no stack');
  // Two converted meshes: each reads its own slot's textures by name, and
  // which slot is part of the code.
  const volumes = head.slice(); volumes[0] = 6; volumes[4] = 6;
  const slots = new Float32Array(16 * 4); slots[4] = 1;
  const pair = specializedProgram({ head: volumes, program, steps: 4, sizes: slots });
  assert.match(pair.code, /d = volumeDistance0\(q\) \* head\[0\]\.w/);
  assert.match(pair.code, /d = volumeDistance1\(q\) \* head\[1\]\.w/);
  assert.doesNotMatch(pair.code, /volumeShapeDistance|sizes\[/, 'no slot chosen at run time');
  const swapped = slots.slice(); swapped[0] = 1; swapped[4] = 0;
  const other = specializedProgram({ head: volumes, program, steps: 4, sizes: swapped });
  assert.notEqual(other.key, pair.key, 'another slot: other code');
  assert.match(other.code, /d = volumeDistance1\(q\) \* head\[0\]\.w/);
});

test('a scene\'s program from Rust compiles to code that agrees with the interpreter', async () => {
  const wasm = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).exports;
  const white = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() });
  const sdf = (kind, position, operation = 'union', blend = .25) => {
    const mesh = new THREE.Mesh(sdfSeed(), white);
    mesh.userData = { kind: `sdf-${kind}`, sdf: { operation, blend }, parentId: null };
    mesh.position.fromArray(position); mesh.updateMatrixWorld(); return mesh;
  };
  const objects = [sdf('sphere', [0, 0, 0]), sdf('cube', [.8, 0, 0], 'union', .4), sdf('cylinder', [0, 0, 0], 'subtract', .1),
    sdf('torus', [0, 0, 0], 'intersect', .05), sdf('cone', [-.7, 0, 0])];
  const [source] = sdfPreviewShapes(objects, new Set(objects));
  const group = previewGroup(source, previewProgram(wasm, source));
  const { code } = specializedProgram(group), heads = vec4s(group.head, 16), instructions = vec4s(group.program, 48);
  const random = seeded(7);
  for (let sample = 0; sample < 50; sample++) {
    const distances = Array.from({ length: group.count }, () => (random() - .5) * 3), distance = i => distances[i] * heads[i].w;
    assert.deepEqual(runCompiled(code, heads, instructions, distance), interpret(instructions, group.steps, heads, distance));
  }
});

test('a sliced form\'s program from Rust has the step that joins its pieces, and compiles to code that agrees with its interpreter', async () => {
  const wasm = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).exports;
  const white = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() });
  const sdf = (kind, position, blend = .25) => {
    const mesh = new THREE.Mesh(sdfSeed(), white);
    mesh.userData = { kind: `sdf-${kind}`, sdf: { operation: 'union', blend }, parentId: null };
    mesh.position.fromArray(position); mesh.updateMatrixWorld(); return mesh;
  };
  // Two balls marked as the pieces of one Slice, and a box blended into both.
  const one = sdf('sphere', [0, 0, 0]), two = sdf('sphere', [.6, 0, 0]), box = sdf('cube', [.3, .7, 0], .4);
  one.userData.sliceId = two.userData.sliceId = one.uuid; one.userData.sliceFirst = true;
  const objects = [one, two, box];
  const [source] = sdfPreviewShapes(objects, new Set(objects));
  const program = previewProgram(wasm, source);
  assert.ok(program, 'a form that holds a set has a program');
  const group = previewGroup(source, program);
  const closes = group => Array.from({ length: group.steps }, (_, k) => group.program[k * 4]).filter(op => op === CLOSE_APART).length;
  assert.equal(closes(group), 2);
  const { code } = specializedProgram(group), heads = vec4s(group.head, 16), instructions = vec4s(group.program, 48);
  const random = seeded(11);
  for (let sample = 0; sample < 200; sample++) {
    const distances = Array.from({ length: group.count }, () => random() < .2 ? 0 : (random() - .5) * 3), distance = i => distances[i] * heads[i].w;
    assert.deepEqual(runCompiled(code, heads, instructions, distance), interpret(instructions, group.steps, heads, distance));
  }
  // Unmarked, the same shapes have the program they always had, with no such step.
  delete one.userData.sliceId; delete two.userData.sliceId; delete one.userData.sliceFirst;
  const [plain] = sdfPreviewShapes(objects, new Set(objects));
  assert.equal(closes(previewGroup(plain, previewProgram(wasm, plain))), 0);
});

test('a box is drawn by the general program until its group\'s own is built, then by that; it keeps its latest few, and one that fails to link is never used', async () => {
  const white = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() });
  const wasm = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).exports;
  const sdf = (kind, x = 0, operation = 'union') => {
    const mesh = new THREE.Mesh(sdfSeed(), white);
    mesh.userData = { kind: `sdf-${kind}`, sdf: { operation, blend: .25 }, parentId: null };
    mesh.position.x = x; mesh.updateMatrixWorld(); return mesh;
  };
  const drawn = objects => { const [source] = sdfPreviewShapes(objects, new Set(objects)); return previewGroup(source, previewProgram(wasm, source)); };
  const renderer = standInRenderer(), scene = new THREE.Scene(), isOwn = material => programName(material).startsWith('own');
  let asked = 0;
  // (`pass`: the time between frames, in which programs are built. An own colour is what this test follows.)
  const { later, now, pass } = standInTimer(), preview = createRaymarchPreview(scene, renderer, { onCompiled: () => asked++, later, now });
  const colours = () => renderer.compiled.filter(material => programName(material) === 'own');
  try {
    const sphere = sdf('sphere'), cube = sdf('cube', .5), pair = [sphere, cube];
    renderer.ready = material => !isOwn(material);
    preview.show([drawn(pair)], 1e-3);
    const box = scene.children.find(child => child.userData.gpuPreview);
    assert.equal(programName(box.material), 'general', 'while its own is built'); assert.equal(preview.compiled, 0);
    assert.equal(renderer.compiled.length, 0, 'nothing is asked for in the frame itself: what it shows would wait behind the program');
    pass({ ms: 1000 });
    assert.equal(colours().length, 1); assert.equal(asked, 0);
    assert.ok(!renderer.compiled.some(material => isOwn(material) && programName(material) !== 'own'), 'its other pictures come after it');
    renderer.ready = () => true; pass({ ms: 1000 });
    assert.equal(asked, 1, 'a frame is asked for once it is built, and none for the pictures that come after it');
    preview.show([drawn(pair)], 1e-3);
    const own = box.material;
    assert.equal(programName(own), 'own'); assert.equal(preview.compiled, 1);
    assert.match(own.fragmentShader, /d = sphereAt\(\d+, p\)/); assert.match(own.fragmentShader, /boxDistance\(\d+, q\)/);
    // A drag changes uniforms, not code: the same program, nothing compiled.
    pass({ ms: 1000 });
    const before = renderer.compiled.length;
    cube.position.x = .7; cube.updateMatrixWorld(); preview.show([drawn(pair)], 1e-3); pass({ ms: 1000 }); preview.show([drawn(pair)], 1e-3);
    assert.equal(box.material, own); assert.equal(renderer.compiled.length, before); assert.equal(asked, 1);
    // Another kind of shape: another program; then back to the first at once.
    renderer.ready = material => !isOwn(material);
    const torus = sdf('torus', .5);
    preview.show([drawn([sphere, torus])], 1e-3); pass({ ms: 1000 }); assert.equal(colours().length, 2);
    preview.show([drawn([sphere, torus])], 1e-3);
    assert.equal(programName(box.material), 'general', 'until the new one is built');
    assert.notEqual(programKey(drawn([sphere, torus])), programKey(drawn(pair)));
    preview.show([drawn(pair)], 1e-3);
    assert.equal(box.material, own, 'the earlier program is kept');
    // One that does not link is never drawn with.
    renderer.ready = () => true; renderer.links = () => false;
    const warnings = [], warn = console.warn;
    console.warn = message => warnings.push(message);
    try {
      for (let frame = 0; frame < 3; frame++) { preview.show([drawn([sphere, torus])], 1e-3); assert.equal(programName(box.material), 'general'); pass({ ms: 1000 }); }
      assert.equal(colours().length, 2, 'and it is not tried again'); assert.equal(renderer.compiled.length, before + 1, 'nor its other pictures');
    } finally { console.warn = warn; }
    assert.equal(warnings.length, 1); assert.match(warnings[0], /did not link/);
  } finally { preview.dispose(); }
});

test('a form that holds a Slice\'s pieces is drawn by the general program every other form has, which knows the step that joins them, until its own is built', async () => {
  const white = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() });
  const wasm = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(new URL('../src/generated/sphere.wasm', import.meta.url)))).exports;
  const sdf = (kind, x = 0) => {
    const mesh = new THREE.Mesh(sdfSeed(), white);
    mesh.userData = { kind: `sdf-${kind}`, sdf: { operation: 'union', blend: .25 }, parentId: null };
    mesh.position.x = x; mesh.updateMatrixWorld(); return mesh;
  };
  const drawn = objects => { const [source] = sdfPreviewShapes(objects, new Set(objects)); return previewGroup(source, previewProgram(wasm, source)); };
  const renderer = standInRenderer(), scene = new THREE.Scene();
  const { later, now, pass } = standInTimer(), preview = createRaymarchPreview(scene, renderer, { later, now });
  try {
    renderer.ready = material => !programName(material).startsWith('own');
    const one = sdf('sphere'), two = sdf('sphere', .6), cube = sdf('cube', .3), form = [one, two, cube];
    preview.show([drawn(form)], 1e-3); pass({ ms: 1000 }); preview.show([drawn(form)], 1e-3);
    const box = scene.children.find(child => child.userData.gpuPreview), general = box.material, text = asCompiled(general.fragmentShader, general.defines);
    assert.equal(programName(general), 'general');
    // The two balls marked as the pieces of one Slice: the same program, and nothing new built before they show.
    one.userData.sliceId = two.userData.sliceId = one.uuid; one.userData.sliceFirst = true;
    preview.show([drawn(form)], 1e-3); assert.equal(box.material, general);
    // Its step closes as an ordinary close does, but with no blend, and just inside where both read exactly nothing.
    assert.match(text, /instruction\.x < 2\.5 \|\| instruction\.x > 5\.5\)/);
    assert.match(text, /smoothMin\(values\[top\], value, instruction\.x > 5\.5 \? 0\.0 : k\)/);
    assert.ok(text.includes(`instruction.x > 5.5 && value == 0.0 && m.x == 0.0 && m.y > 0.5 ? ${JUST_INSIDE} : m.x`));
    // Then its own program draws it.
    renderer.ready = () => true; pass({ ms: 1000 }); preview.show([drawn(form)], 1e-3);
    const own = box.material;
    assert.equal(programName(own), 'own');
    assert.match(own.fragmentShader, /if \(v\d == 0\.0 && v\d == 0\.0\) v\d = -1\.17549435e-38; else if \(v\d < v\d\)/);
    assert.doesNotMatch(own.fragmentShader, /instruction\.x/, 'no interpreter in it');
  } finally { preview.dispose(); }
});
