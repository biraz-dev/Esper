import * as THREE from 'three';
import { meshSDF, meshSDFSpread, sdfFieldAt, sdfSeed, type SDFWasm } from './sdf';
import { sdfBuffer } from './sdf-buffers';
import type { SDFDescriptor, SDFJob } from './sdf-job';
import type { LayerHelpers } from './sdf-layers';

function model(data: SDFDescriptor) {
  const mesh = new THREE.Mesh(sdfSeed()); mesh.uuid = data.id;
  mesh.userData = { kind: data.kind, sdf: data.parameters, ...(data.groups ? { sdfGroups: data.groups } : {}),
    ...(data.assemblies ? { sdfAssemblies: data.assemblies } : {}), ...(data.shells ? { sdfShells: data.shells } : {}) };
  mesh.matrixAutoUpdate = false; mesh.matrix.fromArray(data.matrix); mesh.matrixWorldNeedsUpdate = true;
  return mesh;
}

function scene(job: SDFJob) {
  const objects = job.objects.map(model);
  const cut = job.cut ? { cutter: model(job.cut.cutter), inside: job.cut.inside } : undefined;
  return { objects, cut, coarsening: job.interactive ?? 1, interactive: job.interactive !== undefined };
}

// Shared by the background worker and the compatibility path for HTML viewers
// whose CSP blocks workers. Both paths produce the same transferable buffers.
export function executeSDFJob(wasm: SDFWasm, job: SDFJob) {
  const { objects, cut, coarsening, interactive } = scene(job);
  return buffers(meshSDF(wasm, objects, job.settings, cut, coarsening, interactive, objects, job.indexed, job.outgoing === true));
}

/** executeSDFJob with groups' cell layers spread over helper workers: the same buffers. */
export async function executeSDFJobSpread(wasm: SDFWasm, job: SDFJob, helpers: LayerHelpers) {
  const { objects, cut, coarsening, interactive } = scene(job);
  return buffers(await meshSDFSpread(wasm, objects, job.settings, cut, coarsening, interactive, helpers, objects, job.indexed, job.outgoing === true));
}

/** The field of descriptors' shapes at world points, as executeSDFJob meshes
 * them (sdf.ts sdfFieldAt): null where Rust cannot evaluate it so. */
export function descriptorField(wasm: SDFWasm, descriptors: SDFDescriptor[]) {
  const objects = descriptors.map(model);
  return sdfFieldAt(wasm, objects, objects);
}

// Geometry the job asked to be indexed comes welded from meshSDF.
function buffers(output: Map<THREE.Mesh, THREE.BufferGeometry>) {
  return [...output].map(([mesh, geometry]) => {
    const buffer = sdfBuffer(mesh.uuid, geometry);
    geometry.dispose(); return buffer;
  });
}
