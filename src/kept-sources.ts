import type { SDFDescriptor, SDFJob } from './sdf-job';
import type { VolumeSource } from './volume-types';

// A converted mesh's source triangles and grid, tens of megabytes for a large
// import, are the same from job to job (immutable: sdf.ts identifies them by
// their source key alone). The SDF worker keeps each array the page sends it,
// under a token of the page's array, and later jobs name it instead of
// copying it again. Copied anew, the worker also had to compare, hash and
// bound them again for every job: about 33 ms of each drag frame of the
// 300k-triangle torus.

/** What a job's volume source carries on its way to the worker: the arrays
 * the worker does not hold yet, and the tokens of all of them. */
export type SentSource = { key: string; positions?: Float32Array; grid?: Uint8Array; tokens: { positions?: string; grid?: string } };
type Named = 'positions' | 'grid';
const NAMED: Named[] = ['positions', 'grid'];

/** The sources a job names: its objects' and its cutter's. */
function eachSource(job: SDFJob, visit: (source: VolumeSource | SentSource, owner: SDFDescriptor) => void) {
  for (const object of [...job.objects, ...(job.cut ? [job.cut.cutter] : [])]) if (object.volume?.source) visit(object.volume.source, object);
}

/** The page's side: which arrays the worker holds, by token, least recently
 * used first, within `allowance` bytes; `reset` when the worker is replaced. */
export function createSourceSender(allowance = 256 * 1024 * 1024) {
  const tokens = new WeakMap<ArrayBufferView, string>(), held = new Map<string, number>();
  let serial = 0;
  const tokenOf = (array: ArrayBufferView) => {
    let token = tokens.get(array);
    if (!token) tokens.set(array, token = `${++serial}`);
    return token;
  };
  return {
    /** `job` as posted: each source's arrays the worker holds left out (it
     * finds them by their tokens); and the tokens it should forget, the least
     * recently used beyond the allowance that this job does not name. */
    send(job: SDFJob): { job: SDFJob; drop: string[] } {
      const named = new Set<string>(), sent = new Map<VolumeSource, SentSource>();
      eachSource(job, source => {
        if (sent.has(source as VolumeSource)) return;
        const out: SentSource = { key: source.key, tokens: {} };
        for (const name of NAMED) {
          const array = source[name];
          if (!array) continue;
          const token = tokenOf(array), bytes = held.get(token);
          out.tokens[name] = token; named.add(token);
          held.delete(token); held.set(token, bytes ?? array.byteLength);
          if (bytes === undefined) (out as Record<Named, ArrayBufferView | undefined>)[name] = array;
        }
        sent.set(source as VolumeSource, out);
      });
      const drop: string[] = [];
      let bytes = 0;
      for (const size of held.values()) bytes += size;
      for (const [token, size] of held) {
        if (bytes <= allowance) break;
        if (named.has(token)) continue;
        held.delete(token); drop.push(token); bytes -= size;
      }
      if (!sent.size) return { job, drop };
      const object = (descriptor: SDFDescriptor): SDFDescriptor => descriptor.volume
        ? { ...descriptor, volume: { ...descriptor.volume, source: sent.get(descriptor.volume.source) as unknown as VolumeSource } } : descriptor;
      return { job: { ...job, objects: job.objects.map(object), ...(job.cut ? { cut: { ...job.cut, cutter: object(job.cut.cutter) } } : {}) }, drop };
    },
    reset() { held.clear(); },
  };
}

/** The worker's side: the arrays the page sent, by token. */
export function createSourceKeeper() {
  const kept = new Map<string, ArrayBufferView>(), arrays = new Set<ArrayBufferView>();
  return {
    /** Forgets `drop`, keeps the arrays `job` carries, and puts back those it
     * names but leaves out; a job naming one never sent fails. */
    resolve(job: SDFJob, drop: readonly string[] = []) {
      for (const token of drop) { const array = kept.get(token); if (array) arrays.delete(array); kept.delete(token); }
      eachSource(job, source => {
        const tokens = (source as SentSource).tokens;
        if (!tokens) return;
        for (const name of NAMED) {
          const token = tokens[name];
          if (!token) continue;
          const given = source[name];
          if (given) {
            const before = kept.get(token);
            if (before) arrays.delete(before);
            kept.set(token, given); arrays.add(given);
            continue;
          }
          const array = kept.get(token);
          if (!array) throw new Error('The SDF worker no longer holds a converted mesh\'s source. Try the edit again.');
          (source as Record<Named, ArrayBufferView | undefined>)[name] = array;
        }
      });
    },
    /** Whether the page sent `array`, so a result need not send it back. */
    holds(array: ArrayBufferView | undefined) { return !!array && arrays.has(array); },
    get size() { return kept.size; },
  };
}
