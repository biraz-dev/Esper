import { decodeRGBE, encodeRGBE, prefilterEnvironment, resize, toPanorama, type EnvironmentMap, type Panorama } from './environment-map';

// Reading an environment: a file's bytes (Radiance .hdr) or a picture already
// decoded, into the prefiltered map a studio is lit by. A few tenths of a
// second of arithmetic: done on a worker where there is one
// (environment-worker.ts, environment-reader.ts), so the page stays free
// meanwhile, and here on the page otherwise. One function, so both give the
// same map.

/** What is to be read: `bytes` of a Radiance file (read down to `width` across, where given) or a `picture`
 * of linear light; `anyShape`: a light probe (square) is unwrapped, and any other proportion but two to one
 * refused (an image of your own); `keep`: its panorama 512 wide as a Radiance file too, to keep on this computer. */
export type EnvironmentJob = { bytes?: ArrayBuffer; picture?: Panorama; width?: number; anyShape?: boolean; keep?: boolean };
export type EnvironmentRead = { map: EnvironmentMap; kept?: Uint8Array };
/** Reads environments off the page (environment-reader.ts). */
export type EnvironmentReader = (job: EnvironmentJob) => Promise<EnvironmentRead>;

/** The width an image is kept at on this computer. */
export const KEPT_WIDTH = 512;

export function readEnvironment(job: EnvironmentJob): EnvironmentRead {
  const image = job.bytes ? decodeRGBE(new Uint8Array(job.bytes), job.width) : job.picture;
  if (!image) throw new Error('No environment to read');
  const panorama = job.anyShape ? toPanorama(image) : image;
  const read: EnvironmentRead = { map: prefilterEnvironment(panorama) };
  if (job.keep) read.kept = encodeRGBE(resize(panorama, KEPT_WIDTH));
  return read;
}

/** The buffers of what was read, to hand over without copying. */
export function readBuffers(read: EnvironmentRead): ArrayBuffer[] {
  const buffers = new Set<ArrayBuffer>();
  for (const level of read.map.levels) buffers.add(level.data.buffer as ArrayBuffer);
  buffers.add(read.map.sh.buffer as ArrayBuffer);
  if (read.kept) buffers.add(read.kept.buffer as ArrayBuffer);
  return [...buffers];
}
