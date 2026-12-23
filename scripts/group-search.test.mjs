import assert from 'node:assert/strict';
import test from 'node:test';
import { scenePage, pageCode, shape, holder, field, lattice, formAt, spread, differing, sceneList, sceneRows, isSDF, parentOf, deformers, bendTargets } from './group-kit.mjs';
import { load } from './load-typescript.mjs';

// The Group command (G) over random scenes, through the page's own code (group-kit.mjs), with nothing allowed for noise.
// A scene: up to two groups (plain, a Shell, a cutting group, one inside another or not), two to five shapes, now and
// then a cutter, and (but in the plain scenes) one to three Fields and Lattices anywhere in the list, bending their own
// group or shapes and groups beside them by name, now and then their group too. Then G on some of what stands at one
// level, or now and then on anything anywhere.
//
//   asked      what was not asked for keeps every bend it had, and a cutter not asked for stays where it stood; what
//              was asked for and lost a bend is named in the footer ("Ball is no longer bent by Field 1").
//   kept       where the selection stands at one level, nothing lost a bend and no cutter went into the new group (a
//              shape or group set to Subtract or Intersect cuts all its group holds: in a new group it cuts less), the
//              form is the same at every sample, bit for bit. Samples: 2,000 spread evenly through the scene's box.
//   as before  in a scene with no Field or Lattice, G does what it did before this change (its code kept below as it
//              was): the same Scene list, the same project rows (every object's settings, place in the list and what
//              holds it), the same footer and the same form, to the byte.
//
// Counted apart, never passed over in silence: a selection across groups (G makes its group at the top, taking the
// shapes out of their own groups as it always has: held to "asked" alone, as their groups' cutters and Shells no longer
// reach them); a bend lost and said so (a Field that would bring in a cutter, or one that bends what else stays); a
// cutter asked for and grouped (it cuts less: the owner's own doing); G that does nothing (a Field or Lattice alone that
// stays where it is). Where a bend was lost and said so, how many changed the form, and at how many samples; and for
// each scene judged "kept", G as it was: how many lost a bend then, and how many changed the form.
//
//
// With the pieces of a Slice (the second test): the same scenes, two shapes that add, side by side, marked as the two
// pieces of one Slice, as Slice marks them (main-tools.ts). Marked pieces join with no blend while they stand in the same
// group; a plain group does not count, one with a cutter of its own does (sdf-scope.ts).
//
//   apart      two pieces kept apart before G, neither asked for, are kept apart after it; and where the selection
//              stands at one level and no cutter went into the new group, every two pieces are (a plain group parts
//              nothing).
//
// The other rules hold as they are, "kept" bit for bit among them. (Until it was mended, G on a shape and a cutter took
// in, with a Field beside them, one piece of a Slice without its other side: the two then blended along their cut.)
//
// The test runs a few scenes; GROUP_SEARCH=from-to runs those instead, and prints the counts; GROUP_SEARCH_PIECES=from-to
// the scenes with pieces.

/** G as it was before Fields and Lattices came along (main-arrange.ts, 14 December). */
const BEFORE = `
  function groupSelection() {
    if (isInteracting() || !getSelected().length) return;
    beginEdit();
    const group = groupUnder([...getSelected()]);
    modifiers.update(); selection.select(group); updateObjectCount(); commitEdit();
    const ungroup = keysFor('ungroup-selection')[0];
    report(\`Group · \${group.name} holds the selection\${ungroup ? \` · \${ungroup} ungroups it\` : ''}\`);
  }
`;

const { sdfScopeGroups, sdfPiecesApart } = await load('sdf-scope');

function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CUTTING = new Set(['subtract', 'intersect']);
const cuts = object => CUTTING.has(object.userData.sdf?.operation);
const bends = object => ['field', 'lattice'].includes(object.userData.kind);

/** Scene number `seed` (made anew each call, the same each time, ids and all): `objects`, `chosen` (what G
 * is given), `made` (in words). `plain`: no Field or Lattice. `pieces`: two shapes that add, side by side, are the two
 * pieces of a Slice (drawn from a sequence of their own: the scene is otherwise the one made without them). */
