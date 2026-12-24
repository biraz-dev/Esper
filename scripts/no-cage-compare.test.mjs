// scripts/no-cage-compare.mjs names each difference between two trees' answers for scenes without a Cage as one of the
// three changes stage 1c meant for them, held to the scene's own samples, or as unexplained (its own comment says how).
// Nothing tested that naming. Here it reads four scenes as scripts/no-cage-extra.mjs recorded them on 22 December: the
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
//   7943838: Pot is on show. The newer answers are those of a tree with another fault planted in it: every pair with a
//     moved shape or cutter is judged never to cut. It opens the Hollower and bakes where the older tree refused,
//     though hiding Dent changes the side of 8 of Pot's samples: neither is change (c), and both must come out
//     unexplained.
// Seen failing against wrong compares, each the compare with one thing changed:
//   - the rule's answer not looked at, so that a stop is borne out wherever no sample tells (the rule-blind compare of
//     the check of 22 December): 8015109's planted stop comes out "(a) ..., by the rule alone", and 6 stops are
//     counted for 4;
//   - the rule never bearing a stop out: 8030947's stop comes out unexplained;
//   - a lost cut not looked for: 7975514's stop is said to be "the cut reaching samples";
//   - no sample looked at: 7975514's stop is said to be "by the rule alone";
//   - a stop named (a) by its words alone, and the whole compare as it first stood: every stop is (a), nothing said of
//     how it is borne out;
//   - the pairs no longer named not held to the samples: 7943838's opened Hollower comes out change (c).
// Not caught: the samples read from the newer tree's answers, not the older's. They are the same in these scenes; where
// a newer tree's differ, the compare names that a difference of its own, unexplained.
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
const STOP = '(a) the Hollower stops for a hidden shape', REACH = '(c) a moved shape or cutter judged by reach';
const NONE = 'a cut lost in samples 0, the cut reaching samples 0, by the rule alone 0';
/** Fails unless `got` holds the lines `wanted`, each once and nothing else: with what was said amiss, and what was not said. */
function same(got, wanted) {
  const wrong = [...got.filter(line => !wanted.includes(line)).map(line => `said: ${line}`), ...wanted.filter(line => !got.includes(line)).map(line => `not said: ${line}`)];
  assert.ok(!wrong.length && got.length === wanted.length, `${got.length} said, ${wanted.length} wanted\n${wrong.join('\n')}`);
}

test('the comparison runs on the recorded scenes: four scenes, eleven answers that differ', () => {
  assert.equal(run.status, 0, String(run.stderr).slice(0, 2000));
  assert.equal(said('summary: '), '4 scenes in both (0 missing), 57 comparisons, 11 different');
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

test('a pair no longer named is change (c) only where none of its samples is touched: one that loses samples comes out unexplained', () => {
  same(named(7943838), [
    'the Hollower on shape 0 and Dent, in words · unexplained',
    'Bake SDF of shape 0 and Dent · unexplained',
  ]);
});

test('the differences are counted by their names', () => {
  same((said('kinds: ') ?? '').split('; '), [
    `${STOP}: 4 (a cut lost in samples 2, the cut reaching samples 0, by the rule alone 2)`,
    `(b) a cutter the Hollower now keeps: 0 (${NONE})`,
    `${REACH}: 3`,
    `${REACH}, then (a): 0 (${NONE})`,
    `${REACH}, then refused as before for the form: 0`,
    'unexplained: 4',
  ]);
});
