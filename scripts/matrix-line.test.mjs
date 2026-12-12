import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// The words of Matrix's line (src/matrix-line.ts).
const { matrixLine, pieceLine, solidsSaid } = await load('matrix-line');
const { STATE } = await load('matrix-release');

const area = (state, points, overlap = 0) => ({ state, points, overlap, centre: [0, 0, 0] });
const arrangement = (pieces, areas) => ({ pieces, pulls: [], centres: [], roles: [], grid: new Uint8Array(0), areas,
  counts: { clear: 100, lowDraft: 0, tolerated: areas.filter(a => a.state === STATE.tolerated).length,
    trapped: areas.filter(a => a.state === STATE.trapped).reduce((n, a) => n + a.points, 0), unresolved: areas.filter(a => a.state === STATE.unresolved).length } });
const result = (arrangements, byBudget, fewest) => ({ pass: 'fine', rough: false, arrangements, byBudget, fewest, origin: [0, 0, 0], cell: 1, dims: [1, 1, 1],
  points: 100, tolerance: .05, spacing: .9, ms: 0 });
const tail = ' · checked to 0.05 mm at 0.9 mm spacing · Surface proposal: solid pieces not yet checked';

test('two blocks that release everything say so, and nothing more', () => {
  const halves = arrangement(2, []);
  assert.equal(matrixLine(result([halves], [], 2), halves, null, 'mm', () => null, false), `Two blocks: everything releases${tail}`);
});

test('areas of a point or two are counted together as small spots; larger ones by their state, the one named', () => {
  const halves = arrangement(2, [area(STATE.trapped, 40, 2.1), area(STATE.unresolved, 1), area(STATE.unresolved, 2), area(STATE.tolerated, 1, .2), area(STATE.unresolved, 7)]);
  const best = arrangement(3, [area(STATE.unresolved, 1), area(STATE.unresolved, 2)]);
  const line = matrixLine(result([halves, best], [], 3), best, null, 'mm', a => a.points === 40 ? 'Nose' : null, false);
  assert.equal(line, `Two blocks: 1 trapped area on Nose (2.1 mm), 1 unresolved area, 3 small spots · Best found: 3 pieces, nothing trapped, 2 small spots${tail}`);
});

test('trapped spots are never called nothing trapped; held to two pieces, the two blocks are named once', () => {
  const halves = arrangement(2, [area(STATE.trapped, 30, 1.2)]);
  const best = arrangement(4, [area(STATE.trapped, 2, .4)]);
  const r = result([halves, best], [], null);
  assert.equal(matrixLine(r, best, null, 'units', () => null, true),
    'Two blocks: 1 trapped area (1.2) · Best found within 12: 4 pieces, 1 small trapped spot · checked to 0.05 at 0.9 spacing · Surface proposal: solid pieces not yet checked · updating…');
  assert.match(matrixLine({ ...r, fewest: 5 }, halves, 2, 'mm', () => null, false), /^Two blocks: 1 trapped area \(1\.2 mm\) · Within 2: the two blocks; none trapped at 5 · checked/);
  // (When the arrangement shown first holds paint that its pull cannot release, no budget is promised free of traps.)
  assert.doesNotMatch(matrixLine({ ...r, fewest: 5, byBudget: [-1, -1, 0, 0, 0, 0], arrangements: [halves] }, halves, 2, 'mm', () => null, false), /none trapped at/);
});

test('at Detail: Fine a small spot is the same patch of surface: four times the points', () => {
  // Eight points at Fine are two at Normal: a small spot still. Twelve are an area.
  const halves = arrangement(2, [area(STATE.trapped, 160, 2.1), area(STATE.unresolved, 8), area(STATE.trapped, 11, .3), area(STATE.unresolved, 12)]);
  const r = result([halves], [], null);
  assert.match(matrixLine(r, halves, null, 'mm', () => null, false), /^Two blocks: 2 trapped areas \(2\.1 mm\), 2 unresolved areas · /);
  assert.match(matrixLine({ ...r, detail: 'fine' }, halves, null, 'mm', () => null, false), /^Two blocks: 1 trapped area \(2\.1 mm\), 1 unresolved area, 1 small trapped spot, 1 small spot · /);
});

// The check of the pieces as solids of plaster (src/matrix-removal.ts), in the line's last words.
const removal = (over = {}) => ({ blocks: [], unresolved: [], order: [0, 1, 2], stuck: [], behind: [], anyOrder: false, sure: true, coarse: false, trapped: 0, reasons: [], ...over });

