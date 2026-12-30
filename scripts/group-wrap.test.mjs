import test from 'node:test';
import assert from 'node:assert/strict';
import { scenePage, shape, holder, field, holderOf, sceneList, deformers, parentOf, formAt, spread, differing } from './group-kit.mjs';

// Shell, and Create's Lattice, Symmetry, Radial and Scatter over a selection, put it under something new (a Shell
// hollows, a Symmetry mirrors), and Bake SDF stows what it stands in for in a hidden group. A Field or Lattice beside
// the selection goes in with it only when all it bends goes in, so that nothing not selected is hollowed or mirrored;
// otherwise it stays, and the footer names the shape that lost its bend. A Field or Lattice made over shapes in
// different groups would bend none of them: it is refused, and the footer says why.
const ball = (parent = null) => shape('Ball', { position: [-.5, 0, 0], parent });
const cube = (parent = null) => shape('Cube', { kind: 'cube', position: [.8, 0, 0], parent, sdf: { width: .8, height: .8, depth: .8 } });
const lost = 'Ball is no longer bent by Field 1 · Ctrl+Z puts it back';

for (const [command, run, under] of [['Shell', page => page.shell(), 'Shell'], ['Symmetry', page => page.add('symmetry'), 'Symmetry 1']]) {
  test(`${command} over a shape: a Field beside it that bends it alone goes in with it; one that bends another shape too stays, and the footer says so`, () => {
    let b = ball(), c = cube(), bend = field('Field 1', [b]), objects = [b, c, bend], page = scenePage(objects);
    page.select([b]); run(page);
    assert.deepEqual([b, bend, c].map(object => holderOf(object, objects)), [under, under, 'the scene']);
    assert.deepEqual(deformers(b, objects).map(object => object.name), ['Field 1']);
    assert.doesNotMatch(page.reports.at(-1), /no longer bent/);
    b = ball(); c = cube(); bend = field('Field 1', [b, c]); objects = [b, c, bend]; page = scenePage(objects);
    page.select([b]); run(page);
    assert.deepEqual([b, bend, c].map(object => holderOf(object, objects)), [under, 'the scene', 'the scene'], 'nothing not selected goes under it');
    assert.ok(page.reports.at(-1).startsWith(`${command} · ${lost} · `), page.reports.at(-1));
  });
}

test('A Lattice over two shapes: a Field beside them that bends them both goes into the Lattice group with them', () => {
  const b = ball(), c = cube(), bend = field('Field 1', [b, c]), objects = [b, c, bend], page = scenePage(objects);
  page.select([b, c]); page.add('lattice');
  assert.deepEqual([b, c, bend].map(object => holderOf(object, objects)), ['Lattice group', 'Lattice group', 'Lattice group']);
  assert.deepEqual(deformers(b, objects).map(object => object.name), ['Field 1', 'Lattice 1']);
});

test('A Field or Lattice over shapes in different groups is refused: it would bend none of them', () => {
  for (const kind of ['field', 'lattice']) {
    const set = holder('Set'), b = ball(set), c = cube(), objects = [set, b, c], page = scenePage(objects);
    page.select([b, c]); page.add(kind);
    assert.equal(page.reports.at(-1), `A ${kind === 'field' ? 'Field' : 'Lattice'} bends shapes side by side: select shapes in one group, or group them first`);
    assert.equal(objects.length, 3, `${kind}: nothing made`);
  }
});

test('Bake SDF hides what it stands in for in a group of its own: a Field beside it that bends nothing else goes in too; one that bends what stays, stays, and says so', () => {
  let b = ball(), c = cube(), bend = field('Field 1', [b]), objects = [b, c, bend], page = scenePage(objects);
  page.stow([b], 'Ball');
  assert.deepEqual([b, bend, c].map(object => holderOf(object, objects)), ['Ball · originals', 'Ball · originals', 'the scene']);
  assert.deepEqual(deformers(b, objects).map(object => object.name), ['Field 1'], 'shown again, it is bent as it was');
  assert.equal(page.stowSaid(), '');
  b = ball(); c = cube(); bend = field('Field 1', [b, c]); objects = [b, c, bend]; page = scenePage(objects);
  page.stow([b], 'Ball');
  assert.deepEqual([b, bend, c].map(object => holderOf(object, objects)), ['Ball · originals', 'the scene', 'the scene']);
  assert.equal(page.stowSaid(), lost);
});

