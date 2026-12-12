import type { SDFBuffer } from './sdf-buffers';
import type { SDFJob, SDFRunner } from './sdf-job';

// A blocked/unsupported worker is a platform limitation, not a geometry failure.
// Only startup failures use this fallback; sampling errors remain visible and
// never trigger a second costly build on the interface thread.
export function compatibleSDFRunner(primary: SDFRunner, fallback: (job: SDFJob) => Promise<SDFBuffer[]>, onComplete: () => void): SDFRunner {
  let available = true, disposed = false, serial = 0;
  const versions = new Map<string, number>();
  const aborted = () => Object.assign(new Error('Superseded SDF rebuild'), { name: 'AbortError' });
  return {
    async run(job, key, progress) {
      if (disposed) throw aborted();
      // Global generations allow settled keys to be removed without reusing stale tokens.
      const version = ++serial; versions.set(key, version);
      const current = () => { if (disposed || versions.get(key) !== version) throw aborted(); };
      try {
        if (available) {
          try { const result = await primary.run(job, key, progress); current(); return result; }
          catch (error) {
            if (!(error as { workerUnavailable?: boolean }).workerUnavailable) throw error;
            current(); available = false;
          }
        }
        try {
          // Let the busy state paint and skip superseded queued fallback work.
          await new Promise(resolve => setTimeout(resolve, 0));
          if (disposed || versions.get(key) !== version) throw aborted();
          const result = await fallback(job); current(); return result;
        } finally { onComplete(); }
      } finally { if (versions.get(key) === version) versions.delete(key); }
    },
    cancel(key) { versions.delete(key); primary.cancel?.(key); },
    warm() { if (available && !disposed) primary.warm?.(); },
    drop(key) { primary.drop?.(key); },
    abandon(key) { versions.delete(key); primary.abandon?.(key); },
    dispose() { disposed = true; versions.clear(); primary.dispose?.(); },
  };
}
