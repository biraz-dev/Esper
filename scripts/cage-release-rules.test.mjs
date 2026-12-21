import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { page, sphere, group, sliceModule } from './slice-kit.mjs';
import { enlarged } from './slice-export-kit.mjs';
import { bakery, formAt } from './bake-kit.mjs';

// A Cage meets the Slice release's rules (docs/cage-in-esper.md; the release: docs/slice-pieces-apart.md). A Cage takes
// no part until its grid has come (cage-volumes.ts), and the release added refusals that count hidden shapes: a cut or
// Slice that would reach a shape not on show, a bake that would hide a cutter cutting a shape left out, and the fillet a
// bake may grow with a neighbour. A Cage on show whose form is still being made is not hidden, and is never said to be,
// nor is anyone told to show it. The pick: say plainly that its form is still being made, and do nothing, where a
// command acts at once on a press (the cut tools and the Slice command): what such a cut would reach of it nobody can
// tell until its grid has come, and holding the press until then would land the cut on a scene the owner may have
// changed meanwhile. A moment later the same cut works. The commands that wait for the Cages' grids already (Export STL,
// Mesh Master, the Hollower and Bake SDF) go on waiting, for the Cages that go into what they write (stage 1c:
// scripts/cage-taking-part.test.mjs): after the wait, a Cage left without a form is one whose form could not be made,
// which takes no part, is left out and said so, by name ("Cage 1 was left out: its form could not be made"), and stops
// nothing, for it has no form to keep a cut in nor a fillet to grow. A Cage whose eye is closed is hidden as any shape
// is; one whose grid has never been made has no box yet, so a bake's cutter may cut it: said as "may".
//
// Wrong cures tried, each failing a test here: the words alone changed, the cut and the bake still refused ("which is
// still being made" for a Cage whose form could not be made); every Cage with no grid stopping a cut, those whose form
// could not be made and those hidden by their eye included (a cut is then refused for good); only a Cage selected, or
// only with nothing selected, stopping it (a Cage beneath the one shape cut is cut once it comes, unseen); a Cage whose
// form could not be made left out of the bake's cuts but named in its fillet note; every Cage left out of the bake's
// rules, made ones and hidden ones too (a cut a hidden cutter would have made, lost unsaid).
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageWaiting, cageBounds, cageHelperTrouble } = await load('cage-volumes');
const { applyObjectVisibility, isObjectVisible, isolateSelection, isolateRefusal } = await load('object-visibility');
const { captureSceneObjects, restoreSceneObject } = await load('scene-state');
const { encodeProject, decodeProject } = await load('project');
const { createLocatorGeometry, isLocator } = await load('locator');
const { isCage } = await load('grid-shape');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());

/** The cage helper: never answering (each Cage's form still being made), refusing every cage (as the engine refuses one
 * that would fold over: kept for good), or making them. */
const makers = {
  coming: { build: () => new Promise(() => {}) },
  refusing: { build: () => { throw new Error('This cell would fold over.'); } },
  making: builder,
};
/** Each Cage's grid forgotten, and made from now on by `maker`. */
const helper = maker => { clearCageGrids(); setCageGridMaker(makers[maker]); };
/** Each Cage's grid forgotten, and the cage helper failing from now on (its trouble, not the cage's: cage-volumes.ts),
 * and what a bake says of a Cage it left out for that. */
const troubled = () => { clearCageGrids(); setCageGridMaker({ build: () => { throw cageHelperTrouble('The cage helper stopped.'); } }); };
const TROUBLE = 'Cage 1 was left out: its form could not be made (The cage helper stopped.)';
/** A Cage named `name` at `at`, Blend 0: the Rounded box unless `record` is given, its own eye open unless `hidden`. */
function cage(name, at = [0, 0, 0], { hidden = false, parent = null, record = cageForm('box') } = {}) {
  const mesh = newCageMesh(record, new THREE.MeshMatcapMaterial(), 'white');
  mesh.userData.parentId = parent?.uuid ?? null; mesh.userData.sdf.blend = 0;
  if (hidden) mesh.userData.hidden = true;
  mesh.name = name; mesh.position.fromArray(at); mesh.updateMatrixWorld();
  return mesh;
}
const said = reports => reports.join('\n');
/** A Line straight down through Ball, a little right of its middle, or `across` from one point to another (`slice`: with
 * Slice on), what it said, and how many objects it made. */
function cutDown(objects, { slice = false, selected = [], across = [[.1, 2], [.1, -2]] } = {}) {
  applyObjectVisibility(objects);
  const tools = page(objects, { slice }), count = objects.length;
  tools.selection.select(selected);
  tools.cut(tools.pixel(...across[0]), tools.pixel(...across[1]));
  return { line: tools.reports.at(-1), made: objects.length - count, all: said(tools.reports) };
}

