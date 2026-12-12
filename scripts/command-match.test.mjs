import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

const { matchCommands } = await load('command-match');
const commands = [
  { label: 'Add SDF Sphere', keywords: 'ball primitive' },
  { label: 'Add SDF Cube', keywords: 'box primitive' },
  { label: 'Move', keywords: 'translate position' },
  { label: 'Remove selection', keywords: 'delete' },
  { label: 'Add Bézier curve', keywords: 'path' },
];

test('command search matches every word across names and aliases regardless of case or accents', () => {
  assert.deepEqual(matchCommands(commands, 'SDF ball'), [commands[0]]);
  assert.deepEqual(matchCommands(commands, '  BEZIER  '), [commands[4]]);
  assert.deepEqual(matchCommands(commands, 'primitive CUBE'), [commands[1]]);
  assert.deepEqual(matchCommands(commands, 'delete'), [commands[3]]);
  assert.deepEqual(matchCommands(commands, 'sphere cylinder'), []);
});

test('command names outrank aliases and word prefixes outrank embedded text', () => {
  assert.deepEqual(matchCommands(commands, 'move'), [commands[2], commands[3]]);
  const choices = [{ label: 'Ball', keywords: 'add' }, { label: 'Shaded' }, { label: 'Add Sphere' }];
  assert.deepEqual(matchCommands(choices, 'ad'), [choices[2], choices[1], choices[0]]);
});

test('an empty command search and tied matches preserve catalog order without mutating it', () => {
  const before = [...commands];
  assert.deepEqual(matchCommands(commands, '   '), before);
  assert.deepEqual(matchCommands(commands, 'primitive'), [commands[0], commands[1]]);
  assert.deepEqual(commands, before);
});

test('renamed commands remain findable using old labels with arrows and slashes', () => {
  const choices = [{ label: 'Convert to SDF', keywords: 'mesh nanovdb' },
    { label: 'Split into Two', keywords: 'sdf slice cut' }];
  assert.deepEqual(matchCommands(choices, 'Mesh → NanoVDB'), [choices[0]]);
  assert.deepEqual(matchCommands(choices, 'SDF Slice / Cut'), [choices[1]]);
});