function makeScene(seed, { plain = false, pieces = false } = {}) {
  const random = rng(seed), pick = list => list[Math.floor(random() * list.length)], between = (low, high) => low + random() * (high - low);
  // (Its ids from a sequence of their own: shapes fold in the order of their ids, so a scene made again gives the same
  // form only with the same ones.)
  const ids = rng(seed * 7919 + 13), id = object => { object.uuid = [8, 4, 4, 4, 12].map(n => Array.from({ length: n }, () => Math.floor(ids() * 16).toString(16)).join('')).join('-'); return object; };
  const chance = odds => random() < odds, objects = [], levels = [null], made = [];
  let count = 0;
  const named = word => `${word} ${++count}`, at = level => level?.name ?? 'the top';
  for (let i = Math.floor(random() * 3); i > 0; i--) {
    const kind = pick(['Set', 'Set', 'Set', 'Shell', 'Cutting group']), parent = pick(levels);
    const set = id(holder(named(kind), { parent, sdf: kind === 'Shell' ? { blend: 0, operation: 'shell', wall: .1 } : kind === 'Cutting group' ? { blend: 0, operation: 'subtract' } : undefined }));
    objects.push(set); levels.push(set); made.push(`${set.name} in ${at(parent)}`);
  }
  for (let i = 2 + Math.floor(random() * 4); i > 0; i--) {
    const cutter = chance(.15), cube = chance(.4), parent = pick(levels), size = between(.4, 1);
    const sdf = { blend: cutter ? 0 : between(.05, .3), operation: cutter ? pick(['subtract', 'subtract', 'intersect']) : 'union',
      ...(cube ? { width: size, height: size * between(.6, 1.2), depth: size } : { radius: size * .6 }) };
    const mesh = id(shape(named(cutter ? 'Cutter' : cube ? 'Cube' : 'Ball'), { kind: cube ? 'cube' : 'sphere', parent, sdf,
      position: [between(-1, 1), between(-.7, .7), between(-.5, .5)] }));
    objects.push(mesh); made.push(`${mesh.name} in ${at(parent)}`);
  }
  if (pieces) {
    // (Not in a cutting group: its shapes cut together, and a mark there means nothing.)
    const marks = rng(seed * 104729 + 7), adding = level => objects.filter(object => isSDF(object) && !cuts(object) && parentOf(object, objects) === level);
    const places = levels.filter(level => !(level && cuts(level)) && adding(level).length > 1);
    if (places.length) {
      const some = adding(places[Math.floor(marks() * places.length)]), first = some.splice(Math.floor(marks() * some.length), 1)[0], second = some[Math.floor(marks() * some.length)];
      first.userData.sliceId = second.userData.sliceId = first.uuid; first.userData.sliceFirst = true;
      made.push(`${first.name} and ${second.name} the pieces of a Slice`);
    }
  }
  if (!plain) for (let i = 1 + Math.floor(random() * 3); i > 0; i--) {
    const level = pick(levels), beside = objects.filter(object => parentOf(object, objects) === level && !bends(object));
    let targets = null;
    if (!level || chance(.75)) {
      targets = beside.filter(() => chance(.5));
      if (!targets.length && beside.length) targets.push(pick(beside));
      if (level && chance(.15)) targets.push(level);
    }
    const centre = [between(-1, 1), between(-.6, .6), between(-.4, .4)];
    const bend = id(chance(.5)
      ? field(named('Field'), targets, { parent: level, at: centre, radius: between(.8, 2), translation: [between(-.3, .3), between(-.3, .3), between(-.3, .3)] })
      : lattice(named('Lattice'), targets, { parent: level, at: centre, size: between(2, 3.5), pull: [between(-2.4, 2.4), between(-2.4, 2.4), between(-2.4, 2.4)] }));
    objects.splice(Math.floor(random() * (objects.length + 1)), 0, bend);
    made.push(`${bend.name} in ${at(level)} bending ${targets ? targets.map(target => target.name).join(', ') || 'nothing' : 'its group'}`);
  }
  let chosen;
  if (chance(.15)) chosen = objects.filter(() => chance(.3));
  else {
    const level = pick(levels.filter(set => objects.some(object => parentOf(object, objects) === set)));
    chosen = objects.filter(object => parentOf(object, objects) === level && chance(.4));
  }
  if (!chosen.length) chosen = [pick(objects)];
  made.push(`G on ${chosen.map(object => object.name).join(', ')}`);
  return { objects, chosen, made };
}