// What stands beneath a Field or Lattice goes wherever that one goes. So one that bends the selection alone, and holds
// a shape that was not selected, took that shape with it: into the Shell (hollowed), under the Symmetry or Radial
// (repeated), among the Scatter's own, into the Lattice group (bent by the Lattice), into Bake SDF's hidden group (gone
// from view), or with G across groups out of its own group (and out of that group's Shell). Now such a Field or Lattice
// stays where it is, with what it holds, and the footer names the shape that lost its bend. Where all it holds was
// selected too, it comes as before; and G where the selection stands, whose plain new group changes nothing for what
// it holds, takes it along as before.
// Wrong cures these catch, each tried: one that holds anything at all stays, selected or not (a bend is lost that
// could be kept); only a shape straight beneath it counts (one in a group beneath it is taken); it stays for G where
// the selection stands too (a bend lost for nothing).
const above = (object, objects) => { const chain = []; for (let at = parentOf(object, objects); at; at = parentOf(at, objects)) chain.push(at.name); return [...chain, 'the scene'].join(' < '); };
const samples = spread(3000);
const dome = (parent = null) => shape('Dome', { position: [-.5, .9, 0], parent, sdf: { radius: .4 } });
const wraps = [
  ['Shell', page => page.shell(), 'Shell'],
  ['Symmetry', page => page.add('symmetry'), 'Symmetry 1'],
  ['Radial', page => page.add('radial'), 'Radial 1'],
  ['Scatter', page => page.add('scatter'), 'Scatter 1'],
  ['A Lattice over two shapes', page => page.add('lattice'), 'Lattice group'],
  ['Bake SDF', (page, chosen) => page.stow(chosen, 'Form'), 'Form · originals'],
  ['G across groups', page => page.group(), 'Group'],
];
for (const [command, run, wrapper] of wraps) for (const inGroup of [false, true]) {
  test(`${command}: a Field that bends the selection alone and holds a shape that was not selected${inGroup ? ', in a group of its own,' : ''} stays where it is, and the footer names the lost bend`, () => {
    // (G across groups: the ball, its Field and what that holds stand in a Shell group, the dome at the top.)
    const pot = command === 'G across groups' ? holder('Pot', { sdf: { blend: 0, operation: 'shell', wall: .1 } }) : null;
    const b = ball(pot), d = dome(), bend = field('Field 1', pot ? [b] : [b, d], { parent: pot }), inner = inGroup ? holder('Inner', { parent: bend }) : null, c = cube(inner ?? bend);
    const objects = [...pot ? [pot] : [], b, d, bend, ...inner ? [inner] : [], c], page = scenePage(objects);
    const alone = () => formAt(objects, samples, { leftOut: objects.filter(object => object !== c) }), was = above(c, objects), before = alone();
    page.select([b, d]); run(page, [b, d]);
    assert.deepEqual([b, d].map(object => holderOf(object, objects)), [wrapper, wrapper], 'the selection goes as asked');
    assert.equal(above(c, objects), was, 'the cube, not selected, stands where it stood');
    assert.equal(differing(before, alone()), 0, 'samples of the cube alone that changed');
    const said = command === 'Bake SDF' ? page.stowSaid() : page.reports.at(-1);
    assert.ok(said.includes(`${pot ? 'Ball is' : 'Ball and Dome are'} no longer bent by Field 1 · Ctrl+Z puts ${pot ? 'it' : 'them'} back`), said);
  });
}

test('Shell and Symmetry: a Field that bends the selection alone comes in where all it holds was selected too, and nothing loses its bend', () => {
  for (const [command, run, wrapper] of wraps.slice(0, 2)) {
    const b = ball(), bend = field('Field 1', [b]), c = cube(bend), objects = [b, bend, c], page = scenePage(objects);
    page.select([b, c]); run(page);
    assert.deepEqual([holderOf(b, objects), holderOf(bend, objects), above(c, objects).split(' < ').at(-2)], [wrapper, wrapper, wrapper], command);
    assert.deepEqual(deformers(b, objects).map(object => object.name), ['Field 1'], command);
    assert.doesNotMatch(page.reports.at(-1), /no longer bent/, command);
  }
});

