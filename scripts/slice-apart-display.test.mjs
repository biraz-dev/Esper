import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { wasm } from './slice-kit.mjs';
import { makeScene, samples, own, blended, cutBy, sdfFieldAt, sdfFormParts, JUST_INSIDE } from './slice-search-kit.mjs';

// The display's program for forms that hold a Slice's pieces (docs/slice-pieces-apart.md, "How it will be proved", 1
// and 5). The graphics card draws a form by running its program (rust/src/sdf.rs preview_program) on its shapes'
// distances; the mesher folds the same shapes its own way. Here the program of every form of the random search's
// scenes, sliced through Slice's own code, is run as the shader runs it (src/sdf-raymarch.ts: its steps ported line
// for line, in single precision), each shape's distance the mesher's own, and compared with the mesher's field at
// every sample, bit for bit: at random through the scene, and in pairs of neighbouring numbers on either side of
// every cut. So what is drawn and what is exported are the same form, the cut included.
//
// What this does not see: the shapes' distances as the graphics card works them out, which differ from the mesher's
// in their last bits as they always have. That takes a browser (the GPU display comparison).
const { sdfPreviewShapes } = await load('sdf');
const { previewProgram, previewGroup, specializedProgram } = await load('sdf-raymarch');
const f = Math.fround;
// (A material the display draws, as the page's shapes have: with any other it draws no group at all.)
const drawable = new THREE.MeshMatcapMaterial({ matcap: new THREE.Texture() });

/** A form's program run at each of `count` samples as the shader's runProgram runs it: shape i's distance there
 * `distances[i]`, its Blend `blends[i]`. Outside everywhere (1) where the form holds nothing that adds. */
function run(program, blends, distances, count) {
  const out = new Float32Array(count);
  for (let at = 0; at < count; at++) {
    const stack = [];
    const fold = (top, value, blend) => {
      if (top.empty) { top.value = value; top.blend = blend; top.empty = false; return; }
      const k = Math.max(top.blend, blend);
      top.value = blended(top.value, value, k); top.blend = k;
    };
    const cut = (top, other, operation, own, rim) => {
      if (top.empty) return;
      const k = operation >= 3 ? 0 : Math.max(top.blend, own);
      top.value = cutBy(top.value, operation === 1 || operation === 3 ? -other : other, k, rim > 0 ? rim : null);
    };
    for (let step = 0; step < program.length; step += 4) {
      const op = Math.round(program[step]), y = program[step + 1], z = Math.round(program[step + 2]), w = program[step + 3], i = Math.round(y), top = stack.at(-1);
      if (op === 0) stack.push({ value: 0, blend: 0, empty: true });
      else if (op === 1) fold(top, distances[i][at], blends[i]);
      else if (op === 2) { const inner = stack.pop(); if (!inner.empty) fold(stack.at(-1), inner.value, inner.blend); }
      else if (op === 3) cut(top, distances[i][at], z, blends[i], w);
      else if (op === 4) { const inner = stack.pop(); if (!inner.empty) cut(stack.at(-1), inner.value, z, w, y); }
      else if (op === 5) { if (!top.empty) top.value = Math.max(top.value, f(f(-top.value) - w)); }
      else if (op === 6) {
        // A piece of a Slice closes into the pieces with no blend: the lesser, just inside where both read exactly nothing.
        const inner = stack.pop(), outer = stack.at(-1);
        if (inner.empty) continue;
        if (outer.empty) { outer.value = inner.value; outer.blend = inner.blend; outer.empty = false; continue; }
        outer.value = outer.value === 0 && inner.value === 0 ? JUST_INSIDE : inner.value < outer.value ? inner.value : outer.value;
        outer.blend = Math.max(outer.blend, inner.blend);
      } else throw new Error(`a step the display does not know: ${op}`);
    }
    out[at] = stack[0].empty ? 1 : stack[0].value;
  }
  return out;
}

const bits = array => new Uint32Array(array.buffer, array.byteOffset, array.length);