test('solid pieces: not yet checked without a check; any order only where the check says so; the line ends with it', () => {
  assert.equal(solidsSaid(undefined), 'Surface proposal: solid pieces not yet checked');
  assert.equal(solidsSaid(removal({ anyOrder: true })), 'Solid pieces: they come off in any order');
  const halves = { ...arrangement(2, []), removal: removal({ anyOrder: true, order: [0, 1] }) };
  assert.equal(matrixLine(result([halves], [], 2), halves, null, 'mm', () => null, false),
    'Two blocks: everything releases · checked to 0.05 mm at 0.9 mm spacing · Solid pieces: they come off in any order');
});

test('solid pieces: an order is given as the pieces are numbered on screen, and whether it can be relied on', () => {
  assert.equal(solidsSaid(removal({ blocks: [[0, 2, .1]], order: [1, 2, 0] })), 'Solid pieces: they come off in the order 2, 3, 1');
  assert.equal(solidsSaid(removal({ blocks: [[0, 2, .1]], order: [1, 2, 0], unresolved: [[1, 0, .001, 1]] })),
    'Solid pieces: they come off in the order 2, 3, 1; 1 pair of pieces could not be told apart at their border, and the order holds either way');
  assert.equal(solidsSaid(removal({ blocks: [[0, 2, .1]], order: [1, 2, 0], unresolved: [[1, 0, .001, 1], [2, 1, .001, 1]], sure: false })),
    'Solid pieces: they come off in the order 2, 3, 1, not certain (2 pairs of pieces could not be told apart at their border)');
  // Nothing in the way, yet not "any order": a rough look, or surface the first check still holds.
  assert.equal(solidsSaid(removal({ sure: false, coarse: true, reasons: ['the points are too far apart for this wall (5.0 spacings thick): a rough look only'] })),
    'Solid pieces: nothing found in the way, not certain (a rough look only: the points are too far apart for this wall)');
  // The form itself may hold a piece: said as that, before any doubt about a border; a pair found from both sides is one pair.
  assert.equal(solidsSaid(removal({ blocks: [[0, 2, .1]], order: [1, 2, 0], unresolved: [[1, -1, .001, 0], [1, 0, .001, 1], [0, 1, .001, 1]], sure: false })),
    'Solid pieces: they come off in the order 2, 3, 1, not certain (the form may hold piece 2, and 1 pair of pieces could not be told apart at their border)');
  assert.equal(solidsSaid(removal({ unresolved: [[2, -1, .001, 2]], sure: false })),
    'Solid pieces: they come off in the order 1, 2, 3, not certain (the form may hold piece 3)');
  assert.equal(solidsSaid(removal({ sure: false, trapped: 12, reasons: ['the surface check still holds 12 points'] })),
    'Solid pieces: nothing found in the way, not certain (12 points of the surface are still trapped)');
});

test('solid pieces: with no order, what the form holds, what blocks each other and what waits behind', () => {
  assert.equal(solidsSaid(removal({ order: null, blocks: [[0, 1, .2], [1, 0, .2], [2, 0, .1]], stuck: [0, 1], behind: [2] })),
    'Solid pieces: no order found: pieces 1 and 2 block each other; 3 waits behind');
  assert.equal(solidsSaid(removal({ order: null, blocks: [[0, -1, .2], [1, -1, .2], [0, 1, .1], [1, 0, .1]], stuck: [0, 1], sure: false, trapped: 1456, reasons: ['the surface check still holds 1456 points'] })),
    'Solid pieces: no order found: the form itself holds pieces 1 and 2 (1456 points of the surface are still trapped)');
  // One piece the form does not hold, stuck behind one it does and in its way: said by what it waits on.
  assert.equal(solidsSaid(removal({ order: null, blocks: [[0, -1, .2], [0, 1, .1], [1, 0, .1]], stuck: [0, 1] })),
    'Solid pieces: no order found: the form itself holds piece 1; piece 2 waits on piece 1');
  assert.equal(solidsSaid(removal({ order: null, blocks: [[2, -1, .3]], stuck: [2] })), 'Solid pieces: no order found: the form itself holds piece 3');
});

