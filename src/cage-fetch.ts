// The Cage's code and its engine, fetched (docs/cage-in-esper.md, stage 1c): the page fetches the Cage's code
// (cage-client.ts with the cage helper) with the first Cage that asks for its grid (main.ts, cage-volumes.ts
// lazyCageGridMaker), and the helper fetches the engine's build as it starts (cage-worker.ts). What each says when its
// file could not be fetched, and the words the page says of a Cage whose form did not come. Kept apart from both, with
// nothing of the page's in it, so that the helper and the Node tests take it as it is.

/** Said where the server no longer has the Cage's engine's build (404, 410: cageBuildBytes), and where the Cage's code
 * could not be fetched and the page on the server names other scripts than this page runs (cageCodeFailed): a page
 * left open across an update of Esper asks for files the update replaced, which are named by what they hold and are
 * gone. Asked again it would fail again, so it asks for a reload rather than promising to try again. */
export const CAGE_RELOAD = 'Esper was updated since this page opened: reload the page to make Cages.';
/** Said in Esper as one file (scripts/build-preview.mjs), which carries only the SIMD build of the Cage's engine (the
 * owner's answer of 20 December), in a browser too old to run it. */
export const CAGE_NO_SIMD = 'This browser is too old for the Cage\'s engine in Esper as one file: open Esper on the site to make Cages.';

/** What to say where `what` could not be fetched: online, that Esper was updated (CAGE_RELOAD); offline, that this
 * computer is offline (asked again, it is fetched once it is back). */
export function cageFetchFailed(what: string, online: boolean): string {
  return online ? CAGE_RELOAD : `${what} could not be fetched: this computer is offline.`;
}

/** Said where the Cage's code could not be fetched while the browser is online and the page on the server is the one
 * this page opened from, or cannot be read either: nothing says Esper was updated, so it is tried again after the wait,
 * as the helper's other trouble is (cage-volumes.ts). */
export const CAGE_CODE_UNREACHED = 'The Cage\'s code could not be fetched just now';
/** Said where the Cage's engine's build could not be fetched while the browser is online, no server reached (the
 * network, just then): a build an update replaced is answered 404 or 410 (CAGE_RELOAD), so nothing says Esper was
 * updated, and it is tried again after the wait, as the helper's other trouble is. A fresh helper fetches the engine
 * again in the middle of a session (cage-requests.ts), where such a failure was said as an update, asking for a reload
 * that would mend nothing (the review of the joined branch, 21 December). */
export const CAGE_ENGINE_UNREACHED = 'The cage engine could not be fetched just now';

