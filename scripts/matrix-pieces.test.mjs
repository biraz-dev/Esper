import test from 'node:test';
import assert from 'node:assert/strict';
import { load } from './load-typescript.mjs';

// Matrix's pieces (src/matrix-pieces.ts): from the classifier's table of
// verdicts, the best arrangement of pieces for each budget. Here on a flat
// strip of points whose verdicts are set by hand.
const { arrangePieces, arrangePiecesSteps, neighbours } = await load('matrix-pieces');
const { PULL } = await load('matrix-release');

/** A strip 30 by 10 points, 1 apart, facing up; `releases(x, y)` gives the pulls that release each point. */
function strip(releases, pullCount = 3) {
  const points = new Float32Array(300 * 6), codes = new Uint8Array(300 * pullCount).fill(PULL.blocked);
  for (let i = 0; i < 300; i++) {
    const x = i % 30, y = Math.floor(i / 30);
    points.set([x, y, 0, 0, 0, 1], i * 6);
    for (const p of releases(x, y)) codes[i * pullCount + p] = PULL.clear;
  }
  return { points, codes, pulls: new Float32Array(pullCount * 3), reach: 1.5 };
}

test('patches of one pull that do not touch are separate pieces', () => {
  // Left and right thirds released by pull 0, the middle by pull 1 only.
  const input = { ...strip(x => (x < 10 || x >= 20 ? [0] : [1])), pair: [0, 1], smallest: 6 };
  const best = arrangePieces(input);
  assert.equal(best[3].pulls.length, 3, 'three pieces: two halves of pull 0 and the middle');
  assert.equal(best[3].unreleased, 0);
  assert.deepEqual([...new Set(best[3].pulls)].sort(), [0, 1]);
  // Every point of a piece is joined to the rest of it.
  const graph = neighbours(input.points, input.reach);
  for (let q = 0; q < 3; q++) {
    const members = [...best[3].piece.keys()].filter(i => best[3].piece[i] === q), seen = new Set([members[0]]), stack = [members[0]];
    while (stack.length) { const i = stack.pop(); for (let e = graph.start[i]; e < graph.start[i + 1]; e++) { const j = graph.list[e]; if (best[3].piece[j] === q && !seen.has(j)) { seen.add(j); stack.push(j); } } }
    assert.equal(seen.size, members.length, `piece ${q} is one patch`);
  }
});

test('a third pull is added where two leave something, but not for a patch too small to make', () => {
  // Pull 0 releases the left, pull 1 the right; a 6 by 4 patch in the middle only pull 2 releases;
  // a 2 by 2 spot only pull 2 releases too, below the smallest piece (6 points) on its own.
  const releases = (x, y) => (x >= 12 && x < 18 && y < 4) || (x >= 3 && x < 5 && y >= 6 && y < 8) ? [2] : x < 15 ? [0] : [1];
  const best = arrangePieces({ ...strip(releases), pair: [0, 1], smallest: 6 });
  const three = best[3];
  assert(three.pulls.includes(2), `pulls ${three.pulls}`);
  // The patch is released; the small spot joins its neighbour and stays unreleased (honestly).
  assert.equal(three.unreleased, 4, `unreleased ${three.unreleased}`);
  // A larger budget never does worse.
  for (let budget = 4; budget <= 12; budget++) assert(best[budget].unreleased <= three.unreleased);
});

test('the same input gives the same arrangement', () => {
  const input = { ...strip((x, y) => ((x + y) % 7 < 3 ? [0, 2] : x < 15 ? [0] : [1])), pair: [0, 1], smallest: 6 };
  const a = arrangePieces(input), b = arrangePieces(input);
  for (let budget = 3; budget <= 12; budget++) assert.deepEqual([...a[budget].piece], [...b[budget].piece]);
});

test('the two blocks keep the first two colours whatever the budget, and stray points join a piece', () => {
  // Pull 0 the left, pull 1 the right, pull 2 a patch in the middle; two lone
  // points far off the strip (no neighbours) that pull 1 releases.
  const base = strip((x, y) => (x >= 12 && x < 18 && y < 5 ? [2] : x < 15 ? [0] : [1]));
  const points = new Float32Array(302 * 6), codes = new Uint8Array(302 * 3).fill(PULL.blocked);
  points.set(base.points); codes.set(base.codes);
  points.set([100, 100, 0, 0, 0, 1, -100, 50, 0, 0, 0, 1], 300 * 6); codes[300 * 3 + 1] = codes[301 * 3 + 1] = PULL.clear;
  const best = arrangePieces({ points, codes, pulls: base.pulls, reach: base.reach, pair: [0, 1], smallest: 6 });
  for (let budget = 3; budget <= 12; budget++) {
    assert(best[budget], `an arrangement within ${budget}`);
    assert.deepEqual(best[budget].pulls.slice(0, 2), [0, 1], `budget ${budget}: pulls ${best[budget].pulls}`);
  }
  assert.equal(best[3].unreleased, 0, `unreleased ${best[3].unreleased}`);
});