test('with the Seams tick on the line counts the seams and the stretches without draft; unticked it says nothing of them', () => {
  const halves = arrangement(2, []), seams = pairs => ({ fins: new Float32Array(0), of: new Uint8Array(0), next: new Int32Array(0), pairs });
  const said = (found, ticked = true, stale = false) => matrixLine(result([found], [], 2), found, null, 'mm', () => null, stale, ticked);
  // Not worked out yet (a rough answer, or one asked for before the tick).
  assert.equal(said(halves), `Two blocks: everything releases${tail} · seams not yet worked out`);
  const one = { ...halves, seams: seams([[0, 1, 120, 0]]) };
  assert.equal(said(one), `Two blocks: everything releases${tail} · 1 seam, all with draft`);
  assert.equal(said(one, true, true), `Two blocks: everything releases${tail} · 1 seam, all with draft · updating…`);
  // Unticked: as it always was, whatever the answer carries.
  assert.equal(said(one, false), `Two blocks: everything releases${tail}`);
  assert.equal(matrixLine(result([one], [], 2), one, null, 'mm', () => null, false), `Two blocks: everything releases${tail}`);
  const three = { ...halves, seams: seams([[0, 1, 80, 1], [0, 2, 30, 0], [1, 2, 30, 1]]) };
  assert.equal(said(three), `Two blocks: everything releases${tail} · 3 seams, 2 stretches without draft`);
  assert.equal(said({ ...halves, seams: seams([[0, 1, 80, 1]]) }), `Two blocks: everything releases${tail} · 1 seam, 1 stretch without draft`);
  // With the joggle laid, how the seams register comes after their number: which carry waves, which stay plain.
  const jogged = pairs => ({ ...seams(pairs), wave: new Float32Array(0) });
  assert.equal(said({ ...halves, seams: jogged([[0, 1, 80, 0, 0, 2], [0, 2, 30, 0, 0, 0], [1, 2, 30, 0, 0, 1]]) }), `Two blocks: everything releases${tail} · 3 seams, 2 with a joggle, 1 plain, all with draft`);
  assert.equal(said({ ...halves, seams: jogged([[0, 1, 80, 1, 0, 1], [0, 2, 30, 0, 0, 3]]) }), `Two blocks: everything releases${tail} · 2 seams, each with a joggle, 1 stretch without draft`);
  assert.equal(said({ ...halves, seams: jogged([[0, 1, 80, 1, 0, 0], [0, 2, 30, 0, 1, 0]]) }), `Two blocks: everything releases${tail} · 2 seams, all plain, 1 stretch without draft, 1 stretch not judged`);
  assert.equal(said({ ...halves, seams: jogged([[0, 1, 120, 0, 0, 1]]) }), `Two blocks: everything releases${tail} · 1 seam with a joggle, all with draft`);
  assert.equal(said({ ...halves, seams: jogged([[0, 1, 120, 0, 0, 0]]) }), `Two blocks: everything releases${tail} · 1 seam, plain, all with draft`);
  assert.equal(said({ ...halves, seams: jogged([]) }), `Two blocks: everything releases${tail} · no seams`);
  // A piece out: its own seams, after the rest of its line; nothing of them unticked.
  const shapes = [0, 1, 2].map(() => ({ across: [10, 20], depth: 5, draft: 12, low: 0, held: 0 })), pieces = { ...three, pieces: 3, roles: [0, 1, -1], shapes };
  const piece = (k, ticked) => pieceLine(result([pieces], [], 3), pieces, k, 'mm', false, false, pieces.roles[k], false, ticked);
  assert.match(piece(2, true), / · all of it releases · 2 seams round it, 1 stretch without draft$/);
  assert.match(piece(0, true), / · 2 seams round it, 1 stretch without draft$/);
  assert.match(piece(2, false), / · all of it releases$/);
  assert.match(pieceLine(result([{ ...pieces, seams: undefined }], [], 3), { ...pieces, seams: undefined }, 0, 'mm', false, false, 0, false, true), / · seams not yet worked out$/);
});

test('the seams\' count never says more than was judged: short borders and stretches not judged are said, and a check of a lighter mesh is "not certain"', () => {
  const halves = arrangement(2, []), seams = (pairs, short = []) => ({ fins: new Float32Array(0), of: new Uint8Array(0), next: new Int32Array(0), pairs, short });
  const said = (found, rough = false) => matrixLine({ ...result([found], [], 2), rough }, found, null, 'mm', () => null, false, true);
  const ending = text => text.slice(text.lastIndexOf(' · ') + 3);
  // A border too short to judge: counted, and neither "all with draft" nor "no seams".
  assert.equal(ending(said({ ...halves, seams: seams([[0, 1, 120, 0, 0]], [[1, 2]]) })), '1 seam, no stretch found without draft, 1 short border not judged');
  assert.equal(ending(said({ ...halves, seams: seams([], [[0, 1]]) })), 'no seams judged, 1 short border not judged');
  assert.equal(ending(said({ ...halves, seams: seams([]) })), 'no seams');
  // Stretches whose direction could not be told: said apart from those found without draft.
  assert.equal(ending(said({ ...halves, seams: seams([[0, 1, 120, 0, 2]]) })), '1 seam, no stretch found without draft, 2 stretches not judged');
  assert.equal(ending(said({ ...halves, seams: seams([[0, 1, 120, 1, 1], [0, 2, 40, 2, 0]], [[1, 2], [2, 3]]) })), '2 seams, 3 stretches without draft, 1 stretch not judged, 2 short borders not judged');
  // A fine check that had to use a lighter mesh: the borders themselves are rough, and the count says so.
  assert.equal(ending(said({ ...halves, seams: seams([[0, 1, 120, 0, 0]]) }, true)), '1 seam, all with draft, not certain');
  assert.equal(ending(said({ ...halves, seams: seams([[0, 1, 120, 1, 0]]) }, true)), '1 seam, 1 stretch without draft, not certain');
  // A piece out, likewise.
  const shapes = [0, 1, 2].map(() => ({ across: [10, 20], depth: 5, draft: 12, low: 0, held: 0 })), pieces = { ...halves, pieces: 3, roles: [0, 1, -1], shapes, seams: seams([[0, 1, 80, 0, 0]], [[1, 2]]) };
  assert.match(pieceLine({ ...result([pieces], [], 3), rough: true }, pieces, 0, 'mm', false, false, 0, false, true), / · rough · 1 seam round it, all with draft, not certain$/);
  assert.match(pieceLine(result([pieces], [], 3), pieces, 2, 'mm', false, false, -1, false, true), / · no seams judged round it, 1 short border not judged$/);
  assert.match(pieceLine(result([pieces], [], 3), pieces, 1, 'mm', false, false, 1, false, true), / · 1 seam round it, no stretch found without draft, 1 short border not judged$/);
});

