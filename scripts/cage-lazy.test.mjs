import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { load } from './load-typescript.mjs';

// The Cage's code loaded only when a Cage asks for its grid (docs/cage-in-esper.md, stage 1c). The cage helper (its
// scripts, the lab's, and the engine's builds) is about a twentieth of the page's script, and a scene with no Cage
// never needs it, so the page fetches it with the first Cage that asks for its grid (main.ts), whichever way that Cage
// came: Add, Open project, Import, Undo or Redo, Paste, a Slice. All of them ask in the one place
// (cage-volumes.ts, requested), so the edge is there: a grid maker made when first asked (lazyCageGridMaker). Until
// the code has come the Cage is still being made, as while its grid is made, and what waits for such a Cage waits
// for it; nothing else waits. Could the code not be fetched, that is the helper's trouble, asked again after a wait,
// as when the engine's build could not be fetched: online, it asks for a reload where the page, read afresh from the
// server, names other scripts than this page runs (Esper updated since the page opened: the files are named by what
// they hold, and the old ones are gone); otherwise the code could not be fetched just now (cage-fetch.ts).
//
// Seen failing before the change: main.ts imported the cage helper's code as the page opened; nothing made the grid
// maker on first asking; the words were the helper's, promising a try again that an update cannot mend. And on wrong
// cures, each tried here: the import's own failure passed on as it came (the Cage refused for the session, its code
// never fetched again), the failed fetch kept (asked again, it fails at once without fetching), the engine's refusal of
// a cage taken as trouble (fetched again and asked again for ever), a fetch for each Cage, a static import beside the
// lazy one (which brings the code back into the page's script), the code fetched ahead as the page opens, today's
// words kept for an update, the engine's build gone from the server said as before, and, where the form comes after
// all, the words not taken back, taken back over another line, or a refusal taken back.

const src = fileURLToPath(new URL('../src/', import.meta.url));
const { setCageGridMaker, clearCageGrids, cagesSettled, cageShown, lazyCageGridMaker } = await load('cage-volumes');
const { cageAnswer } = await load('cage-build');
// (Loaded by each test that uses it, so that each fails on its own account where it is missing.)
const fetching = () => load('cage-fetch');
const { cageForm } = await load('cage-forms');
const { newCageMesh } = await load('cage-record');

const material = new THREE.MeshMatcapMaterial();
const cage = (form = 'box', name = 'Cage 1') => Object.assign(newCageMesh(cageForm(form), material, 'white'), { name });
/** A grid as the page keeps one: only its arrays' sizes are read. */
const built = () => ({ grid: new Uint8Array(64), triangles: new Float32Array(9), points: new Float32Array(0), normals: new Float32Array(0), voxel: 1, band: 13, bounds: [0, 0, 0, 1, 1, 1] });
/** Lets the promises already settled run their handlers. */
const settled = async (times = 4) => { for (let i = 0; i < times; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
/** Chrome's words where the script a dynamic import asks for could not be fetched (a file an update replaced). */
const notFetched = () => new TypeError('Failed to fetch dynamically imported module: http://127.0.0.1:4177/esper/assets/cage-client-Bq3x9Zr1.js');
/** What the page says, as main.ts says it: a grid come, or why one did not. */
const saying = async told => { const { cageTroubleSaid } = await fetching(); return (failure, again) => told.push(failure === undefined ? 'came' : cageTroubleSaid(failure, !!again)); };

/** Runs `body` with the page's clock in its hands: `clock.now` is what performance.now() reads. */
async function withClock(body) {
  const real = performance.now, clock = { now: 1000 };
  performance.now = () => clock.now;
  try { await body(clock); } finally { performance.now = real; }
}

// The modules of the cage helper, which only the helper itself, and the one import in main.ts, may bring in.
const HELPER = ['cage-client', 'cage-worker', 'cage-build', 'cage-module', 'cage-requests', 'generated/cage-scripts', 'generated/cage.wasm', 'generated/cage-plain.wasm'];
function sourceFiles(folder) {
  const found = [];
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) { if (!['public', 'generated'].includes(entry.name)) found.push(...sourceFiles(path)); }
    else if (/\.ts$/.test(entry.name)) found.push(path);
  }
  return found;
}
/** A module as HELPER names it: its path in src, without its query or its script's extension. */
const named = (file, specifier) => relative(src, join(dirname(file), specifier.replace(/\?.*$/, ''))).replace(/\.(ts|js)$/, '');

