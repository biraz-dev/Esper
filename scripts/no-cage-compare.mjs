// Compares two trees' outputs written by scripts/no-cage-run.mjs: for each check, how many scenes give the same answer,
// how many differ (with the first few seeds and answers), and how many threw (the same words in both counts as same).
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
