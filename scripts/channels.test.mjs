import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The channel box (src/channels.ts) on a stand-in page: just enough of the
// DOM for its panel, its fields and a middle-drag scrub, with events sent by
// hand (`element.send('pointermove', { clientX })`).
class Element {
  constructor(tag) {
    this.tagName = tag.toUpperCase(); this.children = []; this.parent = null; this.listeners = {}; this.attributes = {};
    this.dataset = {}; this.style = {}; this.id = ''; this.className = ''; this.type = ''; this.textContent = ''; this.title = '';
    this.value = ''; this.placeholder = ''; this.step = ''; this.min = ''; this.max = ''; this.disabled = false; this.hidden = false;
    this.checked = false; this.validationMessage = '';
    const classes = new Set(), captured = new Set();
    this.classList = { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name) };
    this.setPointerCapture = id => captured.add(id); this.hasPointerCapture = id => captured.has(id); this.releasePointerCapture = id => captured.delete(id);
  }
  append(...nodes) { for (const node of nodes) if (typeof node !== 'string') { node.parent = this; this.children.push(node); } }
  addEventListener(type, listener) { (this.listeners[type] ??= []).push(listener); }
  removeEventListener(type, listener) { this.listeners[type] = (this.listeners[type] ?? []).filter(other => other !== listener); }
  send(type, event = {}) { for (const listener of [...this.listeners[type] ?? []]) listener({ type, target: this, preventDefault() {}, stopPropagation() {}, ...event }); }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name] ?? null; }
  setCustomValidity(message) { this.validationMessage = message; }
  reportValidity() { return !this.validationMessage; }
  matches(selector) {
    const [, tag, id, name, key, wanted] = /^([a-z0-9]*)(?:#([\w-]+))?(?:\.([\w-]+))?(?:\[(\w+)="([^"]*)"\])?$/i.exec(selector) ?? [];
    return (!tag || this.tagName === tag.toUpperCase()) && (!id || this.id === id) && (!name || this.className.split(' ').includes(name))
      && (!key || String(this[key] ?? this.attributes[key]) === wanted);
  }
  querySelector(selector) {
    for (const child of this.children) { const found = child.matches(selector) ? child : child.querySelector(selector); if (found) return found; }
    return null;
  }
  closest(selector) { for (let node = this; node; node = node.parent) if (node.matches(selector)) return node; return null; }
  // The panel's own markup: tags, their attributes and their text.
  set innerHTML(html) {
    const open = [this];
    for (const [, closing, tag, attributes, text] of html.matchAll(/<(\/?)([a-z0-9]+)([^>]*)>|([^<]+)/gi)) {
      if (text !== undefined) { if (text.trim()) open.at(-1).textContent += text.trim(); continue; }
      if (closing) { open.pop(); continue; }
      const element = new Element(tag);
      for (const [, name, value] of attributes.matchAll(/([\w-]+)="([^"]*)"/g)) {
        if (name === 'class') element.className = value; else if (['id', 'type', 'value', 'step'].includes(name)) element[name] = value; else element.setAttribute(name, value);
      }
      open.at(-1).append(element);
      if (tag.toLowerCase() !== 'input') open.push(element);
    }
  }
}
const windowListeners = {};
globalThis.document = {
  createElement: tag => new Element(tag), documentElement: new Element('html'),
  querySelector: selector => selector === '.workspace' ? workspace : null,
};
globalThis.window = {
  addEventListener: (type, listener) => (windowListeners[type] ??= []).push(listener),
  removeEventListener: (type, listener) => { windowListeners[type] = (windowListeners[type] ?? []).filter(other => other !== listener); },
};
const workspace = new Element('div');
const { createChannels } = await load('channels');
const { channelValues } = await load('channel-math');
const { applyTransform, captureTransform } = await load('group-transform');
const { reparent } = await load('hierarchy');

const cube = () => { const mesh = new THREE.Mesh(new THREE.BoxGeometry()); mesh.userData.kind = 'cube'; return mesh; };
const same = (actual, expected, message) => actual.elements.forEach((value, i) =>
  assert(Math.abs(value - expected.elements[i]) < 1e-9, `${message}: element ${i} is ${value}, not ${expected.elements[i]}`));
function channelBox(targets, objects) {
  const box = createChannels({ getTargets: () => targets, getObjects: () => objects, onStart() {}, onChange() {}, onEnd() {},
    isBusy: () => false, units: () => 'units' });
  // Middle-drag on a channel's field, eight moves of `step` pixels each.
  return { scrub(key, step, { escape = false } = {}) {
    const field = box.element.querySelector(`#channel-${key}`);
    let x = 100;
    field.send('pointerdown', { button: 1, pointerId: 7, clientX: x, shiftKey: false });
    for (let move = 0; move < 8; move++) field.send('pointermove', { pointerId: 7, clientX: x += step, altKey: false, ctrlKey: false, metaKey: false });
    if (escape) for (const listener of [...windowListeners.keydown ?? []]) listener({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
    else field.send('pointerup', { pointerId: 7 });
  } };
}

test('scrubbing a squashed, turned shape moves its child with it, and Escape puts both back', () => {
  // Turned, then squashed along the world's X (as the scale handle does in
  // Workplane axes): sheared, so it keeps its exact matrix.
  const parent = cube(), child = cube(), objects = [parent, child];
  parent.rotation.z = .5; parent.updateMatrix();
  applyTransform(captureTransform(parent), new THREE.Matrix4().makeScale(2, 1, 1));
  assert.equal(parent.matrixAutoUpdate, false, 'kept as its exact matrix');
  child.position.set(3, 0, 0); child.updateMatrix(); reparent([child], parent, objects);
  const parentStart = parent.matrix.clone(), childStart = child.matrix.clone(), start = channelValues(parent).px;
  const box = channelBox([parent], objects);
  box.scrub('px', 10);
  assert(Math.abs(channelValues(parent).px - start - 20) < 1e-9, 'eighty pixels: 20 mm along X');
  same(child.matrix, new THREE.Matrix4().makeTranslation(20, 0, 0).multiply(childStart), 'the child moved as far');
  box.scrub('px', 10, { escape: true });
  same(parent.matrix, new THREE.Matrix4().makeTranslation(20, 0, 0).multiply(parentStart), 'Escape: the shape where the last scrub left it');
  same(child.matrix, new THREE.Matrix4().makeTranslation(20, 0, 0).multiply(childStart), 'and its child');
});

test('scrubbing a parent\'s scale squashes its turned child once, and Escape takes the squash away', () => {
  const parent = cube(), child = cube(), objects = [parent, child];
  child.position.set(2, 0, 0); child.rotation.z = .6; child.updateMatrix(); reparent([child], parent, objects);
  const childStart = child.matrix.clone(), box = channelBox([parent], objects);
  // Eight moves of 25 pixels: Scale X from 1 to 2.
  box.scrub('sx', 25);
  assert(Math.abs(channelValues(parent).sx - 2) < 1e-9);
  same(child.matrix, new THREE.Matrix4().makeScale(2, 1, 1).multiply(childStart), 'the child, squashed once with its parent');
  box.scrub('sx', 25, { escape: true });
  assert(Math.abs(channelValues(parent).sx - 2) < 1e-9, 'Escape: the parent as it was before this scrub');
  same(child.matrix, new THREE.Matrix4().makeScale(2, 1, 1).multiply(childStart), 'and its child too');
});