test('G where the selection stands: a Field that bends it and holds a shape that was not selected comes into the plain new group with what it holds, and the form is the same', () => {
  const b = ball(), bend = field('Field 1', [b]), c = cube(bend), objects = [b, bend, c], before = formAt(objects, samples), page = scenePage(objects);
  page.select([b]); page.group();
  assert.deepEqual([holderOf(b, objects), holderOf(bend, objects), above(c, objects)], ['Group', 'Group', 'Field 1 < Group < the scene']);
  assert.equal(differing(before, formAt(objects, samples)), 0, 'samples of the form that changed');
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Also in it, so that nothing loses its bend: Field 1 · Alt+G ungroups it');
});

// The status bar is one line, cut short where the window ends: about 200 letters show in a window 1,280 px wide and 215
// in one 1,366 px wide (measured in the page). The words for a bend lost or gained stood after each command's standing
// words, 176 letters of them after Create > Lattice, and so were the words that were cut: "… · Escape returns to the
// lattice · SDF Sphere 1 is no lo". Now they stand right after the command's name, before its standing words, as Bake
// SDF's line says them first.
// Wrong cures these catch, each tried: the words put first after Create > Lattice alone, where it was seen (the other
// four fail); the words put after the first of a line's standing parts (all five fail).
test('Shell and Create say a bend lost or gained right after their name, before their standing words: within the first 100 letters, where no window cuts them', () => {
  for (const [command, run] of wraps.slice(0, 5)) {
    // The line with nothing to say of a bend, then the same command with a Field beside the selection that bends another shape too.
    const said = withField => {
      const b = ball(), d = dome(), c = cube(), objects = [b, d, c, ...withField ? [field('Field 1', [b, c])] : []], page = scenePage(objects);
      page.select([b, d]); run(page);
      return page.reports.at(-1);
    };
    const plain = said(false), name = plain.slice(0, plain.indexOf(' · ')), line = said(true);
    assert.doesNotMatch(plain, /bent by/, command);
    assert.equal(line, `${name} · ${lost} · ${plain.slice(name.length + ' · '.length)}`, command);
    assert.ok(line.indexOf(lost) + lost.length <= 100, `${command}: the words end at letter ${line.indexOf(lost) + lost.length}`);
  }
});

// Several shapes chosen and pulled softly (src/soft-spot.ts) go into one group first, as part of the pull's own edit.
test('a soft pull takes the shapes chosen together: a new group with what bends them, or the group they are all of; put back, all is as it was', () => {
  const kept = objects => JSON.stringify(objects.map(object => [object.uuid, object.userData.parentId ?? null, object.userData.fieldTargets ?? null, object.matrix.elements]));
  let b = ball(), c = cube(), bend = field('Field 1', [b, c]), other = shape('Other', { position: [5, 0, 0] }), objects = [b, c, bend, other], page = scenePage(objects), before = kept(objects);
  page.select([b, c]); let taken = page.gather();
  assert.deepEqual([b, c, bend, other].map(object => holderOf(object, objects)), ['Group', 'Group', 'Group', 'the scene']);
  assert.deepEqual(page.selected().map(object => object.name), ['Group']); assert.match(taken.said, /^Group holds them.* · Also in it, so that nothing loses its bend: Field 1$/);
  assert.deepEqual(deformers(b, objects).map(object => object.name), ['Field 1']);
  assert.equal(page.editing, true); taken.undo(); assert.equal(page.editing, false, 'its edit is ended with it');
  assert.equal(kept(objects), before); assert.deepEqual(page.selected(), [b, c]); assert.equal(page.undoable, false, 'nothing for Undo');
  // Kept: one step of Undo takes the group away.
  page.gather(); page.done(); assert.equal(objects.length, 5); assert.equal(page.undoable, true); page.undo(); assert.equal(kept(objects), before);
  // All that a group holds: that group, with no other made in it; a part of it: a group of their own within it.
  const set = holder('Set'); b = ball(set); c = cube(set); bend = field('Field 1', null, { parent: set }); objects = [set, b, c, bend]; page = scenePage(objects); before = kept(objects);
  page.select([b, c]); taken = page.gather(); assert.equal(objects.length, 4); assert.deepEqual(page.selected(), [set]); taken.undo(); page.done(); assert.deepEqual([kept(objects), page.selected()], [before, [b, c]]);
  const third = shape('Third', { position: [2, 0, 0], parent: set }); objects.push(third); page.select([b, c]); page.gather();
  assert.deepEqual([b, c, third].map(object => holderOf(object, objects)), ['Group', 'Group', 'Set']);
  // A shape held by a Field or a Symmetry beside them is one of the group's that was not chosen: it is not pulled.
  for (const kind of ['field', 'symmetry', 'radial']) {
    const all = holder('Set'), one = ball(all), two = cube(all), beside = kind === 'field' ? field('Beside', [], { parent: all }) : shape('Beside', { kind, parent: all });
    beside.userData.kind = kind;
    const held = shape('Held', { position: [3, 0, 0], parent: beside }), list = [all, one, two, beside, held], where = scenePage(list);
    where.select([one, two]); where.gather();
    assert.deepEqual([where.selected().map(object => object.name), holderOf(held, list), holderOf(beside, list)], [['Group'], 'Beside', 'Set'], kind);
  }
  // A group chosen with what it holds is that group; and Undo after a pull on it brings the choice back.
  page = scenePage(objects); page.select([set, third]); taken = page.gather(); assert.deepEqual(page.selected(), [set]); assert.equal(page.editing, true); taken.undo();
  assert.deepEqual([page.selected(), page.editing, page.undoable], [[set, third], false, false], 'its edit is ended with it, and no step left');
});

