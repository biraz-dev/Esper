import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';
import { sphere } from './slice-kit.mjs';
import { exportedOnPage, helperRunner, madeAnew } from './export-page-kit.mjs';

// Export STL pressed while a Cage that goes into the file has its newest form still to come (its points just moved):
// it waits for that form, the scene held ("Export STL · Waiting for Cage 1's form · Escape cancels"). The Scene list
// takes clicks meanwhile, and the export read the selection afresh once the wait was over. So a row clicked while it
// waited was written in place of what was selected at the press, under the usual line ("Exported 1 mesh object(s) to
// esper.stl in millimetres"); and a Cage of that row's own was never waited for. Now the file is the selection made at
// the press, or none: where the selection is no longer the same objects in the same order, the export stops, writes
// nothing and says so, as the Slice, Make Panels and Bake SDF do. The same rows chosen again are no change.
//
// Seen failing before the change: each of the four cases went on and wrote a file. Ball's, where Cage 1 had been
// selected; Cage 2 as it stood before its points moved, its newest form never waited for; and a file of two objects
// where a row was added, or the two were chosen in the other order ("Exported 2 mesh object(s) to esper.stl in
// millimetres"). Wrong cures, each run and failing the first test: the second look missing; only the count of rows
// compared (Ball for Cage 1 passes it); any click stops (the same row clicked again makes a new list); the rows compared
// in any order; the stop said, and the export carried on; the stop thrown as an Escape, which says "STL export
// cancelled" alone; the stop said before the footer is put back to what it said before the wait, so that nothing is
// said; the selection taken once the wait is over, not at the press. And one that the second test catches: the
// selection looked at again after the file is written too, which says "nothing written" of a file just written.
//
// The rows are compared by their ids, not as the objects they are: the page put a Detail that the engine refused back
// from its undo history, which made every object of the scene anew under its own id, the same rows selected. Coming
// while the export waited, that stopped it with "The selection changed" though nobody had clicked (the review of 23
// December, in the test browser, a refusal stood in for the engine's: two Cages to Fine, the second's refused). Seen
// failing before the change (the case `anew`). Since 24 December the levels alone go back, on the Cages as they stand
// (main.ts putCageDetailBack); a scene made anew under its own ids is still no change of the selection.
const generated = name => readFileSync(new URL(`../src/generated/${name}`, import.meta.url));
const { cageLab } = await import('../src/generated/cage-scripts.js');
const { createCageBuilder } = await load('cage-build');
const { cageForm } = await load('cage-forms');
const { newCageMesh, setCageDetail, cageDetailOf } = await load('cage-record');
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown, cageDetailChanged } = await load('cage-volumes');
const builder = await createCageBuilder({ simd: generated('cage.wasm'), plain: generated('cage-plain.wasm') }, generated('sphere.wasm'), cageLab());

/** A Cage named `name`, the Rounded box, at x `at` (millimetres), Blend 0. */
function cage(name, at) {
  const mesh = newCageMesh(structuredClone(cageForm('box')), new THREE.MeshMatcapMaterial(), 'white');
  mesh.userData.parentId = null; mesh.userData.sdf.blend = 0; mesh.name = name; mesh.position.x = at; mesh.updateMatrixWorld();
  return mesh;
}
/** A ball named `name`, 24 mm across, at x `at`, Blend 0. */
function ball(name, at) {
  const mesh = sphere(at, name, 12);
  mesh.userData.sdf.blend = 0; mesh.updateMatrixWorld();
  return mesh;
}
/** Ball, Ball 2, Cage 1 and Cage 2 side by side, apart. */
function scene() {
  const first = ball('Ball', 0), second = ball('Ball 2', -60), one = cage('Cage 1', 80), two = cage('Cage 2', 160);
  return { ball: first, second, one, two, objects: [first, second, one, two] };
}
/** `mesh`'s points on one side moved 10 mm out, as a drag leaves its record. */
const moved = mesh => {
  const record = mesh.userData.cage;
  mesh.userData.cage = { ...record, verts: record.verts.map(point => point[0] > 0 ? [point[0] + .4, point[1], point[2]] : point), freeform: true };
};
/** The cage helper making grids, its settled ones held until `open()`. */
function gated() {
  let open; const gate = new Promise(resolve => { open = resolve; });
  return { open: () => open(), maker: { build: (model, pixel = 0, ask) => pixel > 0 ? builder.build(model, pixel, ask) : gate.then(() => builder.build(model, pixel, ask)) } };
}
/** Export STL pressed on the page beside `objects` with `chosen` selected (scripts/export-page-kit.mjs), its jobs run by
 * `runner`. `footer`: what the footer says meanwhile. `click(rows)`: rows clicked in the Scene list, the selection a new
 * list, as the page makes it. `done`: its last line and the file written, by its digest (none: nothing was written);
 * or, where it has not ended in 30 s, that it has not (awaited, a wait nothing ends would hang the suite). */
