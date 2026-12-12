import ReadWorker from './environment-worker?worker&inline';
import { readEnvironment, type EnvironmentJob, type EnvironmentRead, type EnvironmentReader } from './environment-read';

/**
 * Reads environments on a worker, started with the first one read and kept.
 * A file that cannot be read is refused in the same words as on the page.
 * Where the worker itself fails (it cannot start, or stops), that job and
 * every one after are read on the page, as they were before there was one.
 */
export function createEnvironmentReader(): EnvironmentReader {
  let worker: Worker | null = null, broken = false, serial = 0;
  const pending = new Map<number, { job: EnvironmentJob; resolve: (read: EnvironmentRead) => void; reject: (error: Error) => void }>();
  // (Read here: what the worker was sent is gone from its buffer once handed over, so each waits with a copy kept back.)
  const here = (job: EnvironmentJob, resolve: (read: EnvironmentRead) => void, reject: (error: Error) => void) => {
    try { resolve(readEnvironment(job)); } catch (error) { reject(error instanceof Error ? error : new Error(String(error))); }
  };
  function fail() {
    broken = true;
    try { worker?.terminate(); } catch { /* Already gone. */ }
    worker = null;
    const waiting = [...pending.values()]; pending.clear();
    for (const { job, resolve, reject } of waiting) here(job, resolve, reject);
  }
  function start(): Worker | null {
    if (worker || broken) return worker;
    try {
      const started = new ReadWorker();
      started.onmessage = event => {
        const reply = event.data as { id: number; read?: EnvironmentRead; error?: string };
        const waiting = pending.get(reply.id);
        if (!waiting) return;
        pending.delete(reply.id);
        if (reply.read) waiting.resolve(reply.read); else waiting.reject(new Error(reply.error ?? 'The environment could not be read'));
      };
      started.onerror = event => { event.preventDefault?.(); fail(); };
      started.onmessageerror = () => fail();
      worker = started;
    } catch { broken = true; }
    return worker;
  }
  return job => new Promise<EnvironmentRead>((resolve, reject) => {
    const target = start();
    if (!target) { here(job, resolve, reject); return; }
    const id = ++serial;
    // (The job is copied to the worker, not handed over: were the worker to fail, it is read here from what was kept.)
    pending.set(id, { job, resolve, reject });
    try { target.postMessage({ id, job }); } catch { pending.delete(id); fail(); here(job, resolve, reject); }
  });
}
