import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// The marks Matrix draws over what its check found (src/sdf-raymarch.ts, pieces()): stripes over surface that is
// trapped (state 4) or painted onto a pull that cannot release it (6), dots over what the check lets pass (3) and
// what it has not resolved (5). They are measured in the canvas's pixels, and a moving frame may be drawn at
// fewer (85, 70, 60 or 50% of them each way): each pixel drawn then covers more than one of the canvas's.
// With hard edges, how much of the surface a mark covered depended on where the pixels drawn happened to fall:
// at exactly 50% the dots of state 5 covered a quarter of it against a sixteenth at rest (`mod(f, 4) <= 1` landed
// on 1), and those of state 3 8.2% against 18.4%, so both changed tone when the view began to turn.
// Now each pixel drawn takes the share of itself that lies on the mark (matrixBand). Here: the shader's lines are
// the ones twinned below; at rest the marks are, pixel for pixel, the hard-edged ones they were; and at every
// step they cover the same share of the surface.
const source = readFileSync(new URL('../src/sdf-raymarch.ts', import.meta.url), 'utf8').split('\n').map(line => line.trim());

// The shader's lines, each beside its JavaScript twin: change the two together.
const BAND = [
  ['float matrixBand(float x, float across, float period, float size) {', '{'],
  ['float lo = mod(x - 0.5 * across, period), hi = lo + across;', 'const lo = mod(x - 0.5 * across, period), hi = lo + across;'],
  ['return (max(min(hi, size) - lo, 0.0) + max(min(hi, period + size) - period, 0.0)) / across;', 'return (max(min(hi, size) - lo, 0.0) + max(min(hi, period + size) - period, 0.0)) / across;'],
  ['}', '}'],
];
// (What each mark mixes its colour in by: the part of the line that follows the pixel.)
const MARKS = {
  6: ['if (state == 6) colour = mix(vec3(0.93, 0.11, 0.09), colour, 0.12 + 0.1 * matrixBand(f.x + f.y + 0.5, wide, 6.0, 2.0));', 'matrixBand(f.x + f.y + 0.5, wide, 6.0, 2.0)'],
  4: ['else if (state == 4) colour = mix(colour * 0.6, vec3(0.66, 0.28, 0.26), matrixBand(f.x + f.y + 0.5, wide, 9.0, 4.0));', 'matrixBand(f.x + f.y + 0.5, wide, 9.0, 4.0)'],
  3: ['else if (state == 3) colour = mix(colour, vec3(0.86, 0.56, 0.3), matrixBand(f.x - 2.0, wide, 7.0, 3.0) * matrixBand(f.y - 2.0, wide, 7.0, 3.0));', 'matrixBand(f.x - 2.0, wide, 7.0, 3.0) * matrixBand(f.y - 2.0, wide, 7.0, 3.0)'],
  5: ['else if (state == 5) colour = mix(colour, vec3(0.55), 0.45 + 0.4 * matrixBand(f.x, wide, 4.0, 1.0) * matrixBand(f.y, wide, 4.0, 1.0));', 'matrixBand(f.x, wide, 4.0, 1.0) * matrixBand(f.y, wide, 4.0, 1.0)'],
};
// GLSL's mod: the remainder is never negative.
const prelude = 'const { min, max, floor } = Math, mod = (x, y) => x - y * floor(x / y);';
const matrixBand = new Function('x', 'across', 'period', 'size', `${prelude}\n${BAND.map(([, js]) => js).join('\n')}`);
const mark = Object.fromEntries(Object.entries(MARKS).map(([state, [, js]]) => [state, new Function('matrixBand', 'f', 'wide', `return ${js};`).bind(null, matrixBand)]));
// The marks as they were, hard-edged: on (1) or off (0).
const hard = {
  6: f => (f.x + f.y) % 6 <= 1.5 ? 1 : 0,
  4: f => (f.x + f.y) % 9 <= 3.5 ? 1 : 0,
  3: f => Math.hypot(f.x % 7 - 3.5, f.y % 7 - 3.5) <= 1.5 ? 1 : 0,
  5: f => f.x % 4 <= 1 && f.y % 4 <= 1 ? 1 : 0,
};
// The share of a patch of the canvas a mark covers when the patch is drawn at `scale` of its pixels each way:
// 1260 canvas pixels a side (whole periods of every mark: 4, 6, 7 and 9), which every step divides into whole pixels.
const CANVAS = 1260, STEPS = [0.5, 0.6, 0.7, 0.85, 1];
function share(shade, scale) {
  const drawn = Math.round(CANVAS * scale), wide = 1 / scale;
  assert.ok(Math.abs(drawn - CANVAS * scale) < 1e-9);
  let sum = 0;
  // (gl_FragCoord is a pixel's middle; the page gives the canvas's pixels to each pixel drawn: matrixShade.y.)
  for (let j = 0; j < drawn; j++) for (let i = 0; i < drawn; i++) sum += shade({ x: (i + 0.5) * wide, y: (j + 0.5) * wide }, wide);
  return sum / (drawn * drawn);
}