test('a pull the user set keeps its largest piece for every budget; its lesser patches join it freely; the two blocks are never joined away', () => {
  // Pull 0 the left, pull 1 the right; pull 2 (the user's) alone frees two patches in the middle, a large one and a
  // smaller one beside it, parted by a sliver only pull 3 frees; pull 3 also frees a patch far to the right.
  const releases = (x, y) => x >= 10 && x < 14 && y < 6 ? [2] : x === 14 && y < 6 ? [3] : x >= 15 && x < 17 && y < 6 ? [2]
    : x >= 24 && x < 28 && y >= 5 ? [3] : x < 15 ? [0] : [1];
  const best = arrangePieces({ ...strip(releases, 4), pair: [0, 1], smallest: 6, pinned: [2] });
  for (let budget = 3; budget <= 12; budget++) {
    const pulls = best[budget].pulls;
    assert.deepEqual(pulls.slice(0, 2), [0, 1], `budget ${budget}: the two blocks first: ${pulls}`);
    assert(pulls.includes(2), `budget ${budget}: the user's pull is kept: ${pulls}`);
    assert(pulls.filter(p => p === 2).length <= 2);
  }
  // Within three: the two blocks and the user's piece, its two patches one piece (the sliver between them joined in).
  assert.deepEqual(best[3].pulls, [0, 1, 2]);
});

test('surface painted onto a piece takes that piece\'s pull whatever it costs, and stays with it for every budget', () => {
  // Pull 0 frees the left third, pull 1 the right; only pull 2 (the user's) frees the middle.
  const releases = x => x < 10 ? [0] : x < 20 ? [2] : [1];
  // Painted onto the user's piece: the five columns to the left of its band, which only pull 0 frees.
  const forced = new Int32Array(300).fill(-1);
  for (let i = 0; i < 300; i++) if (i % 30 >= 5 && i % 30 < 10) forced[i] = 2;
  const best = arrangePieces({ ...strip(releases), pair: [0, 1], smallest: 6, pinned: [2], forced });
  for (let budget = 3; budget <= 12; budget++) {
    const { piece, pulls, unreleased } = best[budget];
    for (let i = 0; i < 300; i++) if (forced[i] === 2) assert.equal(pulls[piece[i]], 2, `budget ${budget}, point ${i}`);
    // The band and the paint are one piece; the painted columns are not released by it, and say so.
    assert.equal(new Set(Array.from(piece).filter((_, i) => { const x = i % 30; return x >= 5 && x < 20; })).size, 1);
    assert.equal(unreleased, 50);
  }
  assert.deepEqual(best[3].pulls, [0, 1, 2]);
  // Without the paint those columns stay with the left block.
  const plain = arrangePieces({ ...strip(releases), pair: [0, 1], smallest: 6, pinned: [2] });
  assert.equal(plain[3].pulls[plain[3].piece[5]], 0);
  assert.equal(plain[3].unreleased, 0);
});

test('a dab of paint apart from its piece, however small, is a part of that pull\'s piece: held, counted with it, and it takes nothing from its neighbours', () => {
  // Pull 0 frees the left third, pull 1 the right; only pull 2 (the user's) frees the middle.
  const releases = x => x < 10 ? [0] : x < 20 ? [2] : [1];
  const plain = arrangePieces({ ...strip(releases), pair: [0, 1], smallest: 12, pinned: [2] });
  // Painted for the user's pull: four points far from its band, in the left block's surface (far too few to be a piece).
  const forced = new Int32Array(300).fill(-1), dab = [2, 3, 32, 33];
  for (const i of dab) forced[i] = 2;
  const best = arrangePieces({ ...strip(releases), pair: [0, 1], smallest: 12, pinned: [2], forced });
  for (let budget = 3; budget <= 12; budget++) {
    // The dab is the pull's, in every budget (the band and the dab are one piece of the three), and says what it
    // holds back; every other point is whose it was.
    assert.equal(best[budget].broken, 0, `budget ${budget}`);
    for (let i = 0; i < 300; i++) assert.equal(best[budget].pulls[best[budget].piece[i]], dab.includes(i) ? 2 : plain[budget].pulls[plain[budget].piece[i]], `budget ${budget}, point ${i}`);
    assert.equal(best[budget].unreleased, plain[budget].unreleased + 4);
  }
  // Larger, the same: held, and apart from the band.
  const larger = new Int32Array(300).fill(-1);
  for (let i = 0; i < 300; i++) if (i % 30 < 4 && i < 120) larger[i] = 2;
  const held = arrangePieces({ ...strip(releases), pair: [0, 1], smallest: 12, pinned: [2], forced: larger });
  assert.equal(held[3].broken, 0);
  for (let i = 0; i < 300; i++) if (larger[i] === 2) assert.equal(held[3].pulls[held[3].piece[i]], 2, `point ${i}`);
  // Many dabs of one pull are still one piece of the budget: twenty of them, and the arrangement of three stands.
  const many = new Int32Array(300).fill(-1);
  for (let n = 0; n < 20; n++) many[(n % 5) * 60 + (n < 10 ? 1 + 2 * Math.floor(n / 5) : 24 + 2 * Math.floor((n - 10) / 5))] = 2;
  const dotted = arrangePieces({ ...strip(releases), pair: [0, 1], smallest: 12, pinned: [2], forced: many });
  assert.equal(dotted[3].broken, 0);
  assert(dotted[3].pulls.length > 12, `${dotted[3].pulls.length} parts`);
});