test('the solid pieces, where a seam keeps them from being called: the line names the seam and says why, beside whatever else is in doubt', () => {
  const removal = more => ({ blocks: [], unresolved: [], order: [0, 1, 2], stuck: [], behind: [], anyOrder: false, sure: false, coarse: false, trapped: 0, reasons: [], ...more });
  // One seam without draft: its pair is unresolved both ways round (said by the seam, not as a pair "not told apart").
  assert.equal(solidsSaid(removal({ unresolved: [[0, 2, 0, 3], [2, 0, 0, 3]], flagged: [[0, 2, 3]] })),
    'Solid pieces: they come off in the order 1, 2, 3, not certain (the seam between pieces 1 and 3 has no draft)');
  // One that could not be judged: no doubt of its own. The answer is whatever else was found, and a remark follows it.
  assert.equal(solidsSaid(removal({ anyOrder: true, sure: true, flagged: [[1, 2, 4]] })), 'Solid pieces: they come off in any order · 1 seam not judged (checked the old way there)');
  assert.equal(solidsSaid(removal({ sure: true, blocks: [[1, 0, .1]], order: [0, 1, 2], flagged: [[0, 1, 4], [1, 2, 4]] })), 'Solid pieces: they come off in the order 1, 2, 3 · 2 seams not judged (checked the old way there)');
  assert.equal(solidsSaid(removal({ order: null, blocks: [[0, 1, .2], [1, 0, .2]], stuck: [0, 1], flagged: [[0, 2, 4]] })), 'Solid pieces: no order found: pieces 1 and 2 block each other · 1 seam not judged (checked the old way there)');
  // Two without draft, and three.
  assert.equal(solidsSaid(removal({ unresolved: [[0, 1, 0, 3], [1, 0, 0, 3], [0, 2, 0, 3], [2, 0, 0, 3]], flagged: [[0, 1, 3], [0, 2, 3]] })),
    'Solid pieces: they come off in the order 1, 2, 3, not certain (the seams between pieces 1 and 2 and between 1 and 3 have no draft)');
  assert.equal(solidsSaid(removal({ unresolved: [[0, 1, 0, 3]], flagged: [[0, 1, 3], [0, 2, 3], [1, 2, 3]] })),
    'Solid pieces: they come off in the order 1, 2, 3, not certain (the seams between pieces 1 and 2, 1 and 3, and 2 and 3 have no draft)');
  // With a pair in doubt at its border and the form perhaps holding a piece: all said, the older doubts first.
  assert.equal(solidsSaid(removal({ unresolved: [[1, -1, .001, 0], [0, 1, .001, 1], [0, 2, 0, 3], [2, 0, 0, 3]], flagged: [[0, 2, 3], [1, 2, 4]] })),
    'Solid pieces: they come off in the order 1, 2, 3, not certain (the form may hold piece 2, and 1 pair of pieces could not be told apart at their border; the seam between pieces 1 and 3 has no draft) · 1 seam not judged (checked the old way there)');
  // A certain block beside a flagged seam: the order is given, not "nothing found in the way".
  assert.equal(solidsSaid(removal({ blocks: [[1, 0, .1]], unresolved: [[0, 1, 0, 3]], flagged: [[0, 1, 3]], order: [0, 1] })),
    'Solid pieces: they come off in the order 1, 2, not certain (the seam between pieces 1 and 2 has no draft)');
  // No order at all: as before, the stuck pieces are named (the seam is not what holds them).
  assert.equal(solidsSaid(removal({ order: null, blocks: [[0, 1, .2], [1, 0, .2]], stuck: [0, 1], unresolved: [], flagged: [[0, 1, 3]] })), 'Solid pieces: no order found: pieces 1 and 2 block each other');
  // A rough look or surface still held is said first, as before.
  assert.equal(solidsSaid(removal({ trapped: 12, unresolved: [[0, 1, 0, 3], [1, 0, 0, 3]], flagged: [[0, 1, 3]] })),
    'Solid pieces: they come off in the order 1, 2, 3, not certain (12 points of the surface are still trapped)');
  // An answer from before there were seams (nothing flagged) reads as it did.
  assert.equal(solidsSaid(removal({ anyOrder: true, sure: true })), 'Solid pieces: they come off in any order');
});