const points = spread(2000, [-2, -1.6, -1.4], [2, 1.6, 1.4]);
const shapesOf = objects => objects.filter(isSDF);
/** Which Fields and Lattices bend each shape, in order, by name. */
const bendings = objects => shapesOf(objects).map(mesh => `${mesh.name}: ${deformers(mesh, objects).map(bend => bend.name).join(' ')}`).join('; ');

/** Each two shapes that are pieces of a Slice kept apart, as the form is worked out (sdf-scope.ts). */
function apartPairs(objects) {
  const paths = sdfScopeGroups(shapesOf(objects), objects), solids = shapesOf(objects).filter(mesh => !cuts(mesh)), pairs = [];
  for (let i = 0; i < solids.length; i++) for (let j = i + 1; j < solids.length; j++) if (sdfPiecesApart(paths.get(solids[i]), paths.get(solids[j]))) pairs.push([solids[i], solids[j]]);
  return pairs;
}

/** Scene `seed` grouped by G as it is now, judged; and by G as it was, for the count of bends lost before the change. */
function judge(seed, tally, { pieces = false } = {}) {
  const scene = makeScene(seed, { pieces }), { objects, chosen } = scene;
  const roots = chosen.filter(mesh => !chosen.some(other => other !== mesh && withinOf(other, mesh, objects)));
  const oneLevel = roots.every(mesh => parentOf(mesh, objects) === parentOf(roots[0], objects));
  const within = new Set(objects.filter(object => roots.some(root => root === object || withinOf(root, object, objects))));
  const was = new Map(shapesOf(objects).map(mesh => [mesh, deformers(mesh, objects)])), wasParent = new Map(objects.map(object => [object, parentOf(object, objects)]));
  const before = formAt(objects, points, { resolution: 1 }), count = objects.length, keptApart = apartPairs(objects);
  const page = scenePage(objects);
  page.select(chosen); page.group();
  const footer = page.reports.at(-1) ?? '', made = objects.length > count ? objects.at(-1) : null;
  tally.scenes++; tally.samples += points.length / 3;
  if (!oneLevel) tally.across++;
  if (!made) tally.nothing++;
  const fault = words => tally.faults.push(`scene ${seed} (${scene.made.join('; ')}): ${words} (footer: ${footer})`);
  // The pieces of a Slice: never parted for what was not asked for, and by a plain group never.
  if (keptApart.length) {
    const now = sdfScopeGroups(shapesOf(objects), objects), plainGroup = oneLevel && !(made && objects.some(object => parentOf(object, objects) === made && cuts(object)));
    tally.pieces++;
    for (const [a, b] of keptApart) if ((plainGroup || !within.has(a) && !within.has(b)) && !sdfPiecesApart(now.get(a), now.get(b)))
      fault(`${a.name} and ${b.name}, pieces of a Slice${plainGroup ? '' : ' not asked for'}, are no longer kept apart`);
  }
  // Never changed for what was not asked for: its bends, and, where it is tied to its place, where it stands.
  let lost = 0;
  for (const [mesh, bends] of was) {
    const now = deformers(mesh, objects);
    for (const bend of bends) if (!now.includes(bend)) {
      lost++;
      if (!within.has(mesh)) fault(`${mesh.name}, not grouped, lost the bend of ${bend.name}`);
      else if (!footer.includes(`no longer bent by ${bend.name}`)) fault(`${mesh.name} lost the bend of ${bend.name}, and the footer does not say so`);
    }
  }
  for (const object of objects) if (!within.has(object) && wasParent.has(object) && parentOf(object, objects) !== wasParent.get(object) && (cuts(object) || made && parentOf(object, objects) !== made))
    fault(`${object.name}, not asked for, moved`);
  if (lost) {
    const changed = differing(before, formAt(objects, points, { resolution: 1 }));
    tally.lostSaid++; tally.lostSaidChanged += changed ? 1 : 0; tally.lostSaidSamples += changed;
    return;
  }
  // Nothing lost, at one level, no cutter moved: the form as it was, at every sample.
  const movedCutter = made && objects.some(object => parentOf(object, objects) === made && cuts(object));
  if (!oneLevel || movedCutter) { tally[movedCutter ? 'cutterChosen' : 'acrossKept']++; return; }
  tally.kept++;
  if (made && objects.some(object => parentOf(object, objects) === made && !chosen.includes(object))) tally.broughtIn++;
  const changed = differing(before, formAt(objects, points, { resolution: 1 }));
  if (changed) fault(`${changed} samples of the form changed`);
  // G as it was, on the same scene made again: did it lose a bend, and change the form?
  const old = makeScene(seed, { pieces }), oldPage = scenePage(old.objects, { code: pageCode({ group: BEFORE }) }), oldWas = bendings(old.objects);
  oldPage.select(old.chosen); oldPage.group();
  if (bendings(old.objects) !== oldWas) tally.lostBefore++;
  const oldChanged = differing(before, formAt(old.objects, points, { resolution: 1 }));
  tally.changedBefore += oldChanged ? 1 : 0; tally.changedBeforeSamples += oldChanged;
}
const withinOf = (ancestor, object, objects) => { for (let at = parentOf(object, objects); at; at = parentOf(at, objects)) if (at === ancestor) return true; return false; };