test('a seam parts the surface: a piece it divides is two pieces of one pull; one that does not reach across divides nothing, and counts as not held', () => {
  // Pull 0 frees the left two thirds, pull 1 the last five columns; only pull 2 (the user's) frees the five between.
  const releases = x => x < 20 ? [0] : x < 25 ? [2] : [1];
  const base = () => ({ ...strip(releases), pair: [0, 1], smallest: 6, pinned: [2] });
  const plain = arrangePieces(base());
  assert.deepEqual([plain[12].pulls, plain[12].broken], [[0, 1, 2], 0]);
  // A seam between columns 9 and 10: every pair of neighbours on either side of it (reach 1.5: the diagonals too).
  const across = rows => rows.flatMap(y => [-1, 0, 1].filter(d => y + d >= 0 && y + d < 10).flatMap(d => [y * 30 + 9, (y + d) * 30 + 10]));
  const whole = arrangePieces({ ...base(), cut: Int32Array.from(across([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])) });
  for (let budget = 4; budget <= 12; budget++) {
    const { piece, pulls, unreleased, broken } = whole[budget];
    // Two pieces of pull 0 with the seam between them; nothing unreleased, the seam held.
    assert.deepEqual([...pulls].sort(), [0, 0, 1, 2], `budget ${budget}`);
    assert.notEqual(piece[9], piece[10]);
    assert.equal(new Set(Array.from(piece).filter((_, i) => i % 30 < 10)).size, 1);
    assert.equal(new Set(Array.from(piece).filter((_, i) => i % 30 >= 10 && i % 30 < 20)).size, 1);
    assert.deepEqual([unreleased, broken], [0, 0]);
  }
  // Within three there is no room for both halves: the seam is held all the same (the second half joins the user's
  // piece, which does not release it), and the two blocks are both still there.
  assert.deepEqual([whole[3].pulls, whole[3].broken, whole[3].unreleased], [[0, 1, 2], 0, 100]);
  assert.notEqual(whole[3].piece[9], whole[3].piece[10]);
  // Short of the far edge by two rows: the surface is still one round the seam's end. One piece, and every pair of the seam is counted as not held.
  const cut = Int32Array.from(across([0, 1, 2, 3, 4, 5, 6, 7])), short = arrangePieces({ ...base(), cut });
  for (let budget = 3; budget <= 12; budget++) {
    assert.deepEqual(short[budget].pulls, [0, 1, 2], `budget ${budget}`);
    assert.equal(short[budget].piece[9], short[budget].piece[10]);
    assert.equal(short[budget].broken, cut.length / 2);
    assert.equal(short[budget].unreleased, 0);
  }
});

test('a further piece takes what the two blocks leave, not the band of low draft along their border as well', () => {
  // Pull 0 the left, pull 1 the right; a 6 by 4 patch in the middle only pull 2 releases. Above it, along the
  // blocks' border, a band 6 wide that the blocks release at low draft and pull 2 releases cleanly.
  const base = strip(x => (x < 15 ? [0] : [1]));
  for (let i = 0; i < 300; i++) {
    const x = i % 30, y = Math.floor(i / 30);
    if (x < 12 || x >= 18) continue;
    base.codes[i * 3 + 2] = PULL.clear;
    if (y < 4) { base.codes[i * 3] = PULL.blocked; base.codes[i * 3 + 1] = PULL.blocked; } else base.codes[i * 3 + (x < 15 ? 0 : 1)] = PULL.lowDraft;
  }
  const held = arrangement => { const q = arrangement.pulls.indexOf(2); return arrangement.piece.reduce((n, p) => n + (p === q ? 1 : 0), 0); };
  // Left to draft alone, the third piece runs the length of the border: a sliver of a mould piece.
  const plain = arrangePieces({ ...base, pair: [0, 1], smallest: 6, simple: 0 })[3];
  assert.equal(held(plain), 60, 'without the bias');
  // With the bias it is the patch and the row beside it its neighbours bring over, and the blocks keep their band.
  const simple = arrangePieces({ ...base, pair: [0, 1], smallest: 6 })[3];
  assert(held(simple) >= 24 && held(simple) <= 30, `with the bias: ${held(simple)}`);
  assert.equal(simple.unreleased, 0);
  assert(simple.lowDraft >= 30, `low draft ${simple.lowDraft}`);
});

