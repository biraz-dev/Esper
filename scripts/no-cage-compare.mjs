// Compares two trees' outputs written by scripts/no-cage-run.mjs, no-cage-commands.mjs or no-cage-extra.mjs: for each
// check, how many scenes give the same answer, how many differ (with the first few seeds and answers), and how many threw
// (the same words in both counts as same); then every answer that differs, each named as one of the changes stage 1c
// meant for scenes without a Cage (docs/cage-in-esper.md, stage 1c), held to what that change says, or as unexplained:
//   (a) the Hollower stops where its bakes would hide a cutter that may cut a hidden shape ('Stop and say'), where the
//       older tree opened: the cutters it names were those the older tree hid with the originals;
//   (b) the Hollower keeps a cutter that may cut a shape on show only through the form's Blend or a bend, where the older
//       tree hid it with the originals: the same form, the cutter moved from those hidden to those that stay;
//   (c) Bake SDF, and the Hollower for a cutter in its form, judge a cutter or a shape that a mirror, an array, a Field or
//       a Lattice moves by the cut's reach, where the older tree refused every such pair: the pairs it no longer names
//       each hold a moved cutter or shape, and a bake that now goes ahead takes no cut away from the shapes it left out
//       (no-cage-extra.mjs samples them).
// Only no-cage-extra.mjs's answers can be any of these; any other difference is unexplained.
// Usage: node scripts/no-cage-compare.mjs <old.json> <new.json>
import { readFileSync } from 'node:fs';
const [a, b] = process.argv.slice(2).map(path => JSON.parse(readFileSync(path, 'utf8')));
const tally = new Map();
let scenes = 0, missing = 0;
for (const seed of Object.keys(a)) {
  if (!b[seed]) { missing++; continue; }
  scenes++;
  for (const what of new Set([...Object.keys(a[seed]), ...Object.keys(b[seed])])) {
    const entry = tally.get(what) ?? { same: 0, differ: 0, threw: 0, first: [] };
    const x = a[seed][what], y = b[seed][what];
    if (x === y) entry.same++; else { entry.differ++; if (entry.first.length < 4) entry.first.push({ seed, old: x, new: y }); }
    if (String(x).startsWith('threw') || String(y).startsWith('threw')) entry.threw++;
    tally.set(what, entry);
  }
}
let differ = 0, compared = 0;
for (const [what, entry] of tally) {
  differ += entry.differ; compared += entry.same + entry.differ;
  console.log(`${what}: ${entry.same} same, ${entry.differ} different (${entry.threw} threw in either)${entry.first.length ? ` first: ${JSON.stringify(entry.first)}` : ''}`);
}
console.log(`summary: ${scenes} scenes in both (${missing} missing), ${compared} comparisons, ${differ} different`);
const threw = new Map();
for (const seed of Object.keys(a)) for (const [what, answer] of Object.entries(a[seed])) if (String(answer).startsWith('threw')) threw.set(`${what}: ${answer}`, (threw.get(`${what}: ${answer}`) ?? 0) + 1);
if (threw.size) console.log(`threw (old tree): ${JSON.stringify(Object.fromEntries(threw))}`);

// Every difference, named.
/** Names as the page lists them ("A", "A and B", "A, B and C"; "A and 2 more" gives A alone). */
const namesIn = text => !text || text === 'none' ? [] : text.split(/, | and /).filter(name => !/^\d+ more$/.test(name));
/** What an answer says it would take a cut away from (no-cage-extra.mjs takenOf): cutters, shapes, or null for none. */
function takenIn(answer) {
  const at = answer.lastIndexOf(' · taken: '), text = at < 0 ? '' : answer.slice(at + ' · taken: '.length);
  const found = /^(.+?) (may cut|cut) (.+)$/.exec(text);
  return found ? { cutters: found[1].split('+'), may: found[2] === 'may cut', shapes: found[3].split('+') } : null;
}
/** The Hollower's answer in words: opened (`own`, `kept`, `label`, `form`) or stopped (`message`); `taken`. */
function hollowerIn(answer) {
  const taken = takenIn(answer);
  if (answer.startsWith('stopped: ')) return { stopped: true, message: answer.slice('stopped: '.length, answer.lastIndexOf(' · taken: ')), taken };
  const [, own, kept, label, , form] = answer.split(' · ');
  return { stopped: false, own: namesIn(own?.replace(/^own: /, '')), kept: namesIn(kept?.replace(/^kept: /, '')), label, form, taken };
}
const sameSet = (x, y) => x.length === y.length && x.every(name => y.includes(name));
/** Whether every pair `old` names that `now` does not holds a cutter or a shape a modifier moves (`moved`): each shape no
 * longer named is moved, or every cutter named before is. */
