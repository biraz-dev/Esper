import * as THREE from 'three';
import { normalizeScatter } from './scatter';
import { sourceGeometry } from './modifiers';
import { getCylinderParameters } from './cylinder';
import { getLocatorDisplayScale, isLocator } from './locator';
import { isSDF, normalizeSDF, type SDFShape } from './sdf';
import { isCage, type GridShapeKind } from './grid-shape';
import type { CageRecord } from './cage-record';
import { CAGE_DETAIL_UNNAMED, cageDetailLevel, type CageDetailId } from './volume-quality';
import { normalizeAssemblySDF, normalizePanelSDF, normalizeShellSDF } from './sdf-scope';
import type { LatticeData } from './modifier-objects';
import type { CurveData } from './curve-geometry';
import type { RadialData } from './radial';
import type { PivotData } from './pivot';
import type { FieldData } from './field';
import type { VolumeSettings } from './volume-types';
import { markRepairedGeometry, repairSource } from './mesh-repair-source';
import { saveWire, wireDisplay, type WireOverlay } from './wire-display';
import { DEFAULT_CERAMIC, type CeramicSettings } from './ceramic';
import { ceramicOf } from './ceramic-materials';

export type ModelKind = 'sphere' | 'cube' | 'cylinder' | 'suzanne' | 'null' | 'stl' |
  'lattice' | 'symmetry' | 'curve' | 'circle' | 'radial' | 'field' | 'scatter' | 'instance' | GridShapeKind | `sdf-${SDFShape}`;
/** A model's look: a matcap, or a ceramic (its settings kept with its material, ceramic-materials.ts). */
export type Shading = 'white' | 'chrome' | 'gold' | 'redClay' | 'greenClay' | 'normals' | 'silhouette' | 'ceramic';
export type ModelMesh = THREE.Mesh<THREE.BufferGeometry, THREE.MeshMatcapMaterial>;
const copy = <T>(value: T | undefined): T | null => value === undefined ? null : structuredClone(value);
const repairSnapshot = (mesh: ModelMesh) => {
  const repair = repairSource(sourceGeometry(mesh));
  return repair ? { repair: { originalGeometry: repair.original, report: repair.report } } : {};
};

// The document schema is independent of DOM controls and derived render buffers.
// History, clipboard and project persistence all keep these immutable sources.
export function captureSceneObjects(objects: ModelMesh[]) {
  const ids = new Set(objects.map(mesh => mesh.uuid));
  return objects.map(mesh => ({
    id: mesh.uuid, parentId: ids.has(mesh.userData.parentId) ? mesh.userData.parentId as string : null,
    name: mesh.name, kind: mesh.userData.kind as ModelKind, shading: mesh.userData.shading as Shading,
    ...(mesh.userData.shading === 'ceramic' ? { ceramic: ceramicOf(mesh.material) ?? { ...DEFAULT_CERAMIC } } : {}),
    ...saveWire(wireDisplay(mesh.material)), hidden: mesh.userData.hidden === true, isolatedOut: mesh.userData.isolatedOut === true,
    ...(mesh.userData.shownByIsolation === true ? { shownByIsolation: true as const } : {}),
    matrix: (mesh.updateWorldMatrix(true, false), mesh.matrix.toArray()), matrixAutoUpdate: mesh.matrixAutoUpdate,
    geometry: sourceGeometry(mesh), position: mesh.position.toArray(), rotation: mesh.quaternion.toArray(), scale: mesh.scale.toArray(),
    displayScale: isLocator(mesh) ? getLocatorDisplayScale(mesh).toArray() : null,
    cylinder: getCylinderParameters(mesh), lattice: copy(mesh.userData.lattice as LatticeData | undefined),
    symmetrySize: mesh.userData.symmetrySize as number | undefined,
    curve: copy(mesh.userData.curve as CurveData | undefined), radial: copy(mesh.userData.radial as RadialData | undefined),
    pivot: copy(mesh.userData.pivot as PivotData | undefined), field: copy(mesh.userData.field as FieldData | undefined),
    fieldTargets: copy(mesh.userData.fieldTargets as string[] | undefined), sdf: isSDF(mesh) ? normalizeSDF(mesh.userData.sdf) : mesh.userData.kind === 'null' ? normalizeAssemblySDF(mesh.userData.sdf) ?? normalizeShellSDF(mesh.userData.sdf) ?? normalizePanelSDF(mesh.userData.sdf) : null,
    ...(typeof mesh.userData.instanceSourceId === 'string' ? { instanceSourceId: mesh.userData.instanceSourceId as string } : {}),
    // (What had bent the form when this was drawn on it, and does not bend this: sdf-deformation.ts bentBy.)
    ...(Array.isArray(mesh.userData.unbentBy) && mesh.userData.unbentBy.length ? { unbentBy: [...mesh.userData.unbentBy as string[]] } : {}),
    // (A Slice's mark on its pieces, main-tools.ts: kept through Undo and in the project, or the pieces blend again.)
    ...(typeof mesh.userData.sliceId === 'string' ? { sliceId: mesh.userData.sliceId as string } : {}),
    ...(mesh.userData.sliceFirst === true ? { sliceFirst: true as const } : {}),
    // (The group a bake hid its originals in, main-bake.ts stowForm: a cut is not refused for what it holds.)
    ...(mesh.userData.bakeOriginals === true ? { bakeOriginals: true as const } : {}),
    ...(mesh.userData.kind === 'scatter' ? { scatter: normalizeScatter(mesh.userData.scatter) } : {}),
    volume: copy(mesh.userData.volume as VolumeSettings | undefined),
    // (A Cage's model, the cage lab's, whole: kept through Undo and in the project, cage-record.ts.)
    ...(isCage(mesh) ? { cage: structuredClone(mesh.userData.cage as CageRecord) } : {}),
    // (Its Detail, beside the record, not in it: none for Balanced, as every Cage saved before Cages had one.)
    ...(isCage(mesh) && cageDetailLevel(mesh.userData.cageDetail).id !== CAGE_DETAIL_UNNAMED
      ? { cageDetail: cageDetailLevel(mesh.userData.cageDetail).id as CageDetailId } : {}),
    ...repairSnapshot(mesh),
  }));
}
export type SceneObjectSnapshot = ReturnType<typeof captureSceneObjects>[number];