test('surface no pull releases stays with the further piece it continues: a hole a pull half draws is one piece', () => {
  // A 6 by 6 patch the blocks cannot release: pull 2 releases its left half, nothing its right half.
  const base = strip(x => (x < 15 ? [0] : [1]));
  for (let i = 0; i < 300; i++) {
    const x = i % 30, y = Math.floor(i / 30);
    if (x < 12 || x >= 18 || y >= 6) continue;
    base.codes[i * 3] = PULL.blocked; base.codes[i * 3 + 1] = x < 15 ? PULL.notFacing : PULL.blocked;
    base.codes[i * 3 + 2] = x < 15 ? PULL.clear : PULL.notFacing;
  }
  const three = arrangePieces({ ...base, pair: [0, 1], smallest: 6 })[3], q = three.pulls.indexOf(2);
  assert(q >= 0, `pulls ${three.pulls}`);
  for (let i = 0; i < 300; i++) {
    const x = i % 30, y = Math.floor(i / 30);
    if (x >= 12 && x < 18 && y < 6) assert.equal(three.piece[i], q, `point ${x}, ${y}`);
  }
  // (And it says what it holds back.)
  assert.equal(three.unreleased, 18);
  // Round an edge it reaches only as any neighbour does: with the right half facing another way (an edge down
  // its middle, and one against the block beside it), each column goes to the nearer of the two.
  const edged = { ...base, points: base.points.slice() };
  for (let i = 0; i < 300; i++) { const x = i % 30, y = Math.floor(i / 30); if (x >= 15 && x < 18 && y < 6) edged.points.set([1, 0, 0], i * 6 + 3); }
  const turned = arrangePieces({ ...edged, pair: [0, 1], smallest: 6 })[3], mine = turned.pulls.indexOf(2), block = turned.pulls.indexOf(1);
  assert.equal(turned.piece[2 * 30 + 15], mine);
  assert.equal(turned.piece[2 * 30 + 17], block);
  assert.equal(turned.unreleased, 18);
});

test('two patches too small to be pieces that together make one are joined to each other, not each to a block that releases neither', () => {
  // A 6 by 4 patch the blocks cannot release: one pull of the user's releases its left half, another its right.
  const base = strip(x => (x < 15 ? [0] : [1]), 4);
  for (let i = 0; i < 300; i++) {
    const x = i % 30, y = Math.floor(i / 30);
    if (x < 12 || x >= 18 || y >= 4) continue;
    base.codes[i * 4] = PULL.blocked; base.codes[i * 4 + 1] = PULL.blocked;
    base.codes[i * 4 + (x < 15 ? 2 : 3)] = PULL.clear; base.codes[i * 4 + (x < 15 ? 3 : 2)] = PULL.notFacing;
  }
  const best = arrangePieces({ ...base, pair: [0, 1], pinned: [2, 3], smallest: 16 });
  assert(best[3], 'an arrangement of three');
  assert.equal(best[3].pulls.length, 3);
  assert(best[3].pulls.includes(2) || best[3].pulls.includes(3), `pulls ${best[3].pulls}`);
  assert.equal(best[3].unreleased, 12);
});

test('a further piece takes unreleased surface beside it first only up to its own size; the rest goes to whichever piece is nearest', () => {
  // The blocks left and right. A patch 6 by 3 at the bottom of the middle that pull 2 releases, 18 points; above
  // it a stretch 18 wide and 7 deep that nothing releases (blocked for the blocks, facing away from pull 2), 126
  // points, running on smoothly from the patch and from the blocks.
  const base = strip(x => (x < 15 ? [0] : [1]));
  for (let i = 0; i < 300; i++) {
    const x = i % 30, y = Math.floor(i / 30), patch = x >= 12 && x < 18 && y < 3, stretch = x >= 6 && x < 24 && y >= 3;
    if (!patch && !stretch) continue;
    base.codes[i * 3] = PULL.blocked; base.codes[i * 3 + 1] = PULL.blocked;
    base.codes[i * 3 + 2] = patch ? PULL.clear : PULL.notFacing;
  }
  const three = arrangePieces({ ...base, pair: [0, 1], smallest: 6 })[3], q = three.pulls.indexOf(2);
  const held = three.piece.reduce((n, p) => n + (p === q ? 1 : 0), 0);
  // (Its own 18, as many again, and its share of what is left as the nearest piece: not the whole 144. The ends
  // of the stretch, beside the blocks, are the blocks'.)
  assert(held >= 36 && held <= 110, `the further piece: ${held} points`);
  assert.equal(three.pulls[three.piece[9 * 30 + 6]], 0);
  assert.equal(three.pulls[three.piece[9 * 30 + 23]], 1);
  assert.equal(three.unreleased, 126);
});

