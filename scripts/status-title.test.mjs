import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from './load-typescript.mjs';

// The footer's line (#status) is one line, cut short with an ellipsis where it is too long for the window
// (src/style.css): the whole of it reads on hover, as its title (the review of 19 December, which found a refusal's
// advice cut off). Many places write the line (report in main.ts, the tools, Import and Export, the start-up error),
// so a watcher on the element keeps its title its text, whoever writes it. Wrong cures tried, each failing a test:
// the title set once at start; set by report() alone (the tools write the line themselves); a watcher on changes to
// the text's own node only (a write of textContent replaces the element's children); the watcher set up inside main(),
// after its first awaits (the first line and "Unable to start" untitled).
const { titledByText } = await load('dom-sync');

/** An element as the browser tells of changes to it: a write of textContent replaces its children (childList on the
 * element); a write to its text node's data changes that node (characterData, seen from the element with subtree).
 * Records go to the watchers that asked for them, after the write (`flush`), as the browser sends them. */
function footer(text) {
  const watchers = [];
  let data = text;
  const element = {
    title: '',
    get textContent() { return data; },
    set textContent(value) { data = value; tell('childList'); },
  };
  const node = { get data() { return data; }, set data(value) { data = value; tell('characterData'); } };
  function tell(type) {
    for (const watcher of watchers) {
      if (watcher.target !== element) continue;
      if (type === 'childList' ? watcher.options.childList : watcher.options.characterData && watcher.options.subtree) watcher.queued.push({ type });
    }
  }
  class Watcher {
    constructor(run) { this.run = run; this.queued = []; watchers.push(this); }
    observe(target, options) { this.target = target; this.options = options; }
  }
  const flush = () => { for (const watcher of watchers) if (watcher.queued.length) watcher.run(watcher.queued.splice(0), watcher); };
  return { element, node, Watcher, flush };
}

test('the footer line reads in full on hover, whoever writes it', () => {
  const { element, node, Watcher, flush } = footer('Loading Rust geometry…');
  const kept = globalThis.MutationObserver;
  globalThis.MutationObserver = Watcher;
  try {
    titledByText(element);
    assert.equal(element.title, 'Loading Rust geometry…', 'the first line, at once');
    const refused = 'SDF: At most 24 groups with their own cutters can meet in one connected SDF shape (this one has 37). '
      + 'Slicing made them too many: undo, or move one piece away by more than the form\'s width and Blend. · Keeping the last successful mesh';
    element.textContent = refused; flush();
    assert.equal(element.title, refused, 'a line written as the page writes it');
    node.data = 'Line cut · Drag across the solid'; flush();
    assert.equal(element.title, 'Line cut · Drag across the solid', 'a change to its text alone');
    element.textContent = ''; flush();
    assert.equal(element.title, '', 'nothing to show, no title');
  } finally { globalThis.MutationObserver = kept; }
});

test('main.ts titles the footer line before main() runs', () => {
  const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8');
  const at = main.indexOf("titledByText(document.querySelector<HTMLElement>('#status')!);");
  assert.ok(at > 0 && at < main.lastIndexOf('main().catch(') && at > main.lastIndexOf('\n}\n', main.lastIndexOf('main().catch(')),
    'at the top level, after main() is written and before it is run');
});
