import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

const { pick, topAngles, childAngles, position, RING } = await load('marking-menu-math');
const { MARKING_MENU } = await load('marking-menu-items');
const { buttonCommands } = await load('commands');
const { ICONS, iconNameFor } = await load('menu-icons');

const at = (angle, radius) => position(angle, radius);
const tops = topAngles(MARKING_MENU.length);

test('categories sit clockwise from straight up', () => {
  assert.equal(MARKING_MENU.length, 8);
  assert.ok(Math.abs(tops[0] + Math.PI / 2) < 1e-12, 'first category straight up');
  const east = at(tops[2], 100);
  assert.ok(east.x > 99 && Math.abs(east.y) < 1e-9, 'third category to the right');
});

test('near the centre nothing is chosen; a short move picks a category', () => {
  assert.deepEqual(pick(MARKING_MENU, 3, -5, null), { top: null, child: null, expanded: null });
  const north = pick(MARKING_MENU, 0, -60, null);
  assert.equal(north.top, 0); assert.equal(north.child, null); assert.equal(north.expanded, null);
  const southWest = at(tops[5], 60);
  assert.equal(pick(MARKING_MENU, southWest.x, southWest.y, null).top, 5);
});

test('moving out through a category grows its items and picks one by direction', () => {
  const kids = MARKING_MENU[0].children.length, angles = childAngles(tops[0], kids);
  // Out through the category first: it grows its items.
  const through = at(tops[0], RING.inner + RING.bubble);
  const grown = pick(MARKING_MENU, through.x, through.y, null);
  assert.equal(grown.expanded, 0, 'Shapes grows its items');
  assert.ok([Math.floor((kids - 1) / 2), Math.ceil((kids - 1) / 2)].includes(grown.child), 'straight on picks a middle item');
  // Then a turn toward the first item picks it.
  const far = at(angles[0], RING.outer);
  const chosen = pick(MARKING_MENU, far.x, far.y, grown.expanded);
  assert.equal(chosen.top, 0);
  assert.equal(chosen.child, 0);
  // A sideways move along the arc stays in the category, picking a neighbour.
  const side = at(angles[kids - 1], RING.outer);
  const next = pick(MARKING_MENU, side.x, side.y, chosen.expanded);
  assert.equal(next.top, 0); assert.equal(next.child, kids - 1);
});

test('items keep growing while the pointer stays out in their fan, and fold back near the centre', () => {
  const kids = MARKING_MENU[3].children.length, angles = childAngles(tops[3], kids);
  const edge = at(angles[kids - 1] + .05, RING.outer);
  // Without the category already open, this direction belongs to a neighbour.
  assert.notEqual(pick(MARKING_MENU, edge.x, edge.y, null).top, 3);
  assert.equal(pick(MARKING_MENU, edge.x, edge.y, 3).top, 3);
  const back = at(tops[3], RING.inner * .5);
  assert.equal(pick(MARKING_MENU, back.x, back.y, 3).expanded, null);
});

test('every item is a known command, at most seven per category', () => {
  const scene = ['undo', 'redo', 'select-all', 'deselect-all', 'rename-selection', 'frame-selection', 'frame-all', 'copy-selection',
    'paste', 'delete-selection', 'emboss', 'contour', 'mesh-master', 'parent-selection', 'unparent-selection'];
  const known = new Set([...scene, ...buttonCommands().map(command => command.id)]);
  const ids = new Set();
  for (const category of MARKING_MENU) {
    assert.ok(category.children.length >= 3 && category.children.length <= 7, category.id);
    for (const item of category.children) {
      assert.ok(known.has(item.command), `${item.command} is a command`);
      assert.ok(!ids.has(item.command), `${item.command} appears once`); ids.add(item.command);
      assert.equal(item.icon, ICONS[iconNameFor(item.command)], `${item.command} draws its own glyph, not initials`);
    }
  }
});
