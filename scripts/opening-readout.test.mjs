import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Stats → Last project opened (src/main.ts openingStep, watchOpening and
// openingReadout, cut out and run with stand-ins for the session's counts of
// grids and display textures read back and made): what the opening took, to
// compare machines by. Once its first whole frame is drawn the line is the
// opening's own: a Detail changed later, or another mesh converted, is not
// the opening's work.
const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const from = source.indexOf('  const openingStep = (step:'), to = source.indexOf('  const volumesHeld = new Set<string>();', from);
const passage = ts.transpileModule(source.slice(from, to), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

function session() {
  const grids = { stored: 0, converted: 0 }, textures = { stored: 0, built: 0 };
  // (The clock, where a test sets it; and when a grid was last counted, as volume-source.ts counts them.)
  let clock = null, countedAt = -Infinity;
  // (No fence to be had: the first whole frame is timed to its end, at once.)
  const scope = { gridCounts: () => grids, gridCountedAt: () => countedAt, volumeTextures: { report: () => ({ ...textures }), warm() {} },
    viewport: { dataset: {} }, sdfWorker: {}, gl: { fenceSync: () => null, flush() {} }, performance: { now: () => clock ?? performance.now() } };
  const made = new Function(...Object.keys(scope), `let opening = null;\n${passage}
    return { step: openingStep, drawn: () => watchOpening(opening), said: () => openingReadout(opening), note: name => { opening[name] = performance.now(); } };`)(...Object.values(scope));
  // `counted`: a grid come to the page, counted as volume-source.ts retainVolumeResult counts it, however it came.
  return { ...made, grids, textures, at: ms => { clock = ms; }, counted: kind => { grids[kind]++; countedAt = clock ?? performance.now(); } };
}

test('the last project opened keeps saying what its opening read back and made, whatever is converted or built after it', () => {
  assert.ok(from > 0 && to > from, 'main.ts holds the passage');
  const s = session();
  s.step('start'); s.step('read'); s.step('decoded'); s.step('opened');
  // Its grid read back, then its textures built, each noted as main.ts notes them; then its first whole frame.
  s.grids.stored++; s.note('grid');
  s.textures.built++; s.note('textures');
  s.drawn();
  const said = s.said();
  assert.match(said, /^file read [\d.]+ s · checked [\d.]+ s · scene [\d.]+ s · grids \+[\d.]+ s \(1 read back\) · textures \+[\d.]+ s \(1 built\) · first whole frame \+[\d.]+ s · [\d.]+ s in all$/);
  // Later, Detail changed: a grid converted and textures built again.
  s.grids.converted++; s.textures.built++;
  assert.equal(s.said(), said, 'the opening\'s line is as it was');
  // A project opened again: counted afresh from its own start.
  s.step('start'); s.step('read'); s.step('decoded'); s.step('opened');
  s.textures.stored++; s.note('textures');
  assert.match(s.said(), / · textures \+[\d.]+ s \(1 read back\) · drawing$/, 'its own textures, nothing of the last opening\'s');
});

// With Stats open the meshes are kept, so the mesher makes a converted mesh's
// grid, and the display asks for none (main.ts convertForDisplay, which notes
// when the grid it asked for came). The opening's grids are said all the same,
// timed to when the grid came, and its textures from then.
test('the last project opened says its grids and when they came where the mesher made them, as while Stats is open', () => {
  const s = session();
  s.at(0); s.step('start'); s.at(100); s.step('read'); s.at(200); s.step('decoded'); s.at(300); s.step('opened');
  // Made by the mesher a second after the scene: counted, noted by no conversion for the display.
  s.at(1300); s.counted('converted');
  s.at(1800); s.textures.built++; s.note('textures');
  s.at(1900); s.drawn();
  assert.equal(s.said(), 'file read 0.10 s · checked 0.10 s · scene 0.10 s · grids +1.00 s (1 converted) · textures +0.50 s (1 built) · first whole frame +0.10 s · 1.90 s in all');
  // Asked for by the display: timed as it notes it, when its conversion is done (just after the grid is counted), as before.
  const t = session();
  t.at(0); t.step('start'); t.at(100); t.step('read'); t.at(200); t.step('decoded'); t.at(300); t.step('opened');
  t.at(1300); t.counted('stored'); t.at(1350); t.note('grid');
  t.at(1800); t.textures.built++; t.note('textures');
  t.at(1900); t.drawn();
  assert.equal(t.said(), 'file read 0.10 s · checked 0.10 s · scene 0.10 s · grids +1.05 s (1 read back) · textures +0.45 s (1 built) · first whole frame +0.10 s · 1.90 s in all');
  // A grid counted before the opening began is not the opening's.
  const u = session();
  u.at(50); u.counted('converted');
  u.at(100); u.step('start'); u.at(200); u.step('read'); u.at(300); u.step('decoded'); u.at(400); u.step('opened');
  u.at(900); u.textures.stored++; u.note('textures'); u.at(1000); u.drawn();
  assert.equal(u.said(), 'file read 0.10 s · checked 0.10 s · scene 0.10 s · textures +0.50 s (1 read back) · first whole frame +0.10 s · 0.90 s in all');
});
