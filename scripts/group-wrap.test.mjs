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
const kept = objects => JSON.stringify(objects.map(object => [object.uuid, object.userData.parentId ?? null, object.userData.fieldTargets ?? null, object.matrix.elements]));
const cutter = (name = 'Cutter', { parent = null, position = [-.2, .3, 0], ...sdf } = {}) => shape(name, { position, parent, sdf: { operation: 'subtract', radius: .4, ...sdf } });
const other = (name, parent = null, position = [5, 0, 0]) => shape(name, { position, parent });
const mesh = (name, parent = null) => { const made = shape(name, { parent }); made.userData.kind = 'suzanne'; delete made.userData.sdf; return made; };
/** What `chosen` of `objects` are taken into: the page, what was said or refused, and that putting it back leaves no trace. */
function taken(objects, chosen) {
  const page = scenePage(objects), before = kept(objects);
  page.select(chosen); const answer = page.gather();
  if (answer.refused) assert.deepEqual([kept(objects), page.selected(), page.editing, page.undoable], [before, chosen, false, false], `${answer.refused}: nothing begun`);
  else assert.deepEqual([page.editing, page.began], [true, chosen], 'the edit begins with the choice as it was, which Undo brings back');
  return { page, ...answer, back() { answer.undo(); assert.deepEqual([kept(objects), page.selected(), page.editing, page.undoable], [before, chosen, false, false], 'put back, all is as it was, and no step is left'); } };
}

test('a soft pull takes the shapes chosen together: a new group with what bends them, or the group they are all of; put back, all is as it was', () => {
  let b = ball(), c = cube(), bend = field('Field 1', [b, c]), far = other('Other'), objects = [b, c, bend, far], took = taken(objects, [b, c]);
  assert.deepEqual([b, c, bend, far].map(object => holderOf(object, objects)), ['Group', 'Group', 'Group', 'the scene']);
  assert.deepEqual(took.page.selected().map(object => object.name), ['Group']); assert.equal(took.only, null);
  assert.equal(took.said, 'Group holds them, and bends together · Also in it, so that nothing loses its bend: Field 1');
  assert.deepEqual(deformers(b, objects).map(object => object.name), ['Field 1']);
  took.back();
  // Kept: one step of Undo takes the group away.
  const before = kept(objects); took = taken(objects, [b, c]); took.page.done(); assert.deepEqual([objects.length, took.page.undoable], [5, true]); took.page.undo(); assert.equal(kept(objects), before);
  // All that a group holds: that group, with no other made in it; a part of it: a group of their own within it.
  const set = holder('Set'); b = ball(set); c = cube(set); bend = field('Field 1', null, { parent: set }); objects = [set, b, c, bend];
  took = taken(objects, [b, c]); assert.deepEqual([objects.length, took.page.selected(), took.only], [4, [set], null]); took.back();
  const third = other('Third', set, [2, 0, 0]); objects.push(third); took = taken(objects, [b, c]);
  assert.deepEqual([b, c, third].map(object => holderOf(object, objects)), ['Group', 'Group', 'Set']); took.back();
  // A shape held by a Field or a Symmetry beside them is one of the group's that was not chosen: it is not pulled.
  for (const kind of ['field', 'symmetry', 'radial']) {
    const all = holder('Set'), one = ball(all), two = cube(all), beside = field('Beside', [], { parent: all }); beside.userData.kind = kind;
    const held = other('Held', beside, [3, 0, 0]), list = [all, one, two, beside, held], { page } = taken(list, [one, two]);
    assert.deepEqual([page.selected().map(object => object.name), holderOf(held, list), holderOf(beside, list)], [['Group'], 'Beside', 'Set'], kind);
  }
  // A group chosen with what it holds is that group, and a shape with what stands beneath it that shape; beside another
  // shape chosen, neither is taken without it.
  took = taken(objects, [set, third]); assert.deepEqual([took.page.selected(), took.only], [[set], null]); took.back();
  const body = ball(), ear = other('Ear', body); took = taken([body, ear], [body, ear]); assert.deepEqual(took.page.selected(), [body]); took.back();
  far = other('Other'); objects.push(far); took = taken(objects, [set, third, far]);
  assert.deepEqual([set, third, far].map(object => holderOf(object, objects)), ['Group', 'Set', 'Group']); took.back();
});

