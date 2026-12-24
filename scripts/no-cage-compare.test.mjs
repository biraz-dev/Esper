// scripts/no-cage-compare.mjs names each difference between two trees' answers for scenes without a Cage as one of the
// three changes stage 1c meant for them, held to the scene's own samples, or as unexplained (its own comment says how).
// Nothing tested that naming. Here it reads six scenes as scripts/no-cage-extra.mjs recorded them on 22 December: the
// two fixture files beside this one hold an older tree's answers (main's, as it was before stage 1c) and a newer
// tree's, and nothing is made or meshed here. In each scene a cutter, Dent, cuts a Ball, and Pot, a shape set to Add,
// stands by; a modifier moves Pot, or Dent:
//   8015109: Pot is hidden. The newer answers are those of a tree with a fault planted in it: its Hollower stops for a
//     hidden shape wherever a modifier bends the shape or the cutter, cut or not. The rule finds no cut of Dent's on Pot
//     and none of Pot's samples is touched ("no · touched 0 · lost 0"), so the stop must come out unexplained. The
//     scene's three other differences are change (c): the older tree refused the pair unjudged, and no sample of Pot's
//     is touched.
//   7975514: Pot is hidden, and hiding Dent changes the side of 12 of its samples: the newer tree's stop is change (a),
//     borne out by a cut lost in samples.
//   8030947: Pot is hidden, no sample tells, and the rule says Dent may cut it: the stop is change (a), by the rule
//     alone.
//   7959676: Pot is on show, and a second cutter, Hole, cuts it. The newer answers are those of a tree with another fault
//     planted in it: its Hollower keeps a cutter wherever any other shape is on show. Dent touches 120 of Pot's samples,
//     so that Ball's form keeps Dent is change (b), borne out by the cut reaching samples. The rule finds no cut of
//     Hole's on Ball and none of Ball's samples is touched, so that Pot's form keeps Hole must come out unexplained.
//   7943838: Pot is on show. The newer answers are those of a tree with a third fault planted in it: every pair with a
//     moved shape or cutter is judged never to cut. It opens the Hollower and bakes where the older tree refused,
//     though hiding Dent changes the side of 8 of Pot's samples: neither is change (c), and both must come out
//     unexplained.
//   8038866: the same tree, and hiding Dent changes the side of none of Pot's samples but touches 95: neither its
//     Hollower nor its bake is change (c) here either.
// Seen failing against wrong compares, each the compare with one thing changed:
//   - the rule's answer not looked at, so that a stop is borne out wherever no sample tells (the rule-blind compare of
//     the check of 22 December): 8015109's planted stop comes out "(a) ..., by the rule alone", and 6 stops are
//     counted for 4;
//   - the rule never bearing a stop out: 8030947's stop comes out unexplained;
//   - a lost cut not looked for: 7975514's stop is said to be "the cut reaching samples";
//   - no sample looked at: 7975514's stop is said to be "by the rule alone";
//   - a stop named (a) by its words alone, and the whole compare as it first stood: every stop is (a), nothing said of
//     how it is borne out;
//   - a cutter kept named (b) by its words alone, or borne out by any shape of the scene: 7959676's planted one comes out
//     change (b);
//   - (b) never named: 7959676's other kept cutter comes out unexplained;
//   - a sample only touched not looked at: that one is said to be "by the rule alone";
//   - the pairs no longer named not held to the samples: 7943838's opened Hollower comes out change (c);
//   - those pairs held to the samples lost alone, not to those touched: 8038866's two come out change (c).
// Not caught, each of these compares passing:
//   - the samples read from the newer tree's answers, not the older's. They are the same in these scenes; where a newer
//     tree's differ, the compare names that a difference of its own, unexplained;
//   - in (a): a stop for a shape "not in this form" taken as one for a hidden shape; a stop for a cutter the older tree
//     did not hide; a stop for two shapes borne out by one of them; an answer that says a cut is taken away;
//   - in (c): an unmoved pair let through; a bake that goes ahead not held to its own samples, or taken where the older
//     answer was no refusal; "then (a)" by its words alone; "then refused" whatever the older tree says.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const beside = name => fileURLToPath(new URL(name, import.meta.url));
const run = spawnSync(process.execPath, [beside('./no-cage-compare.mjs'), beside('./no-cage-compare-fixture-old.json'), beside('./no-cage-compare-fixture-new.json')],
  { encoding: 'utf8' });
