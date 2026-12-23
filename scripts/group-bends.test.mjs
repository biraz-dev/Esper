import test from 'node:test';
import assert from 'node:assert/strict';
import { scenePage, shape, holder, field, lattice, formAt, spread, differing, holderOf, sceneList, bendTargets, deformers } from './group-kit.mjs';

// The Group command (G) and the Fields and Lattices that bend what it groups. A Field or a Lattice bends its parent with
// all beneath it, or the shapes beside it that it names (src/sdf-deformation.ts bendTargets). G put the selection into a
// new group, one level down, and left a Field or Lattice beside it outside: it named a shape no longer beside it, bent
// nothing, and the shape sprang back unbent (the random search of sliced pieces met it in 22 scenes through its own
// stand-in for G). Now, as the cut tools do since they were mended (cut-grouping.test.mjs), a Field or Lattice beside
// the selection that bends some of it by name goes into the new group with it, and so does everything else it bends
// there: the form is the same, sample for sample, before and after, and the footer says what else went in. One Undo
// puts everything back as it was.
const points = spread(3000);
const kinds = [['Field', field], ['Lattice', lattice]];

/** `select` grouped with G in the scene of `objects`: the form before and after at the same samples, the page, the new group. */
function grouped(objects, select) {
  const before = formAt(objects, points), page = scenePage(objects);
  page.select(select); page.group();
  return { before, after: formAt(objects, points), page, made: objects.at(-1) };
}

for (const [kind, make] of kinds) {
  test(`G: a ball grouped alone keeps the bend of the ${kind} beside it: the ${kind} goes into the new group with it`, () => {
    const ball = shape('Ball', { position: [-.4, 0, 0] }), bend = make(`${kind} 1`, [ball], { at: [-.4, 0, 0] }), objects = [ball, bend];
    // (There is a bend to keep: bent, the ball reaches a point above its top that it does not reach unbent.)
    const above = new Float32Array([-.4, .72, 0]);
    assert.deepEqual([formAt(objects, above)[0] < 0, formAt([ball], above)[0] < 0], [true, false], `the ${kind} bends the ball`);
    const { before, after, page, made } = grouped(objects, [ball]);
    assert.deepEqual([holderOf(ball, objects), holderOf(bend, objects), holderOf(made, objects)], ['Group', 'Group', 'the scene']);
    assert.deepEqual(bendTargets(bend, objects).map(object => object.name), ['Ball'], `the ${kind} still bends the ball`);
    assert.equal(differing(before, after), 0, 'samples where the form is not what it was');
    assert.equal(page.reports.at(-1), `Group · Group holds the selection · Also in it, so that nothing loses its bend: ${kind} 1 · Alt+G ungroups it`);
    // One Undo: the scene as it was, the form too; Redo: as it was grouped.
    const grouping = objects.map(object => [object.uuid, object.userData.parentId ?? null]);
    page.undo();
    assert.deepEqual(objects.map(object => [object.uuid, object.userData.parentId ?? null]), [[ball.uuid, null], [bend.uuid, null]], 'one Undo: no group, the ball and the bend at the top');
    assert.equal(differing(formAt(objects, points), before), 0, 'one Undo: the form as it was');
    page.redo();
    assert.deepEqual(objects.map(object => [object.uuid, object.userData.parentId ?? null]), grouping);
  });

  test(`G: everything else the ${kind} bends beside the selection goes into the new group too, and stays bent`, () => {
    const ball = shape('Ball', { position: [-.6, 0, 0] }), cube = shape('Cube', { kind: 'cube', position: [.7, 0, 0], sdf: { width: .8, height: .8, depth: .8 } });
    const bend = make(`${kind} 1`, [ball, cube]), loose = shape('Loose', { position: [0, 2, 0] }), objects = [ball, cube, loose, bend];
    const { before, after, page, made } = grouped(objects, [ball]);
    assert.deepEqual([ball, cube, bend, loose, made].map(object => holderOf(object, objects)), ['Group', 'Group', 'Group', 'the scene', 'the scene']);
    assert.deepEqual(bendTargets(bend, objects).map(object => object.name), ['Ball', 'Cube']);
    assert.equal(differing(before, after), 0, 'samples where the form is not what it was');
    assert.equal(page.reports.at(-1), `Group · Group holds the selection · Also in it, so that nothing loses its bend: ${kind} 1, Cube · Alt+G ungroups it`);
  });
}