test('a pull of the user\'s is held to the same simplicity: it takes what the blocks leave, and whatever is painted for it', () => {
  // A band 6 wide that the blocks release at low draft and pull 2, the user's, releases cleanly: nothing there
  // needs a third piece, so there is none, until it is painted for.
  const base = strip(x => (x < 15 ? [0] : [1]));
  for (let i = 0; i < 300; i++) {
    const x = i % 30;
    if (x < 12 || x >= 18) continue;
    base.codes[i * 3 + 2] = PULL.clear; base.codes[i * 3 + (x < 15 ? 0 : 1)] = PULL.lowDraft;
  }
  const pinned = { ...base, pair: [0, 1], pinned: [2], anchors: [[15, 5, 0]], smallest: 6 };
  assert.equal(arrangePieces(pinned)[3], null);
  const forced = new Int32Array(300).fill(-1);
  for (let i = 0; i < 300; i++) if (i % 30 >= 12 && i % 30 < 18) forced[i] = 2;
  const painted = arrangePieces({ ...pinned, forced })[3], q = painted.pulls.indexOf(2);
  assert(q >= 0, `pulls ${painted.pulls}`);
  assert.equal(painted.piece.reduce((n, p) => n + (p === q ? 1 : 0), 0), 60);
  assert.equal(painted.lowDraft, 0);
});

test('a thin tongue of a block beside a further piece that releases it is taken into the piece; a thin piece of the user\'s is not taken from them', () => {
  // The blocks left and right. A 6 by 6 patch in the middle that only pull 2 releases. Beside it, on the right
  // block's side, a tongue of the left block two points wide (x 18 and 19, rows 0 to 5): the left block releases it
  // cleanly, the right block not at all, and pull 2 releases it at low draft.
  const base = strip(x => (x < 15 ? [0] : [1]));
  for (let i = 0; i < 300; i++) {
    const x = i % 30, y = Math.floor(i / 30);
    if (y >= 6) continue;
    if (x >= 12 && x < 18) { base.codes[i * 3] = PULL.blocked; base.codes[i * 3 + 1] = PULL.blocked; base.codes[i * 3 + 2] = PULL.clear; }
    if (x >= 18 && x < 20) { base.codes[i * 3] = PULL.clear; base.codes[i * 3 + 1] = PULL.blocked; base.codes[i * 3 + 2] = PULL.lowDraft; }
  }
  const three = arrangePieces({ ...base, pair: [0, 1], smallest: 6 })[3], q = three.pulls.indexOf(2);
  assert(q >= 0, `pulls ${three.pulls}`);
  // The tongue is the piece's (but for its outer corner, at most), the border runs straight, and nothing is unreleased.
  let tongue = 0;
  for (let y = 0; y < 5; y++) for (let x = 18; x < 20; x++) if (three.piece[y * 30 + x] === q) tongue++;
  assert(tongue >= 9, `${tongue} of the tongue's 10 points below its corner`);
  assert.equal(three.pulls.length, 3);
  assert.equal(three.unreleased, 0);
  // A strip of the user's two points wide, with a wider pull of theirs beside it that releases it too: it stays theirs.
  const pinned = strip(x => (x < 9 ? [0] : x >= 21 ? [1] : []), 4);
  for (let i = 0; i < 300; i++) {
    const x = i % 30;
    if (x >= 9 && x < 21) pinned.codes[i * 4 + 3] = PULL.clear;
    if (x >= 9 && x < 11) pinned.codes[i * 4 + 2] = PULL.clear;
  }
  const best = arrangePieces({ ...pinned, pair: [0, 1], pinned: [2, 3], anchors: [[9.5, 5, 0], [16, 5, 0]], smallest: 6 });
  assert.deepEqual([...best[4].pulls].sort(), [0, 1, 2, 3]);
});