test('a certain block by the old rules that the seams\' faces would clear is kept in doubt, and the line says the pass rests on the seam', () => {
  const removal = more => ({ blocks: [], unresolved: [], order: [0, 1], stuck: [], behind: [], anyOrder: false, sure: true, coarse: false, trapped: 0, reasons: [], ...more });
  // One way round: the order that holds either way is given, and why it is not "any order".
  assert.equal(solidsSaid(removal({ unresolved: [[1, 0, .107, 5]], rests: [[1, 0]], flagged: [] })),
    'Solid pieces: they come off in the order 1, 2; piece 2 passes piece 1 only by the seam between them, and the order holds either way');
  // Both ways round: no order can be relied on.
  assert.equal(solidsSaid(removal({ unresolved: [[1, 0, .1, 5], [0, 1, .1, 5]], rests: [[1, 0], [0, 1]], sure: false })),
    'Solid pieces: they come off in the order 1, 2, not certain (piece 2 passes piece 1 only by the seam between them; piece 1 passes piece 2 only by the seam between them)');
  // Against the cast: as any doubt about the form holding a piece.
  assert.equal(solidsSaid(removal({ unresolved: [[1, -1, .02, 5]], rests: [[1, -1]], sure: false })), 'Solid pieces: they come off in the order 1, 2, not certain (the form may hold piece 2)');
  // Beside a pair in doubt at its border and a seam without draft: each said, none counted twice.
  assert.equal(solidsSaid(removal({ order: [0, 1, 2], sure: false, unresolved: [[0, 1, .001, 1], [2, 1, .05, 5], [0, 2, 0, 3], [2, 0, 0, 3]], rests: [[2, 1]], flagged: [[0, 2, 3], [1, 2, 4]] })),
    'Solid pieces: they come off in the order 1, 2, 3, not certain (1 pair of pieces could not be told apart at their border; piece 3 passes piece 2 only by the seam between them; the seam between pieces 1 and 3 has no draft) · 1 seam not judged (checked the old way there)');
});

test('a seam that fails out in the wall, or whose ribbon runs back into the form, is named with its own fault', () => {
  const removal = more => ({ blocks: [], unresolved: [], order: [0, 1, 2], stuck: [], behind: [], anyOrder: false, sure: false, coarse: false, trapped: 0, reasons: [], ...more });
  assert.equal(solidsSaid(removal({ unresolved: [[0, 2, 0, 6], [2, 0, 0, 6]], flagged: [[0, 2, 6]] })),
    'Solid pieces: they come off in the order 1, 2, 3, not certain (the seam between pieces 1 and 3 loses its draft further out)');
  assert.equal(solidsSaid(removal({ unresolved: [[0, 1, 0, 7], [1, 0, 0, 7]], flagged: [[0, 1, 7]] })),
    'Solid pieces: they come off in the order 1, 2, 3, not certain (the seam between pieces 1 and 2 runs back into the form)');
  // One of each, and a pair in doubt at its border: the pair is counted once, the seams each by their fault.
  assert.equal(solidsSaid(removal({ unresolved: [[0, 1, .001, 1], [0, 1, 0, 3], [1, 0, 0, 3], [0, 2, 0, 6], [2, 0, 0, 6], [1, 2, 0, 7], [2, 1, 0, 7]], flagged: [[0, 1, 3], [0, 2, 6], [1, 2, 7]] })),
    'Solid pieces: they come off in the order 1, 2, 3, not certain (1 pair of pieces could not be told apart at their border; the seam between pieces 1 and 2 has no draft; the seam between pieces 1 and 3 loses its draft further out; the seam between pieces 2 and 3 runs back into the form)');
  assert.equal(solidsSaid(removal({ unresolved: [[0, 1, 0, 6], [1, 0, 0, 6], [0, 2, 0, 6], [2, 0, 0, 6]], flagged: [[0, 1, 6], [0, 2, 6]] })),
    'Solid pieces: they come off in the order 1, 2, 3, not certain (the seams between pieces 1 and 2 and between 1 and 3 lose their draft further out)');
});