// (The review of 30 December: a Field that bends one of the chosen shapes and another brings the other along, and the pull
// bent that too.)
test('a soft pull pulls the shapes that were chosen, not one that only comes along so that nothing loses its bend', () => {
  let b = ball(), c = cube(), d = other('Dome'), bend = field('Field 1', [b, d]), objects = [b, c, d, bend], took = taken(objects, [b, c]);
  assert.deepEqual([[b, c, d, bend].map(object => holderOf(object, objects)), took.only], [['Group', 'Group', 'Group', 'Group'], [b, c]]);
  assert.equal(took.said, 'Group holds them · Also in it, so that nothing loses its bend: Field 1, Dome · Only Ball and Cube are pulled');
  // (The next pull on the same two is the group's still, with no other made in it.)
  took.page.done(); took = taken(objects, [b, c]); assert.deepEqual([took.page.selected().map(object => object.name), took.only, took.said], [['Group'], [b, c], 'Group holds them · Only Ball and Cube are pulled']);
  // So does the shape that such a Field holds, which nobody named.
  const set = holder('Set'); b = ball(set); c = cube(set); bend = field('Field 1', [b, c], { parent: set }); d = other('Dome', bend); objects = [set, b, c, bend, d];
  took = taken(objects, [b, c]); assert.deepEqual([took.page.selected(), took.only], [[set], [b, c]]); took.back();
});

// Nobody pressed G here: what a new group would change beside the bends is refused, with the way on.
test('a soft pull regroups nothing that would lose its bend, its mirror, its cutter, its Shell or what copies it: it says so, and begins no edit', () => {
  // Shapes of different groups, whatever kind of group: the groups are to be chosen (G would take a shape out of the bends it has there).
  // (But a Symmetry, a Radial or a Scatter is never pulled as a whole: there the shapes are to be pulled one by one.)
  const copier = kind => { const made = field('Copier 1', []); made.userData.kind = kind; return made; };
  const holders = { Set: holder('Set'), Shell: holder('Shell', { sdf: { blend: 0, operation: 'shell', wall: .1 } }) };
  for (const kind of ['symmetry', 'radial', 'scatter']) {
    const set = copier(kind), inside = ball(set), out = cube();
    assert.equal(taken([set, inside, out], [inside, out]).refused, 'Copier 1 holds some of the shapes chosen and not the others: pull them one at a time', kind);
  }
  for (const [name, set] of Object.entries(holders)) {
    const inside = ball(set), out = cube(), words = `the shapes chosen stand in different groups: choose ${name} and Cube to pull all they hold together`;
    assert.equal(taken([set, inside, out], [inside, out]).refused, words);
    // (Told by the groups that differ, not by one that holds them all.)
    const all = holder('All'), within = holder('Inner', { parent: all }), deep = ball(within), beside = cube(all); assert.match(taken([all, within, deep, beside], [deep, beside]).refused, /choose Inner and Cube to pull/);
  }
  // A Field that cannot come along, for what it would bring: the shape would jump back to its unbent form.
  const b = ball(), c = cube(), k = cutter(), bend = field('Field 1', [b, k]);
  assert.equal(taken([b, c, k, bend], [b, c]).refused, 'Field 1 bends Ball and cannot come along: it bends Cutter too, which cuts all that stands beside it · G groups them without it');
  // An instance with no source picked copies the first shape beside it: one of the chosen would be missed there, another would not.
  const copy = () => { const made = mesh('Copy'); made.userData.kind = 'instance'; made.userData.instanceSourceId = null; return made; }, one = ball(), two = cube(), first = other('First');
  assert.match(taken([one, two, first, copy()], [one, two]).refused, /^Copy copies one of them from beside it: press G/);
  assert.equal(taken([first, one, two, copy()], [one, two]).refused, undefined, 'it copies First, which stays');
});