function droppedMoved(old, now, moved) {
  const shapes = old.shapes.filter(shape => !now?.shapes.includes(shape));
  const cutters = old.cutters.filter(cutter => !now?.cutters.includes(cutter));
  if (now && !shapes.length && !cutters.length) return false;
  if (now && !(now.shapes.every(shape => old.shapes.includes(shape)) && now.cutters.every(cutter => old.cutters.includes(cutter)))) return false;
  return old.may && (shapes.length ? shapes : old.shapes).every(shape => moved.includes(shape) || old.cutters.every(cutter => moved.includes(cutter)));
}
// (The stop of (a): a cutter its bakes would hide may cut shapes out of view, each hidden or isolated, none "not in this form".)
const HIDDEN_STOP = /^(.+?) (?:may also cut|also cuts?) (.+?): the Hollower's bakes would hide (.+?), and (?:any cut there|the cut) would close\./;
function hollowerKind(old, now) {
  const x = hollowerIn(old), y = hollowerIn(now);
  if (!x.stopped && y.stopped && !x.taken && !y.taken) {
    const stop = HIDDEN_STOP.exec(y.message);
    if (stop && !/not in this form/.test(stop[2]) && /which (?:is|are) (?:hidden|isolated out of view)/.test(stop[2]) && namesIn(stop[3]).every(cutter => x.own.includes(cutter))) return 'a';
    return null;
  }
  if (!x.stopped && !y.stopped) {
    const freed = x.own.filter(cutter => !y.own.includes(cutter));
    if (x.label === y.label && x.form === y.form && freed.length && y.own.every(cutter => x.own.includes(cutter))
      && sameSet(y.kept, [...x.kept, ...freed])) return 'b';
    return null;
  }
  return null;
}
function kindOf(seed, what, old, now) {
  if (typeof old !== 'string' || typeof now !== 'string') return null;
  const scene = (() => { try { return JSON.parse(b[seed]['the scene']); } catch { return null; } })();
  const moved = scene?.moved ?? [];
  // The first answers of the Hollower on a shape, as a hash: as its words say.
  const hashed = /^the Hollower on shape (\d+)$/.exec(what);
  if (hashed) {
    const words = `the Hollower on shape ${hashed[1]}, in words`;
    return a[seed][words] !== b[seed][words] ? kindOf(seed, words, a[seed][words], b[seed][words]) : null;
  }
  if (/^the Hollower on .+, in words$/.test(what)) {
    const plain = hollowerKind(old, now);
    if (plain) return plain;
    // (c): stopped for a cutter in its form before; now that cutter's pairs with moved shapes are judged by reach.
    const x = hollowerIn(old), y = hollowerIn(now);
    if (x.stopped && x.taken && droppedMoved(x.taken, y.taken, moved)) {
      if (!y.stopped) return 'c';
      if (y.taken) return HIDDEN_STOP.test(y.message) ? 'c' : null;
      // (Then stopped as (a) has it, which the older tree, stopped before, never reached.)
      const stop = HIDDEN_STOP.exec(y.message);
      return stop && !/not in this form/.test(stop[2]) && /which (?:is|are) (?:hidden|isolated out of view)/.test(stop[2]) ? 'c, then a' : null;
    }
    return null;
  }
  if (/^Bake SDF of /.test(what)) {
    const x = takenIn(old), y = takenIn(now);
    if (!old.startsWith('refused · ') || !/may also cut/.test(old) || !x || !droppedMoved(x, y, moved)) return null;
    if (now.startsWith('refused · ')) return y && /may also cut|also cuts?/.test(now) ? 'c' : null;
    if (!now.startsWith('baked · ')) return null;
    // (A bake that now goes ahead: no cut lost from the shapes no longer named, by its samples.)
    const cuts = /· cuts: (.+?) · taken: /.exec(now)?.[1].split('; ') ?? [];
    const dropped = x.shapes.filter(shape => !y?.shapes.includes(shape));
    const sampled = dropped.flatMap(shape => cuts.filter(cut => cut.includes(` on ${shape}: `)));
    return sampled.length && sampled.every(cut => /: none of \d+ lost$/.test(cut)) ? 'c' : null;
  }
  return null;
}
const KINDS = { a: '(a) the Hollower stops for a hidden shape', b: '(b) a cutter the Hollower now keeps', c: '(c) a moved shape or cutter judged by reach',
  'c, then a': '(c) a moved shape or cutter judged by reach, then (a)' };
const counts = new Map();
for (const seed of Object.keys(a)) {
  if (!b[seed]) continue;
  for (const what of new Set([...Object.keys(a[seed]), ...Object.keys(b[seed])])) {
    const old = a[seed][what], now = b[seed][what];
    if (old === now) continue;
    const kind = kindOf(seed, what, old, now), said = kind ? KINDS[kind] : 'unexplained';
    counts.set(said, (counts.get(said) ?? 0) + 1);
    console.log(`difference: seed ${seed} · ${what} · ${said}\n  old: ${old}\n  new: ${now}`);
  }
}
console.log(`kinds: ${[...Object.values(KINDS), 'unexplained'].map(said => `${said}: ${counts.get(said) ?? 0}`).join('; ')}`);