test('G on the ball and the Field beside it that bends it: all else the Field bends there goes in too', () => {
  const ball = shape('Ball', { position: [-.6, 0, 0] }), cube = shape('Cube', { kind: 'cube', position: [.7, 0, 0], sdf: { width: .8, height: .8, depth: .8 } });
  const bend = field('Field 1', [ball, cube]), objects = [ball, cube, bend];
  const { before, after, page } = grouped(objects, [ball, bend]);
  assert.deepEqual([ball, cube, bend].map(object => holderOf(object, objects)), ['Group', 'Group', 'Group']);
  assert.equal(differing(before, after), 0, 'samples where the form is not what it was');
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Also in it, so that nothing loses its bend: Cube · Alt+G ungroups it');
});

test('G: what comes in brings in what bends it in turn, a Lattice and a Field by name, until nothing more comes', () => {
  // A Lattice bends A and B; a Field bends B and C. Listed before the Lattice, the Field is passed over the first time
  // round (it bends nothing in the group yet), and has to be looked at again once B is in.
  const a = shape('A', { position: [-1.2, 0, 0] }), b = shape('B'), c = shape('C', { position: [1.2, 0, 0] });
  const second = field('Field 1', [b, c], { at: [.6, 0, 0] }), first = lattice('Lattice 1', [a, b], { at: [-.6, 0, 0] }), objects = [a, b, c, second, first];
  const { before, after, page } = grouped(objects, [a]);
  assert.deepEqual([a, b, c, first, second].map(object => holderOf(object, objects)), Array(5).fill('Group'));
  assert.equal(differing(before, after), 0, 'samples where the form is not what it was');
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Also in it, so that nothing loses its bend: Lattice 1, B, Field 1, C · Alt+G ungroups it');
});

test('G inside a group: the new group goes in there with what bends the selection by name, and the rest stays', () => {
  const cup = holder('Cup'), ball = shape('Ball', { position: [-.5, 0, 0], parent: cup }), other = shape('Other', { position: [.8, 0, 0], parent: cup });
  const bend = field('Field 1', [ball], { parent: cup, at: [-.5, 0, 0] }), objects = [cup, ball, other, bend];
  const { before, after, made } = grouped(objects, [ball]);
  assert.deepEqual([ball, bend, made, other].map(object => holderOf(object, objects)), ['Group', 'Group', 'Cup', 'Cup']);
  assert.equal(differing(before, after), 0);
});

test('G: a Field that bends the group the selection is in, as its parent or by name, stays there: it bends the new group too', () => {
  // One that names its parent and the ball as well bends the ball through its parent anyway. Taken into the new group
  // with the ball, it would bend the ball alone, and all else in its group would spring back.
  const cup = holder('Cup'), ball = shape('Ball', { position: [-.5, 0, 0], parent: cup }), other = shape('Other', { position: [.8, 0, 0], parent: cup });
  const whole = field('Field whole', null, { parent: cup, at: [0, .5, 0], translation: [.2, 0, 0] });
  const itself = field('Field itself', [cup, ball], { parent: cup, at: [.2, -.4, 0], translation: [0, 0, .25] }), objects = [cup, ball, other, whole, itself];
  assert.deepEqual(bendTargets(itself, objects).map(object => object.name), ['Cup', 'Ball']);
  const { before, after, page, made } = grouped(objects, [ball]);
  assert.deepEqual([ball, made, other, whole, itself].map(object => holderOf(object, objects)), ['Group', 'Cup', 'Cup', 'Cup', 'Cup']);
  assert.equal(differing(before, after), 0, 'samples where the form is not what it was');
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Alt+G ungroups it');
});

