import type { Mesh } from 'three';
import { sourceGeometry } from './modifiers';
import { convertSDFVolumes, normalizeSDF, type SDFMeshing } from './sdf';
import type { SDFRunner } from './sdf-job';
import { volumeSourcePositions } from './volume-source';
import { defaultVolumeSettings, tooManyTriangles, volumeAllowanceMB, VOLUME_TRIANGLE_LIMIT } from './volume-types';

// Validate off-thread before changing the editable graph. A rejected open mesh
// must remain an ordinary mesh rather than poisoning every later SDF rebuild.
// The worker converts the source and keeps its grid, and refuses one with
// nothing inside; it meshes nothing (the update after the commit does, while
// the GPU display builds its textures from the grid).
// `voxelSize` replaces the default detail; `nested` marks a source whose
// shells lie one inside another; `wall` is the wall of its own the object
// will carry (a bake's), so that the grid made here is stored with a band
// that holds it (volume-types.ts storedBand); `memoryLimitMB` is the least
// allowance it gets (a detail finer than the default's needs Extra fine's);
// `smooth` rounds the source first (VolumeSettings.smooth).
export async function prepareVolumeConversion(mesh: Mesh, objects: Mesh[], meshing: SDFMeshing, runner: SDFRunner, key: string,
  options: { voxelSize?: number; nested?: boolean; wall?: number; memoryLimitMB?: number; smooth?: boolean } = {}) {
  const source = sourceGeometry(mesh);
  // Too many triangles is said with its numbers, before any worker is asked.
  const triangles = (source.index?.count ?? source.getAttribute('position')?.count ?? 0) / 3;
  if (triangles > VOLUME_TRIANGLE_LIMIT) throw new Error(tooManyTriangles('This mesh', triangles, 'To SDF'));
  source.computeBoundingBox();
  const extent = source.boundingBox!;
  const settings = defaultVolumeSettings(Math.max(extent.max.x - extent.min.x, extent.max.y - extent.min.y, extent.max.z - extent.min.z));
  const { voxelSize, nested, wall, memoryLimitMB = 0 } = options;
  if (options.smooth) settings.smooth = true;
  if (voxelSize && voxelSize > 0) settings.voxelSize = settings.previewVoxelSize = settings.exportVoxelSize = voxelSize;
  if (nested) settings.nested = true;
  // A detailed STL needs room for its triangles before the volume controls
  // are available: for those converted, which Smooth makes several times as many.
  settings.memoryLimitMB = volumeAllowanceMB(options.smooth ? volumeSourcePositions(mesh, true).length / 9 : triangles, memoryLimitMB);
  const candidate = mesh.clone(false);
  candidate.uuid = mesh.uuid; candidate.geometry = source;
  candidate.userData.kind = 'sdf-volume'; candidate.userData.volume = settings;
  candidate.userData.sdf = normalizeSDF({ blend: 0, operation: 'union', wall });
  const context = objects.map(object => object === mesh ? candidate : object);
  await convertSDFVolumes([candidate], meshing, runner, key, context);
  return { settings, metrics: candidate.userData.volumeMetrics };
}
