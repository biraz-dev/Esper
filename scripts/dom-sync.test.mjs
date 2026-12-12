import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Page writes that happen only when the value differs (src/dom-sync.ts):
// panels sync on every frame of a gesture.
const { setText, setValue, setProperty, setAttribute, formatCount } = await load('dom-sync');

// An element stand-in that records each write.
function recorder(initial) {
  const writes = [], attributes = new Map();
  const state = { ...initial,
    getAttribute: name => attributes.has(name) ? attributes.get(name) : null,
    setAttribute: (name, value) => { writes.push(`@${name}`); attributes.set(name, String(value)); } };
  const target = new Proxy(state, { set(object, key, value) { writes.push(key); object[key] = value; return true; } });
  return { target, writes };
}

test('a value equal to the current one is not written; a different one is', () => {
  const { target, writes } = recorder({ textContent: 'Scale', value: '1', hidden: false, title: '' });
  setText(target, 'Scale'); setValue(target, '1'); setProperty(target, 'hidden', false); setProperty(target, 'title', '');
  setAttribute(target, 'aria-pressed', 'true'); setAttribute(target, 'aria-pressed', 'true');
  assert.deepEqual(writes, ['@aria-pressed']);
  setText(target, 'Display size'); setValue(target, '2'); setProperty(target, 'hidden', true); setAttribute(target, 'aria-pressed', 'false');
  assert.deepEqual(writes, ['@aria-pressed', 'textContent', 'value', 'hidden', '@aria-pressed']);
  assert.equal(target.textContent, 'Display size'); assert.equal(target.value, '2'); assert.equal(target.hidden, true);
});

test('counts read as toLocaleString writes them', () => {
  for (const value of [0, 7, 1234, 98765432, 1.5e9]) assert.equal(formatCount(value), value.toLocaleString());
});