test('G as before where nothing beside the selection bends it by name: the new group holds the selection alone', () => {
  // A Field beside the ball that bends only another shape stays where it is; one inside a group that is grouped goes
  // with it, as it always has.
  const cup = holder('Cup'), ball = shape('Ball', { position: [-.5, 0, 0], parent: cup }), far = shape('Far', { position: [1.6, 0, 0], parent: cup });
  const set = holder('Set', { parent: cup }), inner = shape('Inner', { position: [0, -1.5, 0], parent: set });
  const elsewhere = field('Field far', [far], { parent: cup, at: [1.6, 0, 0] }), own = field('Field own', null, { parent: set, at: [0, -1.5, 0] });
  const objects = [cup, ball, far, elsewhere, set, inner, own];
  const { before, after, made } = grouped(objects, [ball, set]);
  assert.deepEqual([ball, set, made, far, elsewhere, inner, own].map(object => holderOf(object, objects)), ['Group', 'Group', 'Cup', 'Cup', 'Cup', 'Set', 'Set']);
  assert.equal(differing(before, after), 0, 'samples where the form is not what it was');
  // With nothing that bends: the Scene list as G has always made it.
  const a = shape('A'), b = shape('B', { position: [1, 0, 0] }), c = shape('C', { position: [0, 1, 0] }), plain = [a, b, c], page = scenePage(plain);
  page.select([a, c]); page.group();
  assert.equal(sceneList(plain), 'B\nGroup\n  A\n  C');
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Alt+G ungroups it');
});

test('G on a Field alone: what it bends by name goes into the new group with it, and stays bent', () => {
  const ball = shape('Ball', { position: [-.6, 0, 0] }), cube = shape('Cube', { kind: 'cube', position: [.7, 0, 0], sdf: { width: .8, height: .8, depth: .8 } });
  const bend = field('Field 1', [ball, cube]), objects = [ball, cube, bend];
  const { before, after, page } = grouped(objects, [bend]);
  assert.deepEqual([ball, cube, bend].map(object => holderOf(object, objects)), ['Group', 'Group', 'Group']);
  assert.equal(differing(before, after), 0, 'samples where the form is not what it was');
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Also in it, so that nothing loses its bend: Ball, Cube · Alt+G ungroups it');
});

test('G on a Lattice that bends its own group: it stays where it is, G does nothing, and the footer says why', () => {
  const set = holder('Lattice group'), ball = shape('Ball', { position: [-.6, 0, 0], parent: set }), cube = shape('Cube', { kind: 'cube', position: [.7, 0, 0], parent: set, sdf: { width: .8, height: .8, depth: .8 } });
  const bend = lattice('Lattice 1', null, { parent: set }), objects = [set, ball, cube, bend], list = sceneList(objects), page = scenePage(objects);
  page.select([bend]); page.group();
  assert.equal(page.reports.at(-1), 'Group: nothing to group · Lattice 1 stays where it is: it bends all Lattice group holds');
  assert.deepEqual([objects.length, sceneList(objects)], [4, list], 'nothing made, nothing moved');
  page.undo();
  assert.equal(objects.length, 4, 'and no step to undo: the Undo before it had nothing to take back');
});

// A Field that names a shape and a cutter beside it (a shape set to Subtract, or a group set to Subtract: a cutter too)
// cannot bring the cutter in: in the new group it would cut only there, and a ball below that it bites would be whole
// again. The Field stays where it is, and the shape grouped loses its bend.
function bitten(cutting) {
  const ball = shape('Ball', { position: [-.7, 0, 0], sdf: { radius: .5 } }), other = shape('Other', { position: [.7, 0, 0], sdf: { radius: .5 } });
  const d = shape('D', { position: [0, -1.5, 0], sdf: { radius: .5 } });
  const set = cutting === 'group' ? holder('Bite group', { sdf: { operation: 'subtract', blend: 0 } }) : null;
  const bite = shape('Bite', { position: [0, -1.05, 0], parent: set, sdf: { radius: .35, ...set ? {} : { operation: 'subtract', blend: 0 } } });
  const cutter = set ?? bite, bend = field('Field 1', [ball, cutter], { at: [-.3, -.4, 0], radius: 3 });
  return { ball, other, cutter, bend, objects: [ball, other, d, ...new Set([cutter, bite]), bend] };
}
const aboutD = spread(1000, [-.7, -2.1, -.7], [.7, -1.1, .7]);

