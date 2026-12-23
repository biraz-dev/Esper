import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { load } from './load-typescript.mjs';

// How many objects of each kind the page has made (main.ts objectNumbers), each at nought, for the test pages that
// register objects as the page does (registerObject names a new object by its kind and that count). Taken from main.ts
// itself, so that no kind the page numbers is missing: the test pages kept lists of their own, with no Cage in them,
// so a copy of a Cage was named "SDF Cage NaN", and a second such copy looked for a free name for ever.
const { GRID_SHAPE_KINDS } = await load('grid-shape');
const source = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
const start = source.indexOf('  const objectNumbers: Record<Model, number> = {'), end = source.indexOf('};', start);
assert.ok(start >= 0 && end > start, 'main.ts still counts the objects it has made of each kind in objectNumbers');
const counted = `${ts.transpileModule(source.slice(start, end + 2), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText}\nreturn objectNumbers;`;

/** A fresh count of the objects made of each kind the page numbers, each at nought. */
export const objectNumbers = () => new Function('GRID_SHAPE_KINDS', counted)(GRID_SHAPE_KINDS);