export function sceneHistoryKey(state: { objects: SceneObjectSnapshot[];
  defaults: { activeShading: Shading; activeCeramic?: CeramicSettings; defaultWireframe: boolean; defaultWireframeOn?: WireOverlay; spawnScale: number } }) {
  return JSON.stringify({
    // Analytic SDF seeds and cylinder buffers are derived from parameters.
    // Volume sources are authoritative meshes: replacing one must be undoable.
    objects: state.objects.map(({ geometry, ...row }) => ({ ...row,
      repair: row.repair ? { ...row.repair, originalGeometry: row.repair.originalGeometry.uuid } : undefined,
      geometry: row.kind === 'sdf-volume' ? geometry.uuid : row.kind.startsWith('sdf-') ? 'sdf' : row.cylinder ? 'cylinder' : geometry.uuid })),
    defaults: state.defaults,
  });
}

export function restoreSceneObject(row: SceneObjectSnapshot, material: THREE.MeshMatcapMaterial): ModelMesh {
  const mesh = new THREE.Mesh(row.geometry, material);
  if (row.repair) markRepairedGeometry(row.geometry, row.repair.originalGeometry, row.repair.report);
  mesh.uuid = row.id; mesh.name = row.name;
  mesh.userData = { kind: row.kind, shading: row.shading, parentId: row.parentId,
    hidden: row.hidden === true, isolatedOut: row.isolatedOut === true };
  if (row.shownByIsolation === true) mesh.userData.shownByIsolation = true;
  mesh.visible = row.hidden !== true && row.isolatedOut !== true;
  for (const key of ['displayScale', 'cylinder', 'lattice', 'symmetrySize', 'curve', 'radial', 'pivot', 'field', 'fieldTargets', 'sdf', 'volume', 'cage', 'cageDetail'] as const) {
    if (row[key] !== null && row[key] !== undefined) mesh.userData[key] = structuredClone(row[key]);
  }
  if (typeof row.instanceSourceId === 'string') mesh.userData.instanceSourceId = row.instanceSourceId;
  if (Array.isArray(row.unbentBy) && row.unbentBy.length) mesh.userData.unbentBy = [...row.unbentBy];
  if (typeof row.sliceId === 'string') mesh.userData.sliceId = row.sliceId;
  if (row.sliceFirst === true) mesh.userData.sliceFirst = true;
  if (row.bakeOriginals === true) mesh.userData.bakeOriginals = true;
  if (row.scatter) mesh.userData.scatter = normalizeScatter(row.scatter);
  mesh.position.fromArray(row.position); mesh.quaternion.fromArray(row.rotation); mesh.scale.fromArray(row.scale);
  mesh.matrix.fromArray(row.matrix); mesh.matrixAutoUpdate = row.matrixAutoUpdate; mesh.matrixWorldNeedsUpdate = true;
  return mesh;
}
