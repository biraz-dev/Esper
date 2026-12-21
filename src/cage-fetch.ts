// The Cage's code and its engine, fetched (docs/cage-in-esper.md, stage 1c): the page fetches the Cage's code
// (cage-client.ts with the cage helper) with the first Cage that asks for its grid (main.ts, cage-volumes.ts
// lazyCageGridMaker), and the helper fetches the engine's build as it starts (cage-worker.ts). What each says when its
// file could not be fetched, and the words the page says of a Cage whose form did not come. Kept apart from both, with
// nothing of the page's in it, so that the helper and the Node tests take it as it is.

/** Said where the Cage's code, or its engine's build, could not be fetched while the browser is online: a page left open
 * across an update of Esper asks for files the update replaced, which are named by what they hold and are gone. Asked
 * again it would fail again, so it asks for a reload rather than promising to try again. */
export const CAGE_RELOAD = 'Esper was updated since this page opened: reload the page to make Cages.';
/** Said in Esper as one file (scripts/build-preview.mjs), which carries only the SIMD build of the Cage's engine (the
 * owner's answer of 20 December), in a browser too old to run it. */
export const CAGE_NO_SIMD = 'This browser is too old for the Cage\'s engine in Esper as one file: open Esper on the site to make Cages.';

/** What to say where `what` could not be fetched: online, that Esper was updated (CAGE_RELOAD); offline, that this
 * computer is offline (asked again, it is fetched once it is back). */
export function cageFetchFailed(what: string, online: boolean): string {
  return online ? CAGE_RELOAD : `${what} could not be fetched: this computer is offline.`;
}

/** A build's bytes, from where the page has it (a data: URL, in Esper as one file). A file the server no longer has (404,
 * 410) was replaced by an update; another status is said as it is. */
export async function cageBuildBytes(url: string, fetcher: (url: string) => Promise<Response> = fetch, online = () => navigator.onLine): Promise<Uint8Array<ArrayBuffer>> {
  if (url.startsWith('data:')) return Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), char => char.charCodeAt(0));
  let response: Response;
  try { response = await fetcher(url); } catch { throw new Error(cageFetchFailed('The cage engine', online())); }
  if (response.status === 404 || response.status === 410) throw new Error(CAGE_RELOAD);
  if (!response.ok) throw new Error(`The cage engine could not be fetched (${response.status}).`);
  return new Uint8Array(await response.arrayBuffer());
}

/** The builds the cage helper starts the engine from (cage-build.ts createCageBuilder): the SIMD one where this browser
 * takes it, as the lab does, else the plain one. Esper as one file has no plain one (`plain` empty): CAGE_NO_SIMD. */
export async function cageEngineBuilds(request: { simd: string; plain: string }, bytes: (url: string) => Promise<Uint8Array<ArrayBuffer>> = url => cageBuildBytes(url),
  validate: (build: Uint8Array<ArrayBuffer>) => boolean = build => WebAssembly.validate(build)): Promise<{ simd: Uint8Array<ArrayBuffer> } | { plain: Uint8Array<ArrayBuffer> }> {
  const simd = await bytes(request.simd);
  if (validate(simd)) return { simd };
  if (!request.plain) throw new Error(CAGE_NO_SIMD);
  return { plain: await bytes(request.plain) };
}

/** Said where a Cage's form came after the helper's trouble was said, in place of those words if they still show. */
export const CAGE_CAME = 'Cage · The cage helper made its form after all, and it takes part.';

/** What the page says as Cages' forms come or do not (cage-volumes.ts setCageGridMaker's `onChange`): `say` puts a line
 * on the page, `showing` reads the line there, `troubled` tells whether a Cage of the scene is still in the helper's
 * trouble (cage-volumes.ts cageTroubled). Each failure is said (cageTroubleSaid). Once a form is made and no Cage is in
 * that trouble any more, the helper's trouble said takes those words back if they still show: a reload asked for, or a
 * try again promised, is no longer wanted (the code fetched after all, the page reached again). Not while another Cage
 * still has none for that trouble, and not by a drag's preview (`preview`), which is no form made: the words spoke of a
 * Cage with no form (the review of track P, 21 December: another Cage's form, or a preview, took them back). A refusal
 * is for good, and another line said meanwhile is the page's own: neither is touched. */
export function cageTeller(say: (line: string) => void, showing: () => string, troubled: () => boolean = () => false): (failure?: string, again?: boolean, preview?: boolean) => void {
  let trouble = '';
  return (failure, again, preview) => {
    if (failure) { const line = cageTroubleSaid(failure, !!again); trouble = again ? line : ''; say(line); return; }
    if (preview || !trouble || troubled()) return;
    if (showing() === trouble) say(CAGE_CAME);
    trouble = '';
  };
}

/** What the page says as a Cage's form does not come (cage-volumes.ts setCageGridMaker's `onChange`): `failure`, why, and
 * `again`, whether it is the cage helper's trouble, asked again after a wait, or the cage's own, refused for good. Where
 * asking again cannot mend it (an update, or this browser in Esper as one file), no trying again is promised. */
export function cageTroubleSaid(failure: string, again: boolean): string {
  if (!again) return `Cage · Its form could not be made, so it takes no part: ${failure}`;
  return failure === CAGE_RELOAD || failure === CAGE_NO_SIMD ? `Cage · ${failure}`
    : `Cage · The cage helper could not make its form just now, so it takes no part until it tries again: ${failure}`;
}
