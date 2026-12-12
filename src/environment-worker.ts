import { readBuffers, readEnvironment, type EnvironmentJob } from './environment-read';

// Reads environments off the page (environment-read.ts): each job's map
// comes back by its number, or what went wrong in words.

type Scope = { postMessage(message: unknown, transfer?: Transferable[]): void; onmessage: ((event: MessageEvent) => void) | null };
const scope = self as unknown as Scope;
scope.onmessage = event => {
  const { id, job } = event.data as { id: number; job: EnvironmentJob };
  try {
    const read = readEnvironment(job);
    scope.postMessage({ id, read }, readBuffers(read));
  } catch (error) { scope.postMessage({ id, error: error instanceof Error ? error.message : String(error) }); }
};