/** The scene's field as the display's programs give it at `points`: the least of its forms', each from its own
 * program. Null where a form has no program (it is then drawn from its mesh). `counted`: what was seen on the way. */
function displayed(scene, points, counted) {
  const total = points.length / 3, least = new Float32Array(total).fill(Infinity);
  for (const mesh of scene.objects) mesh.material = drawable;
  for (const source of sdfPreviewShapes(scene.objects, new Set(scene.objects))) {
    if (!source) return null;
    const program = previewProgram(wasm, source), group = program && previewGroup(source, program, () => 0, true, true);
    if (!group) { counted.refused = (counted.refused ?? 0) + 1; return null; }
    const holds = steps => steps.some((value, at) => at % 4 === 0 && value === 6), apart = holds(program);
    assert.equal(holds(group.program.subarray(0, group.steps * 4)), apart, 'the graphics card is handed that step');
    if (apart) {
      counted.forms = (counted.forms ?? 0) + 1;
      counted.deepest = Math.max(counted.deepest ?? 0, depth(program));
      // Its own compiled code is straight-line as any group's is, and has the step.
      const { code, key } = specializedProgram(group);
      assert.doesNotMatch(code, /\bfor\b|\[top\]/); assert.match(key, /(^| )6\.0 /);
    }
    const blends = source.shapes.map((_, i) => group.head[i * 4 + 2]), distances = source.shapes.map(shape => own(shape.mesh, points));
    const values = run(program, blends, distances, total);
    for (let i = 0; i < total; i++) if (values[i] < least[i]) least[i] = values[i];
  }
  return least;
}
/** How many levels of the shader's stack a program takes. */
function depth(program) {
  let open = 0, deepest = 0;
  for (let step = 0; step < program.length; step += 4) { const op = Math.round(program[step]); if (op === 0) deepest = Math.max(deepest, ++open); else if (op === 2 || op === 4 || op === 6) open--; }
  return deepest;
}

test('what is drawn is what is exported: the display\'s program gives the mesher\'s field bit for bit on sliced scenes, at the cut and everywhere', t => {
  const counted = {};
  let scenes = 0, checked = 0, held = 0, heldSamples = 0, just = 0;
  for (let seed = 1; seed <= 260; seed++) {
    const scene = makeScene(seed);
    if (!scene.slices.length || !scene.plain) continue;
    const points = samples(scene, 200, 30), total = points.length / 3;
    const before = counted.forms ?? 0, shown = displayed(scene, points, counted);
    if (!shown) continue;
    const field = sdfFieldAt(wasm, sdfFormParts(scene.objects), scene.objects)(points), a = bits(shown), b = bits(field);
    for (let i = 0; i < total; i++) {
      if (a[i] !== b[i]) assert.fail(`scene ${seed} (${scene.made.join('; ')}), sample ${i}: the display's program gives ${shown[i]}, the mesher ${field[i]}`);
      if (Object.is(field[i], JUST_INSIDE)) just++;
    }
    scenes++; checked += total;
    if ((counted.forms ?? 0) > before) { held++; heldSamples += total; }
  }
  t.diagnostic(`${scenes} scenes, ${checked} samples; ${held} scenes (${heldSamples} samples) with a form that holds a Slice's pieces, ${counted.forms} such forms, the deepest program ${counted.deepest} levels; ${just} samples just inside`);
  assert.ok(scenes >= 150 && checked >= 30000, `${scenes} scenes, ${checked} samples`);
  assert.ok(held >= 80 && heldSamples >= 16000, `${held} scenes with a form that holds a Slice's pieces, ${heldSamples} samples`);
  assert.ok(just >= 20, `${just} samples just inside, on a cut face two pieces share`);
  assert.ok((counted.refused ?? 0) === 0, `${counted.refused} forms had no program`);
  assert.ok(counted.deepest <= 8, `the deepest program takes ${counted.deepest} levels of the eight`);
});
