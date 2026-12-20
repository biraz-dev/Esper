import * as THREE from 'three';
import { CAGE_KIND, CAGE_MM_PER_UNIT } from './grid-shape';
import { NEW_SDF, sdfSeed } from './sdf';
import type { Shading } from './scene-state';
import { CAGE_DETAIL_NEW, CAGE_DETAIL_UNNAMED, cageDetailLevel, type CageDetailId, type CageDetailLevel } from './volume-quality';

// A Cage's record (docs/cage-in-esper.md, "How it is saved"): the cage lab's
// model as the lab writes it (cage/project-file.js), in the lab's units, kept
// on the Cage (`userData.cage`), through Undo and in the project, and checked
// as the lab checks it (rust/src/project/cage.rs). The Cage's own frame is the
// lab's, read at CAGE_MM_PER_UNIT millimetres a unit; its transform places it
// as any shape's does.

/** A point, in lab units. */
type Point = [number, number, number];
export type CageRecord = {
  /** The control points: 8 to 512. */
  verts: Point[];
  /** The cells, each eight point numbers (Cage.box's corner order): 1 to 64. */
  cells: number[][];
  /** Edge creases: "a/b", its points' numbers ascending, to a weight from 0 to 1. */
  creases: Record<string, number>;
  /** The Junction blend, where the cage's own branches meet: 0 to CAGE_BLEND_LIMIT. */
  blend: number;
  /** Free-form: the lab's cells may fold. */
  freeform?: boolean;
  /** Pinned points. */
  pins?: number[];
  /** The lab's stored charts, frozen skin and junctions, kept as it wrote them. */
  detail?: Record<string, unknown>;
  frozen?: Record<string, unknown>;
  junctions?: { widths?: { cells: [number, number]; uvw: [Point, Point]; width: number }[]; welds?: [number, number][][] };
};
/** A file the cage lab saved, as Open and Import read it (project.ts decodeEsperFile): the name the lab gave
 * it (null if none), and its cage. */
export type CageFile = { name: string | null; cage: CageRecord };

/** The most a cage file holds (the lab's own limit); larger ones are refused before they are read. */
export const CAGE_FILE_LIMIT = 24 * 1024 * 1024;
/** The largest Junction blend the lab takes, in its units: 16.25 mm. */
export const CAGE_BLEND_LIMIT = .65;

/** A Cage's Junction blend in millimetres, as the Inspector shows it. */
export function junctionBlendMM(cage: CageRecord): number {
  return Math.round(cage.blend * CAGE_MM_PER_UNIT * 1e9) / 1e9;
}
/** A Junction blend typed in millimetres, as the record keeps it: in lab units, within the lab's limits. */
export function junctionBlendOf(mm: number): number {
  return THREE.MathUtils.clamp(mm / CAGE_MM_PER_UNIT, 0, CAGE_BLEND_LIMIT);
}

/** A new Cage of `cage`, as a new shape arrives (main.ts newSDF): its own Blend and Add, at Scale 1, in the
 * active shading. Drawn once the cage helper has made its grid; until then it has a shape's empty seed. */
export function newCageMesh(cage: CageRecord, material: THREE.MeshMatcapMaterial, shading: Shading) {
  const mesh = new THREE.Mesh(sdfSeed(), material);
  mesh.userData = { kind: CAGE_KIND, shading, sdf: { ...NEW_SDF }, cage: structuredClone(cage) };
  setCageDetail(mesh, CAGE_DETAIL_NEW);
  return mesh;
}

/** A Cage's Detail (volume-quality.ts CAGE_DETAIL_LEVELS), kept on it beside its record, not in it. */
export function cageDetailOf(mesh: THREE.Object3D): CageDetailLevel {
  return cageDetailLevel(mesh.userData.cageDetail);
}
/** Sets a Cage's Detail. None is kept for the level a Cage naming none has (Balanced): every Cage saved before Cages
 * had a Detail names none, and a project of such Cages is written as it was. */
export function setCageDetail(mesh: THREE.Object3D, id: CageDetailId) {
  const level = cageDetailLevel(id).id;
  if (level === CAGE_DETAIL_UNNAMED) delete mesh.userData.cageDetail; else mesh.userData.cageDetail = level;
}