test('G on a shape whose Field also names a cutter: the Field and the cutter stay, the cutter still cuts all it cut, and the footer names the shape that lost its bend', () => {
  for (const cutting of ['shape', 'group']) {
    const { ball, cutter, bend, objects } = bitten(cutting), before = formAt(objects, aboutD, { leftOut: [ball] }), page = scenePage(objects);
    page.select([ball]); page.group();
    assert.equal(differing(formAt(objects, aboutD, { leftOut: [ball] }), before), 0, `${cutting}: samples about D where the form is not what it was`);
    assert.deepEqual([ball, cutter, bend].map(object => holderOf(object, objects)), ['Group', 'the scene', 'the scene'], cutting);
    assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Ball is no longer bent by Field 1 · Ctrl+Z puts it back · Alt+G ungroups it', cutting);
  }
});

test('G on a Field alone that names a cutter: it stays where it is, G does nothing, and the footer says why', () => {
  for (const cutting of ['shape', 'group']) {
    const { bend, cutter, objects } = bitten(cutting), list = sceneList(objects), page = scenePage(objects);
    page.select([bend]); page.group();
    assert.equal(page.reports.at(-1), `Group: nothing to group · Field 1 stays where it is: it bends ${cutter.name} too, which cuts all that stands beside it`, cutting);
    assert.equal(sceneList(objects), list, cutting);
  }
});

test('G: a Field that would bring in a shape whose other Field names a cutter stays where it is, so that what was not selected keeps every bend', () => {
  // Field 1 bends A and C; Field 2 bends C and the bite. Were Field 1 to come in with A, C would come too, and Field 2
  // could not follow it (the bite would come): C, not selected, would lose Field 2's bend.
  const scene = () => {
    const a = shape('A', { position: [-1.2, 0, 0], sdf: { radius: .45 } }), c = shape('C', { sdf: { radius: .45 } }), d = shape('D', { position: [1.2, -.6, 0], sdf: { radius: .45 } });
    const bite = shape('Bite', { position: [1.2, -.2, 0], sdf: { radius: .3, operation: 'subtract', blend: 0 } });
    const first = field('Field 1', [a, c], { at: [-.6, 0, 0], radius: 1.5 }), second = field('Field 2', [c, bite], { at: [.6, -.1, 0], radius: 2 });
    return { a, c, bite, first, second, objects: [a, c, d, bite, first, second] };
  };
  const { a, c, bite, first, second, objects } = scene(), before = formAt(objects, points, { leftOut: [a] }), page = scenePage(objects);
  page.select([a]); page.group();
  assert.deepEqual([a, c, bite, first, second].map(object => holderOf(object, objects)), ['Group', 'the scene', 'the scene', 'the scene', 'the scene']);
  assert.deepEqual(deformers(c, objects).map(object => object.name), ['Field 1', 'Field 2'], 'C, not selected, keeps both its bends');
  assert.equal(differing(formAt(objects, points, { leftOut: [a] }), before), 0, 'samples where the form, A aside, is not what it was');
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · A is no longer bent by Field 1 · Ctrl+Z puts it back · Alt+G ungroups it');
  // The Field alone: G does nothing, and says why.
  const alone = scene(), list = sceneList(alone.objects), again = scenePage(alone.objects);
  again.select([alone.first]); again.group();
  assert.equal(again.reports.at(-1), 'Group: nothing to group · Field 1 stays where it is: it would bring Bite along, which cuts all that stands beside it');
  assert.equal(sceneList(alone.objects), list);
});