test('a tongue is thin by its size, not by its points: with points twice as close, the tidying looks twice as many steps round and takes it in as before', () => {
  // The strip with its points half as far apart (60 by 20 of them, 0.5 apart). The blocks left and right; a 6 by 6
  // patch that only pull 2 releases; and a horn of the left block, 1.5 wide (three points across), that runs along
  // the patch's top and down its far side, as a block's surface runs round the rim of a hole to its far side.
  // The left block releases the horn cleanly, the right block not at all, pull 2 at low draft.
  const points = new Float32Array(1200 * 6), codes = new Uint8Array(1200 * 3).fill(PULL.blocked);
  const place = i => [(i % 60) / 2, Math.floor(i / 60) / 2];
  const horn = (x, y) => (x >= 18 && x < 19.5 && y < 7.5) || (x >= 15 && x < 18 && y >= 6 && y < 7.5);
  for (let i = 0; i < 1200; i++) {
    const [x, y] = place(i);
    points.set([x, y, 0, 0, 0, 1], i * 6);
    codes[i * 3 + (x < 15 ? 0 : 1)] = PULL.clear;
    if (x >= 12 && x < 18 && y < 6) { codes[i * 3] = PULL.blocked; codes[i * 3 + 1] = PULL.blocked; codes[i * 3 + 2] = PULL.clear; }
    if (horn(x, y)) { codes[i * 3] = PULL.clear; codes[i * 3 + 1] = PULL.blocked; codes[i * 3 + 2] = PULL.lowDraft; }
  }
  const base = { points, codes, pulls: new Float32Array(9), reach: .75, pair: [0, 1], smallest: 24 };
  const all = Array.from({ length: 1200 }, (_, i) => i).filter(i => horn(...place(i))).length;
  const held = arrangement => { const q = arrangement.pulls.indexOf(2); let n = 0; for (let i = 0; i < 1200; i++) if (horn(...place(i)) && arrangement.piece[i] === q) n++; return n; };
  // Twice the steps (as the job asks at Detail: Fine): the far side of the horn is the piece's, and no point of
  // the left block is left beyond the patch.
  const wide = arrangePieces({ ...base, surround: 4 })[3];
  assert.deepEqual([...wide.pulls].sort(), [0, 1, 2]);
  const far = arrangement => { let n = 0; for (let i = 0; i < 1200; i++) { const [x, y] = place(i); if (x >= 18 && x < 19.5 && y < 6 && arrangement.pulls[arrangement.piece[i]] === 0) n++; } return n; };
  assert.equal(far(wide), 0, `${far(wide)} points of the left block on the patch's far side`);
  assert(held(wide) >= all * .8, `${held(wide)} of the horn's ${all} points`);
  assert.equal(wide.unreleased, 0);
  // The steps of a coarser check: its surroundings are half as wide here, the horn fills enough of them to pass
  // for a part of the block, and it is left reaching round the patch.
  const narrow = arrangePieces(base)[3];
  assert(far(narrow) >= 30, `${far(narrow)} points of the left block on the patch's far side`);
  // (Not given, or given as it is by default: the same answer.)
  assert.deepEqual(arrangePieces({ ...base, surround: 2 })[3].piece, narrow.piece);
});

test('a pull of the user\'s has its piece where it was set and nowhere else; what its direction alone releases elsewhere gets a pull of Matrix\'s own', () => {
  // Pull 0 releases the left half, pull 1 the right; a patch on the left that only pull 3 (the user's) releases,
  // where it was set; and a patch on the right that pulls 2 and 3 both release.
  const inL = (x, y) => x >= 3 && x <= 7 && y >= 3 && y <= 6, inR = (x, y) => x >= 22 && x <= 26 && y >= 3 && y <= 6;
  const releases = (x, y) => (inL(x, y) ? [3] : inR(x, y) ? [2, 3] : x < 15 ? [0] : [1]);
  const at = (x, y) => y * 30 + x;
  const pullAt = (a, x, y) => a.pulls[a.piece[at(x, y)]];
  // As it was, with no place given: the user's pull takes both patches, wherever they are.
  const loose = arrangePieces({ ...strip(releases, 4), pair: [0, 1], smallest: 6, pinned: [3] })[12];
  assert.equal(pullAt(loose, 5, 4), 3);
  assert.equal(pullAt(loose, 24, 4), 3);
  // Set on the left patch: that is its piece. The right patch is not: it gets the pull Matrix finds for it.
  const best = arrangePieces({ ...strip(releases, 4), pair: [0, 1], smallest: 6, pinned: [3], anchors: [[5, 4.5, 0]] })[12];
  assert.equal(best.unreleased, 0);
  assert.equal(best.pulls.length, 4);
  assert.equal(pullAt(best, 5, 4), 3);
  assert.equal(pullAt(best, 24, 4), 2, 'the far patch is a piece of Matrix\'s own, with a pull of its own');
  assert.equal(best.pulls.filter(p => p === 3).length, 1, 'one piece wears the user\'s pull');
  // Where only the user's direction releases the far patch, Matrix chooses that direction again, as its own:
  // two pieces of one direction, as two holes along one line are.
  const only = (x, y) => (inL(x, y) || inR(x, y) ? [2] : x < 15 ? [0] : [1]);
  const twin = arrangePieces({ ...strip(only), pair: [0, 1], smallest: 6, pinned: [2], anchors: [[5, 4.5, 0]] })[12];
  assert.equal(twin.unreleased, 0);
  assert.deepEqual([...twin.pulls].sort(), [0, 1, 2, 2]);
  assert.notEqual(twin.piece[at(5, 4)], twin.piece[at(24, 4)]);
  // And surface the blocks release is theirs as before: the user's pull, though it would release all of the
  // right half too, makes nothing of it.
  const wide = (x, y) => (inL(x, y) ? [2] : x < 15 ? [0] : [1, 2]);
  const plain = arrangePieces({ ...strip(wide), pair: [0, 1], smallest: 6, pinned: [2], anchors: [[5, 4.5, 0]], simple: 0 })[12];
  assert.equal(plain.pulls.length, 3, String(plain.pulls));
  assert.equal(pullAt(plain, 24, 4), 1);
});