test('no part of the page brings in the cage helper\'s code but the one import, made when a Cage first asks for its grid', () => {
  const wrong = [], lazy = [];
  for (const file of sourceFiles(src)) {
    const text = readFileSync(file, 'utf8');
    const own = HELPER.includes(relative(src, file).replace(/\.ts$/, ''));
    // Static imports and re-exports. Only `import type` is left out of the page's script: an import of types alone
    // with `type` inside its braces may be kept as an import of the module (TypeScript's verbatimModuleSyntax), so it
    // counts.
    for (const [, keyword, type, specifier] of text.matchAll(/^[ \t]*(import|export)[ \t]+(type[ \t]+)?(?:\{[^}]*\}|\*(?:[ \t]+as[ \t]+\w+)?|\w+(?:[ \t]*,[ \t]*\{[^}]*\})?)\s*from[ \t]*['"]([^'"]+)['"]/gm)) {
      if (!type && !own && HELPER.includes(named(file, specifier))) wrong.push(`${relative(src, file)}: ${keyword} from '${specifier}'`);
    }
    for (const [, specifier] of text.matchAll(/^[ \t]*import[ \t]*['"]([^'"]+)['"]/gm)) {
      if (!own && HELPER.includes(named(file, specifier))) wrong.push(`${relative(src, file)}: import '${specifier}'`);
    }
    // Fetched another way: a worker or a file by its URL.
    for (const [, specifier] of text.matchAll(/new URL\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url/g)) {
      if (!own && HELPER.includes(named(file, specifier))) wrong.push(`${relative(src, file)}: new URL('${specifier}')`);
    }
    for (const [, specifier] of text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      if (HELPER.includes(named(file, specifier))) lazy.push(`${relative(src, file)}: import('${specifier}')`);
    }
  }
  assert.deepEqual(wrong.slice(0, 5), [], 'brought in as the page opens');
  assert.deepEqual(lazy, ['main.ts: import(\'./cage-client\')'], 'imported when asked for');
  // Fetched when the grid maker is first asked, not ahead as the page opens (which a scene with no Cage would pay for,
  // and which would keep a failed fetch for good), and the client made inside what it fetches, so that a failure in
  // making it is trouble too, tried again. (main.ts cannot run here: its wiring is read.) The client's arguments after
  // the geometry's bytes are its own, not read: Detail on a Cage (item A) gives it a third, whether a helper grown too
  // large may be replaced, which a merge must keep (pinned whole, this test failed the right merge and passed one that
  // dropped it: the review of track P, 21 December).
  const main = readFileSync(join(src, 'main.ts'), 'utf8');
  assert.match(main, /lazyCageGridMaker\(\(\) => import\('\.\/cage-client'\)\.then\(client => client\.createCageClient\(bytes\b/);
});

test('the Cage\'s code is fetched when a Cage first asks for its grid; could it not be, it is the helper\'s trouble, fetched again after the wait, and online the page asks for a reload', async () => {
  const { cageFetchFailed } = await fetching();
  await withClock(async clock => {
    clearCageGrids();
    let imports = 0, builds = 0, fetching = false;
    const told = [];
    const maker = lazyCageGridMaker(async () => {
      imports++; await settled(1);
      if (!fetching) throw notFetched();
      return { build: async () => { builds++; return built(); } };
    }, () => cageFetchFailed('The Cage\'s code', true));
    setCageGridMaker(maker, await saying(told));
    assert.equal(imports, 0, 'fetched before a Cage asked');
    const first = cage(), objects = [first];
    const look = async () => { const shown = cageShown(first); await settled(); return shown; };
    assert.equal(await look(), undefined);
    assert.deepEqual([imports, builds], [1, 0]);
    assert.deepEqual(told, ['Cage · Esper was updated since this page opened: reload the page to make Cages.']);
    // Not fetched again within the wait, however often it is looked at.
    for (let i = 0; i < 5; i++) await look();
    clock.now += 999; await look();
    assert.deepEqual([imports, builds], [1, 0], 'fetched again within the wait');
    // After it, fetched again (the page reached again, say): it comes, and the Cage's grid is made, once.
    fetching = true;
    clock.now += 2; await look();
    assert.deepEqual([imports, builds], [2, 1], 'fetched and built after the wait');
    assert.ok(cageShown(first), 'its form shown');
    assert.deepEqual(await cagesSettled(objects), [], 'left out of an export');
    assert.deepEqual([imports, builds, told.at(-1)], [2, 1, 'came']);
  });
});

test('two Cages asking at once share one fetch of the code; a Cage the engine refuses stays refused, and its code is not fetched again', async () => {
  const { cageFetchFailed } = await fetching();
  await withClock(async clock => {
    clearCageGrids();
    let imports = 0, builds = 0;
    const told = [], folded = cage('curl', 'Cage 2');
    const refused = JSON.stringify(folded.userData.cage);
    const maker = lazyCageGridMaker(async () => {
      imports++; await settled(1);
      return { build: async model => { builds++; if (JSON.stringify(model) === refused) throw new Error('The cage folds over itself.'); return built(); } };
    }, () => cageFetchFailed('The Cage\'s code', true));
    setCageGridMaker(maker, await saying(told));
    const first = cage();
    cageShown(first); cageShown(folded); await settled();
    assert.deepEqual([imports, builds], [1, 2], 'one fetch, two grids');
    assert.ok(cageShown(first), 'the first shown');
    assert.deepEqual(told.filter(line => line !== 'came'), ['Cage · Its form could not be made, so it takes no part: The cage folds over itself.']);
    // A minute and more later it is still refused, and nothing is fetched or asked again.
    clock.now += 61_000; cageShown(folded); await settled();
    assert.deepEqual([imports, builds], [1, 2], 'fetched or asked again for a cage the engine refused');
    assert.deepEqual(await cagesSettled([first, folded]), [{ name: 'Cage 2', reason: 'The cage folds over itself.' }]);
  });
});

test('a file of the Cage\'s gone from the server asks for a reload, promising no try again; the engine not reached just now, or offline, says so, and tries again', async () => {
  const { CAGE_RELOAD, CAGE_ENGINE_UNREACHED, CAGE_NO_SIMD, cageFetchFailed, cageTroubleSaid, cageBuildBytes, cageEngineBuilds } = await fetching();
  assert.equal(cageTroubleSaid(CAGE_RELOAD, true), 'Cage · Esper was updated since this page opened: reload the page to make Cages.');
  assert.equal(cageTroubleSaid(cageFetchFailed('The Cage\'s code', false), true),
    'Cage · The cage helper could not make its form just now, so it takes no part until it tries again: The Cage\'s code could not be fetched: this computer is offline.');
  // Said as before: the helper's other trouble, and a cage the engine refuses.
  assert.equal(cageTroubleSaid('The cage helper stopped.', true), 'Cage · The cage helper could not make its form just now, so it takes no part until it tries again: The cage helper stopped.');
  assert.equal(cageTroubleSaid('The cage folds over itself.', false), 'Cage · Its form could not be made, so it takes no part: The cage folds over itself.');
  // The engine's build, fetched by the helper as it starts (cage-worker.ts): gone from the server after an update, asks
  // for the reload; not reached while online, could not be fetched just now, and is tried again (the review of the
  // joined branch, 21 December: a fresh helper fetches it again in the middle of a session, below); offline, says so;
  // any other answer is said as it is.
  const answered = (status, online = true) => cageBuildBytes('assets/cage-Cu4TUi_k.wasm', async () => new Response(new Uint8Array([0, 97, 115, 109]), { status }), () => online);
  const unreached = online => cageBuildBytes('assets/cage-Cu4TUi_k.wasm', async () => { throw new TypeError('Failed to fetch'); }, () => online);
  const said = promise => promise.then(bytes => `${bytes.length} bytes`, error => error.message);
  assert.deepEqual(await Promise.all([answered(200), answered(404), answered(410), answered(503), unreached(true), unreached(false)].map(said)), [
    '4 bytes', CAGE_RELOAD, CAGE_RELOAD, 'The cage engine could not be fetched (503).', CAGE_ENGINE_UNREACHED, 'The cage engine could not be fetched: this computer is offline.']);
  assert.equal(cageTroubleSaid(CAGE_ENGINE_UNREACHED, true), 'Cage · The cage engine could not be fetched just now, so it takes no part until it tries again.');
  assert.equal(await said(cageBuildBytes('data:application/wasm;base64,AGFzbQ==', async () => { throw new Error('fetched'); })), '4 bytes', 'a data: URL read as it is');
  // Which build: the SIMD one where the browser takes it; else the plain one, which Esper as one file has not.
  const fetched = [], bytes = async url => { fetched.push(url); return new Uint8Array([url === 'simd' ? 1 : 2]); };
  const builds = (plain, takes) => cageEngineBuilds({ simd: 'simd', plain }, bytes, () => takes).then(found => Object.keys(found).join(), error => error.message);
  assert.deepEqual([await builds('plain', true), await builds('plain', false), await builds('', false)], ['simd', 'plain', CAGE_NO_SIMD]);
  assert.deepEqual(fetched, ['simd', 'simd', 'plain', 'simd'], 'the plain build fetched only where wanted');
  assert.equal(cageTroubleSaid(CAGE_NO_SIMD, true), 'Cage · This browser is too old for the Cage\'s engine in Esper as one file: open Esper on the site to make Cages.');
  // The helper's words reach the page as they are, as its trouble (cage-build.ts, cage-requests.ts).
  assert.deepEqual(await cageAnswer(Promise.reject(new Error(CAGE_RELOAD)), { id: 7, model: {} }), { id: 7, type: 'error', error: CAGE_RELOAD, helper: true });
});

// Online, the Cage's code that could not be fetched is an update of Esper only where the page on the server now names
// other module scripts than this page runs: the page is read afresh (cache 'no-store', not the copy this browser keeps),
// as main.ts wires it (cage-fetch.ts cageCodeFailed). Otherwise, or where the page cannot be read either, the code could
// not be fetched just now, and it is tried again after the wait. Seen failing before the change: every such failure
// online was said to be an update, asking for a reload that would not help (track P's finding 7, 21 December). Wrong
// cures, each failing here: every failure online an update, as before; the page read from the browser's store (the page
// this one opened from, so never an update); a page that cannot be read, or one that is not Esper's, taken for an
// update; the code fetched again while the words are worked out (two Cages asking, two fetches).
test('online, the Cage\'s code not fetched asks for a reload only where the page read afresh names other scripts; otherwise it is tried again after the wait', async () => {
  const { cageCodeFailed, cageTroubleSaid } = await fetching();
  const own = 'http://127.0.0.1:4177/esper/', running = ['./assets/index-rCldVVfn.js'], newer = './assets/index-Dx81uNew.js';
  const html = script => `<!doctype html><html><head><script type="module" crossorigin src="${script}"></script></head><body><script>const started = 1;</script></body></html>`;
  // The server, with the page as it is now; read without 'no-store', the browser answers with the page it opened.
  const server = (now, status = 200) => async (url, init) => {
    if (url !== own) throw new Error(`read ${url}`);
    return new Response(init?.cache === 'no-store' ? now : html(running[0]), { status });
  };
  const unreached = async () => { throw new TypeError('Failed to fetch'); };
  const said = async (online, fetcher) => cageTroubleSaid(await cageCodeFailed(online, running, own, fetcher), true);
  const reload = 'Cage · Esper was updated since this page opened: reload the page to make Cages.';
  const again = 'Cage · The Cage\'s code could not be fetched just now, so it takes no part until it tries again.';
  const cases = [
    ['updated', said(true, server(html(newer))), reload],
    ['the same page', said(true, server(html(running[0]))), again],
    ['the page not reached either', said(true, unreached), again],
    ['the page not found', said(true, server(html(newer), 404)), again],
    ['a page not Esper\'s (a network\'s sign-in)', said(true, server('<html><body>Sign in to use this network</body></html>')), again],
    ['offline', said(false, server(html(newer))),
      'Cage · The cage helper could not make its form just now, so it takes no part until it tries again: The Cage\'s code could not be fetched: this computer is offline.'],
  ];
  const wrong = [];
  for (const [name, answer, wanted] of cases) { const got = await answer; if (got !== wanted) wrong.push(`${name}: ${got}`); }
  assert.equal(wrong.length, 0, wrong.join('\n'));
  // Wired as main.ts wires it: two Cages asking while the page is read share the one fetch of the code, and its words;
  // after the wait, the code is fetched, and the page read, again.
  await withClock(async clock => {
    clearCageGrids();
    let imports = 0, reads = 0;
    const told = [];
    const maker = lazyCageGridMaker(async () => { imports++; await settled(1); throw notFetched(); },
      () => cageCodeFailed(true, running, own, async () => { reads++; await settled(2); return new Response(html(running[0])); }));
    setCageGridMaker(maker, await saying(told));
    const one = cage('box', 'Cage 1'), two = cage('curl', 'Cage 2');
    // (Cage 2 asks once the code has failed, while the page is read.)
    cageShown(one);
    for (let i = 0; i < 20 && !reads; i++) await settled(1);
    cageShown(two); await settled(8);
    assert.deepEqual([imports, reads, told], [1, 1, [again, again]], 'two Cages asking while the page is read');
    clock.now += 1001; cageShown(one); await settled(8);
    assert.deepEqual([imports, reads, told.length], [2, 2, 3], 'fetched again after the wait');
  });
});

/** Stand-ins for the cage helper as the page starts them (cage-worker.ts): each, sent the page's 'init', starts its
 * engine as the helper does (cage-fetch.ts cageHelperEngine: the build the page hands it, or else fetched, through
 * cageEngineBuilds and cageBuildBytes, from a server reached or not as `reached` says, one helper after another), sends
 * the page the build it fetched once its engine has started, and answers as the helper does (cage-build.ts
 * cageAnswer). Each grid says the helper's memory: the first helper's past 256 MiB. */
function engineHelpers(cageHelperEngine, cageEngineBuilds, cageBuildBytes, reached) {
  const MiB = 1024 * 1024, engine = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]), started = [];
  let fetches = 0;
  const start = () => {
    const n = started.length;
    let builder;
    const helper = { stopped: false, onmessage: null, onerror: null, terminate() { helper.stopped = true; },
      postMessage(message) {
        if (message.type === 'init') {
          const fetcher = async () => { fetches++; if (!reached[n]) throw new TypeError('Failed to fetch'); return new Response(engine); };
          builder = cageHelperEngine(message, async () => ({ simd: true,
            build: (model, pixel, ask) => ({ ...built(), factor: ask?.factor ?? 1, preview: !!pixel,
              memory: { engine: (n ? 15 : 300) * MiB, geometry: 20 * MiB }, heap: (n ? 35 : 320) * MiB }) }),
          kept => queueMicrotask(() => { if (!helper.stopped) helper.onmessage({ data: { type: 'engine', engine: kept } }); }),
          request => cageEngineBuilds(request, url => cageBuildBytes(url, fetcher, () => true)));
          builder.catch(() => {});
          return;
        }
        cageAnswer(builder, message).then(reply => { if (!helper.stopped) helper.onmessage({ data: reply }); });
      } };
    started.push(helper);
    return helper;
  };
  return { started, start, fetches: () => fetches };
}

