import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

// What the footer says after P, Shift+P or a Scene list drop, and the undo step each leaves: main.ts's own
// changeParent and the Scene list's reorder callback, cut out of main.ts and run with the real hierarchy.ts and
// history.ts (as tool-undo-steps.test.mjs runs main.ts's code). When nothing changes, the words say why, and
// there is nothing to undo; a real change keeps its words and its one undo step.
const { parentOf, reparent, reorderObject } = await load('hierarchy');
const { createHistory } = await load('history');
const { bendsOf, changedBendsLine } = await load('sdf-deformation');
const mainSource = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
function mainPart(from, to) {
  const start = mainSource.indexOf(from), end = mainSource.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `main.ts still has ${JSON.stringify(from)} before ${JSON.stringify(to)}`);
  return ts.transpileModule(mainSource.slice(start, end), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
}

/** A scene of the named objects, all at the root, with main.ts's changeParent and reorder callback over it. */
function scene(...names) {
  const status = { textContent: '' };
  const objects = names.map(name => { const mesh = new THREE.Mesh(); mesh.name = name; mesh.userData = { parentId: null }; return mesh; });
  const known = new Map(objects.map(mesh => [mesh.uuid, mesh]));
  // Undo over what parenting and a drop change: the order of the objects and their parents.
  const history = createHistory(() => objects.map(mesh => [mesh.uuid, mesh.userData.parentId]), state => {
    objects.splice(0, objects.length, ...state.map(([id, parentId]) => { const mesh = known.get(id); mesh.userData.parentId = parentId; return mesh; }));
  }, state => JSON.stringify(state));
  const dependencies = {
    objects, history, reparent, reorderObject, parentOf, bendsOf, changedBendsLine, keysFor: id => id === 'undo' ? ['Ctrl+Z'] : [], selected: [], isInteracting: () => false,
    modifiers: { update() {} }, outliner: { sync() {} }, commitEdit: () => history.commit(),
    document: { querySelector: selector => { assert.equal(selector, '#status'); return status; } },
  };
  const js = `${mainPart('  function changeParent(', '  function alignWorkplaneGrid')}
    const reorder = ${mainPart('(object, target, before) => {\n    if (isInteracting()) return;', ', { onToggleVisibility')};
    return { changeParent, reorder };`;
  const page = new Function(...Object.keys(dependencies), js)(...Object.values(dependencies));
  const named = Object.fromEntries(objects.map(mesh => [mesh.name, mesh]));
  return {
    ...page, objects, named, history,
    get status() { return status.textContent; },
    get order() { return objects.map(mesh => `${mesh.name}${parentOf(mesh, objects) ? ` (in ${parentOf(mesh, objects).name})` : ''}`).join(', '); },
    /** Undo steps made so far. */
    get steps() { return history.mark(); },
  };
}

test('P and Shift+P that change nothing say why, and leave nothing to undo; a real loop keeps its words', () => {
  const page = scene('Suzanne 1', 'Null 1', 'Box 1');
  const { 'Suzanne 1': suzanne, 'Null 1': null1, 'Box 1': box } = page.named;
  // Shift+P with nothing selected, then with one and with two shapes at the root.
  page.changeParent([], null);
  assert.equal(page.status, 'Parenting unchanged: nothing is selected.');
  page.changeParent([suzanne], null);
  assert.equal(page.status, 'Parenting unchanged: Suzanne 1 has no parent.');
  page.changeParent([suzanne, box], null);
  assert.equal(page.status, 'Parenting unchanged: none of the selected objects has a parent.');
  assert.equal(page.steps, 0, 'nothing to undo');
  // P: a real change keeps today's words and makes one undo step.
  page.changeParent([suzanne], null1);
  assert.equal(page.status, 'Parent: Null 1 · 1 object(s) parented');
  assert.equal(page.steps, 1);
  // P again: already its child.
  page.changeParent([suzanne], null1);
  assert.equal(page.status, 'Parenting unchanged: Suzanne 1 is already a child of Null 1.');
  page.changeParent([box], null1);
  page.changeParent([suzanne, box], null1);
  assert.equal(page.status, 'Parenting unchanged: the other selected objects are already children of Null 1.');
  assert.equal(page.steps, 2, 'only the two real changes made undo steps');
  // A real loop: a group into its own child.
  page.changeParent([null1], suzanne);
  assert.equal(page.status, 'Parenting unchanged: cannot parent an object to itself or its descendants.');
  // Shift+P on one with a parent, and one without: a real change, in today's words.
  page.changeParent([suzanne, null1], null);
  assert.equal(page.status, 'Selection moved to scene root');
  assert.equal(page.order, 'Suzanne 1, Null 1, Box 1 (in Null 1)');
  assert.equal(page.steps, 3);
  page.history.undo();
  assert.equal(page.order, 'Suzanne 1 (in Null 1), Null 1, Box 1 (in Null 1)', 'Undo puts back the last real change');
});

test('a Scene list drop that moves nothing says so, and leaves nothing to undo; a real move keeps its words', () => {
  const page = scene('Suzanne 1', 'Null 1', 'Null 2');
  const { 'Suzanne 1': suzanne, 'Null 1': null1, 'Null 2': null2 } = page.named;
  // Dropped on the bottom edge of the row it already follows, the top edge of the row it already comes before,
  // and in the list's empty space while already the last at the root.
  page.reorder(null1, suzanne, false);
  assert.equal(page.status, 'Nothing moved: Null 1 is already just after Suzanne 1');
  page.reorder(suzanne, null1, true);
  assert.equal(page.status, 'Nothing moved: Suzanne 1 is already just before Null 1');
  page.reorder(null2, null, false);
  assert.equal(page.status, 'Nothing moved: Null 2 is already last at the scene root');
  assert.equal(page.order, 'Suzanne 1, Null 1, Null 2');
  assert.equal(page.steps, 0, 'nothing to undo');
  // Real moves, in today's words, one undo step each.
  page.reorder(null2, suzanne, true);
  assert.equal(page.status, 'Moved Null 2 before Suzanne 1');
  assert.equal(page.order, 'Null 2, Suzanne 1, Null 1');
  page.changeParent([suzanne], null1);
  page.reorder(suzanne, null, false);
  assert.equal(page.status, 'Moved Suzanne 1 to scene root');
  assert.equal(page.order, 'Null 2, Null 1, Suzanne 1');
  assert.equal(page.steps, 3);
});