test('a pull begun by painting is its paint and no more: the rest of the piece it was painted on stays as it was', () => {
  // A patch in the middle that pull 2 (Matrix's own for it) and pull 3 (the user's, a hair off it) both release.
  const inM = (x, y) => x >= 9 && x <= 20 && y >= 2 && y <= 7;
  const releases = (x, y) => (inM(x, y) ? [2, 3] : x < 15 ? [0] : [1]);
  const at = (x, y) => y * 30 + x;
  const forced = new Int32Array(300).fill(-1);
  for (let y = 2; y <= 7; y++) for (let x = 9; x <= 12; x++) forced[at(x, y)] = 3;
  const best = arrangePieces({ ...strip(releases, 4), pair: [0, 1], smallest: 6, pinned: [3], anchors: [null], forced })[12];
  assert.equal(best.broken, 0);
  assert.equal(best.unreleased, 0);
  const pullAt = (x, y) => best.pulls[best.piece[at(x, y)]];
  assert.equal(pullAt(10, 4), 3, 'the paint is the user\'s piece');
  assert.equal(pullAt(17, 4), 2, 'the rest is Matrix\'s own piece still, with its own pull');
  let mine = 0;
  for (let i = 0; i < 300; i++) if (best.pulls[best.piece[i]] === 3) mine++;
  assert.equal(mine, 24, 'the user\'s piece is its 24 painted points');
  // Set by hand on that patch instead (an arrow turned, no paint): the whole patch is its piece.
  const set = arrangePieces({ ...strip(releases, 4), pair: [0, 1], smallest: 6, pinned: [3], anchors: [[14, 4.5, 0]] })[12];
  assert.equal(set.pulls[set.piece[at(10, 4)]], 3);
  assert.equal(set.pulls[set.piece[at(17, 4)]], 3);
});

test('a pull of Matrix\'s own, added for surface elsewhere, does not take the user\'s piece for its better draft; nor does the user\'s piece keep a neighbour\'s surface', () => {
  // The user's pull (3) releases a patch on the left at low draft only; pull 2 would release it clear, and is the
  // only pull for a patch on the right. The search adds pull 2 for the right patch: the left stays the user's.
  const inL = (x, y) => x >= 2 && x <= 7 && y >= 1 && y <= 8, inR = (x, y) => x >= 21 && x <= 26 && y >= 2 && y <= 7;
  const releases = (x, y) => (inL(x, y) ? [2, 3] : inR(x, y) ? [2] : x < 15 ? [0] : [1]);
  const at = (x, y) => y * 30 + x;
  const input = { ...strip(releases, 4), pair: [0, 1], smallest: 6, pinned: [3], anchors: [[4.5, 4.5, 0]] };
  for (let i = 0; i < 300; i++) if (inL(i % 30, Math.floor(i / 30))) input.codes[i * 4 + 3] = PULL.lowDraft;
  const best = arrangePieces(input)[12];
  assert.equal(best.pulls[best.piece[at(4, 4)]], 3, 'the user\'s piece is still theirs');
  assert.equal(best.pulls[best.piece[at(24, 4)]], 2);
  assert.equal(best.unreleased, 0);
  // A patch beside the user's that only pull 2 releases is not swallowed and kept: it gets pull 2.
  const beside = (x, y) => (x >= 2 && x <= 7 && y >= 1 && y <= 8 ? [3] : x >= 8 && x <= 13 && y >= 1 && y <= 8 ? [2] : x < 15 ? [0] : [1]);
  const side = arrangePieces({ ...strip(beside, 4), pair: [0, 1], smallest: 6, pinned: [3], anchors: [[4, 4, 0]] })[12];
  assert.equal(side.unreleased, 0);
  assert.equal(side.pulls[side.piece[at(4, 4)]], 3);
  assert.equal(side.pulls[side.piece[at(10, 4)]], 2);
  let mine = 0;
  for (let i = 0; i < 300; i++) if (side.pulls[side.piece[i]] === 3) mine++;
  assert.equal(mine, 48);
  // A middle of the user's piece that other pulls release, and a small patch elsewhere only pull 2 releases: the
  // search still reaches the small patch.
  const middle = (x, y) => (x >= 2 && x <= 9 && y >= 1 && y <= 8 ? (x >= 5 && x <= 7 && y >= 4 && y <= 6 ? [4, 5] : [3]) : x >= 22 && x <= 24 && y >= 4 && y <= 5 ? [2] : x < 15 ? [0] : [1]);
  const far = arrangePieces({ ...strip(middle, 6), pair: [0, 1], smallest: 6, pinned: [3], anchors: [[3, 2, 0]] })[12];
  assert.equal(far.unreleased, 0, String(far.pulls));
  assert.equal(far.pulls[far.piece[at(23, 4)]], 2);
});