const lines = run.stdout.split('\n');
/** What a scene's differences are named, each as "what · name", in the order they are said. */
const named = seed => lines.filter(line => line.startsWith(`difference: seed ${seed} · `)).map(line => line.slice(`difference: seed ${seed} · `.length));
/** The line that begins with `start`, without it. */
const said = start => lines.find(line => line.startsWith(start))?.slice(start.length);
const STOP = '(a) the Hollower stops for a hidden shape', REACH = '(c) a moved shape or cutter judged by reach', KEEPS = '(b) a cutter the Hollower now keeps';
const NONE = 'a cut lost in samples 0, the cut reaching samples 0, by the rule alone 0';
/** Fails unless `got` holds the lines `wanted`, each once and nothing else: with what was said amiss, and what was not said. */
function same(got, wanted) {
  const wrong = [...got.filter(line => !wanted.includes(line)).map(line => `said: ${line}`), ...wanted.filter(line => !got.includes(line)).map(line => `not said: ${line}`)];
  assert.ok(!wrong.length && got.length === wanted.length, `${got.length} said, ${wanted.length} wanted\n${wrong.join('\n')}`);
}

test('the comparison runs on the recorded scenes: six scenes, seventeen answers that differ', () => {
  assert.equal(run.status, 0, String(run.stderr).slice(0, 2000));
  assert.equal(said('summary: '), '6 scenes in both (0 missing), 97 comparisons, 17 different');
});

test('a stop where the rule finds no cut and no sample is touched comes out unexplained', () => {
  same(named(8015109), [
    'the Hollower on shape 0 · unexplained',
    'the Hollower on shape 0, in words · unexplained',
    `the Hollower on shape 0 and Dent, in words · ${REACH}`,
    `Bake SDF of the scene · ${REACH}`,
    `Bake SDF of shape 0 and Dent · ${REACH}`,
  ]);
});

test('a stop is change (a) where a cut is lost in samples, and by the rule alone where no sample tells and the rule says it may cut', () => {
  same(named(7975514), [
    `the Hollower on shape 0 · ${STOP}, a cut lost in samples`,
    `the Hollower on shape 0, in words · ${STOP}, a cut lost in samples`,
  ]);
  same(named(8030947), [
    `the Hollower on shape 0 · ${STOP}, by the rule alone`,
    `the Hollower on shape 0, in words · ${STOP}, by the rule alone`,
  ]);
});

test('a cutter the Hollower now keeps is change (b) where it may cut a shape on show, and unexplained where the rule finds no cut', () => {
  same(named(7959676), [
    `the Hollower on shape 0 · ${KEEPS}, the cut reaching samples`,
    `the Hollower on shape 0, in words · ${KEEPS}, the cut reaching samples`,
    'the Hollower on shape 1 · unexplained',
    'the Hollower on shape 1, in words · unexplained',
  ]);
});

test('a pair no longer named is change (c) only where none of its samples is touched: one that loses samples comes out unexplained', () => {
  same(named(7943838), [
    'the Hollower on shape 0 and Dent, in words · unexplained',
    'Bake SDF of shape 0 and Dent · unexplained',
  ]);
  same(named(8038866), [
    'the Hollower on shape 0 and Dent, in words · unexplained',
    'Bake SDF of shape 0 and Dent · unexplained',
  ]);
});

test('the differences are counted by their names', () => {
  same((said('kinds: ') ?? '').split('; '), [
    `${STOP}: 4 (a cut lost in samples 2, the cut reaching samples 0, by the rule alone 2)`,
    `${KEEPS}: 2 (a cut lost in samples 0, the cut reaching samples 2, by the rule alone 0)`,
    `${REACH}: 3`,
    `${REACH}, then (a): 0 (${NONE})`,
    `${REACH}, then refused as before for the form: 0`,
    'unexplained: 8',
  ]);
});
