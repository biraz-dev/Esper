// The page's code without the notes in its shaders, for the single-file preview (build-preview.mjs).
//
// The programs of the graphics card lie in the code as text, notes and all, and a minifier leaves text alone: about 60 KB
// that whoever opens the one file would carry for nothing. Left out is a note on a line of its own, within one piece of a
// shader's template (between two of its `${…}`); all else stays, letter for letter.
//
// So nothing may look for such a note as a mark (`text.replace('// here', …)`): the site would find it, and the one file not.
import { parseAst } from 'vite';

/** Whether a template holds a shader's text, or a piece of one. */
const isShader = text => /\b(?:void|float|int|bool|vec[234]|mat[34]|uniform|varying|return)\b/.test(text);

/** A note's line and the end of the line before it. Not where that line goes on in this one (a backslash), nor where the
 * note itself goes on, or holds another escape than a backtick's: it may be more than a note. Nor beside a `/*`. */
const NOTE = /(?<!\\)\n[ \t]*\/\/(?:[^\\\n]|\\`)*(?=\n)/g;

/** `code` (a module's) without them, and how many there were. */
export function withoutShaderNotes(code) {
  const cuts = [], walk = node => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'TemplateLiteral' && isShader(node.quasis.map(({ value }) => value.raw).join(' '))) for (const { start, end, value } of node.quasis) {
      if (code.slice(start, end) !== value.raw) throw new Error('A piece of a template does not lie where the parser says.');
      for (const match of value.raw.matchAll(NOTE)) if (!/\/\*|\*\//.test(match[0])) cuts.push([start + match.index, start + match.index + match[0].length]);
    }
    for (const key in node) if (key !== 'type' && node[key] && typeof node[key] === 'object') walk(node[key]);
  };
  walk(parseAst(code).body);
  let kept = '', from = 0;
  for (const [start, end] of cuts.sort((a, b) => a[0] - b[0])) { kept += code.slice(from, start); from = end; }
  return { code: kept + code.slice(from), left: cuts.length };
}