test('a small budget does not feed a piece of Matrix\'s own to a pull begun by painting: the piece is the paint still', () => {
  const inM = (x, y) => x >= 9 && x <= 20 && y >= 2 && y <= 7;
  const releases = (x, y) => (inM(x, y) ? [2, 3] : x < 15 ? [0] : [1]);
  const forced = new Int32Array(300).fill(-1);
  for (let y = 2; y <= 7; y++) for (let x = 9; x <= 12; x++) forced[y * 30 + x] = 3;
  const best = arrangePieces({ ...strip(releases, 4), pair: [0, 1], smallest: 6, pinned: [3], anchors: [null], forced });
  assert.equal(best[4].pulls.length, 4);
  assert.equal(best[4].broken, 0);
  // Three pieces: the rest of the patch goes back to the blocks, which do not release it, and shows as such.
  assert.equal(best[3].pulls.length, 3);
  assert.equal(best[3].broken, 0);
  assert.equal(best[3].unreleased, 48);
  let mine = 0;
  for (let i = 0; i < 300; i++) if (best[3].pulls[best[3].piece[i]] === 3) mine++;
  assert.equal(mine, 24);
});

test('found in steps, with a pause wherever one may fall, the pieces are the same as found in one go; a run dropped half way leaves nothing behind', () => {
  // (The worker finds them in steps, and pauses between steps to hear whether the check is still wanted.)
  const forced = new Int32Array(300).fill(-1);
  for (let i = 0; i < 300; i++) if (i % 30 >= 5 && i % 30 < 10) forced[i] = 2;
  const releases = (x, y) => (x >= 12 && x < 18 && y < 4) || (x >= 3 && x < 5 && y >= 6 && y < 8) ? [2] : x < 15 ? [0] : [1];
  const inputs = [
    { ...strip(releases), pair: [0, 1], smallest: 6 },
    { ...strip((x, y) => ((x + y) % 7 < 3 ? [0, 2] : x < 15 ? [0] : [1])), pair: [0, 1], smallest: 6 },
    // A pull of the user's, with where it was set, and paint for it; and a seam across the strip.
    { ...strip(x => x < 10 ? [0] : x < 20 ? [2] : [1], 4), pair: [0, 1], smallest: 6, pinned: [2], anchors: [[15, 5, 0]], forced,
      cut: Int32Array.from({ length: 20 }, (_, n) => Math.floor(n / 2) * 30 + 24 + n % 2) },
  ];
  const plain = found => found.map(a => a && { piece: [...a.piece], pulls: a.pulls, unreleased: a.unreleased, lowDraft: a.lowDraft, broken: a.broken });
  for (const input of inputs) {
    const whole = arrangePieces(input);
    // Dropped after a few steps, as a check no longer wanted is: the next run is none the worse.
    const dropped = arrangePiecesSteps(input);
    for (let n = 0; n < 4; n++) assert.equal(dropped.next().done, false);
    const steps = arrangePiecesSteps(input);
    let count = 0, step = steps.next();
    for (; !step.done; step = steps.next()) { count++; assert.equal(step.value, undefined); }
    assert(count >= 6, `${count} steps`);
    assert.deepEqual(plain(step.value), plain(whole));
    assert.deepEqual(plain(arrangePieces(input)), plain(whole));
  }
});
