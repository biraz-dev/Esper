import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import ts from 'typescript';
import { load } from './load-typescript.mjs';
import { page, sphere, group, parentOf } from './slice-kit.mjs';
import { enlarged } from './slice-export-kit.mjs';
import { bakery } from './bake-kit.mjs';
import { pose } from './cage-poses.mjs';

// A Cage still being made takes part in what it can reach, and nothing else waits for it (docs/cage-in-esper.md, stage
// 1c, item E). Stage 1 stopped every cut while any Cage on show was still being made, wherever it stood: a Line drawn
// through a Ball stopped for a Cage 290 mm away, or for good while the cage helper was in trouble (the merge review of 20
// December, finding 4).
//
// Cuts. What a cut would reach of a Cage still being made nobody can tell until its grid has come; its guess box can be
// told at once (cage-volumes.ts cageGuessBounds: its control points' box grown on every side by a quarter of its longest
// side, which holds the surface it will have: scripts/cage-guess-box.test.mjs). A cut that does not reach the guess box
// cannot reach the Cage once it comes, so it goes ahead; one that reaches it still stops, said as before. So too a Cage
// hidden by its eye whose grid was never made, where the cutter will cut. Wrong cures, each failing a test here: every
// Cage still being made let through (a cut that reaches one goes ahead, and the Cage, once made, was cut unseen or left
// out of the cut); the control points' box with no margin (seed 9 of the census reaches 10.8% of its longest side past
// it: a line through that reach goes ahead); the guess box taken in the Cage's own frame, not through its place and turn.
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageBounds, cageHelperTrouble } = await load('cage-volumes');
const visibility = await load('object-visibility'), { applyObjectVisibility } = visibility;
const exportSelection = await load('export-selection');
const { isSDF, normalizeSDF, sdfFormOutOfView } = await load('sdf');
const { sdfAddingSolids } = await load('sdf-scope');
const { withDescendants } = await load('hierarchy');
const { isLocator } = await load('locator');
const { isModifier } = await load('modifier-objects');
// (How the page tells that memory ran out, and what it says then: src/worker-stop.ts.)
const { outOfMemory, OUT_OF_MEMORY } = await load('worker-stop');
const { bendsOf, keepingBends, changedBendsLine } = await load('sdf-deformation');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());

/** The cage helper: never answering (each Cage's form still being made), or making them. */
const makers = { coming: { build: () => new Promise(() => {}) }, making: builder };
/** Each Cage's grid forgotten, and made from now on by `maker`; 'troubled': the cage helper failing (its trouble, not the
 * cage's, cage-volumes.ts), each Cage of `objects` asked once already, so that its form could not be made just now. */
async function helper(maker, objects = []) {
  clearCageGrids();
  if (maker !== 'troubled') { setCageGridMaker(makers[maker]); return; }
  setCageGridMaker({ build: () => { throw cageHelperTrouble('The cage helper stopped.'); } });
  await cagesSettled(objects);
}
/** A Cage named `name` at `at` (millimetres), Blend 0: the Rounded box (36 mm across) unless `record` is given, its own eye
 * open unless `hidden`, turned by `turn` (radians about each axis). */
function cage(name, at = [0, 0, 0], { hidden = false, parent = null, record = cageForm('box'), turn = [0, 0, 0] } = {}) {
  const mesh = newCageMesh(record, new THREE.MeshMatcapMaterial(), 'white');
  mesh.userData.parentId = parent?.uuid ?? null; mesh.userData.sdf.blend = 0;
  if (hidden) mesh.userData.hidden = true;
  mesh.name = name; mesh.position.fromArray(at); mesh.rotation.set(...turn); mesh.updateMatrixWorld();
  return mesh;
}
/** A cut of `objects` (`slice`: with Slice on) with `selected` selected: a Line from one point to another (millimetres, the
 * front view, red to its left: a Line drawn downward has red to its right), or a circle about a point. What it said, and
 * how many objects it made. */
function cutOf(objects, { slice = false, selected = [], across = [[0, 2], [0, -2]], circle = null } = {}) {
  applyObjectVisibility(objects);
  const tools = page(objects, { slice }), count = objects.length;
  tools.selection.select(selected);
  if (circle) tools.circle(tools.pixel(...circle.centre), circle.radius * 100);
  else tools.cut(tools.pixel(...across[0]), tools.pixel(...across[1]));
  return { line: tools.reports.at(-1), made: objects.length - count, all: tools.reports.join('\n') };
}

