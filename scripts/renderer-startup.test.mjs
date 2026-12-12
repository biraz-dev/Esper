import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
const { createStartupRenderer } = await load('renderer-startup');

function fixture() {
  const nodes = Object.fromEntries(['#status', '#object-count', '#transform-info', '#viewport'].map(key => [key,
    { textContent: key === '#status' ? 'Loading Rust geometry…' : 'Scene loading…', children: [], append(node) { this.children.push(node); } }]));
  const controls = [false, true, false, true].map(disabled => ({ disabled }));
  const document = {
    querySelector: key => nodes[key],
    querySelectorAll: selector => { assert.equal(selector, 'button, input, select, textarea'); return controls; },
    createElement: tag => { assert.equal(tag, 'p'); return { setAttribute(key, value) { this[key] = value; } }; },
  };
  return { document, nodes, controls };
}

test('real Three renderer with no WebGL context fails closed before editor initialization', t => {
  const { document, nodes, controls } = fixture();
  t.mock.method(console, 'error', () => {});
  const contexts = [], canvas = { width: 100, height: 100, style: {},
    addEventListener() {}, removeEventListener() {}, setAttribute() {},
    getContext(type) { contexts.push(type); return null; } };
  let sceneStarts = 0;
  const renderer = createStartupRenderer(document, () => new THREE.WebGLRenderer({ canvas, antialias: true, stencil: true }));
  if (renderer) sceneStarts++;
  assert.equal(renderer, null); assert.equal(sceneStarts, 0);
  assert.ok(contexts.length > 0); assert.ok(contexts.every(type => type === 'webgl2'));
  assert.ok(controls.every(control => control.disabled));
  assert.equal(nodes['#object-count'].textContent, 'Scene unavailable');
  assert.equal(nodes['#transform-info'].textContent, '');
  const [notice] = nodes['#viewport'].children;
  assert.equal(nodes['#viewport'].children.length, 1);
  assert.equal(notice.role, 'alert');
  assert.equal(notice.textContent, nodes['#status'].textContent);
  assert.match(notice.textContent, /WebGL 2.*reload/);
  assert.notEqual(nodes['#status'].textContent, 'Loading Rust geometry…'); // Existing watchdog must not overwrite it.
});

test('other constructor failures retain diagnostics without exposing error markup or clearing data', t => {
  const { document, nodes } = fixture(), error = new Error('<img src=x onerror=alert(1)>');
  const log = t.mock.method(console, 'error', () => {});
  // No storage, scene, recovery or retry dependency is available to this boundary.
  let attempts = 0;
  assert.equal(createStartupRenderer(document, () => { attempts++; throw error; }), null);
  assert.equal(attempts, 1); assert.equal(log.mock.calls[0].arguments[0], error);
  assert.doesNotMatch(nodes['#status'].textContent, /<img/);
});

test('successful construction returns the exact renderer and leaves all UI state untouched', () => {
  const { document, nodes, controls } = fixture(), renderer = {};
  const before = JSON.stringify({ nodes, controls });
  assert.equal(createStartupRenderer(document, () => renderer), renderer);
  assert.equal(JSON.stringify({ nodes, controls }), before);
});