test('the marks in the shader are the ones twinned here, line for line', () => {
  const at = source.indexOf(BAND[0][0]);
  assert.ok(at > 0, 'matrixBand is in the shader');
  assert.deepEqual(source.slice(at, at + BAND.length), BAND.map(([glsl]) => glsl), 'matrixBand: change the twin with it');
  for (const [state, [glsl]] of Object.entries(MARKS)) assert.equal(source.filter(line => line === glsl).length, 1, `state ${state}'s mark: change the twin with it`);
  // What the marks are given: the pixel's middle in the canvas's pixels, and the canvas's pixels to each pixel drawn.
  assert.ok(source.includes('vec2 f = gl_FragCoord.xy * matrixShade.y;') && source.includes('float wide = matrixShade.y;'));
});

test('at rest every mark is, pixel for pixel, the hard-edged one it was', () => {
  for (const state of [6, 4, 3, 5]) {
    let differ = 0, on = 0;
    for (let j = 0; j < 252; j++) for (let i = 0; i < 252; i++) {
      const f = { x: i + 0.5, y: j + 0.5 }, now = mark[state](f, 1);
      assert.ok(now === 0 || now === 1, `state ${state}: a whole pixel or none of it`);
      if (now !== hard[state](f)) differ++;
      on += now;
    }
    assert.equal(differ, 0, `state ${state}`);
    assert.ok(on > 0);
  }
});

test('each mark covers the same share of the surface at 50, 60, 70, 85 and 100% resolution', () => {
  const expected = { 6: 2 / 6, 4: 4 / 9, 3: 9 / 49, 5: 1 / 16 };
  for (const state of [6, 4, 3, 5]) {
    for (const scale of STEPS) {
      const covered = share(mark[state], scale);
      assert.ok(Math.abs(covered - expected[state]) < 1e-6, `state ${state} at ${scale * 100}%: ${(covered * 100).toFixed(3)}% of the surface, ${(expected[state] * 100).toFixed(3)}% at rest`);
    }
    // (And no pixel is ever more than covered, or less than not.)
    for (const scale of STEPS) for (let n = 0; n < 2000; n++) {
      const c = mark[state]({ x: (n * 7.31) % 977, y: (n * 3.77) % 811 }, 1 / scale);
      assert.ok(c >= 0 && c <= 1 + 1e-12);
    }
  }
  // As it was: the two dotted marks' share changed at exactly half resolution, which is what this replaces.
  assert.ok(Math.abs(share(hard[5], 0.5) - 0.25) < 1e-9 && Math.abs(share(hard[5], 1) - 1 / 16) < 1e-9);
  assert.ok(Math.abs(share(hard[3], 0.5) - 4 / 49) < 1e-9 && Math.abs(share(hard[3], 1) - 9 / 49) < 1e-9);
});