test('where three pieces meet with no draft the line names the pieces, once, not seam by seam; seams that cross in the wall are named two at a time; a meeting not judged is said after the answer', () => {
  const removal = more => ({ blocks: [], unresolved: [], order: [0, 1, 2], stuck: [], behind: [], anyOrder: false, sure: false, coarse: false, trapped: 0, reasons: [], ...more });
  const both = (a, b, why) => [[a, b, 0, why], [b, a, 0, why]];
  // (WHY.meet is 8, WHY.cross 9; MEET.draft is 1, MEET.unjudged 2.)
  const met = removal({ unresolved: [...both(0, 1, 8), ...both(0, 2, 8), ...both(1, 2, 8)], flagged: [[0, 1, 8], [0, 2, 8], [1, 2, 8]], meetings: [[[0, 1, 2], 1]] });
  assert.equal(solidsSaid(met), 'Solid pieces: they come off in the order 1, 2, 3, not certain (where pieces 1, 2 and 3 meet there is no draft)');
  // Four pieces; and two meetings.
  assert.equal(solidsSaid(removal({ order: [0, 1, 2, 3], unresolved: both(0, 1, 8), flagged: [[0, 1, 8]], meetings: [[[0, 1, 2, 3], 1]] })),
    'Solid pieces: they come off in the order 1, 2, 3, 4, not certain (where pieces 1, 2, 3 and 4 meet there is no draft)');
  assert.equal(solidsSaid(removal({ order: [0, 1, 2, 3], unresolved: both(0, 1, 8), flagged: [[0, 1, 8]], meetings: [[[0, 1, 2], 1], [[0, 1, 3], 1]] })),
    'Solid pieces: they come off in the order 1, 2, 3, 4, not certain (where pieces 1, 2 and 3 meet there is no draft; where pieces 1, 2 and 4 meet there is no draft)');
  // (The same pieces meeting twice, as two blocks and a core do at either side of a hole: said once, with how many places.)
  assert.equal(solidsSaid(removal({ unresolved: both(0, 1, 8), flagged: [[0, 1, 8]], meetings: [[[0, 1, 2], 1], [[0, 1, 2], 1]] })),
    'Solid pieces: they come off in the order 1, 2, 3, not certain (where pieces 1, 2 and 3 meet (in 2 places) there is no draft)');
  assert.equal(solidsSaid(removal({ anyOrder: true, sure: true, flagged: [[0, 1, 4]], meetings: [[[0, 1, 2], 2], [[0, 1, 2], 2]] })),
    'Solid pieces: they come off in any order · 1 seam not judged (checked the old way there) · not judged where pieces 1, 2 and 3 meet (in 2 places)');
  // A seam of the meeting that also has a fault of its own is named for that as well, and the meeting still said.
  assert.equal(solidsSaid(removal({ unresolved: [...both(0, 1, 3), ...both(0, 2, 8), ...both(1, 2, 8)], flagged: [[0, 1, 3], [0, 2, 8], [1, 2, 8]], meetings: [[[0, 1, 2], 1]] })),
    'Solid pieces: they come off in the order 1, 2, 3, not certain (the seam between pieces 1 and 2 has no draft; where pieces 1, 2 and 3 meet there is no draft)');
  // An order that holds either way still says it.
  assert.equal(solidsSaid({ ...met, sure: true }), 'Solid pieces: they come off in the order 1, 2, 3; where pieces 1, 2 and 3 meet there is no draft, and the order holds either way');
  // The pairs a meeting or a crossing keeps in doubt are not counted as "could not be told apart at their border".
  assert.doesNotMatch(solidsSaid(met), /told apart/);
  // Seams that cross.
  const crossing = removal({ unresolved: [...both(0, 1, 9), ...both(1, 2, 9)], flagged: [[0, 1, 9], [1, 2, 9]], crossings: [[0, 1, 1, 2]] });
  assert.equal(solidsSaid(crossing), 'Solid pieces: they come off in the order 1, 2, 3, not certain (the seams between pieces 1 and 2 and between 2 and 3 cross in the wall)');
  assert.doesNotMatch(solidsSaid(crossing), /told apart/);
  assert.equal(solidsSaid(removal({ order: [0, 1], unresolved: both(0, 1, 9), flagged: [[0, 1, 9]], crossings: [[0, 1, 0, 1]] })),
    'Solid pieces: they come off in the order 1, 2, not certain (the seam between pieces 1 and 2 crosses itself in the wall)');
  assert.equal(solidsSaid(removal({ order: [0, 1, 2, 3], unresolved: [...both(0, 1, 9), ...both(1, 2, 9), ...both(2, 3, 9)], flagged: [[0, 1, 9], [1, 2, 9], [2, 3, 9]], crossings: [[0, 1, 1, 2], [0, 1, 2, 3]] })),
    'Solid pieces: they come off in the order 1, 2, 3, 4, not certain (the seams between pieces 1 and 2 and between 2 and 3 cross in the wall; the seams between pieces 1 and 2 and between 3 and 4 cross in the wall)');
  // A meeting that could not be judged does not touch the answer: said after it, with the seams checked the old way.
  assert.equal(solidsSaid(removal({ anyOrder: true, sure: true, flagged: [[0, 1, 4], [0, 2, 4], [1, 2, 4]], meetings: [[[0, 1, 2], 2]] })),
    'Solid pieces: they come off in any order · 3 seams not judged (checked the old way there) · not judged where pieces 1, 2 and 3 meet');
  assert.equal(solidsSaid(removal({ order: [0, 1, 2, 3], unresolved: both(0, 1, 8), flagged: [[0, 1, 8], [2, 3, 4]], meetings: [[[0, 1, 2], 1], [[1, 2, 3], 2], [[0, 2, 3], 2]] })),
    'Solid pieces: they come off in the order 1, 2, 3, 4, not certain (where pieces 1, 2 and 3 meet there is no draft) · 1 seam not judged (checked the old way there) · not judged where pieces 2, 3 and 4 meet, and where pieces 1, 3 and 4 meet');
});

