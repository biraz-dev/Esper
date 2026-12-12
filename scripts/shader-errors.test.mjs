import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// The 💀 display's shaders define a marker (sdf-warp.ts SDF_DISPLAY_SHADER):
// a failure to compile one turns the display off for the session (main.ts);
// any other program's failure is logged as three.js logs it.
const { definesMarker, watchShaderErrors } = await load('shader-errors');
const { SDF_DISPLAY_SHADER } = await load('sdf-warp');

test('a shader defines the marker only as a #define line of its own', () => {
  assert(definesMarker(`#version 300 es\n#define ${SDF_DISPLAY_SHADER} \n#define WARPED\nvoid main() {}`, SDF_DISPLAY_SHADER));
  assert(definesMarker(`  #define ${SDF_DISPLAY_SHADER}`, SDF_DISPLAY_SHADER), 'indented');
  assert(!definesMarker(`#define ${SDF_DISPLAY_SHADER}_OTHER 1`, SDF_DISPLAY_SHADER), 'a longer name');
  assert(!definesMarker(`// ${SDF_DISPLAY_SHADER}\nvoid main() {}`, SDF_DISPLAY_SHADER), 'a comment');
  assert(!definesMarker('void main() {}', SDF_DISPLAY_SHADER));
});

test('a marked program that fails reports its log; any other is logged to the console', () => {
  const sources = new Map([['marked', `#define ${SDF_DISPLAY_SHADER} \nvoid main() {}`], ['plain', 'void main() {}'], ['vertex', 'void main() {}']]);
  const gl = {
    getError: () => 0, getProgramInfoLog: () => 'link failed', getShaderInfoLog: shader => shader === 'vertex' ? '' : `ERROR: in ${shader}`,
    getShaderSource: shader => sources.get(shader),
  };
  const renderer = { debug: {} }, failures = [];
  watchShaderErrors(renderer, SDF_DISPLAY_SHADER, log => failures.push(log));
  const logged = [], error = console.error;
  console.error = message => logged.push(message);
  try {
    renderer.debug.onShaderError(gl, {}, 'vertex', 'marked');
    renderer.debug.onShaderError(gl, {}, 'vertex', 'plain');
  } finally { console.error = error; }
  assert.deepEqual(failures, ['link failed\nERROR: in marked'], 'the display stands down, with what the driver said');
  assert.equal(logged.length, 1, 'the other program is logged');
  assert.match(logged[0], /Shader Error[\s\S]*ERROR: in plain/);
});