test('a Cage still being made far from a cut stops nothing (the merge review\'s probe)', async () => {
  const wrong = [];
  for (const state of ['coming', 'troubled']) {
    for (const slice of [false, true]) {
      const scenes = {
        // The probe: a Ball 100 mm across at x -10, a Cage at x -300, a Line at x 0 with red to its right, nothing
        // selected.
        'nothing selected, a Line': () => { const ball = sphere(-10, 'Ball', 50); return { objects: [ball, cage('Cage 1', [-300, 0, 0])] }; },
        // A circle about x 10, 10 mm across: a cylinder through the Ball's right side.
        'nothing selected, a circle': () => { const ball = sphere(-10, 'Ball', 50); return { objects: [ball, cage('Cage 1', [-300, 0, 0])], circle: { centre: [10, 0], radius: 10 } }; },
        // The Cage beneath the Ball, the Ball selected: the cutter goes beneath the Ball, and cuts nothing there.
        'the Cage beneath the selected Ball': () => { const ball = sphere(-10, 'Ball', 50); return { objects: [ball, cage('Cage 1', [-300, 0, 0], { parent: ball })], selected: [ball] }; },
        // The same, the Cage hidden by its eye, its grid never made.
        'the Cage hidden beneath the selected Ball': () => { const ball = sphere(-10, 'Ball', 50); return { objects: [ball, cage('Cage 1', [-300, 0, 0], { parent: ball, hidden: true })], selected: [ball] }; },
        // The Rounded box stretched five times along its own x and turned a quarter about z, at x -60: its long side
        // stands along y, its surface from x -78 to -42 (its guess box to -33), clear of the Line.
        'nothing selected, a Cage stretched and turned beside the Line': () => {
          const ball = sphere(-10, 'Ball', 50), c = cage('Cage 1', [-60, 0, 0], { turn: [0, 0, Math.PI / 2] });
          c.scale.set(5, 1, 1); c.updateMatrixWorld();
          return { objects: [ball, c] };
        },
      };
      for (const [name, make] of Object.entries(scenes)) {
        const { objects, selected = [], circle = null } = make();
        await helper(state, objects);
        const done = cutOf(objects, { slice, selected, circle });
        if (!done.made || /Cage 1/.test(done.all)) wrong.push(`${slice ? 'Slice' : 'cut'}, ${state}, ${name}: ${done.all} (${done.made} made)`);
      }
    }
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

test('a Cage still being made that a cut may reach still stops it, judged by its guess box', async () => {
  const wrong = [];
  for (const slice of [false, true]) {
    const refused = `${slice ? 'Slice · Not sliced' : 'Line cut · Not cut'}: Cage 1's form is still being made · ${slice ? 'Slice' : 'Cut'} again in a moment`;
    // The Rounded box at x 10, across the Line, nothing selected; beneath the selected Ball, shown or hidden.
    const scenes = {
      'nothing selected': () => { const ball = sphere(-10, 'Ball', 50); return { objects: [ball, cage('Cage 1', [10, 0, 0])] }; },
      'beneath the selected Ball': () => { const ball = sphere(-10, 'Ball', 50); return { objects: [ball, cage('Cage 1', [10, 0, 0], { parent: ball })], selected: [ball] }; },
      'hidden beneath the selected Ball': () => { const ball = sphere(-10, 'Ball', 50); return { objects: [ball, cage('Cage 1', [10, 0, 0], { parent: ball, hidden: true })], selected: [ball] }; },
      // The Rounded box stretched five times along x at x -60: its surface reaches past x 0 once it comes (to x 30 or
      // so), though in its own frame, unstretched, its guess box would stop at x -33.
      'stretched across the Line': () => { const ball = sphere(-10, 'Ball', 50), c = cage('Cage 1', [-60, 0, 0]); c.scale.set(5, 1, 1); c.updateMatrixWorld(); return { objects: [ball, c] }; },
    };
    for (const [name, make] of Object.entries(scenes)) {
      const { objects, selected = [] } = make();
      await helper('coming');
      const done = cutOf(objects, { slice, selected });
      if (done.line !== refused || done.made) wrong.push(`${slice ? 'Slice' : 'cut'}, ${name}: ${done.all} (${done.made} made)`);
    }
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

test('the guess box\'s margin stops a cut through the furthest reach the census found past a Cage\'s control points', async () => {
  // Seed 9 of the census (scripts/cage-poses.mjs): the Concave inset with a point pulled out. Its surface reaches 33.5 mm
  // past its control points along its own z, 10.8% of their box's longest side. Turned a quarter about y, that reach lies
  // along x: a Line at x 33 crosses it, and the Ball there, but not the control points' box (to x 18).
  const { record } = pose(9);
  const objects = () => { const ball = sphere(40, 'Ball', 10); return [ball, cage('Cage 1', [0, 0, 0], { record, turn: [0, Math.PI / 2, 0] })]; };
  const across = [[33, 2], [33, -2]];
  const wrong = [];
  for (const slice of [false, true]) {
    await helper('coming');
    const done = cutOf(objects(), { slice, across });
    if (!/Cage 1's form is still being made/.test(done.line) || done.made) wrong.push(`${slice ? 'Slice' : 'cut'}: ${done.all} (${done.made} made)`);
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
  // Once its grid has come, the Line does cross its surface, and not its control points' box: waiting was right, and the
  // margin is what made it wait.
  await helper('making');
  const [, made] = objects();
  assert.deepEqual(await cagesSettled([made]), []);
  const surface = cageBounds(made).applyMatrix4(made.matrixWorld);
  const points = new THREE.Box3().setFromPoints(record.verts.map(point => new THREE.Vector3(...point).multiplyScalar(25))).applyMatrix4(made.matrixWorld);
  assert.ok(surface.max.x > 33 && points.max.x < 33, `the surface reaches x ${surface.max.x.toFixed(2)}, the control points x ${points.max.x.toFixed(2)}`);
});

// Waits and words. Export STL, Mesh Master, the Hollower and Bake SDF wait for the Cages' forms before they look at the
// scene. Stage 1 waited for every Cage on show, and named any left with no form, wherever it stood: Export STL of a Ball
// alone waited for a Cage beside it that nothing exports (for ever while the cage helper never answered), and a bake of
// Ball and Knob said a line of 330 characters of a fillet and a Cage left out, for a Cage 250 mm away while the helper was
// in trouble (the final review of 20 December, finding 9). Now each waits for, and names, only the Cages that go into
// what it writes (object-visibility.ts cagesTakingPart): those it writes, a Cage still being made counted as shown, and
// those set to Subtract or Intersect, or held in a group that is, whose cut reaches what it writes, by the scope rules
// the mesher keeps (sdf-scope.ts: a grouped cutter cuts only its own branch). A Cage left out is named, each once, two
// at most and then how many more; the pieces of a sliced Cage, which share one record, are built once.

// Export STL as the page runs it: the button's own code (main-files.ts), the file written by a stand-in (what is meshed
// is not looked at here, only which Cages it waits for and names).
const filesSource = readFileSync(new URL('../src/main-files.ts', import.meta.url), 'utf8');
const buttonStart = filesSource.indexOf('  exportButton.onclick = async () => {'), buttonEnd = filesSource.indexOf('  return { selectionSTL, slicedSolids };', buttonStart);
assert.ok(buttonStart >= 0 && buttonEnd > buttonStart, 'main-files.ts still sets the Export STL button\'s click, then hands back selectionSTL');
const buttonJS = ts.transpileModule(filesSource.slice(buttonStart, buttonEnd), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const later = ms => new Promise(resolve => setTimeout(resolve, ms));
/** Export STL of `objects` with `selected` selected: what the footer said while it waited (a moment after the press),
 * whether it was still waiting `patience` ms later, and its last line. */
async function exported(objects, selected = [], patience = 400) {
  applyObjectVisibility(objects);
  const status = { textContent: '' }, exportButton = {};
  const deps = { isInteracting: () => false, workplane: { cancel() {} }, finishDrawing() {}, work: { exporting: false, baking: null }, setSceneBusy() {},
    slicedExport: exportSelection.slicedExport, selectionSTL: async () => new DataView(new ArrayBuffer(84)), downloadSTL() {}, getSelected: () => selected,
    sdf: { meshing: {} }, exportObjects: exportSelection.exportObjects, exportCages: exportSelection.exportCages, objects, isLocator, isModifier,
    softenedNote: () => '', nameOf: () => undefined, sceneLength: String, finerExportNote: exportSelection.finerExportNote, slicedExportNote: exportSelection.slicedExportNote,
    cagesComing: visibility.cagesComing, cagesAwaited: visibility.cagesAwaited, cagesLeftOut: visibility.cagesLeftOut, formsAwaited: visibility.formsAwaited, status, exportButton,
    outOfMemory, OUT_OF_MEMORY };
  new Function(...Object.keys(deps), buttonJS)(...Object.values(deps));
  const done = exportButton.onclick().then(() => 'done');
  await later(20);
  const waiting = status.textContent;
  return { waiting, finished: await Promise.race([done, later(patience).then(() => 'still waiting')]), line: status.textContent };
}
/** A shape set to Subtract. */
const cutting = mesh => { mesh.userData.sdf.operation = 'subtract'; return mesh; };
/** A shape set to Intersect. */
const intersecting = mesh => { mesh.userData.sdf.operation = 'intersect'; return mesh; };
/** A null set to Subtract (a cutting null) holding `members`: their cut is its. */
const cuttingNull = (name, members) => { const knife = group(name, members); knife.userData.sdf = { operation: 'subtract', blend: 0 }; return knife; };
/** Copy, an instance of `source` at x `x`, its picked source `source` itself. */
function instanceOf(source, x) {
  const copy = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  copy.userData = { kind: 'instance', instanceSourceId: source.uuid, parentId: null, shading: 'white' }; copy.name = 'Copy';
  copy.position.x = x; copy.updateMatrixWorld();
  return copy;
}

// (Wrong cures the scenes below catch, each run: every Cage cutter waited for, wherever it cuts (Cage 1 set to Subtract in
// a group of its own); the shapes written alone, no cutters (Cage 1 set to Subtract biting Ball); a Cage held in a cutting
// null not taken for a cutter (Knife's scenes: the file written while the Cage is made holds Ball without Knife's bite,
// 2.6% more, unsaid: the review of item E); Cages set to Intersect not taken for cutters (Ball written whole); an
// instance not followed to the Cage it copies (Copy's scenes: the file failed in words that do not say why); a Cage
// cutter hidden by its eye waited for, and named once its form was refused, though it takes no part.)
test('Export STL waits for, and names, only the Cages that go into what it writes', async () => {
  const wrong = [];
  const waitingFor = 'Export STL · Waiting for Cage 1\'s form · Escape cancels';
  // Ball, 100 mm across, at the middle; Cage 1 as each scene has it. [scene, whether the export waits for Cage 1]
  const scenes = [
    ['Ball selected, Cage 1 beside it', () => { const ball = sphere(0, 'Ball', 50); return { objects: [ball, cage('Cage 1', [300, 0, 0])], selected: [ball] }; }, false],
    ['Ball selected, Cage 1 set to Subtract in a group of its own, beside it', () => {
      const ball = sphere(0, 'Ball', 50), c = cutting(cage('Cage 1', [40, 0, 0])), pot = group('Pot', [c]);
      return { objects: [ball, pot, c], selected: [ball] };
    }, false],
    ['Ball selected, Cage 1 hidden across it', () => { const ball = sphere(0, 'Ball', 50); return { objects: [ball, cage('Cage 1', [40, 0, 0], { hidden: true })], selected: [ball] }; }, false],
    // (Its cut reaches Ball, by the scope rules: at the scene's root it cuts all there.)
    ['Ball selected, Cage 1 set to Subtract at the scene\'s root, biting it', () => { const ball = sphere(0, 'Ball', 50); return { objects: [ball, cutting(cage('Cage 1', [40, 0, 0]))], selected: [ball] }; }, true],
    ['Ball selected, Cage 1 set to Subtract beneath it', () => { const ball = sphere(0, 'Ball', 50); return { objects: [ball, cutting(cage('Cage 1', [40, 0, 0], { parent: ball }))], selected: [ball] }; }, true],
    ['Ball and Cage 1 selected', () => { const ball = sphere(0, 'Ball', 50), c = cage('Cage 1', [300, 0, 0]); return { objects: [ball, c], selected: [ball, c] }; }, true],
    ['Pot selected, Cage 1 in it', () => { const ball = sphere(0, 'Ball', 50), c = cage('Cage 1', [300, 0, 0]), pot = group('Pot', [ball, c]); return { objects: [pot, ball, c], selected: [pot] }; }, true],
    ['nothing selected', () => ({ objects: [sphere(0, 'Ball', 50), cage('Cage 1', [300, 0, 0])] }), true],
    // (A cutter hidden by its eye cuts nothing, as any hidden shape takes no part: not waited for.)
    ['Ball selected, Cage 1 set to Subtract at the scene\'s root, biting it, hidden by its eye', () => {
      const ball = sphere(0, 'Ball', 50); return { objects: [ball, cutting(cage('Cage 1', [40, 0, 0], { hidden: true }))], selected: [ball] };
    }, false],
    ['Ball selected, Cage 1 set to Intersect at the scene\'s root', () => { const ball = sphere(0, 'Ball', 50); return { objects: [ball, intersecting(cage('Cage 1', [40, 0, 0]))], selected: [ball] }; }, true],
    // Cage 1, set to Add, held in Knife, a null set to Subtract: Knife cuts with it, as far as Knife's scope reaches.
    ['Ball selected, Cage 1 in Knife, a null set to Subtract at the scene\'s root', () => {
      const ball = sphere(0, 'Ball', 50), c = cage('Cage 1', [40, 0, 0]), knife = cuttingNull('Knife', [c]); return { objects: [ball, knife, c], selected: [ball] };
    }, true],
    ['Ball selected, Ball and Knife (holding Cage 1) in Pot', () => {
      const ball = sphere(0, 'Ball', 50), c = cage('Cage 1', [40, 0, 0]), knife = cuttingNull('Knife', [c]), pot = group('Pot', [ball, knife]);
      return { objects: [pot, ball, knife, c], selected: [ball] };
    }, true],
    ['Ball selected, Knife (holding Cage 1) in a group of its own', () => {
      const ball = sphere(0, 'Ball', 50), c = cage('Cage 1', [40, 0, 0]), knife = cuttingNull('Knife', [c]), other = group('Other', [knife]);
      return { objects: [ball, other, knife, c], selected: [ball] };
    }, false],
    // Copy, an instance of Cage 1: written as its source is, a hidden one too (export-selection.ts exportSDFSources).
    ['Copy selected, an instance of Cage 1, which is hidden by its eye', () => {
      const c = cage('Cage 1', [0, 0, 0], { hidden: true }), copy = instanceOf(c, 100); return { objects: [c, copy], selected: [copy] };
    }, true],
    ['Copy selected, an instance of Cage 1, which is on show', () => { const c = cage('Cage 1'), copy = instanceOf(c, 100); return { objects: [c, copy], selected: [copy] }; }, true],
    ['Ball and Copy selected, Copy an instance of Cage 1, which is hidden by its eye', () => {
      const ball = sphere(-120, 'Ball', 50), c = cage('Cage 1', [0, 0, 0], { hidden: true }), copy = instanceOf(c, 100);
      return { objects: [ball, c, copy], selected: [ball, copy] };
    }, true],
  ];
  for (const [name, make, waits] of scenes) {
    const { objects, selected = [] } = make();
    await helper('coming');
    const done = await exported(objects, selected);
    if (waits ? done.finished !== 'still waiting' || done.waiting !== waitingFor : done.finished !== 'done' || !done.line.startsWith('Exported ') || /Cage|Waiting/.test(`${done.waiting} ${done.line}`))
      wrong.push(`${name}: ${done.finished}, said "${done.waiting}", then "${done.line}"`);
  }
  // Its form refused: named where it takes part, nowhere else.
  setCageGridMaker({ build: () => { throw new Error('This cell would fold over.'); } });
  for (const [name, make, waits] of scenes) {
    const { objects, selected = [] } = make();
    clearCageGrids();
    const done = await exported(objects, selected), named = ' · Cage 1 was left out: its form could not be made (This cell would fold over.)';
    if (done.finished !== 'done' || (waits ? !done.line.endsWith(named) : /Cage/.test(done.line))) wrong.push(`${name}, its form refused: ${done.line}`);
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

test('the Cages left out are named, each once, two at most and then how many more; a sliced Cage\'s pieces are built once', async () => {
  let builds = 0;
  const refusing = () => { clearCageGrids(); builds = 0; setCageGridMaker({ build: () => { builds++; throw new Error('This cell would fold over.'); } }); };
  const why = 'This cell would fold over.';
  refusing();
  // The two pieces of Cage 1, sliced: copies of its record (as a Slice copies it), each its own object.
  const piece = cage('Cage 1'), other = cage('Cage 1 · other side', [0, 0, 0], { record: structuredClone(piece.userData.cage) });
  {
    const done = await exported([sphere(0, 'Ball', 50), piece, other]);
    assert.ok(done.line.endsWith(` · Cage 1 and Cage 1 · other side were left out: their forms could not be made (${why})`), done.line);
    assert.equal(builds, 1, 'the pieces share one record: built once');
  }
  refusing();
  {
    const done = await exported([sphere(0, 'Ball', 50), cage('Cage 1'), cage('Cage 2', [60, 0, 0], { record: cageForm('curl') }), cage('Cage 3', [120, 0, 0], { record: cageForm('handle') })]);
    assert.ok(done.line.endsWith(` · Cage 1 and 2 more were left out: their forms could not be made (${why})`), done.line);
    assert.equal(builds, 3);
  }
  refusing();
  {
    const done = await exported([sphere(0, 'Ball', 50), cage('Cage 1')]);
    assert.ok(done.line.endsWith(` · Cage 1 was left out: its form could not be made (${why})`), done.line);
  }
  // While they are waited for, the footer names two at most too.
  await helper('coming');
  {
    const done = await exported([sphere(0, 'Ball', 50), cage('Cage 1'), cage('Cage 2', [60, 0, 0], { record: cageForm('curl') }), cage('Cage 3', [120, 0, 0], { record: cageForm('handle') })]);
    assert.equal(done.waiting, 'Export STL · Waiting for the forms of Cage 1 and 2 more · Escape cancels');
  }
});

// Bake SDF's scenes, in millimetres (as scripts/cage-release-rules.test.mjs's): Ball, 100 mm across, Blend 0, at the middle.
function bakeScene(more = () => []) {
  const ball = sphere(0, 'Ball', 1.25), objects = [ball];
  enlarged(objects, 40);
  ball.userData.sdf.blend = 0;
  objects.push(...more(ball));
  applyObjectVisibility(objects);
  return { objects, ball };
}
/** Knob, 32 mm across, Blend 10 mm, beneath Ball (the baked form's Blend is 10 mm). */
function knobbed(ball) {
  const knob = sphere(.1, 'Knob', .4);
  enlarged([knob], 40);
  knob.position.y = -52; knob.userData.sdf.blend = 10; knob.userData.parentId = ball.uuid; knob.updateMatrixWorld();
  return [knob];
}

test('Mesh Master, the Hollower and Bake SDF wait for, and name, only the Cages that go into what they write', async () => {
  const wrong = [];
  const named = 'Cage 1 was left out: its form could not be made (This cell would fold over.)';
  // [scene, whether Cage 1 takes part]: 250 mm off, on show; set to Subtract at the scene's root, biting Ball.
  const scenes = [['Cage 1 250 mm off', () => bakeScene(() => [cage('Cage 1', [250, 0, 0])]), false],
    ['Cage 1 set to Subtract, biting Ball', () => bakeScene(() => [cutting(cage('Cage 1', [55, 0, 0]))]), true]];
  for (const [name, make, takes] of scenes) {
    const refused = () => setCageGridMaker({ build: () => { throw new Error('This cell would fold over.'); } });
    clearCageGrids(); refused();
    {
      const { objects, ball } = make(), master = await bakery(objects).collect([ball]).catch(error => ({ refused: error.message }));
      if (master.refused !== undefined || (takes ? master.note !== named : master.note !== undefined)) wrong.push(`Mesh Master, ${name}: ${master.refused ?? master.note}`);
    }
    clearCageGrids(); refused();
    {
      const { objects, ball } = make(), opened = await bakery(objects).collect([ball], true).catch(error => ({ refused: error.message }));
      if (opened.refused !== undefined || (takes ? opened.note !== named : opened.note !== undefined)) wrong.push(`the Hollower, ${name}: ${opened.refused ?? opened.note}`);
    }
    clearCageGrids(); refused();
    {
      const { objects, ball } = make(), line = await bakery(objects).command([ball]);
      if (!line.startsWith(`${takes ? `${named} · ` : ''}Bake SDF · Ball · baked · `) || (!takes && /Cage/.test(line))) wrong.push(`Bake SDF, ${name}: ${line}`);
    }
  }
  // The cage helper never answering: a bake of Ball does not wait for Cage 1 250 mm off.
  await helper('coming');
  {
    const { objects, ball } = bakeScene(() => [cage('Cage 1', [250, 0, 0])]), bakes = bakery(objects);
    const line = await Promise.race([bakes.command([ball]), later(3000).then(() => 'still waiting')]);
    if (!line.startsWith('Bake SDF · Ball · baked · ') || bakes.reports.some(said => /Waiting|Cage/.test(said))) wrong.push(`Bake SDF, the helper never answering: ${bakes.reports.join(' / ')}`);
  }
  // The final review's scene: Ball and Knob baked, Cage 1 250 mm off, the cage helper in trouble. Its fillet cannot reach
  // the baked form from there, and it is no part of the bake: nothing is said of it.
  await helper('troubled');
  {
    const { objects, ball } = bakeScene(knobbed);
    objects.push(cage('Cage 1', [250, 0, 0]));
    applyObjectVisibility(objects);
    const line = await bakery(objects).command([ball]);
    if (!line.startsWith('Bake SDF · Ball and Knob · baked · ') || /Cage/.test(line)) wrong.push(`Bake SDF of Ball and Knob, Cage 1 250 mm off, the helper in trouble: ${line}`);
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// After a refusal that says already that the cage helper could not make a Cage's form just now, Bake SDF does not say
// again that the Cage was left out (it named it twice, past what the footer shows), unless the form of a Cage left out
// could not be made for good. That is judged by the Cages left out (main-bake.ts bakeSDFCommand): judged by every Cage, a
// Cage with no part in the bake, its form refused, brought the note back, naming only the Cage the refusal named. (Wrong
// cures this catches: judged by every Cage, as before; the note never said after such a refusal.)
test('a bake refused for the cage helper\'s trouble names the Cage once, unless a Cage it left out could not be made for good', async () => {
  // The cage helper in trouble with the Rounded box; the cage engine refusing the Curled tentacle, for good.
  const mixed = () => {
    clearCageGrids();
    setCageGridMaker({ build: model => { if (model.verts.length > 20) throw new Error('This cell would fold over.'); throw cageHelperTrouble('The cage helper stopped.'); } });
  };
  const refusal = 'Bake SDF · Nothing changed: the cage helper could not make Cage 1\'s form just now, and the bake would hide it unbaked · Bake again later, or take it out of Ball';
  assert.ok(cageForm('curl').verts.length > 20 && cageForm('box').verts.length <= 20);
  // Cage 1 beneath Ball, baked with it; Cage 2 300 mm off, its form refused already, no part of the bake.
  mixed();
  {
    const { objects, ball } = bakeScene(ball => [cage('Cage 1', [55, 0, 0], { parent: ball }), cage('Cage 2', [300, 0, 0], { record: cageForm('curl') })]);
    await cagesSettled([objects.at(-1)]);
    assert.equal(await bakery(objects).command([ball]), refusal);
  }
  // Cage 2 beneath Ball too: its form could not be made for good, which the refusal does not say.
  mixed();
  {
    const { objects, ball } = bakeScene(ball => [cage('Cage 1', [55, 0, 0], { parent: ball }), cage('Cage 2', [0, 0, 0], { parent: ball, record: cageForm('curl') })]);
    assert.equal(await bakery(objects).command([ball]),
      `${refusal} · Cage 1 and Cage 2 were left out: their forms could not be made (The cage helper stopped. This cell would fold over.)`);
  }
});

// A bake's rules take in more than what it writes: a cut it would take away from a shape it leaves out (a cutter hidden
// with its originals), and the fillet that may grow with a neighbour (main-bake.ts cutsTaken, filletsGrown). A Cage on
// show still being made that they meet is waited for before the bake is judged, as one hidden by its eye is, and the bake
// judges it by its form once it comes. (Stage 1 waited for every Cage on show first, so this came with it. The wrong cure
// this catches: a bake that waits only for what it writes, and for the hidden Cages its rules meet, said such a Cage's
// fillet "may grow" while it was still being made, and refused a bake a cutter of which "may" cut it, though a moment
// later its form was there to judge, out of reach.)
test('a Cage on show still being made that a bake\'s rules meet is waited for, and judged by its form', async () => {
  // Made a moment after it is asked for.
  const slow = () => { clearCageGrids(); setCageGridMaker({ build: model => later(60).then(() => builder.build(model)) }); };
  const wrong = [];
  // Knob beneath Ball; Cage 1 beside Ball, 72 mm off: its fillet with the baked form may grow.
  slow();
  {
    const { objects, ball } = bakeScene(knobbed);
    objects.push(cage('Cage 1', [72, 0, 0]));
    applyObjectVisibility(objects);
    const line = await bakery(objects).command([ball]);
    if (!line.startsWith('Its fillet with Cage 1 may grow: the baked form has one Blend, 10 mm · Bake SDF · Ball and Knob · baked · ')) wrong.push(`Bake SDF, its fillet: ${line}`);
  }
  // Dent, a ball 24 mm across set to Subtract at the scene's root, bites Ball's right side, and is baked with it (hidden
  // with its originals, it would cut Cage 1 no longer); Cage 1 200 mm off, out of its reach.
  const dented = () => {
    slow();
    const dent = sphere(1.3, 'Dent', .3);
    enlarged([dent], 40); dent.userData.sdf = { ...dent.userData.sdf, blend: 0, operation: 'subtract' };
    const { objects, ball } = bakeScene(() => [dent, cage('Cage 1', [200, 0, 0])]);
    return { objects, ball, dent };
  };
  {
    const { objects, ball, dent } = dented(), line = await bakery(objects).command([ball, dent]);
    if (!line.startsWith('Bake SDF · Ball and Dent · baked · ')) wrong.push(`Bake SDF of Ball and Dent: ${line}`);
  }
  {
    const { objects, ball, dent } = dented(), opened = await bakery(objects).collect([ball, dent], true).catch(error => ({ refused: `${error.message} ${error.detail ?? ''}` }));
    if (opened.refused !== undefined) wrong.push(`the Hollower on Ball and Dent: ${opened.refused}`);
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// The Hollower's bakes hide, with its form, a cutter at the scene's root that cuts nothing else on show (main-bake.ts
// panelOwn: left cutting, it would cut the baked wall again); one that cuts another shape too stays, for it. A Cage on
// show still being made counts as hidden until its grid has come, and the Hollower waits first only for the Cages that go
// into what it meshes: Dent, biting Ball and a Cage beside it still being made, was hidden with the originals, and once the
// Cage came Dent's bite in it was filled in, unsaid (7% more of it: the review of item E, 20 December). Now the Hollower
// waits for such a Cage once it knows which cutters reach its form, where one of them reaches the Cage's guess box, and
// judges the cutter by the Cage's form; one the cage helper could not make just now is judged by its guess box, and its
// cutter stays. (Wrong cures this catches: no wait, as before; a wait for every Cage on show, as stage 1 did, which waits
// for a Cage far off; a Cage still being made judged by its guess box with no wait, which keeps a cutter whose reach
// its form is out of; no guess box after the wait, which hides the cutter of a Cage the helper could not make.)
test('the Hollower waits for a Cage still being made that a cutter it would hide may cut, and keeps the cutter for it', async () => {
  // Dent, a ball 24 mm across set to Subtract at the scene's root, at x 52, bites Ball's right side (its box from x 40 to
  // 64); Cage 1, the Rounded box (its points 36 mm across, its surface 30, its guess box 54), at x `at`.
  const scene = at => {
    const dent = sphere(1.3, 'Dent', .3);
    enlarged([dent], 40); dent.userData.sdf = { ...dent.userData.sdf, blend: 0, operation: 'subtract' };
    return { ...bakeScene(() => [dent, cage('Cage 1', [at, 0, 0])]), dent };
  };
  const own = 'Dent cuts this form: a bake keeps the cut as shown, walled, and hides it with the originals (to open the wall there instead, cut the baked form)';
  const kept = 'Dent cuts this form and other shapes: a bake keeps the cut as shown, walled, and it stays, still reaching what is baked';
  // (Each Cage made a moment after it is asked for.)
  const slow = () => { clearCageGrids(); setCageGridMaker({ build: model => later(60).then(() => builder.build(model)) }); };
  const opened = (objects, ball) => Promise.race([bakery(objects).collect([ball], true).then(done => done.note, error => `refused: ${error.message}`), later(3000).then(() => 'still waiting')]);
  const wrong = [];
  // Cage 1 at x 72, across Dent: Dent bites it too, and stays.
  slow();
  {
    const { objects, ball } = scene(72), note = await opened(objects, ball);
    if (note !== kept) wrong.push(`Cage 1 at x 72, still being made: ${note}`);
  }
  // The same through the Hollower's Bake SDF: Dent is left cutting, so that Cage 1 keeps its bite.
  slow();
  {
    const { objects, ball, dent } = scene(72), done = await bakery(objects).bake([ball], { wall: 3 });
    const hidden = visibility.isObjectHidden(dent, objects);
    if (hidden || done.bakedIn.length || !done.line.startsWith('Dent still cuts it · Bake SDF · Ball · hollow · ')) wrong.push(`the Hollower's Bake SDF, Cage 1 at x 72: Dent ${hidden ? 'hidden' : 'live'}: ${done.line}`);
  }
  // Cage 1 at x 86: Dent reaches its guess box (from x 59) and not its surface (from x 71). Waited for, it is judged by its
  // form: out of Dent's reach, so Dent is the Hollower's own.
  slow();
  {
    const { objects, ball } = scene(86), note = await opened(objects, ball);
    if (note !== own) wrong.push(`Cage 1 at x 86, still being made: ${note}`);
  }
  // Cage 1 250 mm off, the cage helper never answering: out of Dent's reach, not waited for.
  await helper('coming');
  {
    const { objects, ball } = scene(250), note = await opened(objects, ball);
    if (note !== own) wrong.push(`Cage 1 250 mm off, the helper never answering: ${note}`);
  }
  // Cage 1 at x 72, the cage helper in trouble: asked for again, its form still does not come. It takes part once it
  // does, so Dent, which may cut it, stays.
  {
    const { objects, ball } = scene(72);
    await helper('troubled', objects);
    const note = await opened(objects, ball);
    if (note !== kept) wrong.push(`Cage 1 at x 72, the helper in trouble: ${note}`);
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// A Cage hidden by its eye, or isolated out of view, counts too where a cutter the Hollower's bakes would hide reaches it
// (main-bake.ts collectForm: hidden with the originals, the cutter would cut it no more, and shown again its cut was gone).
// Still with no form, it is waited for, as one on show is, where such a cutter reaches its guess box, and then judged by
// its form; one out of every such reach is neither waited for nor counted, whatever becomes of its form. (The review of
// track P, 21 December: two wrong cures passed every test. Each fails here: no wait for a Cage hidden or
// isolated out of view, which stops the Hollower for one whose guess box Dent reaches and whose form it does not ("still
// being made ... in a moment"); every Cage with no form counted, which stops it for one 300 mm off. And a wait for every
// such Cage, which waits for good for one 300 mm off that never comes.)
test('the Hollower waits for a Cage hidden or isolated out of view that a cutter it would hide may reach, and judges it by its form; one far off stops nothing', async () => {
  // Dent, a ball 24 mm across set to Subtract at the scene's root, at x 52, bites Ball's right side (its box from x 40 to
  // 64); Cage 1, the Rounded box (its surface 30 mm across, its guess box 54), at x `at`, hidden by its eye or isolated out
  // of view (Ball and Dent isolated).
  const scene = (at, how) => {
    const dent = sphere(1.3, 'Dent', .3);
    enlarged([dent], 40); dent.userData.sdf = { ...dent.userData.sdf, blend: 0, operation: 'subtract' };
    const { objects, ball } = bakeScene(() => [dent, cage('Cage 1', [at, 0, 0], { hidden: how === 'hidden' })]);
    if (how === 'isolated') { visibility.isolateSelection([ball, dent], objects); applyObjectVisibility(objects); }
    return { objects, ball };
  };
  const own = 'Dent cuts this form: a bake keeps the cut as shown, walled, and hides it with the originals (to open the wall there instead, cut the baked form)';
  const opened = (objects, ball) => Promise.race([bakery(objects).collect([ball], true).then(done => done.note, error => `refused: ${error.message}`), later(3000).then(() => 'still waiting')]);
  // (Each Cage made a moment after it is asked for.)
  const slow = () => { clearCageGrids(); setCageGridMaker({ build: model => later(60).then(() => builder.build(model)) }); };
  const wrong = [];
  for (const how of ['hidden', 'isolated']) {
    // At x 86: Dent reaches its guess box (from x 59), not its surface (from x 71). Waited for, and judged by its form.
    slow();
    {
      const { objects, ball } = scene(86, how), note = await opened(objects, ball);
      if (note !== own) wrong.push(`Cage 1 at x 86, ${how}, made a moment after it is asked: ${note}`);
    }
    // 300 mm off, its form never coming, or the cage helper in trouble: out of Dent's reach either way.
    for (const state of ['coming', 'troubled']) {
      const { objects, ball } = scene(300, how);
      await helper(state, objects);
      const note = await opened(objects, ball);
      if (note !== own) wrong.push(`Cage 1 300 mm off, ${how}, ${state === 'coming' ? 'its form never coming' : 'the helper in trouble'}: ${note}`);
    }
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// A bake of one piece of a Slice says which pieces it now blends with ("Not kept apart from ...: they blend where they
// meet", main-bake.ts bakeSlice), judged among those on show whose box a Blend left about it reaches. A Cage piece still
// being made counted as hidden, and had no box: since a bake waits only for the Cages it bakes (item E), the other piece
// of a sliced Cage, still being made (its record apart from the first's, as after an edit, just after a project opens),
// went unnamed, and once made it blended with the baked piece, unsaid (item E's report, 20 December). Now Bake SDF and the
// Hollower wait for such a piece where a Blend may reach its guess box, and judge it by its form; one the cage helper
// could not make just now is judged by its guess box. (Wrong cures this catches: no wait, the guess box alone, which
// names a piece whose form lies out of reach; no guess box after the wait, which leaves out a piece the helper could not
// make; a wait for every piece still being made, which waits for one far off; a piece hidden by its eye counted.)
test('a bake of one piece of a sliced Cage waits for the other piece still being made, where a Blend may reach it, and says they are not kept apart', async () => {
  // The Rounded box, Blend 10 mm, sliced through its middle; Cup holds both pieces and Bite, a cutter of its own 100 mm
  // off (as 'a piece inside a group with a cutter of its own', scripts/slice-bake-piece.test.mjs). The other piece's
  // record made different (a point nudged 0.1 mm), so that its form is made apart from the first's; moved `x` mm along x
  // with all it holds, and hidden by its eye if `hidden`. The cage helper makes the first piece at once, and the other
  // piece as `how` says: a moment after it is asked ('slow'), never ('never'), or not, for its own trouble ('troubled').
  const sliced = async (how, { x = 0, hidden = false } = {}) => {
    await helper('making');
    const c = cage('Cage 1'), objects = [c];
    c.userData.sdf.blend = 10;
    await cagesSettled(objects); applyObjectVisibility(objects);
    const tools = page(objects, { slice: true });
    tools.selection.select([c]);
    tools.cut(tools.pixel(.1, 2), tools.pixel(.1, -2));
    const other = objects.find(object => object.name === 'Cage 1 · other side');
    assert.ok(other, tools.reports.at(-1));
    const bite = sphere(-100, 'Bite', 5), cup = group('Cup', []);
    bite.userData.sdf = { ...bite.userData.sdf, operation: 'subtract', blend: 0 };
    for (const object of [...objects.filter(object => !parentOf(object, objects)), bite]) object.userData.parentId = cup.uuid;
    objects.push(cup, bite);
    const record = structuredClone(other.userData.cage), held = JSON.stringify(Object.assign(record, { verts: record.verts.map((point, i) => i ? point : [point[0] + .004, point[1], point[2]]) }));
    other.userData.cage = record;
    for (const object of withDescendants([other], objects)) { object.position.x += x; object.updateMatrixWorld(true); }
    if (hidden) other.userData.hidden = true;
    clearCageGrids();
    const made = { slow: model => later(60).then(() => builder.build(model)), never: () => new Promise(() => {}),
      troubled: () => Promise.reject(cageHelperTrouble('The cage helper stopped.')) }[how];
    setCageGridMaker({ build: model => JSON.stringify(model) === held ? made(model) : builder.build(model) });
    await cagesSettled(how === 'troubled' ? [c, other] : [c]);
    applyObjectVisibility(objects);
    return { objects, c };
  };
  const apart = 'Not kept apart from Cage 1 · other side: they blend where they meet · ';
  // [how the other piece is made, the scene, how the Bake SDF command's line and the Hollower's Bake SDF line begin]
  const scenes = [
    ['slow', {}, `${apart}Bake SDF · Cage 1 · baked · `, `${apart}Bake SDF · Cage 1 · hollow · `],
    // (Its guess box within the Blend's reach, its form, once made, 15.7 mm clear of the baked piece's.)
    ['slow', { x: 46 }, 'Bake SDF · Cage 1 · baked · ', 'Bake SDF · Cage 1 · hollow · '],
    // (30 mm off: its guess box within the Blend's reach, though the point where it stands is not, which is all the box
    // of a Cage with no form told before.)
    ['troubled', { x: 30 }, `${apart}Bake SDF · Cage 1 · baked · `, `${apart}Bake SDF · Cage 1 · hollow · `],
    ['never', { x: 300 }, 'Bake SDF · Cage 1 · baked · ', 'Bake SDF · Cage 1 · hollow · '],
    ['never', { hidden: true }, 'Bake SDF · Cage 1 · baked · ', 'Bake SDF · Cage 1 · hollow · '],
  ];
  const wrong = [];
  // (Each bake raced against a minute, to catch a wait that never ends. Not three seconds: the Hollower's bakes take
  // about 5 s here, and a runner can be 2.5 times slower; a three-second race passed only because, once the other
  // piece had come, the bake ran to its end without letting a timer run, and one step that did made it say 'still
  // waiting' of a bake that was not (the final review of 22 December). The timer is cleared once the bake ends.)
  const unlessStuck = bake => {
    let timer;
    return Promise.race([bake, new Promise(resolve => { timer = setTimeout(resolve, 60_000, 'still waiting'); })]).finally(() => clearTimeout(timer));
  };
  for (const [how, where, command, hollower] of scenes) {
    const name = `the other piece ${how}${where.x ? `, ${where.x} mm off` : ''}${where.hidden ? ', hidden by its eye' : ''}`;
    {
      const { objects, c } = await sliced(how, where);
      const line = await unlessStuck(bakery(objects).command([c]));
      if (!line.startsWith(command)) wrong.push(`Bake SDF, ${name}: ${line}`);
    }
    {
      const { objects, c } = await sliced(how, where);
      const line = await unlessStuck(bakery(objects).bake([c], { wall: 3 }).then(done => done.line, error => `refused: ${error.message}`));
      if (!line.startsWith(hollower)) wrong.push(`the Hollower's Bake SDF, ${name}: ${line}`);
    }
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// Shell and Matrix, with nothing on show that would make a form, called a Cage still being made hidden, and asked for it
// to be shown ("Nothing shown to hollow: the SDF shapes are hidden (show them, or select them)"; Matrix: "the shapes that
// make the form are hidden (show them)"), as isObjectHidden counts a Cage while its grid is coming. Now both say that its
// form is still being made, by name, or that the cage helper could not make it just now, with when to try again; one
// whose form could not be made is said so, never to be still being made, nor hidden (object-visibility.ts formlessSaid).
// A Cage whose eye is closed is hidden as any shape is. Where the other shapes that would make the form are hidden by
// their eyes, that is said too, after the Cage, as it was before (the review of item E, 20 December: with Ball hidden and
// Cage 1 still being made, Ball went unsaid, and "Shell again in a moment" then hollowed Cage 1 alone). (Wrong cures this
// catches: every Cage with no grid said to be still being made, one refused for good too; the words changed in Shell
// alone, or in Matrix alone; a Cage hidden by its eye said to be still being made; a Cage whose form could not be made
// counted among the hidden shapes; Matrix asking only the shapes in view whether they are hidden.) Matrix's line itself:
// scripts/matrix-out-of-view.test.mjs.
const arrangeSource = readFileSync(new URL('../src/main-arrange.ts', import.meta.url), 'utf8');
const shellStart = arrangeSource.indexOf('  function shellSelection():'), shellEnd = arrangeSource.indexOf('  function shellCommand() {', shellStart);
assert.ok(shellStart >= 0 && shellEnd > shellStart, 'main-arrange.ts still has shellSelection, then shellCommand');
const shellJS = ts.transpileModule(arrangeSource.slice(shellStart, shellEnd), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
/** Shell as the page runs it (main-arrange.ts shellSelection) on `objects` with `selected` selected: the names of what
 * its new group holds, or why it refused. */
function shelled(objects, selected = []) {
  let grouped = null;
  const scope = { isInteracting: () => false, getSelected: () => selected, objects, shellForm: exportSelection.shellForm, isModifier, isLocator, withDescendants,
    sdfAddingSolids, isSDF, normalizeSDF, isObjectHidden: visibility.isObjectHidden, formlessSaid: visibility.formlessSaid, beginEdit() {},
    groupUnder: roots => { grouped = roots; return { userData: {} }; }, normalizeShellSDF: () => ({ operation: 'shell', wall: 2 }), defaultShellWall: () => 2,
    shellShapeBounds: () => null, modifiers: { update() {} }, selection: { select() {} }, updateObjectCount() {}, commitEdit() {},
    // (What Shell keeps of a Field or Lattice beside what it hollows: sdf-deformation.ts keepingBends.)
    bendsOf, keepingBends, changedBendsLine, keysFor: () => [] };
  const done = new Function(...Object.keys(scope), `${shellJS}\nreturn shellSelection;`)(...Object.values(scope))();
  return done.group ? grouped.map(object => object.name).join(', ') : done.refused;
}

test('Shell and Matrix say a Cage\'s form is still being made, or could not be made, never that it is hidden', async () => {
  const wrong = [];
  const refusing = { build: () => { throw new Error('This cell would fold over.'); } };
  // (Ball hidden by its eye, Cage 1 beside it; what each says of the other shapes, hidden.)
  const hiddenBall = () => { const ball = sphere(0, 'Ball', 50); ball.userData.hidden = true; return [ball, cage('Cage 1', [120, 0, 0])]; };
  const shellHidden = 'the other SDF shapes are hidden (show them, or select them)', matrixHidden = 'the other shapes that make the form are hidden (show them)';
  // [scene, how the helper stands, what Shell says with nothing selected, what Matrix says of the form out of view]
  const scenes = [
    ['Cage 1 alone', 'coming', () => [cage('Cage 1')],
      'Nothing shown to hollow: Cage 1\'s form is still being made (Shell again in a moment).', { said: 'Cage 1\'s form is still being made' }],
    ['Cage 1 alone', 'troubled', () => [cage('Cage 1')],
      'Nothing shown to hollow: the cage helper could not make Cage 1\'s form just now (Shell again later).', { said: 'the cage helper could not make Cage 1\'s form just now' }],
    ['Cage 1 alone', 'refused', () => [cage('Cage 1')],
      'Nothing shown to hollow: Cage 1\'s form could not be made, and a shape with no form takes no part.', { said: 'Cage 1\'s form could not be made, and a shape with no form takes no part' }],
    ['Cage 1 alone, hidden by its eye', 'coming', () => [cage('Cage 1', [0, 0, 0], { hidden: true })],
      'Nothing shown to hollow: the SDF shapes are hidden (show them, or select them).', 'hidden'],
    ['Ball hidden by its eye, Cage 1 beside it', 'coming', hiddenBall,
      `Nothing shown to hollow: Cage 1's form is still being made (Shell again in a moment); ${shellHidden}.`, { said: `Cage 1's form is still being made; ${matrixHidden}` }],
    ['Ball hidden by its eye, Cage 1 beside it', 'troubled', hiddenBall,
      `Nothing shown to hollow: the cage helper could not make Cage 1's form just now (Shell again later); ${shellHidden}.`,
      { said: `the cage helper could not make Cage 1's form just now; ${matrixHidden}` }],
    ['Ball hidden by its eye, Cage 1 beside it', 'refused', hiddenBall,
      `Nothing shown to hollow: Cage 1's form could not be made, and a shape with no form takes no part; ${shellHidden}.`,
      { said: `Cage 1's form could not be made, and a shape with no form takes no part; ${matrixHidden}` }],
    // (Ball hidden and isolated out of view, Cage 1 isolated: hidden all the same, though not in view.)
    ['Ball hidden by its eye, Cage 1 beside it and isolated', 'coming', () => { const objects = hiddenBall(); visibility.isolateSelection([objects[1]], objects); return objects; },
      `Nothing shown to hollow: Cage 1's form is still being made (Shell again in a moment); ${shellHidden}.`, { said: `Cage 1's form is still being made; ${matrixHidden}` }],
    // (Cage 2's form could not be made: it is not hidden, and nothing else is.)
    ['Cage 1 still being made, Cage 2 whose form could not be made', 'mixed', () => [cage('Cage 1'), cage('Cage 2', [120, 0, 0], { record: cageForm('curl') })],
      'Nothing shown to hollow: Cage 1\'s form is still being made (Shell again in a moment).', { said: 'Cage 1\'s form is still being made' }],
  ];
  for (const [name, stands, make, shell, matrix] of scenes) {
    const objects = make();
    if (stands === 'refused') { clearCageGrids(); setCageGridMaker(refusing); await cagesSettled(objects); }
    // ('mixed': the Curled tentacle refused, the Rounded box never answered.)
    else if (stands === 'mixed') {
      clearCageGrids(); setCageGridMaker({ build: model => model.verts.length > 20 ? Promise.reject(new Error('This cell would fold over.')) : new Promise(() => {}) });
      await cagesSettled(objects.filter(object => object.userData.cage.verts.length > 20));
    } else await helper(stands, objects);
    applyObjectVisibility(objects);
    const said = shelled(objects), out = sdfFormOutOfView(objects);
    if (said !== shell) wrong.push(`Shell, ${name}, ${stands}: ${said}`);
    if (JSON.stringify(out) !== JSON.stringify(matrix)) wrong.push(`Matrix, ${name}, ${stands}: ${JSON.stringify(out)}`);
  }
  // Selected, a Cage still being made goes into a Shell as any shape does: it takes part once it comes. With Ball on show
  // beside it, Matrix has a form to check.
  await helper('coming');
  {
    const c = cage('Cage 1'), objects = [sphere(0, 'Ball', 50), c];
    applyObjectVisibility(objects);
    const said = shelled(objects, [c]), out = sdfFormOutOfView(objects);
    if (said !== 'Cage 1') wrong.push(`Shell of Cage 1 selected: ${said}`);
    if (out !== '') wrong.push(`Matrix with Ball on show: ${JSON.stringify(out)}`);
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});

// A Cage hidden by its eye, or isolated out of view, that the cage helper could not make just now, within the reach of
// a cutter the Hollower's bakes would hide: hidden with the originals, the cutter would cut it no more, and once its
// form came its cut was gone, so the Hollower stops and says so. Its way out works at once: shown, such a Cage counts by
// its guess box, as one on show does, and keeps the cutter, which stays. ("Open the Hollower again later" gave no way
// out, and the helper's trouble may last: the review of track P, 21 December. Wrong cure failing here: those words.)
test('the Hollower stopped by a Cage out of view that the cage helper could not make just now says to show it, and so shown it opens', async () => {
  const { panelRefused } = await load('panel-refusal');
  const kept = 'Dent cuts this form and other shapes: a bake keeps the cut as shown, walled, and it stays, still reaching what is baked';
  const wrong = [];
  for (const how of ['hidden', 'isolated']) {
    // Dent, a Subtract ball 24 mm across at the scene's root at x 52; Cage 1 at x 72, across Dent.
    const dent = sphere(1.3, 'Dent', .3);
    enlarged([dent], 40); dent.userData.sdf = { ...dent.userData.sdf, blend: 0, operation: 'subtract' };
    const shape = cage('Cage 1', [72, 0, 0], { hidden: how === 'hidden' }), { objects, ball } = bakeScene(() => [dent, shape]);
    if (how === 'isolated') { visibility.isolateSelection([ball, dent], objects); applyObjectVisibility(objects); }
    await helper('troubled', objects);
    const opened = () => Promise.race([bakery(objects).collect([ball], true).then(done => done.note, error => {
      const refused = panelRefused(error);
      return refused ? `refused: ${refused.message} ${refused.detail}` : `failed: ${error.message}`;
    }), later(3000).then(() => 'still waiting')]);
    const said = await opened();
    if (said !== 'refused: Dent may also cut Cage 1, whose form the cage helper could not make just now: the Hollower\'s bakes would hide Dent, and any cut there would close. '
      + 'Show Cage 1, and open the Hollower again.') wrong.push(`Cage 1 ${how}: ${said}`);
    visibility.showObjects([shape], objects); applyObjectVisibility(objects);
    const shown = await opened();
    if (shown !== kept) wrong.push(`Cage 1 ${how}, then shown: ${shown}`);
  }
  assert.equal(wrong.length, 0, wrong.join('\n'));
});