// The first helper fetches the engine's build as it starts. Where that fetch fails just then, online, the server not
// reached (a build an update replaced is answered 404, and that asks for a reload: the test above), the page says the
// engine could not be fetched just now and tries again after the wait, with another helper, taking the words back once
// the form comes. Wired as the page wires it: the page's asking of the helper as the grid maker (cage-requests.ts), the
// stand-in helpers above, and the teller over setCageGridMaker's onChange (main.ts). Seen failing before the change
// (then of a fresh helper, which fetched the engine again: the next test): "Cage · Esper was updated since this page
// opened: reload the page to make Cages.", a reload that would mend nothing (the review of the joined branch, 21
// December). And on a wrong cure: the fetch not reached said as if this computer were offline (wrong words while online).
test('a helper whose engine could not be fetched just now, online, says so and tries again after the wait, asking for no reload', async () => {
  const { cageTeller, cageHelperEngine, cageEngineBuilds, cageBuildBytes } = await fetching();
  const { createCageRequests } = await load('cage-requests');
  const { cageTroubled } = await load('cage-volumes');
  // The first helper's fetch fails; the second's reaches the server.
  const { started, start, fetches } = engineHelpers(cageHelperEngine, cageEngineBuilds, cageBuildBytes, [false, true]);
  await withClock(async clock => {
    clearCageGrids();
    const box = cage('box', 'Cage 1'), objects = [box], page = { line: '' }, lines = [];
    const tell = cageTeller(line => { page.line = line; lines.push(line); }, () => page.line, () => objects.some(object => cageTroubled(object)));
    setCageGridMaker(createCageRequests(new Uint8Array(8), start, { simd: 'cage.wasm', plain: 'cage-plain.wasm' }), (failure, again, preview) => tell(failure, again, preview));
    try {
      cageShown(box); await settled(8);
      assert.deepEqual(lines, ['Cage · The cage engine could not be fetched just now, so it takes no part until it tries again.']);
      // After the wait, asked again: another helper, whose engine comes.
      clock.now += 1001; cageShown(box); await settled(8);
      assert.deepEqual([started.length, fetches(), !!cageShown(box), lines.at(-1)], [2, 2, true, 'Cage · The cage helper made its form after all, and it takes part.']);
    } finally { setCageGridMaker(undefined); }
  });
});

