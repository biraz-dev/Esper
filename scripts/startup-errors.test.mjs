import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// The page's own script (src/index.html.in) hears, while the page starts, a file that could not load (a script, a link
// to one) or an error, and says the page could not start. Once the application says it has started (main.ts, the
// 'esper-started' event, as main() settles, whether it started or not), it hears no more: a file that fails later is its
// own feature's to say (the Cage's code, fetched when a Cage first asks for its form, which cage-fetch.ts words).
// Seen failing before the change: the listener stayed for the whole session, and a file that could not load hours later
// was said as "Unable to start: An application file could not load. Check the browser console." (track P's fault (c),
// 21 December). Wrong cures, each failing here: the listener let go after the first error it hears (with none at start,
// a later file is still said so); no listener at all (a start that fails is unsaid); main.ts telling it as main() begins,
// not as it settles.
const html = readFileSync(new URL('../src/index.html.in', import.meta.url), 'utf8');
const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
/** The page's start-up script, run as the page runs it, with what it reaches: the footer line, the window. */
function started() {
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(match => match[1]).find(text => text.includes('Unable to start'));
  assert.ok(script, 'the start-up script');
  const status = { textContent: 'Loading Rust geometry…' }, window = new EventTarget();
  vm.runInNewContext(script, { window, document: { querySelector: selector => selector === '#status' ? status : null }, localStorage: {},
    setTimeout: () => 1, clearTimeout: () => {}, Object });
  // (A file that could not load: an error event with no message, as a script's or a link's is.)
  const fails = () => window.dispatchEvent(new Event('error'));
  return { status, window, fails };
}
const unable = 'Unable to start: An application file could not load. Check the browser console.';

test('the page says it could not start where a file fails as it starts, and not where one fails once it has started', () => {
  // A file that fails as the page starts.
  const early = started();
  early.fails();
  assert.equal(early.status.textContent, unable);
  // Started, then a file that fails (the Cage's code, say): the line is the page's own still.
  const late = started();
  late.window.dispatchEvent(new Event('esper-started'));
  late.status.textContent = 'Drag to orbit';
  late.fails();
  assert.equal(late.status.textContent, 'Drag to orbit', 'said as a start that failed');
  // main.ts tells it as main() settles, either way: its last lines.
  assert.match(main.slice(main.lastIndexOf('\nmain()')), /^\nmain\(\)\.catch\([\s\S]*?\}\)\.finally\(\(\) => window\.dispatchEvent\(new Event\('esper-started'\)\)\);\n$/);
});