/** The scripts a page's text names as modules (`<script type="module" src="…">`), as written there. */
export function moduleScripts(html: string): string[] {
  const named: string[] = [];
  for (const [tag] of html.matchAll(/<script\b[^>]*>/gi)) {
    if (!/\stype\s*=\s*(["']?)module\1(?=[\s>])/i.test(tag)) continue;
    const src = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
    if (src) named.push(src[1] ?? src[2] ?? src[3]);
  }
  return named;
}

/** What to say where the Cage's code (cage-client.ts, imported as a Cage first asks for its grid: main.ts) could not be
 * fetched. Offline, that this computer is offline. Online, the page this one opened from (`page`) is read afresh from
 * the server, never from what this browser keeps (`cache: 'no-store'`): where it names other module scripts than
 * `running`, those this page runs, Esper was updated since this page opened, and a reload is asked for (CAGE_RELOAD);
 * where it names the same ones, or none, or cannot be read either, the code could not be fetched just now
 * (CAGE_CODE_UNREACHED), and it is tried again after the wait. (Every failure online was called an update: track P's
 * finding 7, 21 December.) */
export async function cageCodeFailed(online: boolean, running: readonly string[], page: string,
  fetcher: (url: string, init: RequestInit) => Promise<Response> = (url, init) => fetch(url, init)): Promise<string> {
  if (!online) return cageFetchFailed('The Cage\'s code', false);
  try {
    const response = await fetcher(page, { cache: 'no-store' });
    if (!response.ok) return CAGE_CODE_UNREACHED;
    const named = moduleScripts(await response.text());
    return named.length && named.join('\n') !== running.join('\n') ? CAGE_RELOAD : CAGE_CODE_UNREACHED;
  } catch { return CAGE_CODE_UNREACHED; }
}

/** A build's bytes, from where the page has it (a data: URL, in Esper as one file). A file the server no longer has (404,
 * 410) was replaced by an update; another status is said as it is; no server reached is said as a failure of just now
 * (CAGE_ENGINE_UNREACHED), or, offline, as that. */
export async function cageBuildBytes(url: string, fetcher: (url: string) => Promise<Response> = fetch, online = () => navigator.onLine): Promise<Uint8Array<ArrayBuffer>> {
  if (url.startsWith('data:')) return Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), char => char.charCodeAt(0));
  let response: Response;
  try { response = await fetcher(url); } catch { throw new Error(online() ? CAGE_ENGINE_UNREACHED : cageFetchFailed('The cage engine', false)); }
  if (response.status === 404 || response.status === 410) throw new Error(CAGE_RELOAD);
  if (!response.ok) throw new Error(`The cage engine could not be fetched (${response.status}).`);
  return new Uint8Array(await response.arrayBuffer());
}

/** The build of the cage engine a helper starts from, its bytes: the SIMD one, or the plain one. */
export type CageEngineBuild = { simd: Uint8Array<ArrayBuffer> } | { plain: Uint8Array<ArrayBuffer> };
/** The builds the cage helper starts the engine from (cage-build.ts createCageBuilder): the SIMD one where this browser
 * takes it, as the lab does, else the plain one. Esper as one file has no plain one (`plain` empty): CAGE_NO_SIMD. */
export async function cageEngineBuilds(request: { simd: string; plain: string }, bytes: (url: string) => Promise<Uint8Array<ArrayBuffer>> = url => cageBuildBytes(url),
  validate: (build: Uint8Array<ArrayBuffer>) => boolean = build => WebAssembly.validate(build)): Promise<CageEngineBuild> {
  const simd = await bytes(request.simd);
  if (validate(simd)) return { simd };
  if (!request.plain) throw new Error(CAGE_NO_SIMD);
  return { plain: await bytes(request.plain) };
}

/** A cage helper's engine as it starts (cage-worker.ts, on the page's 'init'), made by `make` from a build: the one the
 * page hands it (`init.engine`), or else the one fetched (`builds`), which is handed to `keep` once its engine has started,
 * to be sent to the page. The page keeps it and hands it to every helper it starts later (cage-requests.ts), which so
 * needs no network: a fresh helper put in the place of one grown too large fetched the build again in the middle of a
 * session, and where the network was down just then the Cage took no part (the final review of 22 December). */
export async function cageHelperEngine<T>(init: { simd: string; plain: string; engine?: CageEngineBuild }, make: (build: CageEngineBuild) => Promise<T>,
  keep: (build: CageEngineBuild) => void, builds: (request: { simd: string; plain: string }) => Promise<CageEngineBuild> = request => cageEngineBuilds(request)): Promise<T> {
  if (init.engine) return make(init.engine);
  const build = await builds(init), made = await make(build);
  keep(build);
  return made;
}

/** Said where a Cage's form came after the helper's trouble was said, in place of those words if they still show. */
export const CAGE_CAME = 'Cage · The cage helper made its form after all, and it takes part.';

/** What the footer's teller reads of the scene (main.ts), so that its words follow the Cages they speak of: the ids of
 * the scene's Cages in the helper's trouble now (cage-volumes.ts cageTroubled); whether the scene holds an object of a
 * given id (a Cage made anew by an Undo has the id it had); and whether the scene's Cage of that id still waits for its
 * own form, its record's at its level, neither made nor refused (cage-volumes.ts cageAwaited). */
export type CageSceneRead = { troubled(): readonly string[]; has(id: string): boolean; awaited(id: string): boolean };
/** The footer's teller (cageTeller): told as a Cage's form comes or does not (`owner`: the id of the Cage that asked for
 * a form the helper's trouble kept back, where it is known), and, by `changed`, as the page's Cages change (a Cage
 * deleted, or made anew by Undo, Redo or an opened project, or a Detail chosen: cage-volumes.ts cagesChanged). */
export type CageTeller = ((failure?: string, again?: boolean, preview?: boolean, nothingCame?: boolean, owner?: string) => void) & { changed(): void };

/** What the page says as Cages' forms come or do not (cage-volumes.ts setCageGridMaker's `onChange`): `say` puts a line
 * on the page, `showing` reads the line there, `troubled` tells whether a Cage of the scene is still in the helper's
 * trouble (cage-volumes.ts cageTroubled), and `drawn` whether every such Cage is still drawn from a grid it showed before
 * (its newest pose's not made). Each failure is said (cageTroubleSaid). Once a form is made and no Cage is in
 * that trouble any more, the helper's trouble said takes those words back if they still show: a reload asked for, or a
 * try again promised, is no longer wanted (the code fetched after all, the page reached again). Not while another Cage
 * still has none for that trouble, and not by a drag's preview (`preview`), nor where nothing came (`nothingCame`: the
 * page only drawn again, so that its Cages look again, cage-volumes.ts lookAgain), which are no form made: the words
 * spoke of a Cage with no form (the review of track P, 21 December: another Cage's form, or a preview, took them back;
 * the helper verifier of 22 December: the wait's end of a Cage in that trouble, deleted, did). A refusal is for good,
 * and another line said meanwhile is the page's own: neither is touched.
 *
 * With `scene`, the words follow the Cages they speak of: those of the scene in that trouble while its line stands, and
 * the Cage that asked, kept by their ids.
 * - They are taken back only when a Cage they speak of, still in the scene, has its form. A Cage deleted while its retry
 *   was on its way was said to have come as that form arrived, and one deleted while it waited as soon as any other
 *   Cage's form was made (the helper's second verifier, 22 December). And while one of them still waits for its own form
 *   (dragged on, or its Detail changed, in that trouble), another Cage's form does not take them back early.
 * - The trouble of a Cage that asked and is no longer in the scene (deleted before the helper answered) is said of no
 *   Cage, and so is not said, unless a Cage of the scene is in that trouble too.
 * - As the page's Cages change (`changed`), the line goes once it is true of no Cage of the scene, if it still shows:
 *   none in that trouble, and none it speaks of still waiting for its form (a Detail chosen in that trouble, its new
 *   level's grid on its way, keeps it). It went on saying that a deleted Cage "takes no part until it tries again" until
 *   the page's next message. It comes back with a Cage brought back still in that trouble (an Undo of its deletion), if
 *   the footer is still as its going left it, and is then taken back as any other once that Cage's form comes. A line
 *   of the page's own is never touched: what a Delete says of its own comes after, and stays. */
export function cageTeller(say: (line: string) => void, showing: () => string, troubled: () => boolean = () => false,
  drawn: () => boolean = () => false, scene?: CageSceneRead): CageTeller {
  // (The helper's trouble as last said, while it may still be taken back; whether that line has gone with the Cages it
  // spoke of; and those Cages, by their ids.)
  let trouble = '', gone = false;
  const spoken = new Set<string>();
  const forget = () => { trouble = ''; gone = false; spoken.clear(); };
  // (Whether a Cage of the scene is in that trouble now: each one is among those the line speaks of, also one that came
  // into it with nothing said, a copy pasted of a Cage in it.)
  const inTrouble = () => { for (const id of scene?.troubled() ?? []) spoken.add(id); return troubled(); };
  // (The Cages the line speaks of that are still in the scene, and whether one of them still waits for its own form.)
  const left = () => scene ? [...spoken].filter(id => scene.has(id)) : [];
  const awaited = () => !!scene && left().some(id => scene.awaited(id));
  const tell = (failure?: string, again?: boolean, preview?: boolean, nothingCame?: boolean, owner?: string) => {
    if (failure) {
      if (!again) { forget(); say(cageTroubleSaid(failure, false)); return; }
      // (Nor of one that no longer waits for the form it asked for: its level undone, say, before the helper answered.)
      const here = !scene || owner === undefined || scene.has(owner) && scene.awaited(owner);
      if (!here && !scene!.troubled().length) return;
      const line = cageTroubleSaid(failure, true, drawn());
      trouble = line; gone = false;
      if (scene && owner !== undefined && here) spoken.add(owner);
      inTrouble();
      say(line); return;
    }
    if (preview || nothingCame || !trouble || inTrouble() || awaited()) return;
    if (showing() === trouble && (!scene || left().length > 0)) say(CAGE_CAME);
    forget();
  };
  const changed = () => {
    if (!trouble) return;
    const still = inTrouble();
    if (!gone && !still && !awaited()) { if (showing() === trouble) { say(''); gone = true; } else forget(); }
    else if (gone && still) { if (showing() === '') { say(trouble); gone = false; } else forget(); }
  };
  return Object.assign(tell, { changed });
}

/** Whether a Cage whose form did not come for `failure`, the helper's trouble, is promised a try again (cageTroubleSaid),
 * and so tries again by itself at the end of its wait (cage-volumes.ts): not where only a reload mends it (CAGE_RELOAD),
 * nor another browser (CAGE_NO_SIMD). */
export const cageTriesAgain = (failure: string): boolean => failure !== CAGE_RELOAD && failure !== CAGE_NO_SIMD;

/** What the page says as a Cage's form does not come (cage-volumes.ts setCageGridMaker's `onChange`): `failure`, why, and
 * `again`, whether it is the cage helper's trouble, asked again after a wait, or the cage's own, refused for good. Where
 * asking again cannot mend it (an update, or this browser in Esper as one file), no trying again is promised; where the
 * Cage's code or its engine could not be fetched just now (CAGE_CODE_UNREACHED, CAGE_ENGINE_UNREACHED), it is, in words of
 * its own. `drawn`: the Cage is still drawn from a grid it showed before (its newest pose's not made), and takes part as
 * drawn, so it is said to stay so, not to take no part (stage 1c's fourth round). */
export function cageTroubleSaid(failure: string, again: boolean, drawn = false): string {
  if (!again) return `Cage · Its form could not be made, so it takes no part: ${failure}`;
  const until = `${drawn ? 'stays as drawn' : 'takes no part'} until it tries again`;
  if (failure === CAGE_CODE_UNREACHED || failure === CAGE_ENGINE_UNREACHED) return `Cage · ${failure}, so it ${until}.`;
  return !cageTriesAgain(failure) ? `Cage · ${failure}`
    : `Cage · The cage helper could not make its ${drawn ? 'newest ' : ''}form just now, so it ${until}: ${failure}`;
}