test('with the Seams tick on, meetings without draft or not judged and crossings in the wall are counted after the stretches, and it is never "all with draft" with one; with a piece out, only its own', () => {
  const halves = arrangement(3, []), seams = more => ({ fins: new Float32Array(0), of: new Uint8Array(0), next: new Int32Array(0), short: [], ...more });
  const meeting = (pieces, state) => ({ at: [0, 0, 0], out: [0, 0, 1], line: [0, 0, 1], pieces, pairs: [], ends: [], far: [], state, margin: -1 });
  const said = found => matrixLine(result([found], [], 3), found, null, 'mm', () => null, false, true).split(' · ').at(-1);
  assert.equal(said({ ...halves, seams: seams({ pairs: [[0, 1, 80, 1], [0, 2, 30, 1], [1, 2, 30, 1]], meetings: [meeting([0, 1, 2], 1)] }) }), '3 seams, 3 stretches without draft, 1 meeting without draft');
  // (Sound meetings are not counted. One whose fins were all red already adds no stretch, and is still said.)
  assert.equal(said({ ...halves, seams: seams({ pairs: [[0, 1, 80, 0], [0, 2, 30, 0], [1, 2, 30, 0]], meetings: [meeting([0, 1, 2], 0)] }) }), '3 seams, all with draft');
  assert.equal(said({ ...halves, seams: seams({ pairs: [[0, 1, 80, 0], [0, 2, 30, 0], [1, 2, 30, 0]], meetings: [meeting([0, 1, 2], 1), meeting([0, 1, 2], 1)] }) }), '3 seams, no stretch found without draft, 2 meetings without draft');
  assert.equal(said({ ...halves, seams: seams({ pairs: [[0, 1, 80, 0, 1], [0, 2, 30, 0, 1], [1, 2, 30, 0, 1]], meetings: [meeting([0, 1, 2], 2)] }) }), '3 seams, no stretch found without draft, 3 stretches not judged, 1 meeting not judged');
  assert.equal(said({ ...halves, seams: seams({ pairs: [[0, 1, 80, 1], [1, 2, 30, 1]], crossings: [[0, 1, 1, 2]] }) }), '2 seams, 2 stretches without draft, 1 crossing in the wall');
  assert.equal(said({ ...halves, seams: seams({ pairs: [[0, 1, 80, 2], [1, 2, 30, 1], [0, 2, 30, 1, 1]], short: [[2, 3]], meetings: [meeting([0, 1, 2], 1), meeting([0, 1, 2], 2)], crossings: [[0, 1, 1, 2], [0, 1, 0, 1]] }) }),
    '3 seams, 4 stretches without draft, 1 stretch not judged, 1 short border not judged, 1 meeting without draft, 1 meeting not judged, 2 crossings in the wall');
  // With the joggle laid the words come last still.
  assert.equal(said({ ...halves, seams: seams({ wave: new Float32Array(0), pairs: [[0, 1, 80, 1, 0, 1], [0, 2, 30, 1, 0, 0], [1, 2, 30, 1, 0, 0]], meetings: [meeting([0, 1, 2], 1)] }) }), '3 seams, 1 with a joggle, 2 plain, 3 stretches without draft, 1 meeting without draft');
  // A piece out: its own seams, and the meetings and crossings it is part of.
  const four = { ...arrangement(4, []), shapes: [0, 1, 2, 3].map(() => ({ across: [10, 20], depth: 5, draft: 12, low: 0, held: 0 })), roles: [0, 1, 2, 2],
    seams: seams({ pairs: [[0, 1, 80, 1], [0, 2, 30, 1], [1, 2, 30, 1], [2, 3, 30, 1]], meetings: [meeting([0, 1, 2], 1)], crossings: [[1, 2, 2, 3]] }) };
  const own = piece => pieceLine(result([four], [], 4), four, piece, 'mm', false, false, four.roles[piece], false, true).split(' · ').at(-1);
  assert.equal(own(0), '2 seams round it, 2 stretches without draft, 1 meeting without draft');
  assert.equal(own(2), '3 seams round it, 3 stretches without draft, 1 meeting without draft, 1 crossing in the wall');
  assert.equal(own(3), '1 seam round it, 1 stretch without draft, 1 crossing in the wall');
});