function pressed(objects, chosen, runner = helperRunner) {
  let rows = [...chosen], timer;
  const footer = { textContent: '' }, exporting = exportedOnPage(objects, () => rows, { status: footer, runner });
  const done = Promise.race([exporting, new Promise(resolve => { timer = setTimeout(() => resolve({ line: 'still exporting' }), 30_000); })]).finally(() => clearTimeout(timer));
  return { footer, done, click(next) { rows = [...next]; } };
}
/** What the footer of `press` says once it says `line`, or after 2 s whatever it says then. */
async function says(press, line) {
  for (let i = 0; i < 400 && press.footer.textContent !== line; i++) await new Promise(resolve => setTimeout(resolve, 5));
  return press.footer.textContent;
}
const waiting = 'Export STL · Waiting for Cage 1\'s form · Escape cancels';
const changed = 'STL export cancelled · The selection changed while it waited · nothing written';
const exported = count => `Exported ${count} mesh object(s) to esper.stl in millimetres`;

test('Export STL writes the selection made at the press or nothing: a row clicked in the Scene list while it waits for a Cage\'s form stops it', async () => {
  try {
    // What a file of each alone holds: Ball; Cage 1 with its points moved; Cage 2 as it stood, and with its points moved
    // (twice: its record is its own, and so is its grid).
    const alone = {};
    for (const [name, chosen] of [['Ball', made => made.ball], ['Cage 1, moved', made => { moved(made.one); return made.one; }], ['Cage 2 as it stood', made => made.two],
      ['Cage 2, moved', made => { moved(made.two); moved(made.two); return made.two; }]]) {
      clearCageGrids(); setCageGridMaker(builder);
      const made = scene();
      alone[name] = await exportedOnPage(made.objects, [chosen(made)]);
      assert.equal(alone[name].line, exported(1), name);
    }
    assert.equal(new Set(Object.values(alone).map(({ file }) => file)).size, 4, 'each of the four is a file of its own');
    const holding = file => !file ? 'nothing' : Object.keys(alone).find(name => alone[name].file === file) ?? 'something else';
    // Cage 1 and Cage 2 made and shown; then the points of both moved, their newest grids held back. Export STL pressed
    // with `atPress` selected: it waits for Cage 1's form, and says so. `meanwhile` clicked in the Scene list. Then the
    // grids come.
    const run = async (atPress, meanwhile) => {
      clearCageGrids(); setCageGridMaker(builder);
      const made = scene();
      await cagesSettled([made.one, made.two]); cageShown(made.one); cageShown(made.two);
      const helper = gated(); setCageGridMaker(helper.maker);
      moved(made.one); moved(made.two); moved(made.two);
      const press = pressed(made.objects, atPress(made));
      let waited, done;
      try { waited = await says(press, waiting); press.click(meanwhile(made)); } finally { helper.open(); done = await press.done; }
      return { waited, line: done.line, wrote: holding(done.file) };
    };
    const seen = {
      // Cage 1 selected at the press. Ball's row clicked meanwhile: Ball's file was written.
      clicked: await run(made => [made.one], made => [made.ball]),
      // Cage 2's row clicked meanwhile: it was written with no wait for its own newest form.
      cageOfItsOwn: await run(made => [made.one], made => [made.two]),
      // Ball's row Shift-clicked meanwhile, so that both are selected.
      added: await run(made => [made.one], made => [made.one, made.ball]),
      // Cage 1 and Ball selected at the press; meanwhile the same two chosen in the other order.
      reordered: await run(made => [made.one, made.ball], made => [made.ball, made.one]),
      // Cage 1's own row clicked again: the same selection, a new list. The export goes on, and writes Cage 1 as moved.
      same: await run(made => [made.one], made => [made.one]),
      // Nothing clicked, but every object of the scene made anew under its own id meanwhile: the same rows. It goes on.
      anew: await run(made => [made.one], made => madeAnew(made.objects, [made.one])),
    };
    const stopped = { waited: waiting, line: changed, wrote: 'nothing' };
    assert.deepEqual(seen, { clicked: stopped, cageOfItsOwn: stopped, added: stopped, reordered: stopped,
      same: { waited: waiting, line: exported(1), wrote: 'Cage 1, moved' }, anew: { waited: waiting, line: exported(1), wrote: 'Cage 1, moved' } });
  } finally { setCageGridMaker(undefined); clearCageGrids(); }
});