/** A plain scene (no Field, no Lattice) grouped by G as it is and as it was: the same to the byte. */
function judgePlain(seed, tally) {
  const scene = makeScene(seed, { plain: true }), old = makeScene(seed, { plain: true });
  const page = scenePage(scene.objects), oldPage = scenePage(old.objects, { code: pageCode({ group: BEFORE }) });
  page.select(scene.chosen); page.group(); oldPage.select(old.chosen); oldPage.group();
  tally.plain++; tally.plainSamples += points.length / 3;
  const same = sceneList(old.objects) === sceneList(scene.objects) && sceneRows(old.objects) === sceneRows(scene.objects) && oldPage.reports.at(-1) === page.reports.at(-1)
    && differing(formAt(old.objects, points, { resolution: 1 }), formAt(scene.objects, points, { resolution: 1 })) === 0;
  if (!same) tally.faults.push(`plain scene ${seed} (${scene.made.join('; ')}): not as before`);
}

function search(from, to, { pieces = false } = {}) {
  const tally = { scenes: 0, samples: 0, kept: 0, broughtIn: 0, across: 0, acrossKept: 0, nothing: 0, lostSaid: 0, lostSaidChanged: 0, lostSaidSamples: 0,
    cutterChosen: 0, lostBefore: 0, changedBefore: 0, changedBeforeSamples: 0, plain: 0, plainSamples: 0, ...pieces ? { pieces: 0 } : {}, faults: [] };
  for (let seed = from; seed <= to; seed++) { judge(seed, tally, { pieces }); if (!pieces) judgePlain(seed, tally); }
  return tally;
}

const [from, to] = (process.env.GROUP_SEARCH ?? '1-6').split('-').map(Number);
test(`G over random scenes ${from} to ${to}: every bend kept where the selection stands at one level, and plain scenes as before`, () => {
  const tally = search(from, to);
  if (process.env.GROUP_SEARCH) console.log(JSON.stringify({ ...tally, faults: tally.faults.length }), '\n' + tally.faults.slice(0, 20).join('\n'));
  assert.equal(tally.faults.length, 0, tally.faults.slice(0, 3).join('\n'));
  assert.equal(tally.scenes + tally.plain, 2 * (to - from + 1));
});

const [first, last] = (process.env.GROUP_SEARCH_PIECES ?? '1-6').split('-').map(Number);
test(`G over random scenes ${first} to ${last} with the pieces of a Slice in them: no two pieces parted that were not asked for, and none by a plain group`, () => {
  const tally = search(first, last, { pieces: true });
  if (process.env.GROUP_SEARCH_PIECES) console.log(JSON.stringify({ ...tally, faults: tally.faults.length }), '\n' + tally.faults.slice(0, 20).join('\n'));
  assert.equal(tally.faults.length, 0, tally.faults.slice(0, 3).join('\n'));
  assert.equal(tally.scenes, last - first + 1);
  if (!process.env.GROUP_SEARCH_PIECES) assert.ok(tally.pieces > 0, 'some of these scenes hold pieces kept apart');
});