test('a cut or Slice where a Cage\'s form is still being made says so and does nothing; never that it is hidden', async () => {
  const wrong = [];
  for (const slice of [false, true]) {
    const refused = `${slice ? 'Slice · Not sliced' : 'Line cut · Not cut'}: Cage 1's form is still being made · ${slice ? 'Slice' : 'Cut'} again in a moment`;
    const scenes = {
      // Nothing selected: the cut takes what it reaches of all that is shown, and what it would reach of the Cage
      // nobody can tell.
      'nothing selected, the Cage beside Ball': () => { const ball = sphere(0, 'Ball'); return { objects: [ball, cage('Cage 1', [2.5, 0, 0])] }; },
      // Selected, with Ball: the cut is the selection's.
      'the Cage selected with Ball': () => { const ball = sphere(0, 'Ball'), c = cage('Cage 1', [2.5, 0, 0]); return { objects: [ball, c], selected: [ball, c] }; },
      // Ball alone selected, the Cage beneath it: Ball's cutter goes beneath Ball, and would cut the Cage once it comes.
      'the Cage beneath Ball, Ball selected': () => { const ball = sphere(0, 'Ball'); return { objects: [ball, cage('Cage 1', [.5, 0, 0], { parent: ball })], selected: [ball] }; },
      // Ball in Pot with the Cage, and Far beside Pot, selected, a Line across both: Pot is taken whole into the new
      // group with the cutter, the Cage with it, not selected.
      'the Cage in a group taken whole': () => {
        const ball = sphere(0, 'Ball'), far = sphere(2.4, 'Far', .6), c = cage('Cage 1', [.5, 0, 0]);
        return { objects: [group('Pot', [ball, c]), ball, c, far], selected: [ball, far], across: [[-3, .1], [4, .1]] };
      },
    };
    helper('coming');
    for (const [name, make] of Object.entries(scenes)) {
      const { objects, selected = [], across } = make(), done = cutDown(objects, { slice, selected, across });
      if (done.line !== refused || done.made !== 0 || /hidden|Show/.test(done.all)) wrong.push(`${slice ? 'Slice' : 'cut'}, ${name}: ${done.all} (${done.made} made)`);
    }
    // The Cage not where the cutter will cut, Ball alone selected: the cut is Ball's, and goes ahead.
    {
      const ball = sphere(0, 'Ball'), done = cutDown([ball, cage('Cage 1', [2.5, 0, 0])], { slice, selected: [ball] });
      if (!done.made || /Cage 1|hidden|Show/.test(done.all)) wrong.push(`${slice ? 'Slice' : 'cut'}, the Cage away from Ball's cut: ${done.all}`);
    }
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

test('a Cage whose form could not be made, or whose eye is closed, takes no part in a cut, and stops none', async () => {
  const wrong = [];
  for (const slice of [false, true]) {
    for (const [how, setUp] of [['could not be made', async objects => { helper('refusing'); await cagesSettled(objects); }], ['hidden', async () => { helper('coming'); }]]) {
      const ball = sphere(0, 'Ball'), c = cage('Cage 1', [.5, 0, 0], { hidden: how === 'hidden' });
      const objects = [ball, c];
      await setUp(objects);
      const done = cutDown(objects, { slice });
      if (!done.made || /Cage 1|Show/.test(done.all)) wrong.push(`${slice ? 'Slice' : 'cut'}, a Cage whose form ${how}: ${done.all}`);
    }
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// A Cage hidden by its eye whose grid has not been made yet (its grid is asked for all the same, as each Cage's is) has
// no box, so whether the cutter, going where it will cut (beneath the shape cut, or into a group taken whole), would
// reach it nobody can tell. The cut went ahead, and shown again, the Cage was found cut (or a Slice had copied it into
// both pieces). Then it stopped the cut as one the cut "may reach", to be shown or taken out of the group, though the
// same cut went ahead a moment later, once the grid the look had asked for came (the review of 20 December). Now it
// stops the cut as a Cage on show still being made stops it: said so, to be cut again in a moment (or later, where the
// cage helper could not make its form just now), and before anything else that stops the cut, which is then said all at
// once, the Cage judged by its box (said beside a hidden Knob the cut reaches, the line ran to 213 characters, the advice
// past the footer). Away from where the cutter goes (at the scene's root, the test above) it stops nothing; nor does one
// whose form could not be made, which takes no part, as a hidden shape takes none; one whose grid has come is judged by
// its box, as any hidden shape is.
// Wrong cures this catches: such a Cage left out of the cut's rules (the cut goes ahead); still said to be one the cut
// may reach, to be shown; "in a moment" where the cage helper could not make it; the Knob said first; one whose form
// could not be made stopping the cut too; only with a selection; only beneath the one shape cut, not in a group taken
// whole.
test('a hidden Cage whose form has not been made yet, where a cut\'s cutter will go, stops the cut until its form has come, and says so', async () => {
  const wrong = [];
  const scenes = {
    'beneath Ball, Ball selected': () => { const ball = sphere(0, 'Ball'); return { objects: [ball, cage('Cage 1', [.5, 0, 0], { hidden: true, parent: ball })], selected: [ball] }; },
    'beneath Ball, nothing selected': () => { const ball = sphere(0, 'Ball'); return { objects: [ball, cage('Cage 1', [.5, 0, 0], { hidden: true, parent: ball })] }; },
    // Ball in Pot with the Cage, and Far beside Pot, selected, a Line across both: Pot is taken whole.
    'in Pot, taken whole': () => {
      const ball = sphere(0, 'Ball'), far = sphere(2.4, 'Far', .6), c = cage('Cage 1', [.5, 0, 0], { hidden: true });
      return { objects: [group('Pot', [ball, c]), ball, c, far], selected: [ball, far], across: [[-3, .1], [4, .1]] };
    },
    // Beside Knob, hidden beneath Ball where the cutter goes.
    'beneath Ball with a hidden Knob the cut reaches, Ball selected': () => {
      const ball = sphere(0, 'Ball'), knob = sphere(.5, 'Knob', .3);
      knob.userData.parentId = ball.uuid; knob.userData.hidden = true;
      return { objects: [ball, knob, cage('Cage 1', [-2.5, 0, 0], { hidden: true, parent: ball })], selected: [ball] };
    },
  };
  for (const slice of [false, true]) {
    const not = slice ? 'Slice · Not sliced' : 'Line cut · Not cut', again = slice ? 'Slice again' : 'Cut again', named = slice ? 'Slice' : 'cut';
    helper('coming');
    for (const [name, make] of Object.entries(scenes)) {
      const { objects, selected = [], across } = make(), done = cutDown(objects, { slice, selected, across });
      if (done.line !== `${not}: Cage 1's form is still being made · ${again} in a moment` || done.made !== 0) wrong.push(`${named}, ${name}: ${done.all} (${done.made} made)`);
    }
    // The cage helper could not make it just now: said so, and no moment promised.
    troubled();
    {
      const ball = sphere(0, 'Ball'), c = cage('Cage 1', [.5, 0, 0], { hidden: true, parent: ball }), objects = [ball, c];
      await cagesSettled([c]);
      const done = cutDown(objects, { slice, selected: [ball] });
      if (done.line !== `${not}: the cage helper could not make Cage 1's form just now · ${again} later` || done.made !== 0) wrong.push(`${named}, the helper in trouble: ${done.all} (${done.made} made)`);
    }
    // Its form could not be made: it takes no part, and stops nothing.
    helper('refusing');
    {
      const ball = sphere(0, 'Ball'), c = cage('Cage 1', [.5, 0, 0], { hidden: true, parent: ball }), objects = [ball, c];
      await cagesSettled([c]);
      const done = cutDown(objects, { slice, selected: [ball] });
      if (!done.made || /Cage 1|Show/.test(done.all)) wrong.push(`${named}, one whose form could not be made: ${done.all}`);
    }
    // Its grid made: judged by its box, as any hidden shape is (a Rounded box a 25th of its size, beneath Ball).
    helper('making');
    for (const [x, reached] of [[-2.5, false], [.4, true]]) {
      const ball = sphere(0, 'Ball'), c = cage('Cage 1', [x, 0, 0], { hidden: true, parent: ball }), objects = [ball, c];
      c.scale.setScalar(1 / 25); c.updateMatrixWorld();
      await cagesSettled([c]);
      const box = cageBounds(c).applyMatrix4(c.matrixWorld);
      assert.ok(reached ? box.min.x < .1 && box.max.x > .1 : box.max.x < .1, `the Cage ${reached ? 'across the line' : 'on the side the cut keeps'}: ${box.min.x} to ${box.max.x}`);
      const done = cutDown(objects, { slice, selected: [ball] });
      if (reached ? done.line !== `${not}: it would reach Cage 1 too, which is hidden in Ball · Show it, or take it out of Ball, and ${again.toLowerCase()}` : !done.made || /Cage 1|Show/.test(done.all))
        wrong.push(`${named}, one whose grid has come, ${reached ? 'across the line' : 'away from it'}: ${done.all}`);
    }
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// With nothing to cut but a Cage with no form (alone, or selected alone with Ball beside it), the cut tools said there
// was no solid: "Add an SDF solid, or convert your mesh to an SDF volume first". Now the page says why (main-tools.ts;
// the cut tool says it in place of those words: scripts/screen-cut-tool.test.mjs). With a solid to cut, or none shown,
// as before.
test('a cut tool with only Cages with no form to cut says why, not that there is no solid', async () => {
  const why = (objects, selected = []) => {
    applyObjectVisibility(objects);
    const tools = page(objects, { slice: false }), handed = tools.handed();
    tools.selection.select(selected);
    return handed.getBounds().isEmpty() ? handed.whyEmpty?.() ?? 'no solid' : 'a solid';
  };
  helper('coming');
  {
    const ball = sphere(0, 'Ball'), c = cage('Cage 1', [2.5, 0, 0]), d = cage('Cage 2', [-2.5, 0, 0]);
    assert.equal(why([c]), 'Cage 1\'s form is still being made · Try again in a moment');
    assert.equal(why([ball, c], [c]), 'Cage 1\'s form is still being made · Try again in a moment', 'selected alone, Ball beside it');
    assert.equal(why([c, d]), 'The forms of Cage 1 and Cage 2 are still being made · Try again in a moment');
    assert.equal(why([ball, c]), 'a solid', 'Ball to cut');
    assert.equal(why([cage('Cage 3', [0, 0, 0], { hidden: true })]), 'no solid', 'hidden, as any shape');
  }
  helper('refusing');
  {
    const ball = sphere(0, 'Ball'), c = cage('Cage 1', [2.5, 0, 0]);
    await cagesSettled([c]);
    assert.equal(why([c]), 'Cage 1\'s form could not be made, and a shape with no form takes no part');
    assert.equal(why([ball, c], [c]), 'Cage 1\'s form could not be made, and a shape with no form takes no part');
  }
});

test('the Slice command says plainly that a Cage\'s form is still being made, or could not be made: never that it is hidden', async () => {
  const { sliceRefusal, sliceLeftOut } = sliceModule;
  const cutter = () => { const mesh = sphere(.5, 'Cutter', .5); mesh.userData.sdf.operation = 'subtract'; return mesh; };
  helper('coming');
  {
    const ball = sphere(0, 'Ball'), c = cage('Cage 1', [2.5, 0, 0]), cut = cutter(), objects = [ball, c, cut];
    const again = 'Cage 1\'s form is still being made · Slice again in a moment';
    assert.equal(sliceRefusal([ball, c], objects), again, 'the Cage as the cutter');
    assert.equal(sliceRefusal([c, cut], objects), again, 'the Cage the shape sliced');
    assert.equal(sliceRefusal([ball, c, cut], objects), again, 'the Cage among the shapes sliced');
    assert.equal(sliceRefusal([cut], objects), again, 'the cutter alone, which slices every other shape');
    assert.ok(cageWaiting(c));
  }
  // A Cage set to Subtract whose form is still being made, not selected, where its cut would reach a shape sliced (at the
  // scene's root, as Ball is): the Slice bakes its pieces now, and baked them without its cut (the review measured 17%
  // of the outside piece kept that it cuts away). Said, as a Cage sliced is. One whose cut reaches no shape sliced
  // (beneath Other), or one that adds, stops nothing; one that adds held in a null set to Subtract cuts. (Wrong cures this
  // catches: only the Cages selected looked at, as before; every Cage still being made stopping the Slice, wherever it
  // cuts; one that adds counted as a cut; one held in a null set to Subtract judged by its own setting.)
  {
    const ball = sphere(0, 'Ball'), other = sphere(5, 'Other'), c = cage('Cage 1', [.5, 0, 0]), cut = cutter(), objects = [ball, other, c, cut];
    const again = 'Cage 1\'s form is still being made · Slice again in a moment';
    c.userData.sdf.operation = 'subtract';
    assert.equal(sliceRefusal([ball, cut], objects), again, 'a Cage that cuts Ball');
    assert.equal(sliceRefusal([cut], objects), again, 'the cutter alone: it slices Ball too');
    c.userData.parentId = other.uuid;
    assert.equal(sliceRefusal([ball, cut], objects), null, 'beneath Other, it cuts only Other');
    c.userData.parentId = null; c.userData.sdf.operation = 'union';
    assert.equal(sliceRefusal([ball, cut], objects), null, 'one that adds, not sliced');
    // Held in a null set to Subtract at the scene's root, a Cage set to Add cuts with it, everywhere.
    const knife = new THREE.Mesh(); knife.name = 'Knife'; knife.userData = { kind: 'null', sdf: { operation: 'subtract', blend: 0 }, parentId: null };
    c.userData.parentId = knife.uuid;
    assert.equal(sliceRefusal([ball, cut], [...objects, knife]), again, 'held in a null set to Subtract');
  }
  helper('refusing');
  {
    const ball = sphere(0, 'Ball'), c = cage('Cage 1', [2.5, 0, 0]), cut = cutter(), objects = [ball, c, cut];
    await cagesSettled(objects);
    assert.equal(sliceRefusal([ball, c], objects), 'Cage 1\'s form could not be made, and a cutter with no form cuts nothing · Select another cutter last');
    assert.equal(sliceRefusal([c, cut], objects), 'Cage 1\'s form could not be made, and a shape with no form takes no part');
    assert.equal(sliceRefusal([ball, c, cut], objects), null);
    assert.equal(sliceLeftOut([ball, c, cut], objects), 'Cage 1 was left out: its form could not be made');
    assert.equal(sliceRefusal([cut], objects), null, 'the cutter alone: the Cage takes no part, as a hidden shape takes none');
  }
  // Its eye closed, a Cage is hidden as any shape is.
  {
    const c = cage('Cage 1', [2.5, 0, 0], { hidden: true }), cut = cutter(), objects = [c, cut];
    assert.equal(sliceRefusal([c, cut], objects), 'Cage 1 is hidden, and hidden shapes take no part · Show it to slice it');
  }
});

// The Slice command's look for a Cage still being made whose cut would reach what is sliced (sdf-slice.ts cutsComing)
// asked of each shape whether it was among the targets before asking whether it was a Cage: with the cutter alone
// selected, every shape shown is a target, so a scene of n shapes took about n × n / 2 comparisons to find no Cage
// (2.5 ms at 4,000 shapes, against 0.2 ms on the release; the answer the same). Each shape is now asked first whether
// it is a Cage whose form is coming. The work is counted, not timed: the places of lists that `includes` may look
// through while the Slice is judged. (Wrong cure this catches: returning at once only where the scene holds no Cage,
// which leaves a scene with one Cage, its form made, as slow as before.)
function placesLooked(run) {
  const includes = Array.prototype.includes;
  let places = 0;
  Array.prototype.includes = function (...args) { places += this.length; return includes.apply(this, args); };
  try { return { answer: run(), places }; } finally { Array.prototype.includes = includes; }
}
test('the Slice command\'s look for Cages still being made grows with the scene, not with its square', async () => {
  const { sliceRefusal } = sliceModule;
  helper('making');
  const made = cage('Cage 1', [60, 0, 0]);
  await cagesSettled([made]);
  for (const withCage of [false, true]) {
    const objects = [];
    for (let i = 0; i < 2000; i++) objects.push(sphere(i % 50, `Ball ${i}`));
    if (withCage) objects.push(made);
    const cutter = sphere(0, 'Cutter', .5);
    cutter.userData.sdf.operation = 'subtract'; objects.push(cutter);
    applyObjectVisibility(objects);
    const looked = placesLooked(() => sliceRefusal([cutter], objects));
    assert.equal(looked.answer, null, withCage ? 'with a Cage made' : 'with no Cage');
    // (At most 20 places for each shape; the n × n / 2 of before is about 2 million here.)
    assert.ok(looked.places <= 20 * objects.length, `${withCage ? 'with a Cage made' : 'with no Cage'}: ${looked.places} places looked through for ${objects.length} shapes`);
  }
});

// Bake SDF's scenes, in millimetres: Ball, 100 mm across, Blend 0, at the middle.
const SIZE = 40;
function bakeScene(more = () => []) {
  const ball = sphere(0, 'Ball', 1.25), objects = [ball];
  enlarged(objects, SIZE);
  ball.userData.sdf.blend = 0;
  objects.push(...more(ball));
  applyObjectVisibility(objects);
  return { objects, ball };
}
/** A ball `radius` mm across at `x` mm, Blend 0, cutting (`operation`) or not. */
function ballAt(name, x, radius, operation = 'union') {
  const mesh = sphere(x / SIZE, name, radius / SIZE);
  enlarged([mesh], SIZE); mesh.userData.sdf = { ...mesh.userData.sdf, blend: 0, operation };
  return mesh;
}

test('a Cage whose form could not be made stops no bake and is in no fillet note: it is left out, and said', async () => {
  helper('refusing');
  // Keep, a ball set to Intersect, baked with Ball: hidden with it, it keeps nothing of a shape left out. Cage 1, 120 mm
  // off, has no part in what the Hollower meshes, and nothing is said of it (stage 1c); chosen too, it is left out of the
  // form, and said, by name.
  {
    let keep;
    const { objects, ball } = bakeScene(() => [keep = ballAt('Keep', 0, 44, 'intersect'), cage('Cage 1', [120, 0, 0])]), bakes = bakery(objects), c = objects.at(-1);
    assert.deepEqual(await cagesSettled(objects), [{ name: 'Cage 1', reason: 'This cell would fold over.' }]);
    assert.equal(bakes.refusal([ball, keep]), null, 'Bake SDF');
    const opened = await bakes.collect([ball, keep], true).catch(error => ({ refused: error.message }));
    assert.equal(opened.refused, undefined, 'the Hollower opens');
    assert.equal(opened.note, undefined, 'nothing said of a Cage with no part in its form');
    const chosen = await bakes.collect([ball, keep, c], true).catch(error => ({ refused: error.message }));
    assert.equal(chosen.refused, undefined, 'the Hollower opens, the Cage chosen too');
    assert.equal(chosen.note, 'Cage 1 was left out: its form could not be made (This cell would fold over.)');
  }
  // Knob, Blend 10 mm, beneath Ball: the baked form's Blend is 10 mm, and its fillet with a shape of Blend 0 beside Ball
  // may grow. The Cage stands there, its form not made.
  {
    const { objects, ball } = bakeScene(knobbed), bakes = bakery(objects);
    objects.push(cage('Cage 1', [55, 0, 0]));
    await cagesSettled(objects);
    const done = await bakes.bake([ball]);
    assert.ok(done.line.startsWith('Bake SDF · Ball and Knob · baked'), done.line);
  }
  // Hidden by its eye, its form refused all the same (its grid is asked for, hidden or not): it has no form to keep a cut
  // in, nor a fillet to grow, shown or not, until it changes. (It stopped the bake as a hidden shape a cut may reach, and
  // was named in the fillet note: shown, it would take no part.)
  {
    const { objects, ball } = bakeScene(() => [ballAt('Dent', 52, 12, 'subtract'), cage('Cage 1', [77, 0, 0], { hidden: true })]), dent = objects.find(mesh => mesh.name === 'Dent');
    await cagesSettled(objects);
    assert.equal(bakery(objects).refusal([ball, dent]), null, 'hidden, Bake SDF');
  }
  {
    const { objects, ball } = bakeScene(knobbed);
    objects.push(cage('Cage 1', [55, 0, 0], { hidden: true }));
    await cagesSettled(objects);
    const done = await bakery(objects).bake([ball]);
    assert.ok(done.line.startsWith('Bake SDF · Ball and Knob · baked'), done.line);
  }
});
/** Knob, 32 mm across, Blend 10 mm, beneath Ball. */
function knobbed(ball) {
  const knob = ballAt('Knob', 4, 16);
  knob.position.y = -52; knob.userData.sdf.blend = 10; knob.userData.parentId = ball.uuid; knob.updateMatrixWorld();
  return [knob];
}

test('a Cage whose form has come is any shape to a bake: it may be cut by a cutter the bake hides, and may cut a shape left out', async () => {
  helper('making');
  // Dent, a ball 24 mm across set to Subtract, bites Ball's right side; baked with Ball, it is hidden with it.
  const dented = more => bakeScene(() => [ballAt('Dent', 52, 12, 'subtract'), ...more()]);
  {
    const { objects, ball } = dented(() => [cage('Cage 1', [77, 0, 0])]);
    await cagesSettled(objects);
    const dent = objects.find(mesh => mesh.name === 'Dent');
    // (Judged by boxes, as any grid shape is: "may".)
    assert.equal(bakery(objects).refusal([ball, dent]), 'Nothing changed: Dent may also cut Cage 1, which is not in the bake · Select Cage 1 too, and bake again');
    objects.at(-1).position.x = 200; objects.at(-1).updateMatrixWorld();
    assert.equal(bakery(objects).refusal([ball, dent]), null, 'out of its reach');
  }
  // The Cage set to Subtract, baked with Ball; Far, 40 mm across, left out where the Cage reaches it.
  {
    const c = cage('Cage 1', [60, 0, 0]);
    c.userData.sdf.operation = 'subtract';
    const { objects, ball } = bakeScene(() => [c, ballAt('Far', 88, 20)]);
    await cagesSettled(objects);
    assert.equal(bakery(objects).refusal([ball, c]), 'Nothing changed: Cage 1 may also cut Far, which is not in the bake · Select Far too, and bake again');
  }
  // Hidden by its eye, its grid never made: its box is not known yet, so Dent may cut it. Its grid is asked for as it is
  // looked at, and Bake SDF waits for it (the test of a hidden Cage never made, below): judged before it has come, it is
  // said to be still being made, never to be shown and selected too (done as told, the Cage was baked in, 250 mm off:
  // the review of 20 December).
  {
    helper('coming');
    const { objects, ball } = dented(() => [cage('Cage 1', [77, 0, 0], { hidden: true })]);
    const dent = objects.find(mesh => mesh.name === 'Dent');
    assert.equal(bakery(objects).refusal([ball, dent]), 'Nothing changed: Dent may also cut Cage 1, whose form is still being made · Bake again in a moment');
  }
});

// After Bake SDF's wait for the Cages' grids, a Cage on show still with no form, whose form did not fail, is one the
// helper could not make just now (in trouble): it is asked for again after a wait, and takes part once it comes. A bake
// that would close a cut in it (its cutter hidden with the bake's originals) was not stopped, as the bake left every Cage
// with no form out of its rules: once the Cage came, the cut was gone, unsaid (the owner's rule: stop and say). Now it
// stops, and says so plainly, never that the Cage is hidden, and promises no moment (the test below). Its fillet with the
// baked form may grow, as a hidden shape's may, and is said; it is no part of the bake, so it is not said to be left out
// (stage 1c). And a Cage hidden by its eye whose grid has never been made has no box: its fillet is judged by its guess
// box (cage-volumes.ts cageGuessBounds), said to be still being made (Bake SDF waits for it first: the test of a hidden
// Cage never made, below). (It was judged by a box of no size at its middle, and one standing with its middle beyond the
// Blend's reach was not said; then it was said wherever it stood, 250 mm off too: scripts/cage-taking-part.test.mjs.)
// (One whose form could not be made, for good, stops nothing: the test above.) Wrong cures this catches: such a Cage said
// to be hidden, or to be shown; the bake told to go ahead, or to select the Cage; a hidden one never made still judged by
// its middle.
test('a Cage the helper could not make just now stops a bake that may close a cut in it, and its fillet is said; so is a hidden one\'s never made', async () => {
  troubled();
  {
    const { objects, ball } = bakeScene(() => [ballAt('Dent', 52, 12, 'subtract'), cage('Cage 1', [77, 0, 0])]), dent = objects.find(mesh => mesh.name === 'Dent');
    const count = objects.length;
    assert.equal(await bakery(objects).command([ball, dent]),
      'Bake SDF · Nothing changed: Dent may also cut Cage 1, whose form the cage helper could not make just now · Bake again later, or leave Dent out of the bake: it goes on cutting');
    assert.equal(objects.length, count, 'nothing baked');
  }
  // Knob, Blend 10 mm, beneath Ball: the baked form's Blend is 10 mm, and its fillet with the Cage beside Ball may grow.
  troubled();
  {
    const { objects, ball } = bakeScene(knobbed);
    objects.push(cage('Cage 1', [72, 0, 0]));
    const line = await bakery(objects).command([ball]);
    assert.ok(line.startsWith('Its fillet with Cage 1, whose form the cage helper could not make just now, may grow: the baked form has one Blend, 10 mm · Bake SDF · Ball and Knob · baked · '), line);
  }
  helper('coming');
  {
    const { objects, ball } = bakeScene(knobbed);
    objects.push(cage('Cage 1', [72, 0, 0], { hidden: true }));
    const done = await bakery(objects).bake([ball]);
    assert.ok(done.line.startsWith('Its fillet with Cage 1, whose form is still being made, may grow: the baked form has one Blend, 10 mm · Bake SDF · Ball and Knob · baked · '), done.line);
  }
});

// While the cage helper keeps failing (its engine not fetched, say: cage-requests.ts), a Cage on show has no form, and
// is asked for again after a wait, a second at first and doubling to a minute. Everything that stopped for it said its
// form was still being made and promised a moment ("Cut again in a moment", "Bake again in a moment") for as long as the
// trouble lasted (the reviews of 20 December). Now each says plainly that the cage helper could not make its form just
// now, and promises no moment: "again later". A Cage whose form is only being made keeps its words (the tests above).
// And the bake gives a way out that works: its advice went in a circle (hidden, "Show Cage 1 and select it too"; shown
// and selected, back to "in a moment"), as a Cage with no form is never taken into a bake. Leaving the cutter out of the
// bake works: it stays, and goes on cutting. A refusal that says so does not then say that a Cage was left out (it named
// the Cage twice, past what the footer shows). Wrong cures this catches: the words mended in the bake alone; the reason
// mended but "in a moment" kept; a Cage hidden by its eye still said to be hidden, and to be shown (the circle); and,
// with the first test above, every Cage with no form that has been asked for called the helper's trouble.
test('while the cage helper keeps failing, a cut, a Slice and a bake say so plainly, promise no moment, and the bake gives a way out that works', async () => {
  const wrong = [];
  // The cut tools, nothing selected: every shape on show is a target.
  for (const slice of [false, true]) {
    troubled();
    const ball = sphere(0, 'Ball'), c = cage('Cage 1', [2.5, 0, 0]), objects = [ball, c];
    await cagesSettled(objects);
    const done = cutDown(objects, { slice });
    if (done.line !== `${slice ? 'Slice · Not sliced' : 'Line cut · Not cut'}: the cage helper could not make Cage 1's form just now · ${slice ? 'Slice' : 'Cut'} again later` || done.made)
      wrong.push(`${slice ? 'Slice' : 'cut'}, nothing selected: ${done.all} (${done.made} made)`);
  }
  // A cut tool with only the Cage to cut.
  {
    troubled();
    const c = cage('Cage 1', [2.5, 0, 0]), objects = [c];
    await cagesSettled(objects); applyObjectVisibility(objects);
    const handed = page(objects, { slice: false }).handed(), why = handed.getBounds().isEmpty() ? handed.whyEmpty?.() : 'a solid';
    if (why !== 'The cage helper could not make Cage 1\'s form just now · Try again later') wrong.push(`a cut with only the Cage to cut: ${why}`);
  }
  // The Slice command, the Cage the shape sliced.
  {
    troubled();
    const ball = sphere(0, 'Ball'), c = cage('Cage 1', [2.5, 0, 0]), cut = sphere(.5, 'Cutter', .5), objects = [ball, c, cut];
    cut.userData.sdf.operation = 'subtract';
    await cagesSettled(objects);
    const said = sliceModule.sliceRefusal([c, cut], objects);
    if (said !== 'the cage helper could not make Cage 1\'s form just now · Slice again later') wrong.push(`the Slice command: ${said}`);
  }
  // Bake SDF: Ball and Dent, a ball set to Subtract at the scene's root, baked, with Cage 1 on show 250 mm off. Pressed
  // twice (each asks the helper again), then with the Cage hidden, then shown and selected too, then hidden and selected.
  troubled();
  {
    const { objects, ball } = bakeScene(() => [ballAt('Dent', 52, 12, 'subtract'), cage('Cage 1', [250, 0, 0])]), count = objects.length;
    const dent = objects.find(mesh => mesh.name === 'Dent'), c = objects.find(mesh => mesh.name === 'Cage 1');
    const refused = 'Bake SDF · Nothing changed: Dent may also cut Cage 1, whose form the cage helper could not make just now · Bake again later, or leave Dent out of the bake: it goes on cutting';
    for (const [how, hidden, chosen] of [['Ball and Dent', false, [ball, dent]], ['again', false, [ball, dent]], ['Cage 1 hidden', true, [ball, dent]],
      ['Cage 1 shown and selected too', false, [ball, dent, c]], ['Cage 1 hidden and selected too', true, [ball, dent, c]]]) {
      if (hidden) c.userData.hidden = true; else delete c.userData.hidden;
      applyObjectVisibility(objects);
      const line = await bakery(objects).command(chosen);
      if (line !== refused) wrong.push(`Bake SDF, ${how}: ${line}`);
    }
    delete c.userData.hidden;
    if (objects.length !== count) wrong.push(`Bake SDF baked: ${objects.length - count} objects more`);
    // The way out it gives: Dent left out of the bake. It goes ahead, and Dent stays, cutting what is baked.
    applyObjectVisibility(objects);
    const line = await bakery(objects).command([ball]);
    // (Cage 1 is no part of Ball's bake: nothing is said of it, stage 1c.)
    if (!line.startsWith('Dent still cuts it · Bake SDF · Ball · baked · ') || objects.length !== count + 2 || dent.userData.hidden === true)
      wrong.push(`Bake SDF of Ball alone: ${line}`);
  }
  // The Hollower opened on Ball and Dent: refused, and said so plainly.
  troubled();
  {
    const { objects, ball } = bakeScene(() => [ballAt('Dent', 52, 12, 'subtract'), cage('Cage 1', [250, 0, 0])]), dent = objects.find(mesh => mesh.name === 'Dent');
    const opened = await bakery(objects).collect([ball, dent], true).catch(error => ({ refused: `${error.message} ${error.detail ?? ''}` }));
    if (opened.refused !== 'Dent may also cut Cage 1, whose form the cage helper could not make just now: the Hollower\'s bakes would hide Dent, and any cut there would close. Open the Hollower again later.')
      wrong.push(`the Hollower: ${opened.refused ?? opened.note}`);
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// A Cage on show beneath what a bake hides, with no form after the bake's wait (the cage helper could not make it just
// now), takes no part: the bake left it out, and then hid it with its originals, so that once the helper was well again
// the baked form lacked it, or kept a cut it makes (the review of 20 December: 382 samples of 89,603 lost with it set to
// Add, 355 more with it set to Subtract), and the line said only that a Cage was left out. Now such a bake does nothing,
// and says so, as the owner's rule asks of a bake that would close a cut: Bake SDF and the Hollower, whose bakes hide its
// form, with the way out that works at once (the Cage taken out of what is baked). Mesh Master hides nothing, and opens;
// it writes Ball alone, so it names the Cage left out where its cut reaches Ball (set to Subtract), and not one set to
// Add, which is not in its file either way (stage 1c). A Cage whose form could not be made, for good, is left out and
// said, as before: waiting would not make it.
// Wrong cures this catches: the rule in Bake SDF alone, not the Hollower; every Cage with no form in what the bake hides
// stopping it, one refused for good too; only a Cage selected judged, not one beneath what is selected.
test('a bake that would hide a Cage whose form the cage helper could not make just now does nothing, and says so; one refused for good is left out', async () => {
  const wrong = [];
  for (const [how, operation, x] of [['set to Add', 'union', 55], ['set to Subtract, biting Ball', 'subtract', 45]]) {
    // (Each asked of a scene of its own: Ball with Cage 1 beneath it.)
    const scene = () => {
      troubled();
      return bakeScene(ball => { const c = cage('Cage 1', [x, 0, 0], { parent: ball }); c.userData.sdf.operation = operation; return [c]; });
    };
    {
      const { objects, ball } = scene(), count = objects.length, line = await bakery(objects).command([ball]);
      if (line !== 'Bake SDF · Nothing changed: the cage helper could not make Cage 1\'s form just now, and the bake would hide it unbaked · Bake again later, or take it out of Ball'
        || objects.length !== count || ball.userData.parentId !== null) wrong.push(`Bake SDF, Cage 1 ${how}: ${line} (${objects.length - count} objects more)`);
    }
    {
      const { objects, ball } = scene(), opened = await bakery(objects).collect([ball], true).catch(error => ({ refused: `${error.message} ${error.detail ?? ''}` }));
      if (opened.refused !== 'The cage helper could not make Cage 1\'s form just now, and the Hollower\'s bakes would hide it unbaked. Open the Hollower again later, or take it out of Ball.')
        wrong.push(`the Hollower, Cage 1 ${how}: ${opened.refused ?? `opened (${opened.note})`}`);
    }
    {
      const { objects, ball } = scene(), master = await bakery(objects).collect([ball]).catch(error => ({ refused: error.message }));
      if (master.refused !== undefined || master.note !== (operation === 'subtract' ? TROUBLE : undefined)) wrong.push(`Mesh Master, Cage 1 ${how}: ${master.refused ?? master.note}`);
    }
  }
  // Refused by the cage engine, for good: left out, and said.
  helper('refusing');
  {
    const { objects, ball } = bakeScene(ball => [cage('Cage 1', [55, 0, 0], { parent: ball })]);
    const line = await bakery(objects).command([ball]);
    if (!line.startsWith('Cage 1 was left out: its form could not be made (This cell would fold over.) · Bake SDF · Ball · baked · ')) wrong.push(`refused for good: ${line}`);
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// A Cage hidden by its eye whose grid has never been made (a project just opened) has no box, so a bake's cutter may cut
// it, and its fillet with the baked form may grow, wherever it stands. The first Bake SDF was refused for a Cage 250 mm
// off ("Dent may also cut Cage 1, which is hidden · Show Cage 1 and select it too"), though the same press half a second
// later went ahead, once the look had asked for its grid; and done as told, the far Cage was baked into the form. Its
// fillet was said to grow too (the review of 20 December). Now Bake SDF and the Hollower wait for such a Cage's grid, as
// for one on show that their rules meet (scripts/cage-taking-part.test.mjs), and judge it by its form: the first press
// goes ahead, and nothing is said of it.
// Wrong cures this catches: the wait for those on show alone (the first press refused); the wait, but the bake judged as
// before it (refused all the same); the wait in Bake SDF alone, not the Hollower.
test('a Cage hidden by its eye whose grid has never been made is waited for by a bake whose rules meet it, and judged by its form', async () => {
  const wrong = [];
  const dented = () => {
    const { objects, ball } = bakeScene(() => [ballAt('Dent', 52, 12, 'subtract'), cage('Cage 1', [250, 0, 0], { hidden: true })]);
    return { objects, ball, dent: objects.find(mesh => mesh.name === 'Dent'), c: objects.find(mesh => mesh.name === 'Cage 1') };
  };
  helper('making');
  {
    const { objects, ball, dent, c } = dented(), line = await bakery(objects).command([ball, dent]);
    if (!line.startsWith('Bake SDF · Ball and Dent · baked · ') || c.userData.parentId !== null || c.userData.hidden !== true) wrong.push(`Bake SDF of Ball and Dent: ${line}`);
  }
  helper('making');
  {
    const { objects, ball, dent } = dented();
    const opened = await bakery(objects).collect([ball, dent], true).catch(error => ({ refused: `${error.message} ${error.detail ?? ''}` }));
    if (opened.refused !== undefined) wrong.push(`the Hollower on Ball and Dent: ${opened.refused}`);
  }
  // Knob, Blend 10 mm, beneath Ball: the baked form's Blend is 10 mm. The Cage far off: no fillet with it may grow.
  helper('making');
  {
    const { objects, ball } = bakeScene(knobbed);
    objects.push(cage('Cage 1', [250, 0, 0], { hidden: true }));
    applyObjectVisibility(objects);
    const line = await bakery(objects).command([ball]);
    if (!line.startsWith('Bake SDF · Ball and Knob · baked · ')) wrong.push(`Bake SDF of Ball and Knob: ${line}`);
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// Bake SDF says a Cage it left out among its warnings, straight after the fillet's, as Export STL says it after the
// sliced pieces' warnings: it said it last, after "Wall and Detail: Inspector", past what the footer shows (about 190
// characters). And a bake that does not go ahead says it too: one of nothing but a Cage whose form could not be made
// said only "Nothing shown to bake". (Since stage 1c it names only a Cage that goes into the bake: here Cage 2, beneath
// Ball. Cage 1, beside Ball, is no part of it; its fillet with the baked form may grow.)
test('Bake SDF says a Cage it left out among its warnings, and when it does not go ahead', async () => {
  // The cage helper in trouble with the Rounded box (Cage 1), and the engine refusing the Curled tentacle (Cage 2), for
  // good.
  clearCageGrids();
  setCageGridMaker({ build: model => { if (model.verts.length > 20) throw new Error('This cell would fold over.'); throw cageHelperTrouble('The cage helper stopped.'); } });
  {
    const { objects, ball } = bakeScene(ball => [...knobbed(ball), cage('Cage 2', [0, 0, 0], { parent: ball, record: cageForm('curl') })]);
    assert.ok(objects.at(-1).userData.cage.verts.length > 20 && cageForm('box').verts.length <= 20);
    objects.push(cage('Cage 1', [72, 0, 0]));
    applyObjectVisibility(objects);
    const line = await bakery(objects).command([ball]);
    assert.ok(line.startsWith('Its fillet with Cage 1, whose form the cage helper could not make just now, may grow: the baked form has one Blend, 10 mm'
      + ' · Cage 2 was left out: its form could not be made (This cell would fold over.) · Bake SDF · Ball and Knob · baked · '), line);
  }
  helper('refusing');
  {
    const c = cage('Cage 1'), objects = [c];
    applyObjectVisibility(objects);
    assert.equal(await bakery(objects).command([c]), 'Bake SDF · Nothing shown to bake · Cage 1 was left out: its form could not be made (This cell would fold over.)');
  }
});

// Escape while Bake SDF waits for a Cage's form stops it there (main-arrange.ts's Escape, main-bake.ts cancelBake):
// nothing is baked, and it says so. It went on waiting, and baked once the form came. (Wrong cure this catches: the
// bake stopped only once the form has come, which may be never: here the helper never answers.) While it waits, it says
// so, and that Escape stops it: it said nothing, so nobody was told that Escape stops the wait. Not where the forms
// have come: nothing is waited for. (Wrong cures this catches: nothing said while it waits; the words said whatever
// the forms.) The Cage is beneath Ball, baked with it: since stage 1c a bake waits only for the Cages that go into it.
test('Escape while Bake SDF waits for a Cage\'s form stops the bake: it says it waits, and that Escape cancels; nothing changes, and it says so', async () => {
  helper('coming');
  const { objects, ball } = bakeScene(ball => [cage('Cage 1', [55, 0, 0], { parent: ball })]), bakes = bakery(objects), count = objects.length;
  const done = bakes.command([ball]);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(bakes.reports.at(-1), 'Bake SDF · Waiting for Cage 1\'s form · Escape cancels');
  bakes.escape();
  const line = await Promise.race([done, new Promise(resolve => setTimeout(() => resolve('still waiting'), 2000))]);
  assert.equal(line, 'Bake SDF cancelled · nothing changed');
  assert.ok(objects.length === count && bakes.work.baking === null);
  // The Cage's form made already: nothing is waited for, nor said to be.
  helper('making');
  {
    const { objects, ball } = bakeScene(ball => [cage('Cage 1', [55, 0, 0], { parent: ball })]), bakes = bakery(objects);
    await cagesSettled(objects);
    const line = await bakes.command([ball]);
    // (The bake lowered for the Cage's grid step, and said first, as the next test has it: since Detail on a Cage.)
    assert.ok(/^Detail lowered to voxels of [\d.]+ mm \(Cage 1 holds 0\.399 mm\) · Bake SDF · Ball and Cage 1 · baked · /.test(line)
      && !bakes.reports.some(said => /Waiting/.test(said)), bakes.reports.join('\n'));
  }
});

// Samples 3 mm apart over Ball and the Cage beneath it, off the grid's own steps; a sample this near the surface before is
// not judged (the baked form lies within a fraction of a millimetre of the form it stands for).
const SAMPLES = (() => {
  const points = [];
  for (let x = -60; x <= 90; x += 3) for (let y = -60; y <= 60; y += 3) for (let z = -60; z <= 60; z += 3) points.push(x + .37, y + .21, z + .13);
  return Float32Array.from(points);
})();
const MARGIN = .5;

test('Bake SDF of a shape with a Cage beneath it bakes the Cage too; its originals, the Cage among them, keep their mark and record through Undo and a project', async () => {
  helper('making');
  const { objects, ball } = bakeScene(ball => [cage('Cage 1', [55, 0, 0], { parent: ball })]), c = objects.at(-1), record = JSON.stringify(c.userData.cage);
  await cagesSettled(objects);
  const before = formAt(objects, SAMPLES);
  const done = await bakery(objects).bake([ball]);
  // (The bake takes in the Cage's grid step, as it takes in a converted mesh's voxels, main-bake.ts: the form too large
  // for that step, the bake is lowered as far as it must be, and its line says so, naming the Cage.)
  assert.match(done.line, /^Detail lowered to voxels of [\d.]+ mm \(Cage 1 holds 0\.399 mm\) · Bake SDF · Ball and Cage 1 · baked · originals hidden in "Ball and Cage 1 · originals" \(Undo restores\) · /);
  const after = formAt(objects, SAMPLES);
  let lost = 0, added = 0, judged = 0;
  for (let i = 0; i < before.length; i++) if (Math.abs(before[i]) > MARGIN) {
    judged++;
    if (before[i] < 0 && !(after[i] < 0)) lost++;
    if (before[i] > 0 && after[i] < 0) added++;
  }
  assert.ok(judged > 80000 && lost === 0 && added === 0, `of ${judged} samples, ${lost} lost and ${added} added`);
  assert.ok(done.group.userData.bakeOriginals === true && done.group.userData.hidden === true && c.userData.parentId === ball.uuid);
  // Isolate refuses it, as any shape among a bake's hidden originals.
  const refusal = `Not isolated: Cage 1 is in ${done.group.name}, a bake's hidden originals · Show it first`;
  assert.equal(isolateRefusal([c], objects), refusal);
  // Undo, and a project saved and opened: the originals keep their mark, the Cage its record, and a cut across the
  // baked form goes ahead (a copy put by stops nothing), as before.
  for (const mesh of objects) { mesh.material = new THREE.MeshMatcapMaterial(); if (isLocator(mesh) && !mesh.geometry.getAttribute('position')) mesh.geometry = createLocatorGeometry(); }
  const state = rows => ({ objects: rows, selected: [], points: null, curvePoints: null, polygonPoints: null, editingPivot: null,
    defaults: { activeShading: 'white', defaultWireframe: false, spawnScale: 1 } });
  const text = encodeProject(state(captureSceneObjects(objects)));
  assert.equal(text.split('"bakeOriginals":true').length, 2, 'the mark, said once');
  for (const [how, rows] of [['Undo', captureSceneObjects(objects)], ['opened', decodeProject(text).scene.objects]]) {
    const restored = rows.map(row => restoreSceneObject(row, new THREE.MeshMatcapMaterial()));
    applyObjectVisibility(restored);
    const group = restored.find(mesh => mesh.name === done.group.name), again = restored.find(mesh => mesh.name === 'Cage 1');
    assert.ok(group.userData.bakeOriginals === true && JSON.stringify(again.userData.cage) === record, `${how}: the mark and the record`);
    assert.equal(isolateRefusal([again], restored), refusal, how);
    const tools = page(restored, { slice: false });
    tools.cut(tools.pixel(-4, .5), tools.pixel(4, .5));
    assert.match(tools.reports.at(-1), /^Line cut · Cutter added beneath Ball and Cage 1 · baked · /, how);
  }
});

// The slice kit names a Cage's copies as the page does: main.ts numbers every kind of object it makes, a Cage among them
// (GRID_SHAPE_KINDS). The kit kept a list of kinds of its own with no Cage, so a copy of a Cage was named "SDF Cage NaN",
// and with a second such copy the search for a free name never ended: a Slice of a group holding a Cage sliced before
// ran for ever. (A single copy is asked about first, so that a kit that cannot name it fails here rather than looking
// for ever.)
test('the slice kit names a Cage\'s copies as the page does, and a second Slice across both pieces of a Cage ends', async () => {
  helper('making');
  {
    const c = cage('Cage 1'), objects = [c];
    await cagesSettled(objects); applyObjectVisibility(objects);
    const tools = page(objects, { slice: false });
    assert.equal(tools.copy([c]).map(mesh => mesh.name).join(', '), 'SDF Cage 1');
    assert.equal(tools.copy([c, objects.at(-1)]).map(mesh => mesh.name).join(', '), 'SDF Cage 2, SDF Cage 3');
  }
  // The review's scene: a Curled tentacle Cage sliced, then both pieces sliced again with nothing selected, which puts
  // them into a new group and copies it whole.
  const c = newCageMesh(cageForm('curl'), new THREE.MeshMatcapMaterial(), 'white');
  c.userData.parentId = null; c.name = 'Cage 1'; c.updateMatrixWorld();
  const objects = [c];
  await cagesSettled(objects);
  const first = cutDown(objects, { slice: true, selected: [c] });
  assert.match(first.line, /^Slice · Cage 1 is two pieces now/, first.all);
  await cagesSettled(objects);
  const second = cutDown(objects, { slice: true, across: [[-3, .1], [4, .1]] });
  assert.match(second.line, /^Slice · Group is two pieces now/, second.all);
  assert.equal(objects.filter(isCage).map(mesh => mesh.name).sort().join(', '), 'Cage 1, Cage 1 · other side, SDF Cage 1, SDF Cage 2');
});

test('Isolate takes a Cage as any shape: one whose form is still being made shows once it comes', async () => {
  helper('coming');
  const ball = sphere(0, 'Ball'), c = cage('Cage 1', [2.5, 0, 0]), objects = [ball, c];
  assert.equal(isolateRefusal([c], objects), null);
  assert.ok(isolateSelection([c], objects) > 0 && ball.userData.isolatedOut === true && c.userData.isolatedOut !== true);
  assert.ok(!isObjectVisible(c, objects), 'not yet: its form is still being made');
  helper('making');
  await cagesSettled(objects);
  assert.ok(isObjectVisible(c, objects), 'shown once it has come');
});