// The blocks (docs/matrix-blocks.md, step 3, pick 28): while two pieces are shown as chamfered blocks, the words on
// the solid pieces are the blocks' own answer, and say so.
test('checked as chamfered blocks, the solid pieces\' words say so, and what the blocks\' outsides met', async () => {
  const { withOutsides } = await load('matrix-blocks');
  const outsides = more => ({ stopped: [0, 0], touched: [0, 0], held: [0, 0], open: [0, 0], places: [100, 100], unplaced: 0, timings: {}, ...more });
  const two = removal({ order: [0, 1], anyOrder: true });
  assert.equal(solidsSaid(withOutsides(two, outsides())), 'Solid pieces as chamfered blocks: they come off in any order');
  assert.equal(solidsSaid(withOutsides(two, outsides({ stopped: [5, 4] }))), 'Solid pieces as chamfered blocks: no order found: pieces 1 and 2 block each other');
  assert.equal(solidsSaid(withOutsides(two, outsides({ touched: [1, 0] }))),
    'Solid pieces as chamfered blocks: they come off in the order 2, 1; piece 1\'s block may touch piece 2\'s as it comes off, and the order holds either way');
  // (A touch is said by the blocks, not as a pair that could not be told apart at their border.)
  assert.doesNotMatch(solidsSaid(withOutsides(two, outsides({ touched: [1, 0] }))), /told apart/);
  // In the whole line: the blocks' answer when given, the check's own otherwise.
  const halves = { ...arrangement(2, []), removal: two };
  assert.match(matrixLine(result([halves], [], 2), halves, null, 'mm', () => null, false, false, withOutsides(two, outsides({ stopped: [5, 4] }))), / · Solid pieces as chamfered blocks: no order found/);
  assert.match(matrixLine(result([halves], [], 2), halves, null, 'mm', () => null, false), / · Solid pieces: they come off in any order$/);
});

// The backs (docs/matrix-blocks.md, step 4): while three pieces or more are shown with their backs, the words on the
// solid pieces are the backs' own answer, and say so.
test('checked with their backs, the solid pieces\' words say so, and what the pieces with their backs met', async () => {
  const { withBacks } = await load('matrix-backs');
  const backs = (stopped = {}, touched = {}, held = [0, 0, 0], open = [0, 0, 0]) => {
    const found = { pieces: 3, stopped: Array(9).fill(0), touched: Array(9).fill(0), held, open, places: [100, 100, 100], unplaced: 0, timings: {} };
    for (const [at, n] of Object.entries(stopped)) found.stopped[at] = n;
    for (const [at, n] of Object.entries(touched)) found.touched[at] = n;
    return found;
  };
  const three = removal({ order: [0, 1, 2], anyOrder: true });
  assert.equal(solidsSaid(withBacks(three, backs())), 'Solid pieces with their backs: they come off in any order');
  // (Piece 1 meets piece 2, and piece 2 piece 1: a ring.)
  assert.equal(solidsSaid(withBacks(three, backs({ 1: 5, 3: 4 }))), 'Solid pieces with their backs: no order found: pieces 1 and 2 block each other');
  assert.equal(solidsSaid(withBacks(three, backs({}, { 2: 1 }))),
    'Solid pieces with their backs: they come off in the order 2, 3, 1; piece 1, with its back, may touch piece 3 as it comes off, and the order holds either way');
  assert.doesNotMatch(solidsSaid(withBacks(three, backs({}, { 2: 1 }))), /told apart/);
  assert.match(solidsSaid(withBacks(three, backs({}, {}, [0, 0, 0], [0, 2, 0]))), /the form may hold piece 2 by its back/);
  // In the whole line: the backs' answer when given, the check's own otherwise.
  const pieces = { ...arrangement(3, []), removal: three };
  assert.match(matrixLine(result([pieces], [], 3), pieces, null, 'mm', () => null, false, false, withBacks(three, backs({ 1: 5, 3: 4 }))), / · Solid pieces with their backs: no order found/);
  assert.match(matrixLine(result([pieces], [], 3), pieces, null, 'mm', () => null, false), / · Solid pieces: they come off in any order$/);
});