// A fresh helper, put in the place of one grown too large (cage-requests.ts), is handed the engine's build the page
// already holds (sent to it by the first helper once its engine had started), so it needs no network: where the network
// is down just then, the grid is made all the same. Seen failing before the change: the fresh helper fetched the build
// again, which failed, and the Cage took no part, "Cage · The cage engine could not be fetched just now, so it takes no
// part until it tries again." (the final review of 22 December, loading finding 2). And on wrong cures, each failing
// here: the build handed to the fresh helper but fetched by it all the same; the build sent to the page and kept there,
// but not handed on.
test('a fresh helper is handed the engine the page already holds, and makes its grid with the network down', async () => {
  const { cageTeller, cageHelperEngine, cageEngineBuilds, cageBuildBytes } = await fetching();
  const { createCageRequests } = await load('cage-requests');
  const { cageTroubled } = await load('cage-volumes');
  const { setCageDetail } = await load('cage-record');
  // The first helper's fetch reaches the server; no helper's after it does.
  const { started, start, fetches } = engineHelpers(cageHelperEngine, cageEngineBuilds, cageBuildBytes, [true]);
  const waits = [], later = run => { const wait = { run, off: false }; waits.push(wait); return () => { wait.off = true; }; };
  await withClock(async () => {
    clearCageGrids();
    const box = cage('box', 'Cage 1'), objects = [box], page = { line: '' }, lines = [];
    const tell = cageTeller(line => { page.line = line; lines.push(line); }, () => page.line, () => objects.some(object => cageTroubled(object)));
    setCageGridMaker(createCageRequests(new Uint8Array(8), start, { simd: 'cage.wasm', plain: 'cage-plain.wasm' }, () => true, later),
      (failure, again, preview) => tell(failure, again, preview));
    try {
      assert.deepEqual(await cagesSettled([box]), []);
      // The quiet moment after the settle: the helper, grown past 256 MiB, put away and a fresh one started.
      for (const wait of waits.splice(0)) if (!wait.off) wait.run();
      // The owner goes on: Fine chosen, its grid asked of the fresh helper.
      setCageDetail(box, 'fine'); cageShown(box); await settled(8);
      assert.deepEqual([started.length, started[0].stopped, fetches(), cageShown(box)?.built.factor, lines], [2, true, 1, 4 / 3, []]);
    } finally { setCageGridMaker(undefined); }
  });
});