// A cutter in a group cuts only there, and a group with a cutter is folded before it joins the rest (src/sdf.ts
// sdfStandsApart): a ball and its cutter go into one where the form stays as it is, sample for sample, and nowhere else.
// (A random search, 30 December: 3,000 scenes, 487 went ahead, and the form changed in none.)
test('a soft pull takes a ball and its cutter together where that changes nothing of the form, and refuses where it would', () => {
  const points = spread(6000, [-1.6, -1.2, -1.2], [3.4, 1.2, 1.2]), near = parent => other('Near', parent, [.25, 0, 0]), far = (parent, position = [2.4, 0, 0]) => other('Far', parent, position);
  const under = (parent, ...rest) => [parent, ball(parent), cutter('Cutter', { parent }), ...rest], beside = (...rest) => [ball(), cutter(), ...rest];
  const held = shapes => { const set = holder('Full'); return [set, ...shapes(set)]; }, hidden = object => { object.userData.hidden = true; return object; };
  const biting = () => holder('Bite', { sdf: { operation: 'subtract', blend: 0 } }), shell = () => holder('Shell', { sdf: { blend: 0, operation: 'shell', wall: .1 } }), mirror = () => { const made = field('Symmetry 1', []); made.userData.kind = 'symmetry'; return made; };
  // (A group of a Body and a Handle, with the ball and its cutter far off in it, and a Saucer outside that both blend with.)
  const numbered = (made, n) => Object.assign(made, { uuid: `0000000${n}-0000-4000-8000-000000000000` });
  const cup = ({ outside = false, second = false, eye = true, over = null, sliced = false }) => {
    const set = holder('Cup', { parent: over }), at = (name, n, position, sdf, parent = set) => numbered(shape(name, { position, parent, sdf: { radius: .5, blend: .25, ...sdf } }), n);
    const list = [...over ? [over] : [], set, at('Body', 1, [2, 0, 0]), at('Handle', 3, [2.55, .1, 0]), at('Ball', 4, [-.6, 0, 0], { radius: .4, blend: .1 }), at('Cutter', 5, [-.7, .3, 0], { operation: 'subtract', radius: .3, blend: .1 })];
    if (outside) list.push(at('Saucer', 2, [2.25, .55, 0], { blend: .4 }, over));
    if (sliced) for (const [name, n, x] of [['Side', 7, 2.3], ['Other side', 8, 2.8]]) { list.push(at(name, n, [x, -.4, 0])); list.at(-1).userData.sliceId = 'a slice'; }
    if (second) { list.push(at('Second', 6, [2, -9, 0], { operation: 'subtract', radius: .3 })); if (!eye) list.at(-1).userData.hidden = true; }
    return list;
  };
  const linked = () => { const one = ball(), copy = mesh('Copy'); copy.userData.kind = 'instance'; copy.userData.instanceSourceId = one.uuid; return [one, cutter(), copy]; };
  for (const [what, objects, goes, changes = !goes] of [
    ['nothing else', beside(), true], ['a mesh', beside(mesh('Suzanne')), true], ['an empty null', beside(holder('Empty')), true], ['a linked copy of the ball', linked(), true],
    ['another ball, out of its reach', beside(far()), true], ['a group that holds one', beside(...held(set => [far(set)])), true], ['a cutter elsewhere', beside(cutter('Second', { position: [2.4, 0, 0] })), true],
    ['a group that cuts elsewhere', beside(...(set => [set, far(set)])(biting())), true],
    ['another ball that it cuts', beside(near()), false], ['a group that holds one it cuts', beside(...held(set => [near(set)])), false], ['one it cuts, hidden', beside(hidden(near())), false, false],
    // (The cut is made with the largest Blend of the form, the other ball's: grouped, with the ball's own.)
    ['a ball that blends with it, clear of the cutter', [ball(), cutter('Cutter', { position: [.15, 0, 0], radius: .25 }), shape('Joined', { position: [-1.5, 0, 0], sdf: { radius: .4, blend: .3 } })], false],
    // (Made first, by its id: grouped, it is made second.)
    ['a cutter that bites it too', beside(Object.assign(cutter('Second', { position: [-.6, .3, .2], blend: .3 }), { uuid: '00000000-0000-4000-8000-000000000000' })), false],
    ['another ball out of reach of one that keeps what is inside it', [ball(), cutter('Cutter', { operation: 'intersect' }), far()], false],
    ['a group, with an empty null', (set => under(set, holder('Empty', { parent: set })))(holder('Set')), true], ['a Symmetry', under(mirror()), true],
    ['a Shell, with an empty null', (set => under(set, holder('Empty', { parent: set })))(shell()), false], ['a shape that holds them', under(other('Body', null, [0, -.4, 0])), false],
    // (Its last cutter gone, a group no longer folds by itself: what stays in it blends with the shape outside in another
    // order. The review of 30 December. With nothing outside, with another cutter staying, or with one form all in it, the
    // form is the same: too much refused there is a wrong version too.)
    ['a group whose others blend with a shape outside', cup({ outside: true }), false], ['the same, under a Symmetry', cup({ outside: true, over: mirror() }), false],
    ['the same, its other cutter hidden', cup({ outside: true, second: true, eye: false }), false], ['a group whose others do, with another cutter that stays', cup({ outside: true, second: true }), true],
    ['a group whose others blend with each other alone', cup({}), true], ['a group whose others are the two sides of a Slice and a shape that blends with them', cup({ sliced: true }), true],
    ['a group that cuts', (set => [...under(set, near(set)), other('Clay', null, [.2, 0, .3])])(biting()), false],
  ]) {
    const was = formAt(objects, points), chosen = objects.filter(object => ['Ball', 'Cutter'].includes(object.name)), took = taken(objects, chosen);
    if (goes) {
      assert.equal(took.refused, undefined, what); assert.equal(differing(was, formAt(objects, points)), 0, `${what}: the form as it was`);
      // (Moved nearer later, what else there is would not be cut: said.)
      assert.equal(took.said.endsWith(' · Cutter cuts only in Group now'), /ball, out|holds one|elsewhere|whose others/.test(what), `${what}: ${took.said}`); continue;
    }
    assert.equal(took.refused, `Cutter cuts all that stands beside it: press G to group them first, if that is what you want`, what);
    took.page.group(); assert.equal(differing(was, formAt(objects, points)) > 0, changes, `${what}: ${changes ? 'G changes the form' : 'nothing to see of it'}`);
  }
});