test('G on a Field and a ball: another Field that bends the ball does not bring in what the first one, which has to stay, bends too', () => {
  // Field 1 bends Cube and the ball; Field 2, selected with the ball, bends them and the bite too, so it stays. Looked
  // at first, Field 1 would come in with Cube while Field 2 still counted as going; Field 2 then stayed, and Cube, not
  // selected, lost its bend (the random search, scene 222). A Field or Lattice selected counts as staying until it is
  // known to go.
  const cube = shape('Cube', { kind: 'cube', position: [.9, 0, 0], sdf: { width: .7, height: .7, depth: .7 } }), ball = shape('Ball', { position: [-.8, 0, 0], sdf: { radius: .45 } });
  const bite = shape('Bite', { position: [.9, .45, 0], sdf: { radius: .3, operation: 'subtract', blend: 0 } });
  const first = field('Field 1', [cube, ball], { at: [0, 0, 0], radius: 2 }), second = field('Field 2', [cube, bite, ball], { at: [.4, .3, 0], radius: 2, translation: [0, 0, .25] });
  const objects = [cube, bite, ball, first, second], before = formAt(objects, points, { leftOut: [ball] }), page = scenePage(objects);
  page.select([second, ball]); page.group();
  assert.deepEqual([ball, cube, bite, first, second].map(object => holderOf(object, objects)), ['Group', 'the scene', 'the scene', 'the scene', 'the scene']);
  assert.deepEqual(deformers(cube, objects).map(object => object.name), ['Field 1', 'Field 2'], 'Cube, not selected, keeps both its bends');
  assert.equal(differing(formAt(objects, points, { leftOut: [ball] }), before), 0, 'samples where the form, the ball aside, is not what it was');
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Field 2 stays where it is: it bends Bite too, which cuts all that stands beside it'
    + ' · Ball is no longer bent by Field 1 · Ball is no longer bent by Field 2 · Ctrl+Z puts them back · Alt+G ungroups it');
});

test('G across groups: a Field beside a shape in its group goes with it where it bends nothing else; where it does, it stays, and the footer names the shape that lost its bend', () => {
  const set = holder('Set'), ball = shape('Ball', { position: [-.5, 0, 0], parent: set }), cube = shape('Cube', { kind: 'cube', position: [.8, 0, 0], sdf: { width: .8, height: .8, depth: .8 } });
  const bend = field('Field 1', [ball], { parent: set, at: [-.5, 0, 0] }), objects = [set, ball, bend, cube];
  const { before, after, page } = grouped(objects, [ball, cube]);
  assert.deepEqual([ball, cube, bend, set].map(object => holderOf(object, objects)), ['Group', 'Group', 'Group', 'the scene']);
  assert.equal(differing(before, after), 0, 'samples where the form is not what it was');
  assert.equal(page.reports.at(-1), 'Group · Group holds the selection · Also in it, so that nothing loses its bend: Field 1 · Alt+G ungroups it');
  // It bends another shape in its group, which is not grouped: it stays with that one.
  const set2 = holder('Set'), ball2 = shape('Ball', { position: [-.5, 0, 0], parent: set2 }), other = shape('Other', { position: [-.5, 1.4, 0], parent: set2 });
  const cube2 = shape('Cube', { kind: 'cube', position: [.8, 0, 0], sdf: { width: .8, height: .8, depth: .8 } }), bend2 = field('Field 1', [ball2, other], { parent: set2, at: [-.5, .7, 0] });
  const objects2 = [set2, ball2, other, bend2, cube2], page2 = scenePage(objects2);
  page2.select([ball2, cube2]); page2.group();
  assert.deepEqual([ball2, cube2, bend2, other].map(object => holderOf(object, objects2)), ['Group', 'Group', 'Set', 'Set']);
  assert.deepEqual(deformers(other, objects2).map(object => object.name), ['Field 1'], 'the shape left in its group keeps its bend');
  assert.equal(page2.reports.at(-1), 'Group · Group holds the selection · Ball is no longer bent by Field 1 · Ctrl+Z puts it back · Alt+G ungroups it');
});

