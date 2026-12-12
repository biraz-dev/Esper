import type { VolumeKernel } from './volume-kernel';

// The distance kernel lives in the Rust geometry module. Each kernel gets its
// own instance of that module, so a failed operation can start again from a
// fresh one without disturbing the mesher. No imports are needed.
export async function instantiateVolumeKernel(bytes: Uint8Array | ArrayBuffer): Promise<VolumeKernel> {
  const buffer = bytes instanceof Uint8Array ? bytes.slice().buffer : bytes;
  const { instance } = await WebAssembly.instantiate(buffer);
  return instance.exports as unknown as VolumeKernel;
}
