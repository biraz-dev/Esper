import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';
import { objectNumbers } from './object-numbers.mjs';

// The test pages that register objects as the page does (main.ts registerObject, which names a new object by its kind
// and how many of that kind the page has made) count them as the page counts them, every kind the page numbers among
// them. They kept lists of kinds of their own, with no Cage in them: a copy of a Cage was named "SDF Cage NaN", and a
// second such copy looked for a free name for ever (scripts/cage-release-rules.test.mjs shows it through the slice kit).
// Wrong cure this catches: a Cage added by hand to one test page's own list, the others left without it.
const { GRID_SHAPE_KINDS } = await load('grid-shape');
const PAGES = ['slice-kit.mjs', 'bake-kit.mjs', 'copy-order.test.mjs', 'copy-deformer-order.test.mjs', 'group-kit.mjs'];

test('the count the test pages use is the page\'s own: every kind it numbers, a Cage among them, each at nought', () => {
  const counted = objectNumbers(), kinds = Object.keys(counted);
  assert.ok(GRID_SHAPE_KINDS.every(kind => kinds.includes(kind)) && kinds.includes('sdf-cage') && kinds.includes('sdf-sphere') && kinds.includes('null'), kinds.join(', '));
  assert.ok(Object.values(counted).every(count => count === 0));
  counted['sdf-cage']++;
  assert.equal(objectNumbers()['sdf-cage'], 0, 'each test page counts afresh');
});

test('the test pages that copy and slice take the page\'s own count, and keep no list of kinds of their own', () => {
  const own = PAGES.filter(name => {
    const source = readFileSync(new URL(name, import.meta.url), 'utf8');
    return !source.includes('objectNumbers: objectNumbers()') || /objectNumbers: Object\.fromEntries\(/.test(source) || /\[\s*'sphere',\s*'cube'/.test(source);
  });
  assert.equal(own.length, 0, `counting kinds of their own: ${own.join(', ')}`);
});
