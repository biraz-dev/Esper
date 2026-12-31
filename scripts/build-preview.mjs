// A single-file preview for viewers that cannot serve Vite's separate assets.
import { build } from 'vite';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { withoutShaderNotes } from './shader-notes.mjs';

// It carries Cages with one build of the cage engine, the SIMD one, which every browser Esper runs in takes: the plain
// build, for a browser without SIMD, is left out (the owner, 20 December: about 8.4 MB instead of 10.7), and such a
// browser is told so as it makes a Cage (src/cage-fetch.ts, CAGE_NO_SIMD).
let plainLeftOut = false;
const simdOnly = {
  name: 'esper-preview-simd-only',
  enforce: 'pre',
  resolveId(source) {
    if (!/(^|\/)cage-plain\.wasm\?url$/.test(source)) return null;
    plainLeftOut = true;
    return '\0esper-no-plain-build';
  },
  load: id => id === '\0esper-no-plain-build' ? 'export default "";' : null,
};
const result = await build({
  plugins: [simdOnly],
  build: {
    write: false,
    assetsInlineLimit: Infinity,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
});
// (Were the plain build imported some other way, the file would quietly be about 2.3 MB larger: said, not written.)
if (!plainLeftOut) throw new Error('The plain build of the cage engine was not imported as src/cage-client.ts did: say here how to leave it out of the single-file preview.');
const files = result.output;
let html = files.find(file => file.fileName === 'index.html').source, notes = 0;
for (const file of files) {
  if (file.type === 'chunk') {
    const { code, left } = withoutShaderNotes(file.code); notes += left;
    html = html.replace(/<script[^>]*src="[^"]*"[^>]*><\/script>/, () =>
      `<script type="module">${code.replaceAll('</script', '<\\/script')}</script>`);
  } else if (file.fileName.endsWith('.css')) {
    html = html.replace(/<link[^>]*rel="stylesheet"[^>]*>/, () => `<style>${file.source}</style>`);
  }
}
// (None found means that the shaders' text no longer comes as shader-notes.mjs looks for it: said, not written.)
if (!notes) throw new Error('No note was found in the shaders of the single-file preview, which leaves them out: see scripts/shader-notes.mjs.');
// A single file has no licenses/ directory beside it, so it carries the same
// third-party notices (Three.js, NanoVDB, WASI runtime, Rust std) as inert text.
const licenses = new URL('../src/public/licenses/', import.meta.url);
const notices = readdirSync(licenses).sort().map(name => `===== licenses/${name} =====\n${readFileSync(new URL(name, licenses), 'utf8')}`).join('\n\n');
html = html.replace('</body>', () => `<script type="text/plain" id="third-party-notices">\n${notices.replace(/<\/script/gi, '<\\/script')}\n</script>\n</body>`);
mkdirSync('dist', { recursive: true });
html = html.replace('<title>Esper 0.1</title>', '<title>Esper 0.1 — standalone preview</title>');
writeFileSync('dist/esper-preview.html', html);
// The chat HTML viewer may choose the root index.html. Give it the compiled app,
// while keeping the readable Vite source template in src/index.html.in.
writeFileSync('index.html', html);
writeFileSync('esper-wireframe.html', html);
console.log('Created standalone HTML previews; the normal dist/index.html keeps its cacheable assets.');