// What must not start happening. With no Cage in what is written the export waits for no form, and takes the selection
// as it stands at the press: a row clicked while the form is meshed stops nothing, and the file is that selection's, as
// it always was. And the line counts what the file holds: it counted the rows selected once the file was written, so
// that a row Shift-clicked while Ball was meshed made it "Exported 2 mesh object(s)" of a file of Ball alone (seen
// failing before the change, as the review of 23 December found it).
test('with no Cage to wait for, a row clicked while Export STL meshes stops nothing: the file is the selection made at the press, and the line counts what it holds', async () => {
  try {
    clearCageGrids(); setCageGridMaker(builder);
    const alone = {};
    for (const name of ['ball', 'second']) { const made = scene(); alone[name] = await exportedOnPage(made.objects, [made[name]]); }
    assert.notEqual(alone.ball.file, alone.second.file, 'each ball is a file of its own');
    // (The row is clicked as the mesher is handed the export's first job: the selection has been read by then.)
    const run = async rows => {
      const made = scene();
      let jobs = 0, press;
      press = pressed(made.objects, [made.ball], { run(job, key) { if (!jobs++) press.click(rows(made)); return helperRunner.run(job, key); }, cancel() {} });
      const done = await press.done;
      return { clickedWhileMeshing: jobs > 0, line: done.line, wrote: done.file === alone.ball.file ? 'Ball' : done.file === alone.second.file ? 'Ball 2' : done.file ? 'something else' : 'nothing' };
    };
    const ballsFile = { clickedWhileMeshing: true, line: exported(1), wrote: 'Ball' };
    // Ball 2's row clicked in Ball's place; and Shift-clicked, so that both are selected as the file is written.
    assert.deepEqual({ inItsPlace: await run(made => [made.second]), added: await run(made => [made.ball, made.second]) }, { inItsPlace: ballsFile, added: ballsFile });
  } finally { setCageGridMaker(undefined); clearCageGrids(); }
});

// A level of Detail chosen in the Inspector that cannot be made goes back while the export waits (main.ts
// putCageDetailBack), and the file holds each Cage at the level it went back to. The footer said that the level went
// back, where none of its Cages was selected, but the export's next line took that away at once, and its last said
// nothing of it: a file of Balanced where Extra fine had been chosen (the review of the joined branch, 24 December; seen
// failing before the change). Now the export's own line says it, of every Cage it went back for.
test('a level of Detail that goes back while Export STL waits is said in the line of the file, which holds the Cages at the level they went back to', async () => {
  const why = 'its grid would hold 18.0 million samples', pair = () => { const made = scene(); moved(made.two); return made; };
  try {
    clearCageGrids(); setCageGridMaker(builder);
    const plain = pair(), balanced = await exportedOnPage(plain.objects, [plain.one, plain.two]);
    clearCageGrids(); setCageGridMaker(builder);
    const { one, two, objects } = pair(), cages = [one, two];
    await cagesSettled(cages); cages.forEach(cageShown);
    // Extra fine chosen for both in one step: Cage 1's is made, Cage 2's refused, and both go back.
    let open; const gate = new Promise(resolve => { open = resolve; }), widest = Math.max(...two.userData.cage.verts.map(([x]) => x));
    setCageGridMaker({ build: (model, pixel, ask) => ask?.factor !== 2 ? builder.build(model, pixel, ask)
      : gate.then(() => { if (Math.max(...model.verts.map(([x]) => x)) === widest) throw new Error(why); return builder.build(model, pixel, ask); }) },
      undefined, ({ from }) => { for (const mesh of cages) setCageDetail(mesh, from); return cages; });
    for (const mesh of cages) setCageDetail(mesh, 'extra-fine');
    for (const mesh of cages) { cageDetailChanged(mesh, 'balanced', 1); cageShown(mesh); }
    const press = pressed(objects, cages), wait = 'Export STL · Waiting for the forms of Cage 1 and Cage 2 · Escape cancels';
    let waited; try { waited = await says(press, wait); } finally { open(); }
    const { line, file } = await press.done;
    assert.deepEqual({ waited, line, levels: cages.map(mesh => cageDetailOf(mesh).id), asAtBalanced: file === balanced.file },
      { waited: wait, line: `${exported(2)} · Cage 1 and Cage 2 are written at Balanced: Extra fine could not be made (${why})`, levels: ['balanced', 'balanced'], asAtBalanced: true });
  } finally { setCageGridMaker(undefined); clearCageGrids(); }
});

// While the file is made the footer says so, of every export, whether or not it waited for a form first. It went on
// saying what it had said before the press: after a stop, "STL export cancelled · … · nothing written", standing while
// the next file was made (the review of the joined branch, 24 December; seen failing before the change).
test('while Export STL makes a file the footer says that it is meshing, not what stood there before the press', async () => {
  try {
    clearCageGrids(); setCageGridMaker(builder);
    const made = scene(), meanwhile = new Set();
    const press = pressed(made.objects, [made.ball], { run(job, key) { meanwhile.add(press.footer.textContent); return helperRunner.run(job, key); }, cancel() {} });
    press.footer.textContent = changed;
    const { line } = await press.done;
    assert.deepEqual({ meanwhile: [...meanwhile], line }, { meanwhile: ['Export STL · Meshing · Escape cancels'], line: exported(1) });
  } finally { setCageGridMaker(undefined); clearCageGrids(); }
});