test('words that ask for a reload, or promise a try again, are taken back when the form comes after all, if they still show', async () => {
  const { cageTeller, CAGE_RELOAD } = await fetching();
  const lines = [], page = { line: '' };
  const tell = cageTeller(line => { page.line = line; lines.push(line); }, () => page.line);
  const reload = 'Cage · Esper was updated since this page opened: reload the page to make Cages.';
  // (The code fetched after all: Chrome fetches a script again where a dynamic import of it failed, measured.)
  tell(CAGE_RELOAD, true); tell();
  assert.deepEqual(lines, [reload, 'Cage · The cage helper made its form after all, and it takes part.']);
  // Another line said meanwhile is the page's own (the owner's work goes on): it stays.
  tell(CAGE_RELOAD, true); page.line = 'Bake SDF · Ball · baked'; tell();
  // A refusal is for good; and a form that comes with no trouble said says nothing.
  tell('The cage folds over itself.', false); tell(); tell();
  assert.deepEqual(lines.slice(2), [reload, 'Cage · Its form could not be made, so it takes no part: The cage folds over itself.']);
});

// The words of the helper's trouble speak of a Cage with no form: taken back only once no Cage of the scene is in that
// trouble, and by a form made, not by a drag's preview (the review of track P, 21 December: any Cage's form that came,
// and any drag's preview, took them back while the Cage they spoke of still had no form). Wired as main.ts wires it:
// the teller over setCageGridMaker's onChange, told whether a Cage of the scene is still in the helper's trouble
// (cage-volumes.ts cageTroubled). Wrong cures, each failing here: any form that comes takes them back, as before; a
// drag's preview takes them back; the trouble forgotten as another Cage's form comes; only the form of the very grid
// that failed takes them back (a Cage dragged meanwhile comes with another, and its words would stay).
test('words of the helper\'s trouble are taken back once no Cage of the scene is in that trouble, by a form made, not by a drag\'s preview', async () => {
  const { cageTeller, CAGE_CAME } = await fetching();
  const { cageHelperTrouble, cageTroubled, startCageDrag, endCageDrag } = await load('cage-volumes');
  const trouble = 'Cage · The cage helper could not make its form just now, so it takes no part until it tries again: The cage helper stopped.';
  const moved = record => ({ ...record, verts: record.verts.map((point, i) => i ? point : [point[0] + .05, point[1], point[2]]) });
  const wrong = [];
  await withClock(async clock => {
    // Cage 1, whose grid the helper fails to make while `failing` is its record; Cage 2 and Cage 3, made.
    const one = cage('box', 'Cage 1'), two = cage('handle', 'Cage 2'), three = cage('box', 'Cage 3'), objects = [one, two, three];
    three.userData.cage = moved(moved(three.userData.cage));
    let failing = JSON.stringify(one.userData.cage);
    const page = { line: '' };
    const tell = cageTeller(line => { page.line = line; }, () => page.line, () => objects.some(object => cageTroubled(object)));
    clearCageGrids();
    setCageGridMaker({ build: async model => { if (JSON.stringify(model) === failing) throw cageHelperTrouble('The cage helper stopped.'); return built(); } },
      (failure, again, preview) => tell(failure, again, preview));
    const check = (step, line) => { if (page.line !== line) wrong.push(`${step}: ${page.line}`); };
    await cagesSettled([one]);
    check('Cage 1 in trouble', trouble);
    await cagesSettled([two]);
    check('Cage 2\'s form made, Cage 1 still with none', trouble);
    // Cage 2 dragged: a preview of its new pose, then, let go, its form.
    startCageDrag(two, .01); two.userData.cage = moved(two.userData.cage); cageShown(two); await settled();
    check('a preview of Cage 2 dragged', trouble);
    endCageDrag(two); await cagesSettled([two]);
    check('Cage 2 let go, its form made', trouble);
    // Cage 1 dragged, the helper well again: a preview of its new pose, then, let go, its form, which takes the words back.
    failing = '';
    startCageDrag(one, .01); one.userData.cage = moved(one.userData.cage); cageShown(one); await settled();
    check('a preview of Cage 1 dragged', trouble);
    endCageDrag(one); await cagesSettled([one]);
    check('Cage 1 let go, its form made', CAGE_CAME);
    // Again, Cage 3 in trouble, Cage 2 made meanwhile; then, the helper well, Cage 3 asked again after its wait.
    failing = JSON.stringify(three.userData.cage);
    await cagesSettled([three]);
    check('Cage 3 in trouble', trouble);
    two.userData.cage = moved(two.userData.cage); await cagesSettled([two]);
    check('Cage 2\'s new pose made, Cage 3 still with none', trouble);
    failing = ''; clock.now += 1001; cageShown(three); await cagesSettled([three]);
    check('Cage 3\'s form made after its wait', CAGE_CAME);
  });
  assert.equal(wrong.length, 0, wrong.join('\n'));
});