// Why a chosen Field or Lattice stays, in words that name the right thing. The usual Lattice, made over one shape,
// stands beneath that shape and bends it: G on it said "it bends all Ball holds", of a ball that holds nothing but the
// Lattice. And a Field whose one aim is a cutter was said to bend the cutter "too". Now: "it bends Ball" where it
// stands beneath a shape ("Ball and all it holds" where the shape holds another; "all Set holds" where it stands in a
// group, as before), and "too" only where it bends something else as well.
// Wrong cures these two catch, each tried: "it bends X" of a group as well; "too" never said; "too" said whenever the
// Field names more than one thing, bent or not.
const saidByG = (objects, select) => { const page = scenePage(objects); page.select(select); page.group(); return page.reports.at(-1); };
const smallBall = () => shape('Ball', { position: [-.7, 0, 0], sdf: { radius: .5 } });

test('G on a Field or Lattice that bends what it stands beneath says what that is: the shape, the shape and all it holds, or all its group holds', () => {
  for (const [kind, make] of kinds) {
    // The usual Lattice beneath one shape; a Field beneath a shape likewise.
    const b = smallBall(), bend = make(`${kind} 1`, null, { parent: b });
    assert.equal(saidByG([b, bend], [bend]), `Group: nothing to group · ${kind} 1 stays where it is: it bends Ball`);
    // A shape that holds another shape as well: both are bent, and both are said.
    const top = smallBall(), beneath = shape('Knob', { position: [-.7, .6, 0], parent: top, sdf: { radius: .2 } }), over = make(`${kind} 1`, null, { parent: top });
    assert.equal(saidByG([top, beneath, over], [over]), `Group: nothing to group · ${kind} 1 stays where it is: it bends Ball and all it holds`);
    // In a group it bends all the group holds, as before.
    const set = holder('Set'), inSet = smallBall(), whole = make(`${kind} 1`, null, { parent: set });
    inSet.userData.parentId = set.uuid;
    assert.equal(saidByG([set, inSet, whole], [whole]), `Group: nothing to group · ${kind} 1 stays where it is: it bends all Set holds`);
  }
});

test('G on a Field that stays says "too" only where the Field bends something else as well', () => {
  const cutter = () => shape('Cutter 1', { position: [0, -1.05, 0], sdf: { radius: .35, operation: 'subtract', blend: 0 } });
  // A cutter is all the Field bends: no "too". With a ball as well: "too", as before.
  let b = smallBall(), k = cutter(), bend = field('Field 1', [k]);
  assert.equal(saidByG([b, k, bend], [bend]), 'Group: nothing to group · Field 1 stays where it is: it bends Cutter 1, which cuts all that stands beside it');
  b = smallBall(); k = cutter(); bend = field('Field 1', [b, k]);
  assert.equal(saidByG([b, k, bend], [bend]), 'Group: nothing to group · Field 1 stays where it is: it bends Cutter 1 too, which cuts all that stands beside it');
  // A name it keeps for a shape that stands elsewhere is not something it bends: no "too" for it.
  const set = holder('Set'), away = shape('Away', { position: [.9, 0, 0], parent: set });
  b = smallBall(); k = cutter(); bend = field('Field 1', [k, away]);
  assert.equal(saidByG([b, k, set, away, bend], [bend]), 'Group: nothing to group · Field 1 stays where it is: it bends Cutter 1, which cuts all that stands beside it');
  // Across groups: a chosen Field that bends only what stays, and one that bends a chosen shape as well.
  for (const both of [false, true]) {
    const group = holder('Set'), d = shape('Dome', { position: [.9, .9, 0], parent: group, sdf: { radius: .4 } }), c = shape('Cube', { kind: 'cube', position: [.8, 0, 0], sdf: { width: .8, height: .8, depth: .8 } });
    const a = smallBall(), over = field('Field 1', both ? [a, c] : [c]), objects = [group, d, c, a, over];
    assert.equal(saidByG(objects, both ? [over, d, a] : [over, d]), `Group · Group holds the selection · Field 1 stays where it is: it bends Cube${both ? ' too' : ''}`
      + `${both ? ' · Ball is no longer bent by Field 1 · Ctrl+Z puts it back' : ''} · Alt+G ungroups it`);
  }
});