// Nobody pressed G here: what a new group would change beside the bends is refused, with the way on.
test('a soft pull regroups nothing that would lose its mirror, its cutter, its Shell or what copies it: it says so, and begins no edit', () => {
  const refused = (objects, chosen, words) => {
    const page = scenePage(objects), before = JSON.stringify(objects.map(object => [object.uuid, object.userData.parentId ?? null]));
    page.select(chosen); const answer = page.gather();
    assert.match(answer.refused ?? `taken: ${answer.said}`, words); assert.equal(JSON.stringify(objects.map(object => [object.uuid, object.userData.parentId ?? null])), before);
    assert.deepEqual([page.selected(), page.editing, page.undoable], [chosen, false, false]);
  };
  const set = holder('Set'), inside = ball(set), out = cube(); refused([set, inside, out], [inside, out], /stand in different groups: press G/);
  const cutter = shape('Cutter', { sdf: { operation: 'subtract' } }), a = ball(), other = shape('Other', { position: [2, 0, 0] });
  refused([a, cutter, other], [a, cutter], /^Cutter cuts all that stands beside it: press G/);
  // With nothing else beside it to cut, it goes in.
  const alone = scenePage([a, cutter]); alone.select([a, cutter]); assert.match(alone.gather().said, /^Group holds them/); alone.done();
  // Nor with what no cutter cuts beside it: a mesh, an empty null, another cutter. (A null that holds a shape is cut.)
  for (const [beside, taken] of [[() => [shape('Suzanne', { kind: 'suzanne' })], true], [() => [holder('Empty')], true], [() => [shape('Second', { sdf: { operation: 'subtract' } })], true],
    [() => { const full = holder('Full'); return [full, shape('Held', { position: [3, 0, 0], parent: full })]; }, false]]) {
    const one = ball(), bite = shape('Cutter', { sdf: { operation: 'subtract' } }), rest = beside();
    if (taken && rest[0].name === 'Suzanne') { rest[0].userData.kind = 'suzanne'; delete rest[0].userData.sdf; }
    const page = scenePage([one, bite, ...rest]); page.select([one, bite]); const answer = page.gather();
    assert.match(answer.refused ?? answer.said, taken ? /^Group holds them/ : /^Cutter cuts all that stands beside it/, rest[0].name);
  }
  const b = ball(), c = cube(), copy = shape('Copy', { kind: 'instance' }); copy.userData.kind = 'instance'; delete copy.userData.sdf; copy.userData.instanceSourceId = null;
  refused([b, c, copy], [b, c], /^Copy copies one of them from beside it/);
});
