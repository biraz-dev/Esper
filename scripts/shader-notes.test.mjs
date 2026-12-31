import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { parseAst } from 'vite';
import { withoutShaderNotes } from './shader-notes.mjs';

// The single-file preview carries the shaders without their notes (scripts/shader-notes.mjs).

const of = text => { const { code, left } = withoutShaderNotes(text); return [code, left]; };

// (Wrong versions seen to fail here: every `//` to the end of its line; lines of the code outside its templates; a line
// that a backslash joins to the one before it or after it; one with an escaped line's end in it; beside a block note; a line
// that begins with one stroke; a `#define` with its note.)
test('a shader\'s notes on lines of their own are left out, and nothing else', () => {
  assert.deepEqual(of('const a = `\n  // a note\n  float b;\n    // two\n    // lines\n  void main() {}\n`;'), ['const a = `\n  float b;\n  void main() {}\n`;', 3]);
  // What comes after code on its line, or before the first line's end or after the last, is no line of its own.
  for (const same of ['const a = `// first\n float b; // c\n return b; // last`;',
    // In a piece cut by `${…}`, the ends of it.
    'const a = `float b; ${c} // d\n return b;\n // e ${c} f\n`;',
    // Notes of the code itself, other strings, and templates that hold no shader.
    '// float\nconst a = 1; // b\n// c\nconst d = "\\n// float\\n";', 'const a = `\n  // of a page\n  <p>text</p>`;',
    // A line that goes on with a division, and a `#define` that a note follows.
    'const a = `\n  float b = c\n  / d\n  * e;\n`;', 'const a = `\n#define B 1 // c\n float d;`;',
    // A line that goes on in the next, either way.
    'const a = `\n#define B 1 + \\\\\n  // c\n  2\n float d;`;', 'const a = `\n  // b \\\\\n  float c;\n float d;`;',
    // An escaped line's end: the code after it is on a line of its own once the text is read.
    'const a = `\n  // b\\n float c;\n float d;`;',
    // Beside a block note, whose end it may hold.
    'const a = `\n /* b\n // c */\n float d;`;'])
    assert.deepEqual(of(same), [same, 0], same);
  assert.deepEqual(of('const a = `\n  // by \\`creep\\`\n  float b;`;'), ['const a = `\n  float b;`;', 1], 'an escaped backtick is a letter of the note');
  assert.deepEqual(of('const a = `\n  float b;${c ? `\n  // d\n  float e;` : ""}`;'), ['const a = `\n  float b;${c ? `\n  float e;` : ""}`;', 1], 'a template within another');
  // A web address is no note: what stands before it on its line is not blank.
  assert.deepEqual(of('const a = `\n  float b;\n  c: https://d.e\n`;')[1], 0);
});

// (Seen to fail here and not above: the blank line before a note going with it. three.js's own shaders are not in these files.)
test('of every shader of the page only notes go: a line that stays is as it was, and one that goes held a note alone', () => {
  const templates = code => { const found = [], walk = node => {
    if (Array.isArray(node)) { node.forEach(walk); return; } if (!node || typeof node.type !== 'string') return;
    if (node.type === 'TemplateElement') found.push([node.start, node.end]);
    for (const key in node) if (key !== 'type' && node[key] && typeof node[key] === 'object') walk(node[key]);
  }; walk(parseAst(code).body); return found.sort((a, b) => a[0] - b[0]); };
  let files = 0, all = 0, pieces = 0, gone = 0;
  for (const name of readdirSync(new URL('../src/', import.meta.url)).filter(name => name.endsWith('.ts'))) {
    const code = ts.transpileModule(readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
    const without = withoutShaderNotes(code); if (!without.left) { assert.equal(without.code, code, name); continue; }
    const was = templates(code), is = templates(without.code); assert.equal(is.length, was.length, name); files++; all += without.left;
    let a = 0, b = 0;
    was.forEach(([start, end], i) => {
      const [from, to] = is[i]; assert.ok(code.slice(a, start) === without.code.slice(b, from), `${name}: the code beside its templates`);
      const before = code.slice(start, end).split('\n'), goes = () => { gone++; assert.match(before[at++], /^[ \t]*\/\//, name); }; let at = 0;
      for (const line of without.code.slice(from, to).split('\n')) { while (at < before.length && before[at] !== line) goes(); at++; }
      while (at < before.length) goes();
      assert.equal(at, before.length, `${name}: a line that was not there`); pieces++; a = end; b = to;
    });
    assert.ok(code.slice(a) === without.code.slice(b), name);
  }
  assert.ok(files >= 5 && all > 500 && pieces > 300, `${all} notes in ${files} files, ${pieces} pieces of templates`); assert.equal(gone, all);
});
