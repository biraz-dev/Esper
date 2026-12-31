import { MATRIX_PALETTE } from './matrix-pieces';
import { MATRIX_LIVE_POINTS } from './surface-analysis';

/** How Matrix's colours are drawn, set from its bar on the view and the View panel (matrix-bar.ts): how much of the
 * form's shading lies under them (0: flat colours; 1: the most); whether, for the piece that is out, surface the form
 * holds further along its pull is told at every pixel (a ray along the pull: matrixHeld in the shader) and not by the
 * check's cells alone (an option the page ticks by default, matrix-bar.ts; off here until the page says: while it is
 * off no program holds that ray, and nothing is compiled for it); and whether the display draws the whole form as
 * one group, from the form's own distances (the page says, each frame: main.ts, with matrixRayWhole below), since
 * such a ray sees its own group's shapes alone and can be sure only of the form the check read; and how many of the
 * canvas's pixels each pixel drawn covers, each way (1 at full resolution, 2 at half while moving: the page says,
 * each frame), so the stripes and dots, measured in the canvas's pixels, keep their size on screen; and whether the
 * piece that is out is drawn in the Thermal look (matrixThermal in the shader), a choice on Matrix's bar. */
export const matrixLook = { shade: 1, blocked: false, whole: true, pixels: 1, thermal: false };
/** Whether Matrix's ray along a pull may decide for the form (matrixLook.whole), and so clear the check's stripes
 * where it goes free: only where the distances it reads are the form's own, as the check has them. `groups`: how
 * many groups the display draws; `everyGroupDrawn`: none of the form is left to a mesh or waits for its textures;
 * `volumes`: the converted meshes drawn. One drawn coarser than it is stored (`stride` over 1), or from a grid
 * standing in for its own (not `own`: another band's or detail's, while its own is made), is not the form the
 * check read: the ray may then only add stripes, as it does where the form is several groups. */
export function matrixRayWhole(groups: number, everyGroupDrawn: boolean, volumes: Iterable<{ volume: { stride: number }; own: boolean }>): boolean {
  if (groups !== 1 || !everyGroupDrawn) return false;
  for (const shown of volumes) if (!shown.own || shown.volume.stride !== 1) return false;
  return true;
}
import * as THREE from 'three';
import { SDF_SHAPE_RECORD } from './sdf-primitives';
import { sdfDistanceScale } from './sdf-distance';
import { partsFor, VOLUME_PARTS } from './volume-parts';
import { setAssemblies, type LayersWasm } from './sdf-layers';
import { wireDisplay } from './wire-display';
import { litSlopeGLSL, shadedGradientGLSL } from './volume-shading';
import { ANALYSIS_COLORS, type AnalysisShading } from './surface-analysis';
import { ANALYSIS_DOT_EPSILON } from './surface-analysis-math';
import { R4_STEP, R5_START, TRACED_CONVERGED, TRACED_MIN_RAYS, TRACED_REACH, type ShadowInputs, type TracedInputs } from './occlusion-pass';
import type { SDFDeformation } from './sdf-job';
import { SOFT_STRETCHES, softTint, type SoftTintGrid, softTintShown } from './soft-tint';
import { drawsInSoftware } from './graphics-card';
import { SCENE_SAMPLES, canvasTarget, depthTarget, occlusionBuffer, pickTarget, sceneTarget, shadowTarget } from './display-targets';
import { createProgramQueue, type ProgramJob } from './program-queue';
import { ATLAS_SIDE, createFarAtlas } from './far-atlas';
import { ALL_LARGER, byRoomGLSL, LARGE, type Larger, largerDraws, mostGrids, NO_LARGER, PREVIEW_VOLUMES, PREVIEW_VOLUMES_BENT, PREVIEW_VOLUMES_MORE, slotsGLSL } from './grid-slots';
import { createWarpPass, deformerFunctions, deformerUniforms, deformerUniformValues, offsetsTexture, packDeformers, PREVIEW_WARPS,
  SDF_DISPLAY_SHADER, setDeformerUniforms, WARP_RESOLUTION, warpsSupported, type PreviewDeformers } from './sdf-warp';
export { LARGE, mostGrids, PREVIEW_VOLUMES, PREVIEW_VOLUMES_BENT, PREVIEW_VOLUMES_MORE };

// A drag preview drawn on the GPU: the group's distance field, ray marched
// per pixel in a shader, where the CPU would mesh a coarse preview. The
// shader reads the records Rust reads (sdf-primitives.ts primitiveRecord, in
// world units), mirrors each primitive's distance from rust/src/sdf.rs, and
// runs the program Rust makes of the group (rust/src/sdf.rs preview_program):
// its smooth unions and cuts, grouped cutters, assemblies and shells, folded
// in the mesher's order. Shading is the scene's matcap, from the exact normal, or
// with Analysis on, its colours from that normal (surface-analysis.ts reads
// a mesh's triangles instead); depth is written per pixel, so other objects
// hide it and it hides them as a mesh would.

/** Shapes one preview draws at most, in the usual programs. A group with
 * more (to PREVIEW_SHAPES_MORE, and its steps to PREVIEW_STEPS_MORE) is
 * drawn by programs with room for it (LARGE), where the card has the
 * uniforms for them (ROOMY_UNIFORMS): small groups keep the programs they
 * always had. */
export const PREVIEW_SHAPES = 16;
export const PREVIEW_SHAPES_MORE = 48;
/** Rows of fragment uniforms a card must offer for the larger programs
 * (theirs take about 700, and up to 1,000 with many Fields; most cards give 1024 or more). The usual ones take 300 to
 * 350: a card that gives only the 224 that WebGL 2 promises links none of them, and draws the shapes' meshes. */
export const ROOMY_UNIFORMS = 1024;
/** Solids' culls (and their mirrored copies) a group's rays are culled by at
 * most: past them, its drawn box alone. Few, as every uniform counts against
 * a fragment shader's limit (256 rows on some phones' GPUs). */
export const PREVIEW_CULLS = 8;
const PREVIEW_CULLS_MORE = 24;
/** Steps of a group's program the shader runs at most. */
const PREVIEW_STEPS = 48;
const PREVIEW_STEPS_MORE = 144;
/** A polygon's contour points the shader reads at most, each at every step
 * of every ray: a polygon with more meshes as before. */
const PREVIEW_CONTOUR = 128;
/** Contour points per row of the contour texture. */
const CONTOUR_WIDTH = 256;
/** Matcap materials one preview shades with at most; others take the first. */
const PREVIEW_MATERIALS = 4;
/** Mirrors (nested) above a group the shader folds at most: a group under more meshes as before. */
export const PREVIEW_MIRRORS = 2;
/** Readings of the distances a Matrix pixel's ray along its piece's pull takes at most (matrixHeld). */
const MATRIX_HELD_STEPS = 20;
/** How many of Matrix's variant programs may fail to link before none is asked for again this session (variantMaterial). */
const HELD_TRIES = 2;
/** What each of a group's other pictures is called where one's program does not link (createRaymarchPreview, Pass). */
const PICTURE_NAMES = { DEPTH_PASS: 'its depth', SETUP_PASS: 'its occlusion\'s rays', TRACE_PASS: 'its occlusion', SHADOW_PASS: 'its shadow', PICK_PASS: 'a pick', DATA_PASS: 'a render\'s data' };
/** A group's own program is asked for this long after the group last changed (ms): shapes added one after another, or
 * dragged through each other, then have none built that the next would let go of. */
const SETTLE_MS = 250;
/** One that a frame goes without meanwhile, or a group's own colour, is built in the middle of a movement after this long (ms). */
const PATIENCE_MS = 2000;
/** An unbent group's other pictures follow its colour there after this long (ms), one by one: each is a wait of two or
 * three frames, and the general program takes up to five times as long over every frame. (A bent group's wait for the
 * movement's end: they take several times as long to build, and save less.) */
const FOLLOWS_MS = 500;
/** Whether a group is near the most the usual programs hold, in shapes or in grids, and the larger ones could draw it then:
 * they are built ahead. */
const nearLarge = ({ count, volumes }: PreviewGroup, bent: boolean, larger: Larger) =>
  count >= PREVIEW_SHAPES - 4 && largerDraws(larger, bent, volumes.length) || volumes.length >= PREVIEW_VOLUMES && largerDraws(larger, bent, 1);
/** How many times as long as a group's own programs a general one takes over a picture, at most or nearly: of an unbent
 * group (1.6 to 5.1 measured, more with more shapes) and of a bent one (1 to 2.3); and over a whole frame whose colour
 * is by its own already (`beside`). What a frame took that one stood in for is counted for that much less, where
 * something is learned from it for good (`slower`): one that comes too late even so would have come too late anyway. */
const STANDS_IN_SLOWER = { unbent: { colour: 5, beside: 3.5 }, bent: { colour: 2.5, beside: 1.6 } };
/** How much of a soft selection's tint lies over the clay's own colour where it is whole. */
const SOFT_TINT_STRENGTH = 0.8;
/** Discs of light the shadow pass marches toward at most: the key, and the
 * room's lights' (a broad light is several: environment-map.ts
 * ENVIRONMENT_CONES). */
export const SHADOW_CONES = 7;
/** The widest disc a shadow is traced for (radians, 50 degrees): wider, one
 * ray's nearest pass says little of how much of the disc shows. */
const SHADOW_WIDEST = 0.87;
/** A disc's shadow fades over this many of its radii, for a room's light.
 * The estimate starts from the disc's middle (hidden, the disc counts as all
 * hidden), so at 1 a shadow fades over half the width its light does, and is
 * nearest the truth on the whole; but a broad light's discs lie about two
 * radii apart, and their shadows then show as steps. At 1.5 they join. (The
 * key's is 1: crisp, as it was.) */
const ROOM_SPREAD = 1.5;
/** Steps a march takes at most: toward the key, and toward a disc of a
 * room's light (whose soft shadow needs less). */
const SHADOW_STEPS = 96, ROOM_STEPS = 48;
/** A disc casts where it holds at least this share of the light there: less
 * would darken the display by under a hundredth. */
const SHADOW_LEAST = 0.01;
const RECORD_KIND = 0, RECORD_BLEND = 1, RECORD_SCALE = 2, RECORD_INVERSE = 3, RECORD_PARAMETERS = 19, RECORD_CONTOUR = 29;

/** A converted mesh's field on the GPU (volume-textures.ts), in its local
 * units: its grid's values over the band near the surface, and beyond them
 * the exact distance to its triangles up to `cap` (over `cap`); each
 * texture's first texel at its origin, the next a spacing on. Past
 * `threshold` (the band less a texel) the far texture answers. `stride`:
 * the near texture holds every node of its grid (1), or every second (2),
 * and so on, where the whole grid was too large for it. */
export type PreviewVolume = {
  near: THREE.Data3DTexture; far: THREE.Data3DTexture;
  nearOrigin: THREE.Vector3; nearSpacing: number; nearCounts: THREE.Vector3;
  farOrigin: THREE.Vector3; farSpacing: number; farCounts: THREE.Vector3;
  band: number; threshold: number; cap: number; stride: number;
  /** Boxes that together hold all its solid, in its local units, more closely
   * than its one box (volume-parts.ts volumeParts); none: its one box. */
  parts?: Float32Array;
  /** Its near texture holds two values a texel (Crisp edges,
   * rust/src/volume/crisp.rs), which its lookup joins after its one read
   * (volumeDistances). */
  crisp?: boolean;
  /** How far outside and inside its surface its near texture holds exact
   * distances, where it was widened past its band for a group's wide blends
   * (volume-texture.ts widen; its `threshold` is then not read); none: its
   * band both ways. A group draws it as far as it asks now (sdf.ts
   * drawnReach, PreviewGroup volumeReach), handing over a texel short of
   * that, or of its band where it asks no widening. */
  reach?: [number, number];
};

/** One shape of a group as the preview draws it: its record (primitiveRecord,
 * in world units, with its scope), its world bounds (once bent: as far as
 * its deformers can move it), its mesh (for a solid's material), whether it
 * has a surface of its own (additive and in no assembly: an assembly's
 * shapes only cut), for a converted mesh its textures (its record a
 * sphere's, for Rust's program), and for a bent shape its group's stack of
 * deformers that bends it (an index into `warps`). */
export type PreviewShape = { mesh: THREE.Mesh; row: number[]; bounds: THREE.Box3; solid: boolean; volume?: PreviewVolume; warp?: number;
  /** A converted mesh shaded smooth (its Smooth shading tick), or a Cage, by the nearest readings alone (grid-shape.ts smoothLight; not in a bent group: chosenMaterial). */
  shaded?: boolean | 'nearest';
  /** A converted mesh the group's surface can lie as far from as its near
   * texture hands over to its far one (sdf.ts volumeReach): its slot's
   * lookup goes over gradually (PreviewGroup volumeWide). */
  gradual?: boolean;
  /** How far outside and inside it its near texture is drawn as holding exact distances, where that passes its
   * band: as far as its group asks now, at most as far as the texture holds (sdf.ts drawnReach). */
  reach?: [number, number];
  /** Its bounds in its own space (unbent), which `bounds` is the world box of. */
  localBounds?: THREE.Box3 };
/** A group the preview can draw: its shapes in the mesher's order, the
 * contour points their records point into, and its assemblies (sdf-scope.ts);
 * the stacks of deformers bending its shapes, each in the order they bend
 * (sdf-deformation.ts), and whether they bend the group's finished surface
 * (sdf.ts sdfBentWhole: one stack bends all of it) rather than each shape
 * before it blends. */
export type PreviewSource = { shapes: PreviewShape[]; contour: number[]; assemblies: number[][]; warps?: SDFDeformation[][]; whole?: boolean;
  /** The mirrors above every shape of the group, outermost first (their world
   * matrices). A mirror's mesh keeps its local +X side and reflects it across
   * its YZ plane (modifier-math.ts symmetryGeometry), so the shader folds
   * space onto that side, outermost first, before the group's field. */
  mirrors?: number[][] };

export interface PreviewWasm extends LayersWasm {
  sdf_preview_program?(input: number, count: number, contour: number, contourCount: number): number;
}

/** The group's program (rust/src/sdf.rs preview_program), four floats a
 * step, or null when this build of the module cannot make one or the groups
 * nest too deep. */
export function previewProgram(wasm: PreviewWasm, source: PreviewSource): Float32Array | null {
  if (!wasm.sdf_preview_program || !source.shapes.length) return null;
  const data = Float32Array.from([...source.shapes.flatMap(shape => shape.row), ...source.contour]);
  const pointer = wasm.sdf_alloc(data.length);
  if (!pointer) throw new Error('Rust could not allocate the preview records');
  try {
    new Float32Array(wasm.memory.buffer, pointer, data.length).set(data);
    setAssemblies(wasm, source.assemblies);
    const program = wasm.sdf_preview_program(pointer, source.shapes.length, pointer + source.shapes.length * SDF_SHAPE_RECORD * 4, source.contour.length / 2);
    const count = wasm.sdf_result_count();
    if (wasm.sdf_result_status?.() || !program || !count) return null;
    try { return new Float32Array(wasm.memory.buffer, program, count).slice(); }
    finally { wasm.sdf_result_free(program, count); }
  } finally { wasm.sdf_free(pointer, data.length); }
}

/** A group as the shader takes it: per shape (in the mesher's order) its
 * kind, operation, blend and scale, inverse transform and parameters; its
 * program; its bounds and Lipschitz bound; its materials and solids. */
export type PreviewGroup = {
  count: number;
  /** More shapes, steps or converted meshes than the usual programs hold: drawn by the larger ones (LARGE). */
  large: boolean;
  /** Drawn as it was a moment ago, until its mesh has come (held-groups.ts): no program is built for it, and it shows no
   * soft selection's gradient. */
  held?: boolean;
  head: Float32Array; inverses: Float32Array; sizes: Float32Array; radii: Float32Array; extras: Float32Array;
  program: Float32Array; steps: number; contour: Float32Array;
  materials: THREE.MeshMatcapMaterial[]; bounds: THREE.Box3; lipschitz: number; solids: THREE.Mesh[]; volumes: PreviewVolume[];
  /** Each shape's model, by its index (the owner the program reports). */
  shapes: THREE.Mesh[];
  /** The least distance, in world units, its normals are taken over: a
   * converted mesh's grid spacing (none without one). */
  normalStep: number;
  /** For each of its converted meshes' texture slots, 1 where its surface can
   * lie as far from that mesh as the mesh's near texture hands over to its far
   * one (PreviewVolume threshold), by its blends or its shells' walls (sdf.ts
   * volumeReach, which errs toward 1): the hand-over is then gradual
   * (volumeDistances); else 0, as it always was. */
  volumeWide: number[];
  /** For each slot, how far outside and inside its surface its near texture is drawn as holding exact distances
   * (its shapes' PreviewShape reach, the farthest; its band where none): its lookup hands over to its far one
   * a texel short of each. */
  volumeReach: [number, number][];
  /** Its deformers (sdf-warp.ts), whether they bend its finished surface,
   * and the box its warps cover. */
  deformers: PreviewDeformers | null; whole: boolean; warpBounds: THREE.Box3;
  /** The mirrors it folds space by, outermost first: each one's inverse and matrix. */
  mirrorCount: number; mirrorInverses: Float32Array; mirrorFrames: Float32Array;
  /** Where its surface can be, for culling rays: each solid's box (and its
   * mirrored copies), grown by how far the blends reach, four floats a box
   * (its lowest corner, and the radius of the sphere about its centre that
   * holds the solid as far) and four (its highest corner). The drawn box
   * holds them all. None (0) when there are more than the shader takes. */
  cullCount: number; cullLow: Float32Array; cullHigh: Float32Array;
  /** How many of those are a converted mesh's tighter boxes (volume-parts.ts), for Stats: 0 with none in use. */
  partCulls: number;
  /** Each shape's shortcut, in its own code (specializedProgram): 1 a sphere
   * moved, turned and scaled alike (its radii its world centre and radius,
   * similarSphere), 2 a box one of whose faces decides its distance over the
   * group's box grown by `planeReach` (its radii that face's plane, boxPlane):
   * a plane while the drawn box lies within that (show); 0 none. */
  shortcuts: Uint8Array; planeReach: number;
};

/** What a pick found (createRaymarchPreview pick): the shape whose surface
 * the pixel shows, where the ray meets it and its outward normal, in world space. */
export type PreviewPick = { mesh: THREE.Mesh; point: THREE.Vector3; normal: THREE.Vector3 };

/** How a solid is selected: not (0), selected (1) or the active object (2);
 * a selected one is outlined as selection.ts outlines its mesh. */
export type PreviewSelection = (mesh: THREE.Mesh) => 0 | 1 | 2;

/** How far past its nearest solid a group of primitives' surface can lie,
 * in the field's units, as its program folds them (specializedProgram): a
 * smooth union lowers the lesser of its two values by at most a quarter of
 * its blend (rust/src/sdf.rs smooth_min), and cuts, shells and
 * intersections only raise what they cut; so the unions on a solid's way to
 * the group's value add up to it. Never more than its largest blend. */
function blendReach(group: Pick<PreviewGroup, 'head' | 'program' | 'steps'>, largest: number): number {
  const reach: number[] = [], blend: number[] = [], empty: boolean[] = [];
  let top = -1;
  const fold = (r: number, b: number) => {
    if (empty[top]) { reach[top] = r; blend[top] = b; empty[top] = false; return; }
    const k = Math.max(blend[top], b);
    reach[top] = Math.max(reach[top], r) + Math.max(k, 0) / 4; blend[top] = k;
  };
  for (let step = 0; step < group.steps; step++) {
    const op = Math.round(group.program[step * 4]), index = Math.round(group.program[step * 4 + 1]);
    if (op === 0) { top = Math.min(top + 1, STACK_DEPTH - 1); reach[top] = 0; blend[top] = 0; empty[top] = true; }
    else if (op === 1 && top >= 0) fold(0, group.head[index * 4 + 2]);
    else if (op === 2 || op === 4) {
      // An inner group folds in (2); an assembly only cuts (4).
      const from = top--;
      if (op === 2 && top >= 0 && !empty[from]) fold(reach[from], blend[from]);
    } else if (op === 6) {
      // A Slice's piece joins the others with no blend: the lesser of them lies no farther out than either.
      const from = top--;
      if (top < 0 || empty[from]) continue;
      if (empty[top]) { reach[top] = reach[from]; blend[top] = blend[from]; empty[top] = false; }
      else { reach[top] = Math.max(reach[top], reach[from]); blend[top] = Math.max(blend[top], blend[from]); }
    }
  }
  return Math.min(largest, reach[0] ?? 0);
}

/** Where a solid's surface can be, with `margin` (in the field's units)
 * beyond it (previewGroup's culls): its box, and the radius of the sphere
 * about the box's centre that holds it. Its distance changes by at most one a
 * unit, but along its longest axis by as little as its shortest stretch:
 * blended end to end, two long shapes bridge a gap wider than the blend. So
 * the margin reaches margin over that stretch in its own space (sdf.ts
 * expandedBounds), up to its longest stretch times that in the world's.
 * Unbent, its own space tells more: its box grown there, and the sphere
 * about its own box (a sphere's own). */
function solidCull(shape: PreviewShape, margin: number): { box: THREE.Box3; radius: number } {
  const inverse = new THREE.Matrix4().fromArray(shape.row, RECORD_INVERSE), forward = inverse.clone().invert();
  const least = sdfDistanceScale(inverse), most = 1 / sdfDistanceScale(forward);
  const reach = least > 0 && Number.isFinite(most / least) ? margin * most / least : margin;
  const box = shape.bounds.clone().expandByScalar(reach);
  let radius = box.getSize(new THREE.Vector3()).length() / 2;
  if (shape.localBounds && shape.warp === undefined && least > 0 && Number.isFinite(most)) {
    box.intersect(shape.localBounds.clone().expandByScalar(margin / least).applyMatrix4(forward));
    const own = shape.row[RECORD_KIND] % 6 === 0 && !shape.volume ? shape.row[RECORD_PARAMETERS] : shape.localBounds.getSize(new THREE.Vector3()).length() / 2;
    if (Number.isFinite(own)) radius = Math.min(radius, most * own + reach);
  }
  // A hair more, for the shader's single precision (a union can reach exactly as far).
  const hair = 1e-6 * (1 + box.getSize(new THREE.Vector3()).length());
  return { box: box.expandByScalar(hair), radius: radius + hair };
}

/** `box` kept to `limit`, and the radius of a sphere about what is left's
 * centre that holds whatever the sphere of `radius` about `box`'s centre held
 * of it (no more than what is left's own); null where nothing is left. */
function keptWithin(box: THREE.Box3, radius: number, limit: THREE.Box3): { box: THREE.Box3; radius: number } | null {
  const kept = box.clone().intersect(limit);
  if (kept.isEmpty()) return null;
  const moved = kept.getCenter(new THREE.Vector3()).distanceTo(box.getCenter(new THREE.Vector3()));
  return { box: kept, radius: Math.min(kept.getSize(new THREE.Vector3()).length() / 2, radius + moved) };
}

/** A converted mesh's culls where it has tighter boxes (volume-parts.ts): up
 * to `room` of them, each grown by `margin` as solidCull grows the one box,
 * and none reaching past that one's box (`whole`), so nothing is drawn that
 * was not before. Null where it has none, or its frame is no use: the one box then. */
function partCulls(shape: PreviewShape, margin: number, room: number, whole: { box: THREE.Box3; radius: number }): { box: THREE.Box3; radius: number }[] | null {
  const parts = shape.volume?.parts;
  if (!parts?.length || room < 2 || !shape.localBounds || shape.warp !== undefined) return null;
  const inverse = new THREE.Matrix4().fromArray(shape.row, RECORD_INVERSE), forward = inverse.clone().invert();
  const least = sdfDistanceScale(inverse), most = 1 / sdfDistanceScale(forward);
  if (!(least > 0) || !Number.isFinite(most) || !Number.isFinite(most / least)) return null;
  const grow = margin / least, culls: { box: THREE.Box3; radius: number }[] = [];
  for (const at of partsFor(parts, room)) {
    // In its own space: within its one box, then grown by the blends' reach there (its centre stays).
    const own = keptWithin(new THREE.Box3(new THREE.Vector3().fromArray(parts, at), new THREE.Vector3().fromArray(parts, at + 3)), parts[at + 6], shape.localBounds);
    if (!own) continue;
    // In the world: a box's image is centred on its centre's image, and a sphere's lies within its radius times the longest stretch.
    const placed = keptWithin(own.box.expandByScalar(grow).applyMatrix4(forward), most * (own.radius + grow), whole.box);
    if (!placed) continue;
    const hair = 1e-6 * (1 + placed.box.getSize(new THREE.Vector3()).length());
    culls.push({ box: placed.box.expandByScalar(hair), radius: placed.radius + hair });
  }
  return culls.length ? culls : null;
}

/** A sphere's world centre and radius (as its distance scales it), where its
 * transform moves, turns and scales it alike, so its distance at a world
 * point is that point's distance from its centre less its radius
 * (sphereAt); null for one stretched unevenly, or bent. */
function similarSphere(shape: PreviewShape): number[] | null {
  // (An ellipsoid's frame is rigid too, but it is no ball: sdf-primitives.ts primitiveSizes.)
  if (shape.warp !== undefined || shape.row[RECORD_PARAMETERS + 8] >= .5) return null;
  const inverse = new THREE.Matrix4().fromArray(shape.row, RECORD_INVERSE), forward = inverse.clone().invert();
  const least = sdfDistanceScale(inverse), most = 1 / sdfDistanceScale(forward);
  if (!(least > 0) || !Number.isFinite(most) || most > least * (1 + 1e-6)) return null;
  const e = forward.elements;
  return [e[12], e[13], e[14], shape.row[RECORD_PARAMETERS] * shape.row[RECORD_SCALE]];
}

/** Where one of box i's faces decides its distance at every point of
 * `region` (a world box), the plane it then is: four floats, its distance at
 * a world point p their first three dotted with p, plus the fourth
 * (planeAt); null where no one face does. As boxDistance takes it: in its
 * own space q = |p| - E + b, and its distance is the face's q less b where
 * the other two are no more than it nor above 0 (outside the face, their
 * length is the face's; within, the largest is). */
export function boxPlane(group: Pick<PreviewGroup, 'head' | 'inverses' | 'sizes' | 'extras'>, i: number, region: THREE.Box3): number[] | null {
  const e = group.inverses.subarray(i * 16, i * 16 + 16), s = group.sizes.subarray(i * 4, i * 4 + 4);
  const half = [s[1] / 2, s[2] / 2, s[3] / 2], bevel = Math.min(group.extras[i * 4], Math.min(s[1], s[2], s[3]) * .49);
  // The region's corners in its own space, and the box about them there.
  const low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity];
  for (let c = 0; c < 8; c++) {
    const x = c & 1 ? region.max.x : region.min.x, y = c & 2 ? region.max.y : region.min.y, z = c & 4 ? region.max.z : region.min.z;
    for (let a = 0; a < 3; a++) {
      const v = e[a] * x + e[4 + a] * y + e[8 + a] * z + e[12 + a];
      low[a] = Math.min(low[a], v); high[a] = Math.max(high[a], v);
    }
  }
  for (let a = 0; a < 3; a++) for (const side of [-1, 1]) {
    // All on one side of its middle, so |p| is side times p there.
    if (side < 0 ? high[a] > 0 : low[a] < 0) continue;
    const least = (side < 0 ? -high[a] : low[a]) - half[a] + bevel;
    const ruled = [0, 1, 2].every(b => b === a || Math.max(Math.abs(low[b]), Math.abs(high[b])) - half[b] + bevel <= Math.min(0, least));
    if (!ruled) continue;
    const scale = group.head[i * 4 + 3];
    return [scale * side * e[a], scale * side * e[4 + a], scale * side * e[8 + a], scale * (side * e[12 + a] - half[a])];
  }
  return null;
}

/** The most texels along a side that the graphics card takes a 3D texture of (where a stand-in for it says nothing: enough). */
function deepest(renderer: THREE.WebGLRenderer): number {
  const gl = renderer.getContext?.() as WebGL2RenderingContext | undefined;
  return Number(gl?.getParameter?.(gl.MAX_3D_TEXTURE_SIZE)) || ATLAS_SIDE;
}

/** Why the display leaves this group to its mesh, in a few plain words (Stats
 * says it), or null where it draws it: previewGroup's own refusals, in its order. */
export function previewRefusal(source: PreviewSource, program: Float32Array | null, warps = true, roomy = false, larger = roomy ? ALL_LARGER : NO_LARGER): string | null {
  const shapes = source.shapes, bent = !!source.warps?.length, held = new Set(shapes.flatMap(shape => shape.volume ?? [])).size;
  const room = largerDraws(larger, bent, held), most = room ? PREVIEW_SHAPES_MORE : PREVIEW_SHAPES, steps = room ? PREVIEW_STEPS_MORE : PREVIEW_STEPS;
  // (Where one kind of the larger programs was given up, or their texture for grids: what of this group the others do not mind.)
  const where = room ? '' : largerDraws(larger, false, held) ? ' where a Field or a lattice bends them' : largerDraws(larger, bent, 0) ? ' where converted meshes or Cages are among them' : '';
  if (!shapes.length) return 'it has no shapes';
  if (shapes.length > most) return `${shapes.length} shapes combine in it, and ${room ? 'the' : 'this'} graphics card draws up to ${most} together${where}`;
  if (!program) return 'its groups nest deeper than the graphics card\'s program holds';
  if (program.length / 4 > steps) return `its shapes combine in ${program.length / 4} steps, and ${room ? 'the' : 'this'} graphics card's program holds ${steps}${where}`;
  if (source.warps?.length && !(warps && packDeformers(source.warps, roomy))) return warps ? 'more lattices and Fields bend it than the graphics card bends by' : 'this graphics card cannot bend shapes by lattices and Fields';
  if ((source.mirrors ?? []).length > PREVIEW_MIRRORS) return `more than ${PREVIEW_MIRRORS} mirrors mirror it`;
  const grids = mostGrids(bent, larger);
  if (held > grids) return `more than ${grids} converted meshes or Cages combine in it${bent && grids < mostGrids(false, larger) ? ', and a Field or a lattice bends it' : ''}`;
  if (shapes.some(shape => shape.row[RECORD_KIND] % 6 === 5 && shape.row[RECORD_CONTOUR + 1] > PREVIEW_CONTOUR)) return `a polygon in it has more than ${PREVIEW_CONTOUR} points`;
  const solids = shapes.filter(shape => shape.solid);
  if (!solids.length) return 'it has cutters alone';
  for (const solid of solids) {
    const material = solid.mesh.material;
    if (!(material instanceof THREE.MeshMatcapMaterial) || !material.matcap) return 'a shape in it has a material the graphics card does not shade';
    if (wireDisplay(material) !== 'off') return 'a shape in it shows its wireframe or flat shading';
  }
  return null;
}

/** The group as the shader takes it, or null when it has no solid, too many
 * shapes or steps, a material the preview cannot shade (not a matcap, any
 * wireframe display: edges or flat shading), or deformers it cannot bend by
 * (too many, or `warps` false: this renderer cannot solve them). */
export function previewGroup(source: PreviewSource, program: Float32Array | null, selection: PreviewSelection = () => 0, warps = true, roomy = false, tight = true, larger = roomy ? ALL_LARGER : NO_LARGER): PreviewGroup | null {
  const shapes = source.shapes, bent = !!source.warps?.length;
  if (!program || !shapes.length) return null;
  const volumes = [...new Set(shapes.flatMap(shape => shape.volume ?? []))];
  if (volumes.length > mostGrids(bent, larger)) return null;
  // (More than the usual programs hold: the larger ones, where they can be had.)
  const large = shapes.length > PREVIEW_SHAPES || program.length / 4 > PREVIEW_STEPS || volumes.length > PREVIEW_VOLUMES;
  if (large && (!largerDraws(larger, bent, volumes.length) || shapes.length > PREVIEW_SHAPES_MORE || program.length / 4 > PREVIEW_STEPS_MORE)) return null;
  const room = large ? PREVIEW_SHAPES_MORE : PREVIEW_SHAPES, cullRoom = large ? PREVIEW_CULLS_MORE : PREVIEW_CULLS;
  const deformers = source.warps?.length ? warps ? packDeformers(source.warps, roomy) : null : null;
  if (source.warps?.length && !deformers) return null;
  const mirrors = source.mirrors ?? [];
  if (mirrors.length > PREVIEW_MIRRORS) return null;
  if (shapes.some(shape => shape.row[RECORD_KIND] % 6 === 5 && shape.row[RECORD_CONTOUR + 1] > PREVIEW_CONTOUR)) return null;
  const operation = (shape: PreviewShape) => Math.floor(shape.row[RECORD_KIND] / 6);
  const solids = shapes.filter(shape => shape.solid);
  if (!solids.length) return null;
  // A slot per look (matcap and colour, all the shader reads), not per
  // material: every model has its own copy of its material, and two shapes
  // that look the same then blend in one slot, with no seam where the
  // surface passes from one to the other.
  const materials: THREE.MeshMatcapMaterial[] = [];
  const slotOf = (material: THREE.MeshMatcapMaterial) => materials.findIndex(other => other.matcap === material.matcap && other.color.equals(material.color));
  for (const solid of solids) {
    const material = solid.mesh.material;
    if (!(material instanceof THREE.MeshMatcapMaterial) || wireDisplay(material) !== 'off' || !material.matcap) return null;
    if (slotOf(material) < 0 && materials.length < PREVIEW_MATERIALS) materials.push(material);
  }
  const group: PreviewGroup = {
    count: shapes.length, large, head: new Float32Array(room * 4), inverses: new Float32Array(room * 16),
    sizes: new Float32Array(room * 4), radii: new Float32Array(room * 4), extras: new Float32Array(room * 4),
    program: new Float32Array((large ? PREVIEW_STEPS_MORE : PREVIEW_STEPS) * 4), steps: program.length / 4, contour: Float32Array.from(source.contour),
    materials, bounds: new THREE.Box3(), lipschitz: 1, solids: solids.map(shape => shape.mesh), volumes, normalStep: 0, volumeWide: volumes.map(() => 0), volumeReach: volumes.map(volume => [volume.band, volume.band]), shapes: shapes.map(shape => shape.mesh),
    deformers, whole: !!deformers && source.whole === true, warpBounds: new THREE.Box3(),
    mirrorCount: mirrors.length, mirrorInverses: new Float32Array(PREVIEW_MIRRORS * 16), mirrorFrames: new Float32Array(PREVIEW_MIRRORS * 16),
    cullCount: 0, cullLow: new Float32Array(cullRoom * 4), cullHigh: new Float32Array(cullRoom * 4), partCulls: 0,
    shortcuts: new Uint8Array(room), planeReach: 0,
  };
  group.program.set(program);
  let lipschitz = 0;
  shapes.forEach((shape, i) => {
    const row = shape.row, p = row.slice(RECORD_PARAMETERS, RECORD_PARAMETERS + 10), solid = shape.solid;
    // A converted mesh is kind 6, its first size the slot of its textures.
    group.head.set([shape.volume ? 6 : row[RECORD_KIND] % 6, operation(shape), row[RECORD_BLEND], row[RECORD_SCALE]], i * 4);
    group.inverses.set(row.slice(RECORD_INVERSE, RECORD_INVERSE + 16), i * 16);
    // (Its second, 1 where it is shaded smooth, 2 for a Cage: volume-shading.ts. Not from a texture whose band is
    // under two of its texels, which the rule's readings would leave.)
    // (And its third and fourth, for the general program, a group's own having them in its text: 1 where it is read with
    // Crisp edges, 1 where its texture is drawn reaching past its band outside. Below, once that reach is known.)
    group.sizes.set(shape.volume ? [volumes.indexOf(shape.volume), shape.shaded && shape.volume.band >= 2 * shape.volume.nearSpacing ? shape.shaded === 'nearest' ? 2 : 1 : 0, 0, 0] : p.slice(0, 4), i * 4);
    // A polygon (kind 5) has no radii: its contour's offset and length there.
    group.radii.set(row[RECORD_KIND] % 6 === 5 ? [row[RECORD_CONTOUR], row[RECORD_CONTOUR + 1], 0, 0] : p.slice(4, 8), i * 4);
    // A sphere moved, turned and scaled alike has its world centre and
    // radius as its radii, which its distance does not read otherwise: no
    // transform to apply (sphereAt).
    const similar = !shape.volume && row[RECORD_KIND] % 6 === 0 ? similarSphere(shape) : null;
    if (similar) { group.radii.set(similar, i * 4); group.shortcuts[i] = 1; }
    const slot = solid ? Math.max(0, slotOf(shape.mesh.material as THREE.MeshMatcapMaterial)) : 0;
    // The material slot (0 to 3), and four times the warp's index plus one (0: not bent).
    const warp = deformers && shape.warp !== undefined ? shape.warp + 1 : 0;
    group.extras.set([p[8], p[9], slot + 4 * warp, solid ? selection(shape.mesh) : 0], i * 4);
    // How fast the shape's distance can change: by at most one a unit in its
    // own space, times its inverse transform's largest stretch and its scale
    // (sdf-distance.ts: one over that stretch), so 1 for every primitive.
    // rust/src/sdf.rs rates the stretch by the Frobenius norm, up to √3 times
    // more, which costs the mesher little; here it cost every ray as many
    // more steps. (A hair over, for rounding.)
    const m = row.slice(RECORD_INVERSE, RECORD_INVERSE + 16);
    const largest = 1 / sdfDistanceScale(new THREE.Matrix4().fromArray(m));
    const stretch = Number.isFinite(largest) ? largest * (1 + 1e-6) : Math.hypot(m[0], m[1], m[2], m[4], m[5], m[6], m[8], m[9], m[10]);
    lipschitz = Math.max(lipschitz, row[RECORD_SCALE] * stretch);
  });
  // Distances interpolated from a grid can change a little faster than
  // one unit per unit: marching a converted mesh takes shorter steps. And
  // their slope turns at every face between its texels: its normals are
  // taken over most of a texel, or the shading shows the grid.
  // A bent shape's distance is its own at the rest point, times how much
  // the bend shrinks space there at most: never above the true distance at
  // that point, but that shrinking changes from point to point, so its
  // steps are shorter too.
  // A shell's rounded cuts (rust/src/sdf.rs round_max) change by up to √2
  // as fast as what they cut. A cut is rounded by a blend only (cutValue:
  // the larger of the cutter's own and of what it cuts), and with none in
  // the group it is the plain larger of the two, as fast as either: a hollow
  // opened by a hard cut was marched in steps 1.41 times shorter than its
  // field allows, a quarter more of them a pixel.
  let rounded = false;
  for (let step = 0; step < group.steps; step++) rounded ||= roundedStep(group, step);
  rounded &&= shapes.some(shape => shape.row[RECORD_BLEND] > 0);
  group.lipschitz = Math.max(lipschitz, 1e-6) * (volumes.length ? 1.25 : 1) * (deformers ? 1.5 : 1) * (rounded ? Math.SQRT2 * (1 + 1e-6) : 1);
  for (const shape of shapes) if (shape.volume) group.normalStep = Math.max(group.normalStep, .75 * shape.volume.nearSpacing * shape.row[RECORD_SCALE]);
  // Gradually where the group's surface can lie that far from the mesh (sdf.ts volumeReach, which works out
  // its textures' reach in the same place).
  group.volumeWide = volumes.map(volume => shapes.some(shape => shape.volume === volume && shape.gradual) ? 1 : 0);
  group.volumeReach = volumes.map(volume => [0, 1].map(side => Math.max(volume.band, ...shapes.map(shape => shape.volume === volume ? shape.reach?.[side] ?? 0 : 0))) as [number, number]);
  const crisp = crispSlots(volumes), widened = widenedSlots(group);
  shapes.forEach((shape, i) => {
    if (!shape.volume) return;
    const slot = volumes.indexOf(shape.volume);
    group.sizes[i * 4 + 2] = crisp >> slot & 1; group.sizes[i * 4 + 3] = widened >> slot & 1;
  });
  // A smooth union reaches at most its largest blend beyond the solids;
  // primitives' exact distances tell how much less (blendReach). Converted
  // meshes' interpolated distances, and bent shapes', keep all of it.
  const largest = solids.length > 1 ? Math.max(...solids.map(shape => shape.row[RECORD_BLEND])) : 0;
  const margin = volumes.length || deformers ? largest : blendReach(group, largest);
  let culls = solids.map(shape => solidCull(shape, margin));
  // A converted mesh's solid fills little of its one box (a head with ears:
  // under half of it, as the eye sees it): its tighter boxes instead
  // (volume-parts.ts), as many as there is room for once each mirror has
  // doubled them and every other solid has its one, shared alike between the
  // converted meshes. Only rays are culled by them: the group's box, which
  // everything else reads (shadows, occlusion, Matrix's ray along a pull), is
  // still the one about the whole boxes, as it was.
  let fine = culls;
  if (tight && !deformers) {
    const divided = solids.filter(shape => shape.volume?.parts?.length).length;
    const each = divided ? Math.min(VOLUME_PARTS, Math.floor((Math.floor(cullRoom / 2 ** mirrors.length) - (solids.length - divided)) / divided)) : 0;
    if (each >= 2) {
      fine = solids.flatMap((shape, i) => {
        const parts = partCulls(shape, margin, each, culls[i]);
        if (parts) group.partCulls += parts.length;
        return parts ?? [culls[i]];
      });
    }
  }
  // Mirrors: the box takes each one's reflection, the innermost first, as
  // the meshes are mirrored; a reflection that stretches space (a mirror
  // scaled unevenly) makes distances change faster.
  const reflections = mirrors.map(elements => {
    const frame = new THREE.Matrix4().fromArray(elements);
    return frame.clone().multiply(new THREE.Matrix4().makeScale(-1, 1, 1)).multiply(frame.clone().invert());
  });
  mirrors.forEach((elements, m) => {
    const frame = new THREE.Matrix4().fromArray(elements);
    group.mirrorFrames.set(frame.elements, m * 16); group.mirrorInverses.set(frame.clone().invert().elements, m * 16);
    const stretch = 1 / sdfDistanceScale(reflections[m]);
    if (stretch > 1 + 1e-9) group.lipschitz *= stretch * (1 + 1e-6);
  });
  for (const reflection of [...reflections].reverse()) {
    const stretch = 1 / sdfDistanceScale(reflection);
    const reflected = (list: typeof culls) => [...list, ...list.map(cull => ({ box: cull.box.clone().applyMatrix4(reflection), radius: cull.radius * stretch }))];
    // (The same list, with no tighter boxes: reflected once.)
    const same = fine === culls;
    culls = reflected(culls); fine = same ? culls : reflected(fine);
  }
  for (const cull of culls) group.bounds.union(cull.box);
  // Boxes one of whose faces decides their distance over the group's box,
  // grown by a quarter of its diagonal (a Line cut's cutter): drawn as that
  // face's plane while the drawn box lies within it (show). Not under
  // mirrors, whose folds can take a point outside the box.
  group.planeReach = .25 * group.bounds.getSize(new THREE.Vector3()).length();
  const region = group.bounds.clone().expandByScalar(group.planeReach);
  if (!mirrors.length) shapes.forEach((shape, i) => {
    if (shape.volume || shape.warp !== undefined || shape.row[RECORD_KIND] % 6 !== 1) return;
    const plane = boxPlane(group, i, region);
    if (plane) { group.radii.set(plane, i * 4); group.shortcuts[i] = 2; }
  });
  // A bend can stretch space, and a blend with it reach farther than its
  // blend's own length: a bent group keeps its drawn box alone, as before.
  if (fine.length > cullRoom) { fine = culls; group.partCulls = 0; }
  if (fine.length <= cullRoom && !deformers) {
    group.cullCount = fine.length;
    fine.forEach((cull, i) => { group.cullLow.set([...cull.box.min.toArray(), cull.radius], i * 4); group.cullHigh.set([...cull.box.max.toArray(), 0], i * 4); });
  } else group.partCulls = 0;
  group.partCulls *= 2 ** mirrors.length;
  // The warps cover the box and a little more (a ray's first sample can lie
  // just outside it), independent of the camera.
  if (deformers) group.warpBounds.copy(group.bounds).expandByScalar(.02 * group.bounds.getSize(new THREE.Vector3()).length() + 1e-6);
  return group;
}

// A converted mesh's distance in its own units, as rust/src/volume.rs
// sample_extended gives it: within the band its grid's interpolated values;
// beyond, the exact distance to its triangles up to the cap; past the far
// texture, the distance to that texture's box and the cap more, which the
// true distance never falls below. One function per texture slot, each
// reading its own samplers and uniforms by name. With the slot chosen at
// run time (a ternary over the samplers, uniform arrays indexed by it), two
// converted meshes in one group drew speckled on an Adreno GPU (Android,
// ANGLE on Vulkan), where one alone, reading slot 0 only, drew well; and
// where a GPU evaluates both sides of a ternary, every lookup sampled each
// slot's textures.
//
// The far texture is read first: a point it holds well past the band (by
// more than its interpolation can be off, a texel's diagonal, and its half
// floats' rounding) has that value, as the near texture would only have sent
// it there; nearer the surface, the near texture decides. The same values,
// with one lookup in empty space rather than two, where most ray steps are.
//
// Between the two, past the band less a texel (range.y), the near texture's
// values are no longer sure (a texel beyond is held at the band), and the far
// texture's value is taken, at least range.y. That switch is a step: the far
// lattice is coarser (on a converted Suzanne five voxels a texel), so there its
// values differ from the near ones, by a tenth to a quarter of a voxel above
// her brow. Where a group's surface lies nearer its converted mesh than that,
// as without a blend, the step is never drawn. A blend wide against the band
// (range.w, PreviewGroup volumeWide) lays the surface across it, and there it
// was a seam: where the far value is the larger, the field leapt from outside
// the surface to inside with no surface between, and rays found none (a crack
// across a blended Suzanne's forehead); where the smaller, a flat a ray
// stalled on. For such a group the near value goes over to the far one across
// that last texel of the band instead, from the same two reads, and to no less
// than range.y as before: past the band the far value alone is left, and in a
// narrow hollow (between an ear and the head, a crease) the coarse lattice can
// read far less than the distance, even across the surface, which drew
// surfaces a fraction of a millimetre out of place. Where the group's surface
// cannot reach the hand-over the switch is what it always was, to the letter
// (the flag errs the other way: a mesh's own blend flags it when only hard
// cutters meet it, which changes nothing that is drawn).
//
// The gradual hand-over still crossed a narrow crease (above a blended
// Suzanne's brow), where the far lattice reads the distance low, and left a
// mark. So where a group's blends are wide the near texture holds exact
// distances farther out (volume-texture.ts widen: a quarter of the blends,
// where the mesh's value moves the surface most, and inside as far again
// past a wall or under a blended cutter), and the hand-over lies a texel short
// of that reach on each side (volumeNearCounts.w outside, volumeFarCounts.w
// inside; its band where not widened, as range.x). Such a slot always goes
// over gradually. Its reach outside can pass the near texture's box (the
// band past the grid's domain), where the lookup reads the outermost texels'
// exact distances at the box's face, short of the point's: there it goes
// over to the far value across that outermost texel (`wide`: the slots,
// a bit each, widened outside, widenedSlots; only theirs have the lines, as
// software WebGL inlines every lookup at every call and lost the page its
// graphics context drawing a lattice's bend with them in all, and with them
// in one through a bent group's shader: a bent group's widened texture is
// drawn as one of its band, sdf.ts drawnReach).
//
// volumeBound: how far the point is from the grid's box, which holds the
// surface: no nearer than the distance can be, without a lookup.
//
// `crisp`: the slots (a bit each) whose near texture holds two values a
// texel (Crisp edges, PreviewVolume.crisp): beside a crease of the source
// its two faces' own distances, kept apart so that the filter blends each
// on its own, and joined here after the one read (volume-kernel.ts
// crispJoin: the larger beside a convex crease, the smaller beside a
// concave one, the first itself everywhere else). Without any, the code is
// what it always was, to the letter.
//
// `told`: the general program's, which draws any group: whether its slot is
// read with Crisp edges, and whether it is widened outside, are told as it
// runs, by the shape that asks (its third size and its fourth: previewGroup).
//
// The larger programs read every slot's far texture from one that holds them
// all (far-atlas.ts), each from its own place on: the same texels, the same
// filter. (A point is read there only within its grid's far box, above.)
const bySlotRoom = (slot: number, larger: string, usual: string) => slot >= PREVIEW_VOLUMES ? larger : `#ifdef ${LARGE}
${larger}
#else
${usual}
#endif`;
const volumeDistances = (crisp = 0, wide = 0, told = false) => slotsGLSL(slot => /* glsl */ `
  float volumeDistance${slot}(vec3 p${told ? ', float crisp, float wide' : ''}) {
    vec4 far = volumeFarFrame${slot}, range = volumeRange${slot};
    vec3 counts = volumeFarCounts${slot}.xyz;
    vec3 index = (p - far.xyz) / far.w;
    vec3 outside = max(max(-index, index - (counts - 1.0)), 0.0) * far.w;
    if (outside.x + outside.y + outside.z > 0.0) return length(outside) + range.z;
${bySlotRoom(slot, `    float extended = range.z * textureLod(volumeFars, (index + volumeFarPlace${slot}) / volumeFarsSize, 0.0).r;`,
  `    float extended = range.z * textureLod(volumeFar${slot}, (index + 0.5) / counts, 0.0).r;`)}
    if (abs(extended) > range.y + 1.75 * far.w + range.z * 0.001) return extended;
    vec4 near = volumeNearFrame${slot};${told ? `
    vec2 faces = textureLod(volumeNear${slot}, ((p - near.xyz) / near.w + 0.5) / volumeNearCounts${slot}.xyz, 0.0).rg;
    float stored = range.x * (crisp > 0.5 ? min(max(faces.x, faces.y - 1.0), faces.y + 1.0) : faces.x);` : crisp >> slot & 1 ? `
    vec2 faces = textureLod(volumeNear${slot}, ((p - near.xyz) / near.w + 0.5) / volumeNearCounts${slot}.xyz, 0.0).rg;
    float stored = range.x * min(max(faces.x, faces.y - 1.0), faces.y + 1.0);` : `
    float stored = range.x * textureLod(volumeNear${slot}, ((p - near.xyz) / near.w + 0.5) / volumeNearCounts${slot}.xyz, 0.0).r;`}${VOLUME_HAND_OVER_GLSL(slot, told ? 'told' : (wide >> slot & 1) === 1)}
  }
  float volumeBound${slot}(vec3 p) {
    vec4 near = volumeNearFrame${slot};
    vec3 high = near.xyz + (volumeNearCounts${slot}.xyz - 1.0) * near.w;
    return length(max(max(near.xyz - p, p - high), 0.0));
  }`);
/** What a slot's lookup (volumeDistances) gives once the far texture has
 * not answered alone, line for line as the shader takes it (the test holds
 * the two together): the near texture's value `stored`, the far one's
 * `extended`, the slot's range (`band`, the hand-over `threshold`, and `wide`,
 * its w); and for a flagged slot, how far outside and inside its surface its
 * near texture holds exact distances (`reach`: its band, or farther where it
 * was widened, volume-texture.ts widen) and its texels' `spacing`; for one
 * widened outside, how far inside the near texture's box the point is
 * (`edge`, in texels in from its outermost texels' middles; under 0 past
 * them, where the far value is taken, at least the near one). For tests and
 * measures. */
export function volumeHandOver(stored: number, extended: number, band: number, threshold: number, wide: number,
  reach: readonly [number, number] = [band, band], spacing = band - threshold, edge = Infinity): number {
  const sign = stored < 0 ? -1 : 1;
  if (wide < .5) {
    if (Math.abs(stored) < threshold) return stored;
    return sign * Math.max(threshold, Math.abs(extended));
  }
  const own = Math.abs(stored), top = stored < 0 ? reach[1] : reach[0], hand = Math.max(top - spacing, 0);
  const toward = Math.min(Math.max((own - hand) / Math.max(top - hand, 1e-6), 1 - edge, 0), 1);
  return sign * (own + (Math.max(Math.min(own, hand), Math.abs(extended)) - own) * toward);
}
/** The shader's lines volumeHandOver follows, in slot `slot`'s lookup, and
 * how far inside its near texture's box the point is where it is widened
 * outside (`wide`; 'told': where the shape that asks says so). (As few as may be: software WebGL inlines every lookup at
 * every call, and a longer form lost the page its graphics context drawing a
 * lattice's bend.) */
export const VOLUME_HAND_OVER_GLSL = (slot: number, wide: boolean | 'told' = false) => `
    if (range.w < 0.5) {
      if (abs(stored) < range.y) return stored;
      return (stored < 0.0 ? -1.0 : 1.0) * max(range.y, abs(extended));
    }
    float own = abs(stored), top = stored < 0.0 ? volumeFarCounts${slot}.w : volumeNearCounts${slot}.w, hand = max(top - near.w, 0.0);${wide === 'told' ? `
    float edge = 1.0;
    if (wide > 0.5) { vec3 c = (p - near.xyz) / near.w, e = min(c, volumeNearCounts${slot}.xyz - 1.0 - c); edge = min(min(e.x, e.y), e.z); }
    return (stored < 0.0 ? -1.0 : 1.0) * mix(own, max(min(own, hand), abs(extended)), clamp(max((own - hand) / max(top - hand, 1e-6), 1.0 - edge), 0.0, 1.0));` : wide ? `
    vec3 c = (p - near.xyz) / near.w, e = min(c, volumeNearCounts${slot}.xyz - 1.0 - c);
    return (stored < 0.0 ? -1.0 : 1.0) * mix(own, max(min(own, hand), abs(extended)), clamp(max((own - hand) / max(top - hand, 1e-6), 1.0 - min(min(e.x, e.y), e.z)), 0.0, 1.0));` : `
    return (stored < 0.0 ? -1.0 : 1.0) * mix(own, max(min(own, hand), abs(extended)), clamp((own - hand) / max(top - hand, 1e-6), 0.0, 1.0));`}`;
// The general program's: the shape's slot (its first size, the same for every
// pixel) picks its lookup. A group's own program calls its slot's directly.
const volumeDispatch = (lookup: string, asks: string) => byRoomGLSL(slots => Array.from({ length: slots }, (_, slot) =>
  `    ${slot < slots - 1 ? `if (slot < ${slot}.5) ` : ''}return ${lookup}${slot}(${asks});`).join('\n'));

const vertexShader = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

// The field's program as the general program runs it, for any group: the
// program in uniforms, run on a stack of partial groups. A group's own
// compiled code (specializedProgram) takes its place once compiled.
//
// One text serves every group, the pieces of a Slice among them, whose
// program has a step 6 (rust/src/sdf.rs preview_program): a member of the
// pieces closes into them as any group closes, but with no blend: the plain
// lesser (the one there first where they are equal), just inside where both
// read exactly nothing (apart_min). (Both read exactly nothing just when the
// piece does and the lesser kept is the one already there, so that it does
// too.) While a program read the field in a dozen places, each with all of
// this in it, those lines were held apart: a bent group's lost the software
// renderer its graphics context with them. It reads it in one place now.
const JUST_INSIDE = '-1.17549435e-38';
const INTERPRETER = /* glsl */ `
  float volumeShapeDistance(int i, vec3 p) {
    float slot = sizes[i].x;
${volumeDispatch('volumeDistance', 'p, sizes[i].z, sizes[i].w')}
  }
  float volumeShapeBound(int i, vec3 p) {
    float slot = sizes[i].x;
${volumeDispatch('volumeBound', 'p')}
  }
  // A converted mesh's lookups are the dearest: one whose grid lies farther
  // than a group's value, beyond its blend, cannot change that value (a
  // union's smooth minimum, a subtraction's), and is left out (its blend still
  // counts). k: the blend. Strictly farther: a point in its grid's box (0)
  // may be inside it, however the value and blend stand.
  bool volumeSkips(int i, vec3 world, float value, float k) {
    float st; vec3 q = shapePoint(i, world, st);
    return volumeShapeBound(i, q) * head[i].w * st > max(value, 0.0) + k;
  }
  float shapeDistance(int i, vec3 world) {
    float stretch, kind = head[i].x, d;
    vec3 p = shapePoint(i, world, stretch);
    if (kind < 0.5) d = sphereDistance(i, p);
    else if (kind < 1.5) d = boxDistance(i, p);
    else if (kind < 3.5) d = coneShapeDistance(i, p);
    else if (kind < 4.5) d = torusDistance(i, p);
    else if (kind < 5.5) d = polygonShapeDistance(i, p);
    else d = volumeShapeDistance(i, p);
    return d * head[i].w * stretch;
  }

  // The field and the shape that owns it: the group's program run on a
  // stack of partial groups (rust/src/sdf.rs preview_program).
  vec2 runProgram(vec3 p) {
    float values[DEPTH], owners[DEPTH], blends[DEPTH];
    bool empty[DEPTH];
    int top = -1;
    for (int k = 0; k < STEPS; k++) {
      if (k >= steps) break;
      vec4 instruction = program[k];
      if (instruction.x < 0.5) {
        top = min(top + 1, DEPTH - 1);
        empty[top] = true; values[top] = 0.0; owners[top] = 0.0; blends[top] = 0.0;
        continue;
      }
      float value, owner = 0.0, blend = 0.0, operation = 0.0, own = 0.0, rim = 0.0;
      bool folds;
      if (instruction.x < 1.5) {
        int i = int(instruction.y + 0.5);
        if (!empty[top] && head[i].x > 5.5 && volumeSkips(i, p, values[top], max(blends[top], head[i].z))) {
          blends[top] = max(blends[top], head[i].z); continue;
        }
        value = shapeDistance(i, p); owner = instruction.y; blend = head[i].z; folds = true;
      } else if (instruction.x < 2.5 || instruction.x > 5.5) {
        // (Or 6: a piece of a Slice closes into the pieces with no blend.)
        bool none = empty[top];
        value = values[top]; owner = owners[top]; blend = blends[top]; top--;
        if (none) continue;
        folds = true;
      } else if (instruction.x < 3.5) {
        int i = int(instruction.y + 0.5);
        operation = instruction.z;
        bool subtracts = operation < 1.5 || (operation > 2.5 && operation < 3.5);
        if (!empty[top] && subtracts && head[i].x > 5.5
          && volumeSkips(i, p, -values[top], max(operation > 2.5 ? 0.0 : max(blends[top], head[i].z), instruction.w))) continue;
        value = shapeDistance(i, p); own = head[i].z; rim = instruction.w; folds = false;
      } else if (instruction.x > 4.5) {
        // A shell: the open group hollowed by its wall.
        if (!empty[top]) values[top] = max(values[top], -values[top] - instruction.w);
        continue;
      } else {
        bool none = empty[top];
        value = values[top]; top--;
        if (none) continue;
        operation = instruction.z; own = instruction.w; rim = instruction.y; folds = false;
      }
      if (folds) {
        if (empty[top]) {
          values[top] = value; owners[top] = owner; blends[top] = blend; empty[top] = false;
        } else {
          float k = max(blends[top], blend);
          vec2 m = smoothMin(values[top], value, instruction.x > 5.5 ? 0.0 : k);
          values[top] = instruction.x > 5.5 && value == 0.0 && m.x == 0.0 && m.y > 0.5 ? ${JUST_INSIDE} : m.x; blends[top] = k;
          if (m.y < 0.5) owners[top] = owner;
        }
      } else if (!empty[top]) {
        float k = operation > 2.5 ? 0.0 : max(blends[top], own);
        float other = operation < 1.5 || (operation > 2.5 && operation < 3.5) ? -value : value;
        values[top] = cutValue(values[top], other, k, rim);
      }
    }
    if (empty[0]) return vec2(1.0, 0.0);
#ifdef WARPED
    if (warpWhole > 0.5) return vec2(values[0] * warped[0].w, owners[0]);
#endif
    return vec2(values[0], owners[0]);
  }

`;

/** Each shape kind's distance function in the shader (previewGroup's head:
 * a converted mesh is 6; cones and cylinders share one). */
const KIND_DISTANCE = ['sphereDistance', 'boxDistance', 'coneShapeDistance', 'coneShapeDistance', 'torusDistance', 'polygonShapeDistance', 'volumeShapeDistance'];
/** The texture slot of shape i when it is a converted mesh (kind 6, its first size), else -1. */
function volumeSlot(group: Pick<PreviewGroup, 'head' | 'sizes'>, i: number): number {
  return Math.round(group.head[i * 4]) >= 6 ? Math.min(Math.max(Math.round(group.sizes[i * 4]), 0), PREVIEW_VOLUMES_MORE - 1) : -1;
}
/** The shader's stack depth (DEPTH): deeper programs are refused (rust/src/sdf.rs PREVIEW_DEPTH). */
const STACK_DEPTH = 10;

/** The group's program as straight-line GLSL in place of INTERPRETER: the
 * same steps, but its stack of partial groups is named variables, which of
 * them are empty is known before it runs, and each shape's kind is fixed.
 * What it reads at run time (transforms, sizes, blends) stays in uniforms, so
 * a drag changes no code. Groups with the same `key` run the same code. */
export function specializedProgram(group: Pick<PreviewGroup, 'head' | 'program' | 'steps' | 'sizes'> & Partial<Pick<PreviewGroup, 'shortcuts' | 'volumes'>>): { key: string; code: string } {
  const body: string[] = [], empty: boolean[] = [];
  let top = -1, slots = 0;
  const shape = (i: number) => {
    const kind = Math.round(group.head[i * 4]), slot = volumeSlot(group, i);
    // A sphere's or a box's shortcut, at the world point (sphereAt, planeAt).
    const shortcut = group.shortcuts?.[i] ?? 0;
    if (slot < 0 && shortcut) return `d = ${shortcut === 1 ? 'sphereAt' : 'planeAt'}(${i}, p);`;
    // A converted mesh reads its own slot's textures (volumeDistances).
    const distance = slot >= 0 ? `volumeDistance${slot}(q)` : `${KIND_DISTANCE[kind]}(${i}, q)`;
    return `q = shapePoint(${i}, p, st); d = ${distance} * head[${i}].w * st;`;
  };
  // A cut by operation `operation` of slot t by `value` (blend k), as the
  // interpreter cuts; `rim` reads a shell's rim (rounded cuts) when it has one.
  const cut = (t: number, value: string, operation: number, own: string, rim: string | null) => {
    const k = operation > 2.5 ? '0.0' : `max(b${t}, ${own})`;
    const other = operation < 1.5 || (operation > 2.5 && operation < 3.5) ? `-${value}` : value;
    body.push(`k = ${k}; other = ${other}; v${t} = ${rim ? `cutValue(v${t}, other, k, ${rim})` : `-smoothMin(-v${t}, -other, k).x`};`);
  };
  // Folds a value, its owner and blend into slot t, as the interpreter folds.
  const fold = (t: number, value: string, owner: string, blend: string) => {
    if (empty[t]) { body.push(`v${t} = ${value}; o${t} = ${owner}; b${t} = ${blend};`); empty[t] = false; return; }
    body.push(`k = max(b${t}, ${blend}); m = smoothMin(v${t}, ${value}, k); v${t} = m.x; b${t} = k; if (m.y < 0.5) o${t} = ${owner};`);
  };
  for (let step = 0; step < group.steps; step++) {
    const [op, index, operation] = [0, 1, 2].map(j => Math.round(group.program[step * 4 + j]));
    if (op === 0) { top = Math.min(top + 1, STACK_DEPTH - 1); empty[top] = true; slots = Math.max(slots, top + 1); continue; }
    // A converted mesh whose grid lies beyond the slot's value and blend is
    // left out (as the interpreter's volumeSkips): its blend still counts.
    const slot = volumeSlot(group, index), bound = (value: string, k: string) =>
      `q = shapePoint(${index}, p, st); if (volumeBound${slot}(q) * head[${index}].w * st <= max(${value}, 0.0) + ${k}) {`;
    if (op === 1 && slot >= 0 && top >= 0 && !empty[top]) {
      body.push(`k = max(b${top}, head[${index}].z); ${bound(`v${top}`, 'k')} d = volumeDistance${slot}(q) * head[${index}].w * st;`
        + ` m = smoothMin(v${top}, d, k); v${top} = m.x; if (m.y < 0.5) o${top} = ${index}.0; } b${top} = k;`);
      continue;
    }
    if (op === 1) { body.push(shape(index)); fold(top, 'd', `${index}.0`, `head[${index}].z`); continue; }
    if (op === 2 || op === 4) {
      const from = top--;
      if (empty[from] || top < 0) continue;
      if (op === 2) fold(top, `v${from}`, `o${from}`, `b${from}`);
      else if (!empty[top]) cut(top, `v${from}`, operation, `program[${step}].w`, roundedStep(group, step) ? `program[${step}].y` : null);
      continue;
    }
    if (op === 5) {
      // A shell: the open group hollowed by its wall (read at run time).
      if (top >= 0 && !empty[top]) body.push(`v${top} = max(v${top}, -v${top} - program[${step}].w);`);
      continue;
    }
    if (op === 6) {
      // A piece of a Slice closes into the pieces with no blend, as INTERPRETER closes it.
      const from = top--;
      if (empty[from] || top < 0) continue;
      if (empty[top]) { body.push(`v${top} = v${from}; o${top} = o${from}; b${top} = b${from};`); empty[top] = false; continue; }
      body.push(`if (v${top} == 0.0 && v${from} == 0.0) v${top} = ${JUST_INSIDE}; else if (v${from} < v${top}) { v${top} = v${from}; o${top} = o${from}; } b${top} = max(b${top}, b${from});`);
      continue;
    }
    // A cut of an empty group changes nothing (the shape is not even needed).
    if (top >= 0 && !empty[top]) {
      const rim = roundedStep(group, step) ? `program[${step}].w` : null;
      // A subtraction by a converted mesh beyond the value, blend and rim is left out.
      if (slot >= 0 && (operation < 1.5 || operation === 3)) {
        body.push(`k = ${operation > 2.5 ? '0.0' : `max(b${top}, head[${index}].z)`}; ${bound(`-v${top}`, rim ? `max(k, ${rim})` : 'k')}`
          + ` d = volumeDistance${slot}(q) * head[${index}].w * st;`);
        cut(top, 'd', operation, `head[${index}].z`, rim);
        body.push('}');
      } else { body.push(shape(index)); cut(top, 'd', operation, `head[${index}].z`, rim); }
    }
  }
  const names = (prefix: string) => Array.from({ length: Math.max(slots, 1) }, (_, i) => `${prefix}${i} = 0.0`).join(', ');
  const result = empty[0] !== false ? '  return vec2(1.0, 0.0);'
    : `#ifdef WARPED
    if (warpWhole > 0.5) return vec2(v0 * warped[0].w, o0);
#endif
    return vec2(v0, o0);`;
  const code = `  // This group's program (specializedProgram), step by step.
  vec2 runProgram(vec3 p) {
    float ${names('v')}, ${names('o')}, ${names('b')};
    float d = 0.0, k = 0.0, other = 0.0, st = 1.0;
    vec2 m = vec2(0.0);
    vec3 q = p;
    ${body.join('\n    ')}
  ${result}
  }`;
  return { key: programKey(group), code };
}

/** Whether a cut step (3, or 4 closing an assembly) cuts a group with a
 * shell's rim, so a smooth cut is rounded (rust/src/sdf.rs cut_value): the
 * rim is the step's w for 3 and its y for 4, 0 without one. */
function roundedStep(group: Pick<PreviewGroup, 'program'>, step: number) {
  const op = Math.round(group.program[step * 4]);
  return op === 3 ? group.program[step * 4 + 3] > 0 : op === 4 && group.program[step * 4 + 1] > 0;
}

/** The slots (a bit each) whose converted mesh is drawn with Crisp edges (PreviewVolume.crisp): their lookups join two values (volumeDistances). */
export const crispSlots = (volumes: readonly Pick<PreviewVolume, 'crisp'>[] | undefined): number =>
  (volumes ?? []).reduce((slots, volume, slot) => volume.crisp ? slots | 1 << slot : slots, 0);

/** The slots (a bit each) whose near texture is drawn reaching past its band outside (PreviewGroup volumeReach): only their lookups read how far inside its box the point is (volumeDistances). */
export const widenedSlots = (group: { volumes?: readonly Pick<PreviewVolume, 'band'>[]; volumeReach?: readonly (readonly [number, number])[] } | undefined): number =>
  (group?.volumes ?? []).reduce((slots, volume, slot) => (group?.volumeReach?.[slot]?.[0] ?? 0) > volume.band ? slots | 1 << slot : slots, 0);

/** The slots (a bit each) of the converted meshes shaded smooth (their second size: previewGroup), whose shader holds the rule for them (volume-shading.ts);
 * PREVIEW_VOLUMES_MORE bits further up, those of the Cages, shaded by its nearest readings alone. */
export function smoothSlots(group: Pick<PreviewGroup, 'head' | 'sizes' | 'count'>): number {
  let slots = 0;
  for (let i = 0; i < group.count; i++) {
    const slot = volumeSlot(group, i), how = group.sizes[i * 4 + 1];
    if (how > .5 && slot >= 0) slots |= 1 << slot + (how > 1.5 ? PREVIEW_VOLUMES_MORE : 0);
  }
  return slots;
}

/** What a group's compiled code depends on (specializedProgram): its steps,
 * their shapes and operations, those shapes' kinds (a converted mesh's
 * texture slot too, whether it is read with Crisp edges and whether it is
 * shaded smooth), and which cuts are rounded. Quick to make every frame. */
export function programKey(group: Pick<PreviewGroup, 'head' | 'program' | 'steps' | 'sizes'> & Partial<Pick<PreviewGroup, 'shortcuts' | 'volumes' | 'volumeReach'>>): string {
  let key = '';
  for (let step = 0; step < group.steps; step++) {
    const op = Math.round(group.program[step * 4]), index = Math.round(group.program[step * 4 + 1]);
    key += op === 1 || op === 3 ? `${op}.${index}.${Math.round(group.head[index * 4])}` : String(op);
    // A converted mesh's slot names the textures its code reads.
    if ((op === 1 || op === 3) && volumeSlot(group, index) >= 0) key += `s${volumeSlot(group, index)}${group.volumes?.[volumeSlot(group, index)]?.crisp ? 'c' : ''}${widenedSlots(group) >> volumeSlot(group, index) & 1 ? 'w' : ''}${group.sizes[index * 4 + 1] > 1.5 ? 'n' : group.sizes[index * 4 + 1] > .5 ? 'h' : ''}`;
    // A sphere's or a box's shortcut (sphereAt, planeAt) is code of its own.
    if ((op === 1 || op === 3) && group.shortcuts?.[index]) key += group.shortcuts[index] === 1 ? 'S' : 'P';
    if (op >= 3) key += `.${Math.round(group.program[step * 4 + 2])}`;
    if (roundedStep(group, step)) key += 'r';
    key += ' ';
  }
  return key;
}

// `crisp`: the texture slots read with Crisp edges (volumeDistances): none, and the shader is what it always was.
// `smooth`: those of converted meshes shaded smooth, and of Cages (smoothSlots; volume-shading.ts): none, and it is what it always was too.
// `wide`: those widened outside (widenedSlots): none, and it is what it always was too.
/** What a ray's march makes of one sample of the field, `value` at `t`: the text both loops hold, the unbent programs' and
 * the bent ones' (`marched`). `arrived`: what stands there for a ray at the surface, `left` for one past the exit; and
 * `again` for one whose last step was too long, which is to be looked at from its new `t`. Else `t` is where to look next. */
const marchSample = (arrived: string, again: string, left: string) => /* glsl */ `\
      float footprint = pixel * (isOrthographic ? 1.0 : max(t, 1e-3));
      // A step longer than the last sample's distance stands only where this
      // sample's sphere and the last's (their distances' reach) overlap, and
      // the ray between them keeps farther from the surface than the edge and
      // outline show: nothing lies between them, and the nearest pass there
      // is of no account. Otherwise the plain step from the last sample.
      if (stepped > plain) {
        float r = value.x / lipschitz, last = previous / lipschitz;
        float y = (r * r - last * last + stepped * stepped) / (2.0 * stepped);
        float clearance = y > 0.0 && y < stepped ? sqrt(max(r * r - y * y, 0.0)) : r;
        if (r + last < stepped || min(r, clearance) < shown * footprint) { t += plain - stepped; stepped = plain; ${again} }
      }
#ifdef FLOWS
      // Where a Field that flows has swept, distances are told too short, by as much as space is squeezed there: a ray
      // has arrived when the distance as it was says so, and goes on by half a pixel at least until then.
      float apart = swept ? value.x / squeezed(value.y) : value.x;
      if (apart < 0.5 * footprint) ${arrived}
#else
      if (value.x < 0.5 * footprint) ${arrived}
#endif
      // The nearest pass between this sample and the last, from their two
      // distances (as soft shadows estimate it, for steps of any length):
      // the surface lies outside both spheres, so it comes no nearer than
      // where they meet. Steadier than the samples alone, so the outline
      // and the antialiased edge are even.
      float y = stepped > 0.0 ? clamp((value.x * value.x - previous * previous + stepped * stepped) / (2.0 * stepped), 0.0, min(stepped, value.x)) : 0.0;
      float closest = sqrt(max(value.x * value.x - y * y, 0.0));
#ifdef FLOWS
      if (closest / footprint < nearest) nearest = closest / footprint;
      // (Where the ray passes nearest is told by the distances as they were, and not from two that were scaled unlike.)
      if (swept || before) { closest = apart; y = 0.0; }
      before = swept;
      if (closest / footprint < passing) { passing = closest / footprint; nearestT = max(t - y, 0.0); }
#else
      if (closest / footprint < nearest) { nearest = closest / footprint; nearestT = max(t - y, 0.0); }
#endif
      // Over-relaxed (Keinert et al. 2014, "Enhanced Sphere Tracing"), by how
      // fast the field fell over the last step: approaching a surface slowly
      // (slope near 0), the next sample's sphere still meets this one's from
      // nearly twice as far; head on (1), from no farther. Nine tenths of that,
      // only more than eight pixels from the surface, and landing no nearer
      // than that as the field falls now: there, plain steps find the hit and
      // the nearest pass as ever.
      float slope = stepped > 0.0 ? clamp((previous - value.x) / (lipschitz * stepped), 0.0, 1.0) : 1.0;
      previous = value.x;
      plain = value.x / lipschitz;
      float longer = plain * (1.0 + 0.9 * (1.0 - slope) / (1.0 + slope));
      if (slope > 0.0) longer = min(longer, (plain - 8.0 * footprint) / slope);
      stepped = value.x > 8.0 * footprint ? max(plain, longer) : plain;
#ifdef WARPED
#ifdef FLOWS
      if (swept) { plain = max(plain, 0.5 * footprint); stepped = max(stepped, plain); }
      plain = min(plain, room); stepped = min(stepped, room);
#else
      plain = min(plain, stepCap); stepped = min(stepped, stepCap);
#endif
#endif
      t += stepped;
      // Past the exit, a plain step left nothing behind it; a longer one has
      // not stood yet (its next sample tells): the plain step is taken instead.
      if (t > exit) {
        if (stepped <= plain) ${left}
        t += plain - stepped; stepped = plain;
        if (t > exit) ${left}
      }
`;

const fragmentShader = (run: string | null, crisp = 0, smooth = 0, wide = 0) => /* glsl */ `
#ifdef ${LARGE}
  #define SHAPES ${PREVIEW_SHAPES_MORE}
  #define STEPS ${PREVIEW_STEPS_MORE}
#else
  #define SHAPES ${PREVIEW_SHAPES}
  #define STEPS ${PREVIEW_STEPS}
#endif
  #define DEPTH 10
  #define TAU 6.283185307179586
  // Three.js declares it for vertex shaders only; the program shares it.
  uniform mat4 projectionMatrix;
  uniform vec4 program[STEPS];
  uniform int steps;
  uniform vec4 head[SHAPES];
  // Each shape's inverse transform, its three rows (the fourth is 0 0 0 1):
  // three vectors a shape where a matrix takes four.
  uniform vec4 inverseRows[SHAPES * 3];
  uniform vec4 sizes[SHAPES];
  uniform vec4 radii[SHAPES];
  uniform vec4 extras[SHAPES];
  uniform vec3 boxMin;
  uniform vec3 boxMax;
  // Where the surface can be (PreviewGroup culls), grown by the outline's
  // reach: each solid's box, its lowest corner (xyz) and highest, and the
  // sphere about the box's centre with radius cullLow.w. Not for bent
  // groups, which have none.
#ifndef WARPED
#ifdef ${LARGE}
  #define CULLS ${PREVIEW_CULLS_MORE}
#else
  #define CULLS ${PREVIEW_CULLS}
#endif
  uniform vec4 cullLow[CULLS];
  uniform vec4 cullHigh[CULLS];
  uniform int cullCount;
#endif
  uniform float lipschitz;
  uniform float pixel;
  uniform float normalStep;
  // Which picture this program draws, and that one alone (sdf-raymarch.ts
  // materialFor): the colour, unless one of these is set. Each place the
  // field is read is another copy of the whole form in the program, and a
  // graphics driver takes as long to build it as it is long, some of them
  // anew for each kind of picture it is drawn into: one program for all of
  // them was built four times over before a new shape's first still frame.
  // DEPTH_PASS: the occlusion's depth (occlusion-pass.ts). SETUP_PASS,
  // TRACE_PASS: the ray-traced occlusion's two steps (drawOcclusion).
  // PICK_PASS: a pick, or a render's data (pickPass); DATA_PASS: its third.
  // SHADOW_PASS: cast shadows (traceShadow).
  // ONE_READING: main() reads the field in one place, in one loop. So does a
  // bent group's, whose every reading is its whole bend, the general
  // program's, whose every reading holds all that any group can be made of,
  // and what sets up the occlusion's rays. An unbent group's own colour,
  // which every frame draws, keeps a march of its own, a little faster.
  // LIT: the general program holds the rule that lights a grid smoothly
  // (volume-shading.ts), where a slope is told by it.
#if defined(WARPED) || defined(SETUP_PASS) || !defined(ESPER_SDF_COMPILED)
  #define ONE_READING
#endif
#if !defined(ESPER_SDF_COMPILED) && !defined(WARPED) && !defined(DEPTH_PASS) && !defined(SETUP_PASS) && !defined(TRACE_PASS) && !defined(SHADOW_PASS)
  #define LIT
#endif
  // Occlusion from the distance field itself (occlusionAt), when every
  // surface drawn is the GPU display's: how strongly it darkens (0: none),
  // how far it reaches in world units, and its darkening curve, as the
  // screen-space occlusion's (occlusion-pass.ts).
  uniform float aoStrength;
  uniform float aoRadius;
  uniform float aoPower;
  // Ray-traced occlusion (drawOcclusion): SETUP_PASS sets up the rays of the
  // occlusion buffer's pixels where this group's surface lies in its depth
  // (main), TRACE_PASS marches every pixel's ray through this
  // group's shapes (traceOcclusion). aoHistory: the running averages carried
  // into this frame while setting up, the rays while tracing (one sampler for
  // both: the program has the sixteen a graphics card need allow). aoFrame:
  // the frame's place in the low-discrepancy sequence.
  uniform sampler2D aoDepth;
  uniform vec2 aoDepthSize;
  uniform vec2 aoBufferSize;
  uniform vec4 aoUnproject;
  uniform float aoPerspective;
  uniform sampler2D aoHistory;
  uniform float aoFrame;
  uniform float aoShare;
  uniform mat4 cameraWorld;
  // A pick (pick()): 1 writes where the ray meets the surface and whose it
  // is (1 + its shape + 32 times pickIndex), 2 the surface's normal there,
  // 3 the normal and the solid's thickness along the ray (drawData; the
  // DATA_PASS program's). A constant where the program draws no pick, so
  // that its lines there are no part of it.
#ifdef PICK_PASS
  uniform float pickPass;
#else
#ifdef DATA_PASS
  const float pickPass = 3.0;
#else
  const float pickPass = 0.0;
#endif
#endif
  uniform float pickIndex;
#ifdef DEPTH_PASS
  const float depthPass = 1.0;
#else
  const float depthPass = 0.0;
#endif
  uniform sampler2D matcap0;
  uniform sampler2D matcap1;
  uniform sampler2D matcap2;
  uniform sampler2D matcap3;
  uniform vec3 colors[4];
  // Polygons' contour points, ${CONTOUR_WIDTH} a row.
  uniform sampler2D contour;
  // The selection outline's width in pixels and its colours (selection.ts).
  uniform float outline;
  uniform vec4 outlineSelected;
  uniform vec4 outlineActive;
  // Analysis (surface-analysis.ts): none (0), draft (1) or overhang (2); the
  // world pull or build direction; the threshold's sine; its colours:
  // positive, negative, near, neutral, severe.
  uniform int analysis;
  uniform vec3 pull;
  uniform float threshold;
  uniform vec3 zones[5];
  // Matrix's pieces (analysis 3, matrix-preview.ts): labels near the
  // surface, (state << 4) | piece, 255 for none, in cells from an origin
  // (frame: origin xyz, the cell's size w; size: cells xyz, w the
  // comfortable draft's sine, negative while the labels are stale); up to
  // twelve pieces' pulls, xyz after xyz in nine rows; their colours are
  // constants (MATRIX_PALETTE). Packed: eleven rows, as every row counts
  // against what a card gives (ROOMY_UNIFORMS).
  uniform highp sampler3D matrixGrid;
  uniform vec4 matrixFrame;
  uniform vec4 matrixSize;
  uniform vec4 matrixPulls[9];
  // The pulls the labels were worked out for, packed as matrixPulls; and whether a pull has been turned since (x: 1), with how many pieces there are (y).
  uniform vec4 matrixPulls0[9];
  uniform vec2 matrixTurn;
  uniform float matrixSolo;
#ifdef SOFT_TINT
  // A soft selection's gradient (soft-tint.ts): what is chosen as stretches in the world (xyz; softA's w the weight
  // each moves by), and softLook: how many, the reach, the falloff, and how strong the tint is.
  uniform vec4 softA[${SOFT_STRETCHES}];
  uniform vec4 softB[${SOFT_STRETCHES}];
  uniform vec4 softLook;
  // Where the reach goes along a cage (softLook.y at -2): how far out the clay lies is in matrixGrid (Matrix and a tint are never
  // on together), and softA's first three take a place to it. Where shapes are moved whole (softLook.y at -1): how much of the move each takes.
  uniform float softOwn[SHAPES];
  /** The falloff at a share of the reach. */
  float softFall(float t) { return softLook.z < 0.5 ? 1.0 - t * t * t * (10.0 - 15.0 * t + 6.0 * t * t) : softLook.z < 1.5 ? 1.0 - t : softLook.z < 2.5 ? (1.0 - t) * (1.0 - t) : sqrt(1.0 - t * t); }
#endif
  uniform vec3 matrixShade; // (x: how much of the form's shading; y: the canvas's pixels to each pixel drawn, for the stripes and dots; z: 1 for the Thermal look of the piece that is out.)
  uniform vec4 matrixLive[${MATRIX_LIVE_POINTS}];
  uniform int matrixLiveCount;
  uniform int matrixLivePiece;
  // Converted meshes (kind 6; their first size the slot): each slot's near
  // and far textures (PreviewVolume), where their first texels are (xyz)
  // and their spacing (w), their texel counts (xyz), and the band, the value
  // past which the far texture answers, and the cap (xyz), and 1 where the
  // group's surface can lie that far out (w: PreviewGroup volumeWide).
  // Uniforms of their own, not arrays a slot indexes (volumeDistances).
#ifdef ${LARGE}
  // (Or, in the larger programs, one texture for every slot's far texels, its size, and the middle of each slot's first texel in it.)
  uniform highp sampler3D volumeFars;
  uniform vec3 volumeFarsSize;
#endif
${slotsGLSL(slot => `  uniform highp sampler3D volumeNear${slot};
${bySlotRoom(slot, `  uniform vec3 volumeFarPlace${slot};`, `  uniform highp sampler3D volumeFar${slot};`)}
  uniform vec4 volumeNearFrame${slot};
  uniform vec4 volumeNearCounts${slot};
  uniform vec4 volumeFarFrame${slot};
  uniform vec4 volumeFarCounts${slot};
  uniform vec4 volumeRange${slot};`)}

  // Bent shapes (sdf-warp.ts), in the WARPED variant only (a group with no
  // deformer compiles and runs without them): their deformers, each stack's
  // warp texture over its box (the rest point less the point, a first
  // guess), how many stacks, whether they bend the finished surface, and
  // the longest step.
#ifdef WARPED
${deformerUniforms}
  uniform highp sampler3D warp0;
  uniform highp sampler3D warp1;
  uniform vec3 warpMin[WARPS];
  uniform vec3 warpMax[WARPS];
  uniform int warpCount;
  uniform float warpWhole;
  uniform float stepCap;
  // A Newton step this small (squared) lands; how far a guess's value can
  // be off (a little over a texel).
  uniform float warpTolerance;
  uniform float warpMargin;
#endif
  // Mirrors above the group, outermost first (PreviewSource mirrors).
  #define MIRRORS ${PREVIEW_MIRRORS}
  uniform int mirrorCount;
  uniform mat4 mirrorInverses[MIRRORS];
  uniform mat4 mirrorFrames[MIRRORS];
  varying vec3 vWorld;

  // rust/src/sdf.rs cone_distance.
  float coneDistance(vec3 p, float bottom, float top, float halfHeight) {
    vec2 q = vec2(length(p.xz), p.y);
    vec2 ca = vec2(q.x - min(q.x, q.y < 0.0 ? bottom : top), abs(q.y) - halfHeight);
    vec2 k = vec2(top - bottom, 2.0 * halfHeight);
    float t = clamp(((top - q.x) * k.x + (halfHeight - q.y) * k.y) / dot(k, k), 0.0, 1.0);
    vec2 cb = vec2(q.x - top + k.x * t, q.y - halfHeight + k.y * t);
    float s = cb.x < 0.0 && ca.y < 0.0 ? -1.0 : 1.0;
    return s * sqrt(min(dot(ca, ca), dot(cb, cb)));
  }

  vec2 contourPoint(int index) {
    return texelFetch(contour, ivec2(index % ${CONTOUR_WIDTH}, index / ${CONTOUR_WIDTH}), 0).xy;
  }

  // rust/src/sdf.rs polygon_distance.
  float polygonDistance(vec2 point, int offset, int count) {
    float distance = 1e20;
    bool inside = false;
    for (int i = 0; i < ${PREVIEW_CONTOUR}; i++) {
      if (i >= count) break;
      vec2 a = contourPoint(offset + i), b = contourPoint(offset + (i + 1 == count ? 0 : i + 1));
      vec2 edge = b - a, relative = point - a;
      float squared = dot(edge, edge);
      float t = squared > 0.0 ? clamp(dot(relative, edge) / squared, 0.0, 1.0) : 0.0;
      distance = min(distance, length(relative - edge * t));
      if ((a.y > point.y) != (b.y > point.y) && point.x < a.x + (point.y - a.y) * edge.x / edge.y) inside = !inside;
    }
    return inside ? -distance : distance;
  }

  // rust/src/sdf.rs extrude.
  float extrude(float distance, float height) {
    return length(vec2(max(distance, 0.0), max(height, 0.0))) + min(max(distance, height), 0.0);
  }

  // A converted mesh's distance, from its slot's textures (volumeDistances).
${volumeDistances(crisp, wide, !run)}

#ifdef WARPED
${deformerFunctions}

  // Each stack's rest point for the point field() samples (xyz) and how
  // much its bend shrinks space there at most (w): the warp's first guess,
  // then exact Newton steps from it until one is tiny, a step that lands no
  // nearer halved (where a bend squeezes space hard, the guess is rougher
  // and plain steps can swing past). Mostly one step does it.
  vec4 warped[WARPS];
  // The warp's guess alone: its rest point and stretch, from its texture.
  vec4 warpGuess(int s, vec3 p) {
    vec3 at = (p - warpMin[s]) / (warpMax[s] - warpMin[s]);
    vec4 guess = s == 0 ? textureLod(warp0, at, 0.0) : textureLod(warp1, at, 0.0);
    return vec4(p + guess.xyz, max(guess.w, 0.05));
  }
#ifdef FLOWS
  // Stack s's rest point for p, near enough for Newton's steps to land it: each step of each Field undone in turn, from
  // the last, by putting its own displacement back (which takes a few of Newton's steps, each being
  // short). For a stack with a Field that flows and no lattice: ahead of a long pull space is squeezed so hard that
  // what lies between the warp's texels is no guess at all. Any other stack keeps the warp's guess, q.
  vec3 warpBack(int s, vec3 p, vec3 q, out bool flows) {
#ifdef MANY
    flows = false;
    int held = int(stackSize[s] + 0.5);
    for (int k = 0; k < held; k++) {
      vec4 data = deformerData[int(stackAt(s, k) + 0.5)];
#else
    vec4 order = stacks[s];
    flows = false;
    for (int k = 0; k < 4; k++) if (order[k] > -0.5) {
      vec4 data = deformerData[int(order[k] + 0.5)];
#endif
      if (data.x < 0.5) { flows = false; return q; }
      if (data.w > 1.5) flows = true;
    }
    if (!flows) return q;
#ifdef MANY
    for (int k = held - 1; k >= 0; k--) {
      int d = int(stackAt(s, k) + 0.5);
#else
    for (int k = 3; k >= 0; k--) if (order[k] > -0.5) {
      int d = int(order[k] + 0.5);
#endif
      vec4 data = deformerData[d];
      vec3 u = (deformerInverse[d] * vec4(p, 1.0)).xyz;
      for (int part = int(data.w + 0.5) - 1; part >= 0; part--) {
        mat4 change = float(part) > data.w - 1.5 ? deformerLast[d] : deformerTransform[d];
        vec3 gone = deformerTransform[d][3].xyz * (data.z * float(part)), to = u - gone, y = to;
        // (A step maps its ball onto itself: outside, nothing moved. Within, Newton's method on the one step.)
        if (dot(to, to) < data.y * data.y) for (int i = 0; i < 5; i++) {
          float away = length(y), t = min(away / data.y, 1.0);
          float w = (1.0 - t * t * t * (10.0 + t * (-15.0 + 6.0 * t))) * data.z;
          vec3 moves = (change * vec4(y, 1.0)).xyz - y, off = y + w * moves - to;
          if (dot(off, off) < 1e-12 * data.y * data.y) break;
          vec3 fall = away > 1e-9 * data.y ? y * (-30.0 * t * t * (1.0 - t) * (1.0 - t) * data.z / (data.y * away)) : vec3(0.0);
          y -= inverse(mat3(1.0) + w * (mat3(change) - mat3(1.0)) + outerProduct(moves, fall)) * off;
        }
        u = gone + y;
      }
      p = (deformerFrame[d] * vec4(u, 1.0)).xyz;
    }
    return p;
  }
#endif
  vec4 warpPoint(int s, vec3 p, vec3 q) {
#ifdef FLOWS
    bool flows;
    q = warpBack(s, p, q, flows);
#endif
    // One forward map per pass (one copy of it in the shader): each pass
    // tries x, keeps it if it lands nearer (or was a halved step), and
    // picks the next point to try.
    vec3 x = q, step = vec3(0.0), miss = vec3(0.0);
    mat3 jacobian = mat3(1.0);
    bool first = true, halved = false;
    for (int k = 0; k < 16; k++) {
      mat3 local;
      vec3 again = stackMove(s, x, local) - p;
      if (first || halved || dot(again, again) < dot(miss, miss)) {
        q = x; miss = again; jacobian = local; halved = false; first = false;
        if (abs(determinant(jacobian)) <= 1e-12) break;
        step = inverse(jacobian) * miss; x = q - step;
        // A step this small leaves far less than itself (Newton's error
        // squares each step): take it without trying it.
        if (dot(step, step) < warpTolerance) { q = x; break; }
      } else { step *= 0.5; x = q - step; halved = true; }
    }
#ifdef FLOWS
    // (Along a long pull the least stretch is a few hundredths of the most: read off the inverse, whose greatest it is,
    // as leastStretch squares it, and a float has not the digits.)
    if (flows && abs(determinant(jacobian)) > 1e-12) return vec4(q, max(1.0 / mostStretch(inverse(jacobian)), 0.005));
#endif
    return vec4(q, max(leastStretch(jacobian), 0.05));
  }
#ifdef FLOWS
  // How long a step a ray may take from p. All that a Field which flows moves stays within the tube its ball sweeps
  // (field.ts fieldSteps); outside it space is as it was, and the form's distance there knows nothing of what was
  // pulled into the tube: a ray goes no farther than to the tube, and within it by a tenth of the ball at a time.
  // (swept: p is in such a tube. Distances there are told far too short where space is squeezed, so an occlusion or
  // shadow ray in one is stopped by the form itself, not by coming near it: a shallow valley drew a black slit.)
  vec3 fold(vec3 p);
  float warpRoom(vec3 p, out bool swept) {
    // (A mirror's other side is this side's reflection, as field() has it.)
    p = fold(p);
    float room = stepCap;
    swept = false;
    for (int d = 0; d < DEFORMERS; d++) if (deformerData[d].x > 0.5 && deformerData[d].w > 1.5) {
      vec3 u = (deformerInverse[d] * vec4(p, 1.0)).xyz, along = deformerTransform[d][3].xyz * deformerData[d].z * (deformerData[d].w - 1.0);
      float away = length(u - along * clamp(dot(u, along) / max(dot(along, along), 1e-20), 0.0, 1.0)) - deformerData[d].y;
      mat3 frame = mat3(deformerFrame[d]);
      if (away < 0.0) swept = true;
      room = min(room, (max(away, 0.0) + 0.1 * deformerData[d].y) * min(length(frame[0]), min(length(frame[1]), length(frame[2]))));
    }
    return room;
  }
  float warpRoom(vec3 p) { bool swept; return warpRoom(p, swept); }
  // By how much the last field() scaled its distance, whose nearest shape it told as its owner.
  float squeezed(float owner) {
    int warp = warpWhole > 0.5 ? 0 : int(extras[int(owner + 0.5)].z / 4.0 + 0.125) - 1;
    return warp < 0 ? 1.0 : max(warped[warp].w, 1e-4);
  }
#endif
#endif

  // rust/src/sdf.rs Primitive::distance; a bent shape's at its rest point
  // (bending the finished surface, the whole group's value is scaled instead).
  // Shape i's own space at a world point (where its bend takes the point,
  // if it is bent), and how much the bend shrinks space there (1 unbent).
  vec3 shapePoint(int i, vec3 world, out float stretch) {
    stretch = 1.0;
#ifdef WARPED
    int warp = int(extras[i].z / 4.0 + 0.125) - 1;
    if (warp >= 0) { world = warped[warp].xyz; if (warpWhole < 0.5) stretch = warped[warp].w; }
#endif
    vec4 w = vec4(world, 1.0);
    return vec3(dot(inverseRows[3 * i], w), dot(inverseRows[3 * i + 1], w), dot(inverseRows[3 * i + 2], w));
  }
  // Each kind's distance in shape i's own space.
  // src/sdf-primitives.ts ellipsoidCubic and ellipsoidEvaluator, operation
  // for operation: the distance to the ellipsoid with semi-axes e, never
  // above the true one in size.
  float ellipsoidCubic(float P, float D, float k) {
    k = max(k, 1e-30);
    float A = D - k, ik = 1.0 / k;
    float s2 = sqrt(sqrt(P * ik)), s3 = sqrt(s2), s4 = sqrt(s3);
    float x = max(-A * ik, 0.0) + s2 * max(s3, s4);
    if (A > 1e-12) x = min(x, sqrt(P / A));
    float f11 = 2.0 * D + k;
    if (f11 > 1e-12) x = min(x, 1.0 + (P - D) / f11);
    x = min(x, 1e15);
    float xi = k * x, e = A + xi;
    float f = xi * xi * e - P * k * k, f1 = xi * (2.0 * e + xi), f2 = 2.0 * e + 4.0 * xi, f1f1 = f1 * f1;
    return (xi - 2.0 * f * f1 / max(max(2.0 * f1f1 - f * f2, f1f1), 1e-37)) * ik;
  }
  float ellipsoidDistance(vec3 p, vec3 e) {
    float m = min(e.x, min(e.y, e.z)), m2 = m * m;
    vec3 delta = (e - m) * (e + m), ie = 1.0 / e;
    float dmax = max(delta.x, max(delta.y, delta.z));
    p = abs(p);
    vec3 z = p * ie, v = z * ie, g = e * p;
    float S0 = dot(z, z), T0 = dot(v, v), k0 = sqrt(S0);
    bool inside = S0 < 1.0;
    vec3 b = g - delta;
    float lo = max(max(b.x, b.y), max(b.z, 1e-10 * m2)), hi = m2;
    if (!inside) { lo = max(lo, m2); hi = g.x + g.y + g.z; }
    hi = max(hi, lo);
    float u = min(max(m2 + max(S0 / max(T0, 1e-30), m2) * (k0 - 1.0), lo), hi);
    vec3 r;
    float S, T;
    for (int n = 0; n < 3; n++) {
      r = 1.0 / (u + delta);
      vec3 w = g * r, s = w * w, t = s * r;
      S = s.x + s.y + s.z;
      T = t.x + t.y + t.z;
      if (n == 2) break;
      float step_ = max(S / max(T, 1e-30), u) * (sqrt(S) - 1.0);
      vec3 o = min(6.0 * max(step_, 0.0) * r, 1.0), f = 1.0 - o;
      float P = dot(o, s), Tn = dot(o, t), Rf = dot(f, s), Tf = dot(f, t);
      float vk = min(max(P / max(Tn, 1e-30), u), u + dmax);
      u = min(max(max(u + (ellipsoidCubic(P, 1.0 - Rf, 2.0 * Tf * vk) - 1.0) * vk, u + step_), lo), hi);
    }
    float over = max(S - 1.0, 0.0);
    float q = (u - m2) * (dot(p * p, r) - 1.0) + over * over / (4.0 * max(T, 1e-30));
    float d = max(sqrt(max(q, 0.0)), abs(k0 - 1.0) * m);
    return inside ? -d : d;
  }
  // (A ball scaled unevenly is an ellipsoid in a rigid frame: its bevel's
  // place says so, its semi-axes in its three sizes.)
  float sphereDistance(int i, vec3 p) { return extras[i].x > 0.5 ? ellipsoidDistance(p, sizes[i].yzw) : length(p) - sizes[i].x; }
  float boxDistance(int i, vec3 p) {
    vec4 s = sizes[i];
    float b = min(extras[i].x, min(s.y, min(s.z, s.w)) * 0.49);
    vec3 q = abs(p) - vec3(s.y, s.z, s.w) * 0.5 + b;
    return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - b;
  }
  float coneShapeDistance(int i, vec3 p) {
    vec4 s = sizes[i], r = radii[i];
    float sweep = extras[i].y, b = min(min(extras[i].x, s.z * 0.49), max(r.x, r.y) * 0.49);
    float d = coneDistance(p, max(r.x - b, 0.0), max(r.y - b, 0.0), s.z * 0.5 - b) - b;
    if (sweep < TAU - 1e-5) {
      float half_ = sweep * 0.5;
      d = max(d, -sin(half_) * p.x + cos(half_) * abs(p.z));
    }
    return d;
  }
  float torusDistance(int i, vec3 p) {
    vec4 r = radii[i];
    float angle = min(abs(atan(p.z, p.x)), extras[i].y * 0.5);
    vec3 q = vec3(p.x - r.z * cos(angle), p.y, abs(p.z) - r.z * sin(angle));
    return length(q) - r.w;
  }
  float polygonShapeDistance(int i, vec3 p) {
    vec4 s = sizes[i], r = radii[i];
    float b = min(extras[i].x, s.z * 0.49);
    return extrude(polygonDistance(p.xz, int(r.x + 0.5), int(r.y + 0.5)) + b, abs(p.y) - s.z * 0.5 + b) - b;
  }
  // Shortcuts a group's own code takes (PreviewGroup shortcuts), at a world
  // point, scaled: a sphere moved, turned and scaled alike (radii its world
  // centre and radius) is as far as from its centre less its radius; a box
  // one face decides over all the drawn region (radii that face's plane,
  // boxPlane) is as far as from that plane.
  float sphereAt(int i, vec3 world) { return length(world - radii[i].xyz) - radii[i].w; }
  float planeAt(int i, vec3 world) { return dot(radii[i].xyz, world) + radii[i].w; }
  // rust/src/sdf.rs smooth_min, and whether the earlier value wins.
  vec2 smoothMin(float a, float b, float k) {
    if (k <= 0.0 || abs(a - b) >= k) return a <= b ? vec2(a, 1.0) : vec2(b, 0.0);
    float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    return vec2(b + (a - b) * h - k * h * (1.0 - h), h >= 0.5 ? 1.0 : 0.0);
  }

  // rust/src/sdf.rs round_max: the larger of a and b, its corner rounded to r.
  float roundMax(float a, float b, float r) {
    if (a <= -r || b <= -r) return max(a, b);
    return length(vec2(a + r, b + r)) - r;
  }

  // rust/src/sdf.rs cut_value: a cut, rounded in a group with a rim.
  float cutValue(float value, float other, float k, float rim) {
    return rim > 0.0 && k > 0.0 ? roundMax(value, other, min(k, rim)) : -smoothMin(-value, -other, k).x;
  }

${run ?? INTERPRETER}
  // Each mirror keeps its +X side and reflects it: a point on the other
  // side samples the field at its reflection.
  vec3 fold(vec3 p) {
    for (int m = 0; m < MIRRORS; m++) {
      if (m >= mirrorCount) break;
      vec3 q = (mirrorInverses[m] * vec4(p, 1.0)).xyz;
      if (q.x < 0.0) p = (mirrorFrames[m] * vec4(-q.x, q.y, q.z, 1.0)).xyz;
    }
    return p;
  }

  vec2 field(vec3 p) {
    p = fold(p);
#ifdef WARPED
    // The warps' guesses first: far from the surface they decide, less what
    // they can be off by (a texel or so); near it, Newton's method lands
    // them and the program runs again. Most samples are far.
    for (int s = 0; s < WARPS; s++) if (s < warpCount) warped[s] = warpGuess(s, p);
    vec2 result = vec2(1.0, 0.0);
    for (int pass = 0; pass < 2; pass++) {
      result = runProgram(p);
      if (pass == 1) break;
      if (result.x > 2.0 * warpMargin) { result.x -= warpMargin; break; }
      for (int s = 0; s < WARPS; s++) if (s < warpCount) warped[s] = warpPoint(s, p, warped[s].xyz);
    }
    return result;
#else
    return runProgram(p);
#endif
  }

  // The four places about a point that a slope is read at: the samples there,
  // each times its place, add up to four times h times the field's gradient,
  // h away. Read in a loop: one copy of the field in the shader, not four.
  vec3 corner(int k) { return k == 0 ? vec3(1.0, -1.0, -1.0) : k == 1 ? vec3(-1.0, -1.0, 1.0) : k == 2 ? vec3(-1.0, 1.0, -1.0) : vec3(1.0); }

  // The gradient a surface is shaded by. A converted mesh's field is read
  // with a step about its voxel's size (normalStep: its own gradient, from
  // texels joined in straight lines, is faceted voxel by voxel), and that
  // step rounds every crisp edge a cutter leaves on it by as much: a flat
  // cut face came out bevelled a voxel wide along its edges, a hollow's cut
  // rim half round. So where the broad step's samples do not lie on the
  // field as the pixel-sized step finds it at the point (they are off by a
  // share of the step: across an edge, another shape's field), the fine
  // gradient is the surface's. The same loop reads both: one more copy of
  // the field in the shader, not two. The broad samples come first, and say
  // whether the fine ones are wanted at all (below).
  vec3 surfaceGradient(vec3 p, float fine, float h, float at) {
    bool both = h > 1.5 * fine;
    vec3 sharp = vec3(0.0), broad = vec3(0.0);
    vec4 wide = vec4(0.0);
    for (int k = 0; k < 8; k++) {
      int c = k < 4 ? k : k - 4;
      vec3 e = corner(c);
      float f = field(p + e * (k < 4 ? h : fine)).x;
      if (k < 4) {
        broad += e * f; wide[c] = f;
        if (k == 3) {
          broad /= 4.0 * h;
          if (!both) return broad;
          // The broad samples' mean is the point's own value on a field that
          // is straight across them. Each sample's distance from the field as
          // the fine step finds it sums to four times the difference, and
          // across an edge they all lie to one side: so within a fortieth of
          // the step, none is off by the tenth where the fine gradient begins
          // to be taken, and the four fine samples are not read. (Most
          // of a surface: its shading costs four readings there, not eight.)
          if (abs(0.25 * (wide.x + wide.y + wide.z + wide.w) - at) <= 0.025 * h * length(broad)) return broad;
        }
      } else sharp += e * f;
    }
    sharp /= 4.0 * fine;
    float off = 0.0;
    for (int c = 0; c < 4; c++) off = max(off, abs(wide[c] - at - dot(sharp, corner(c)) * h));
    return mix(broad, sharp, smoothstep(0.1, 0.3, off / (h * max(length(sharp), 1e-6))));
  }${smooth ? shadedGradientGLSL(smooth, crisp) : ''}${run ? '' : `
#ifdef LIT${litSlopeGLSL('told', 0)}
#endif`}

  // surface-analysis.ts's colour for a surface whose normal meets the pull
  // at a (their dot product), the colours' borders a pixel wide: width is
  // how much a changes from one pixel to the next. Where that is not a
  // number (beside a pixel that drew nothing) the border is sharp, and it is
  // held to a tenth, so a crease's jump blends no wider than its own pixel.
  vec3 zone(float a, float width) {
    float w = width > ${ANALYSIS_DOT_EPSILON} ? min(width, 0.1) : ${ANALYSIS_DOT_EPSILON};
    if (analysis == 1) {
      // Signed draft: toward the pull, against it, or near zero between.
      float toward = clamp((a - threshold - ${ANALYSIS_DOT_EPSILON}) / w + 0.5, 0.0, 1.0);
      float against = clamp((-a - threshold - ${ANALYSIS_DOT_EPSILON}) / w + 0.5, 0.0, 1.0);
      return mix(mix(zones[2], zones[0], toward), zones[1], against);
    }
    // Overhang: upward or vertical, downward, and past the critical angle an
    // overhang, deeper toward a horizontal underside.
    float down = -a;
    float downward = clamp((down - ${ANALYSIS_DOT_EPSILON}) / w + 0.5, 0.0, 1.0);
    float over = clamp((down - threshold - ${ANALYSIS_DOT_EPSILON}) / w + 0.5, 0.0, 1.0);
    float severity = clamp((down - threshold) / max(1.0 - threshold, 0.000001), 0.0, 1.0);
    return mix(mix(zones[3], zones[2], downward), mix(zones[1], zones[4], severity), over);
  }

  // Matrix's colour where a ray meets the surface: the piece that releases
  // it, amber where its draft is low (from this pixel's own normal), and
  // drawn over in the pixel's own pattern where the two blocks do not
  // release it: dots tolerated, stripes trapped, a fine stipple unresolved.
  // A dark line where two pieces meet. One texture read a pixel (and the
  // neighbours' in the cells along that line); paler while the labels wait
  // for an update.
  const vec3 MATRIX_PALETTE[12] = vec3[12](${MATRIX_PALETTE.map(hex => { const c = new THREE.Color(hex); return `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`; }).join(', ')});
  float matrixPullPart(int f) {
    vec4 v = matrixPulls[f >> 2];
    int c = f & 3;
    return c == 0 ? v.x : c == 1 ? v.y : c == 2 ? v.z : v.w;
  }
  vec3 matrixPull(int piece) { return vec3(matrixPullPart(piece * 3), matrixPullPart(piece * 3 + 1), matrixPullPart(piece * 3 + 2)); }
  float matrixPull0Part(int f) {
    vec4 v = matrixPulls0[f >> 2];
    int c = f & 3;
    return c == 0 ? v.x : c == 1 ? v.y : c == 2 ? v.z : v.w;
  }
  vec3 matrixPull0(int piece) { return vec3(matrixPull0Part(piece * 3), matrixPull0Part(piece * 3 + 1), matrixPull0Part(piece * 3 + 2)); }
  // While a pull is turned, before the check has answered for it (the owner's wish of 22 November 2026: what is seen
  // while adjusting is what is got): how far a surface with this normal, which the check gave to \`own\`, is from
  // going to \`other\` as the pulls now stand. Below nought it goes. The measure is the pair's difference in draft
  // now, against what it was when the check answered: where the check gave the surface to \`own\` although \`other\`
  // had the better draft (a border evened, an island tidied), it stays until \`own\` is worse off than it was. So
  // with no pull turned nothing moves, and a border slides from where the check left it as a pull is turned.
  // But where the check gave it to \`own\` although \`other\` had clearly the better draft, it knew something a pixel
  // cannot (\`other\` is blocked there further along its pull, the surface is painted or lies behind a drawn seam):
  // such surface stays, whatever the pulls do, until the check answers again.
  // (\`ownWas\`, \`ownNow\`: the surface's draft by \`own\`'s pull when the check answered, and now.)
  float matrixKeeps(vec3 normal, float ownWas, float ownNow, int other) {
    float was = ownWas - dot(normal, matrixPull0(other));
    if (was < -0.03) return 1.0;
    return ownNow - dot(normal, matrixPull(other)) - min(0.0, was) + 0.004;
  }
  // The plain way to tell which piece a point near a border is in (pieces() uses it only where the smooth way
  // cannot be told, and to name the piece across a smooth border): the eight cells round the point say it, each
  // weighing as it is near. \`skip\`: a piece left out of the count (-1: none). \`inside\`: how far into its
  // piece the point is, in cells (0 on the border; at most a half). The line is drawn from that.
  int matrixBlend(vec3 at, int own, int skip, out float inside) {
    vec3 g = at - 0.5, low = floor(g), f = g - low;
    ivec3 base = ivec3(low), last = ivec3(matrixSize.xyz) - 1;
    int ids[8]; float weights[8];
    for (int n = 0; n < 8; n++) {
      ivec3 o = ivec3(n & 1, (n >> 1) & 1, (n >> 2) & 1);
      int label = int(texelFetch(matrixGrid, clamp(base + o, ivec3(0), last), 0).r * 255.0 + 0.5);
      vec3 t = mix(1.0 - f, f, vec3(o));
      ids[n] = label == 255 ? -1 : label & 15; weights[n] = t.x * t.y * t.z;
    }
    float best = 0.0, second = 0.0;
    int piece = own;
    bool found = false;
    for (int n = 0; n < 8; n++) {
      if (ids[n] < 0 || ids[n] == skip || (found && ids[n] == piece)) continue;
      float total = 0.0;
      for (int m = 0; m < 8; m++) if (ids[m] == ids[n]) total += weights[m];
      if (total > best) { second = best; best = total; piece = ids[n]; found = true; }
      else if (total > second) second = total;
    }
    inside = found ? (best - second) / max(best + second, 1e-4) * 0.5 : 8.0;
    return piece;
  }
  // The check's marks (its stripes and dots) are measured in the canvas's pixels, and a moving frame may be drawn at
  // fewer. How much of a pixel drawn (its middle at x, across wide, in the canvas's pixels) lies on bands size
  // wide that begin every period: all of it or none at rest, where a pixel drawn is one of the canvas's, so the
  // marks there are exactly the hard-edged ones they always were; a share of it while moving. Summed over the
  // pixels drawn that is the bands' own share of the surface at every resolution, so no step changes a mark's tone
  // (hard edges did: dots of a quarter of the surface at half resolution, of a sixteenth at rest).
  float matrixBand(float x, float across, float period, float size) {
    float lo = mod(x - 0.5 * across, period), hi = lo + across;
    return (max(min(hi, size) - lo, 0.0) + max(min(hi, period + size) - period, 0.0)) / across;
  }
  // The dark line where two pieces meet: full on the border, gone a little way into each piece.
  float matrixSeam(float inside, bool even) {
    // (No wider than the vote can tell: its measure of how far inside is at most a half. Along an evened border
    // the measure runs further, and on a grid finer than Normal's 160 a side (Detail: Fine, matrix-job.ts) the
    // line takes up to twice the cells, so that it is as wide on the form as at Normal: cells there are half the size.)
    float longest = max(matrixSize.x, max(matrixSize.y, matrixSize.z));
    float width = min(longest / 250.0, even && longest > 160.5 ? 1.0 : 0.5);
    // (Its edge fades over a screen pixel at least, so the line is not stepped by the pixels themselves.)
    float soft = max(width * 0.4, fwidth(inside));
    return 0.82 * (1.0 - smoothstep(width - soft, width + 0.5 * soft, inside));
  }
#ifdef MATRIX_HELD
  // Matrix's own look along a pull (the View panel's "Blocked surface per pixel", off until ticked). Everything
  // between MATRIX_HELD's lines is compiled only into the program a piece that is out is drawn with while that
  // tick is on (createRaymarchPreview, variantMaterial); every other program is the same without it, to the
  // letter, and nobody else pays for it.
  //
  // Whether surface that faces its piece's pull is held all the same by the form further along that pull, told at
  // the pixel: a ray from just off the surface along the pull, through this group's distances until it leaves the
  // group's box. Held (1), free (0), or not told (-1), where the labels' cells answer as before. A wrong "free"
  // wipes the check's stripes from a real undercut, so free is said only where the ray is sure; not told is
  // always safe.
  // - \`deep\` (matrixRay.y) is the check's own allowance for a shallow overlap in the scene's units, 0.3 mm
  //   (matrix-job.ts), so the ray and the check agree on a form of any size.
  // - The ray starts twice \`deep\` off its surface (\`lift\`). Further off was tried for large forms, where a
  //   ray along a wall with little draft more often runs out of readings: it passed over fins near the surface.
  // - Held where the ray is clearly in the form: deeper than \`deep\`, or under its skin for three times that far
  //   (the lip of a hole, which a ray lifted off a wall only skims).
  // - Free only where the ray leaves the group's box having never been under the form's skin, nor nearer a
  //   surface than \`near\`: lifting the ray's start off the surface moves it sideways by up to the lift, and a
  //   ray whose readings keep that far clear (less \`deep\`) says the pixel's own path runs no deeper than the
  //   check lets pass. So a small shelf over a wall with little draft is not called free.
  // - Not told otherwise: under the skin but not held (a fin too thin to be sure of), a pass too close to call,
  //   readings run out (a long graze), a ray along its own wall with little draft that could not get out of the
  //   box in the readings it has (given up at once: below), or deep in the form at its very start.
  // - All of it holds only while the distances read are never further than the surface truly is: what the ray
  //   is given, divided by \`lipschitz\`, must not exceed the true distance (the display's own march rests on the
  //   same). Where it does (a bound set too low, a converted mesh drawn from a coarser or another grid than the
  //   check read) a step can pass over surface unseen and the ray say free of it: so the page lets the ray
  //   decide only where it reads the check's own form (matrixRayWhole).
  // - The least it sees: close along a surface the steps are their own (\`creep\`), the only ones not known to be
  //   clear, and none is longer than twice \`deep\`; the first reading is at the ray's very start, so nothing is
  //   taken on trust there (a start taken to be clear passed over fins lying close over the surface). So a wall
  //   or fin thicker than twice \`deep\` along the pull (0.6 mm) is never passed over; a thinner one may be, and
  //   then reads free: the cells still mark what the check found.
  // - The other steps are the main march's: each as long as the reading says is clear, and nearly twice that
  //   (1.9) where the next reading's sphere still meets this one's; plain again while nearing a surface one of
  //   them overshot.
  // Cost: at most ${MATRIX_HELD_STEPS} readings of the distances (on a converted mesh each is up to two texture reads), for
  // the pixels of the piece that is out that face its pull and whose cell the answer could change; none for any
  // other pixel. Measured with the march's twin (scripts/matrix-held.test.mjs), each form's box a few pixels
  // past it:
  // - Forms with features across the pull (balls with holes, blends, overhangs, fins, a mushroom, a ledge in a
  //   corner), their distances true: 200 mm across, about 7 readings a pixel (6 where the ray goes free, 11 where
  //   it is held or not told) and 3 pixels in a hundred not told; 600 mm across, about 8, and 6 in a hundred: the
  //   allowance is a smaller share of the form, and more rays along surfaces with little draft cannot get out.
  // - Such forms read with a bound over 1 (a converted mesh's band, a rounded cut): about 8 readings and 13 in a
  //   hundred not told at 200 mm, 9 and 19 at 600 mm. Every step is that much shorter.
  // - Upright pots pulled along their axis, whose walls run along the pull: a straight cylinder 80 x 200 mm,
  //   under 3 readings a pixel; a bottle, 4; three pixels in four not told on both (the walls: two readings
  //   each, then given up). A bare wall 90 mm tall leaning 2 degrees: 7 readings, 56 in a hundred not told; one
  //   300 mm tall leaning 5 degrees: 7, and 58. Before a ray gave up these four cost 14 to 18 readings a pixel,
  //   all ${MATRIX_HELD_STEPS} for each not told. What giving up costs: a shelf over a wall with little draft, further up it
  //   than a few readings reach, was told held where it lay within ${MATRIX_HELD_STEPS} readings; now the cells mark it.
  // Giving up at 16 readings for every ray was tried: 2% of the readings saved and 2% of the answers lost. The
  // reading at the start is one of the 7: without it the average was 6, and fins up to 0.9 mm thick lying within
  // half a millimetre of the surface read free. Free said early for a wall leaning well away whose readings grow
  // steadily was considered and left out: readings tell what is near, not what waits further up the pull.
  // A line-for-line twin in JavaScript is kept honest by that test: change the two together.
  // (matrixRay: how the ray's answer is used (x): 1 it decides; 2 it only adds stripes to the cells' answer, where
  // the form is drawn as several groups and a ray sees its own group alone. And \`deep\` (y).)
  uniform vec2 matrixRay;
  // (How far over the surface the pixel's own ray stopped, which main() says: the ray starts from the surface itself.)
  float matrixAbove = 0.0;
  float matrixHeld(vec3 point, vec3 normal, vec3 along, float facing) {
    float deep = matrixRay.y, lift = 2.0 * deep, least = 1.5 * deep;
    vec3 origin = point + normal * (lift - matrixAbove);
    // Where the ray is out: past the group's box grown by the lift on every side, so that a start lifted off
    // surface at the box's very side is still within it (the box is the shapes' bounds and a few pixels, less than
    // the lift once the view is close: a start outside it left at once, free, having looked at nothing). Along an
    // axis the pull does not move on, it never leaves (\`still\`).
    vec3 still = vec3(equal(along, vec3(0.0))), a = (boxMin - lift - origin) / (along + still), b = (boxMax + lift - origin) / (along + still), hi = max(a, b) + still * 1e30;
    float leave = min(min(hi.x, hi.y), hi.z), last = 0.0, stepped = 0.0, t = 0.0, through = 0.0, creep = least, slope = facing;
    float near = max(lift * sqrt(max(1.0 - facing * facing, 0.0)) - deep, 0.0);
    // longer: the step just taken was a longer one; again: longer steps may be taken (not while nearing a surface
    // that one of them has just overshot); doubt: the ray has been under the skin or too near a surface to say free.
    bool longer = false, again = true, doubt = false;
    for (int i = 0; i < ${MATRIX_HELD_STEPS}; i++) {
      float d = field(origin + along * t).x / lipschitz;
      // (Deep in the form at its very start: the point is not on the surface the ray thinks it is. Not told.)
      if (d < -deep) return i == 0 ? -1.0 : 1.0;
      if (d < near) doubt = true;
      float r = abs(d);
      // A longer step stands only where this reading's sphere meets the last one's: nothing lies between them.
      // Otherwise the plain step from the last reading is taken instead.
      if (longer && last + r < stepped) { t += last - stepped; stepped = last; longer = false; again = false; continue; }
      // (How fast the readings grow along the ray, which on a flat wall is its draft, and how much faster than
      // over the step before, which is the surface curving away. At the start: the surface's own draft.)
      float rise = i == 0 ? facing : (r - last) / stepped, bend = max(rise - slope, 0.0);
      slope = rise;
      if (r > last) again = true;
      longer = again && d > deep;
      // (Close along a surface the plain steps would be too short to get anywhere: steps of their own there, half
      // as long again as the last and no longer than twice \`deep\`, which is all a ray can pass over unseen.)
      if (r < least) { stepped = creep; creep = min(1.5 * creep, 2.0 * deep); } else { stepped = longer ? 1.9 * r : r; creep = least; }
      last = r;
      // In the form, though not deep (under its skin): held once the ray has run that way for three times \`deep\`.
      if (d < -0.25 * deep) { through += stepped; if (through > 3.0 * deep) return 1.0; }
      t += stepped;
      // Out of the group's box: free, unless in doubt. (A longer step that would leave it has not stood yet: the
      // plain one instead.)
      if (t > leave) {
        if (!longer || t - stepped + last > leave) return doubt ? -1.0 : 0.0;
        t += last - stepped; stepped = last; longer = false;
      }
      // Along its own wall with little draft a ray gets nowhere: its steps are only as long as it is far from the
      // wall. So a pixel whose surface has under about 9 degrees of draft gives up, not told, as soon as its
      // readings say that the steps it has left would not take it out of the box even with nothing in the way:
      // each step 1.9 times a reading that goes on growing as it has (\`grows\`: twice the curving away seen,
      // kept up for every step left), with a tenth to spare. Not while the readings shrink: something is near,
      // and the next readings tell what. Surface with more draft is left alone: its ray soon steps far.
      if (facing < 0.15 && i > 0 && rise > -0.01) {
        float left = float(${MATRIX_HELD_STEPS - 1} - i), grows = max(rise, 0.001) + 2.0 * left * bend, q = 1.0 + 1.9 * grows;
        if (t + 0.9 * max(r, 1.1 * deep) * q * (pow(q, left) - 1.0) / grows < leave) return -1.0;
      }
    }
    return -1.0;
  }
#endif
  // The Thermal look (the owner's wish of 22 November 2026: "smoother, like Predator heat vision"): the piece that
  // is out as one unbroken run of colour by its draft at every pixel. Deep blue where the surface faces its pull
  // squarely, through cyan and green, to yellow as the draft runs low, red where it runs out, and white-hot where
  // the surface turns from the pull. (By the square root of the draft: low draft, where the run matters, has most
  // of it.) From the surface's direction alone: no reads, and it follows a pull the moment it is turned.
  vec3 matrixThermal(float draft) {
    float heat = 1.0 - sqrt(clamp(draft, 0.0, 1.0));
    vec3 colour = mix(vec3(0.04, 0.08, 0.42), vec3(0.02, 0.50, 0.86), smoothstep(0.0, 0.3, heat));
    colour = mix(colour, vec3(0.12, 0.74, 0.34), smoothstep(0.3, 0.52, heat));
    colour = mix(colour, vec3(0.98, 0.86, 0.18), smoothstep(0.52, 0.74, heat));
    colour = mix(colour, vec3(0.96, 0.26, 0.07), smoothstep(0.74, 0.98, heat));
    return mix(colour, vec3(1.0, 0.95, 0.84), 1.0 - smoothstep(-0.4, -0.02, draft));
  }
  vec3 pieces(vec3 point, vec3 normal) {
    vec3 at = (point - matrixFrame.xyz) / matrixFrame.w;
    vec3 cell = floor(at);
    vec3 colour = zones[3];
    if (all(greaterThanEqual(cell, vec3(0.0))) && all(lessThan(cell, matrixSize.xyz))) {
      int label = int(texelFetch(matrixGrid, ivec3(cell), 0).r * 255.0 + 0.5);
      if (label != 255) {
        int piece = min(label & 15, 11), state = (label >> 4) & 7;
        // Near where two pieces meet. The byte kept beside the label (matrix-job.ts, edgesOn; the second third of
        // the texture) says, blended between the cells, which side of a smooth border the point is on and how far:
        // one blended read, and the border is a smooth line. Where that cannot be told (bit 0: three pieces meeting,
        // a thin wall), the eight cells round the point say it, as before.
        float inside = 8.0;
        bool even = false;
        int beside = -1;
        if (label >= 128) {
          int edge = int(texelFetch(matrixGrid, ivec3(cell) + ivec3(0, 0, int(matrixSize.z)), 0).r * 255.0 + 0.5);
          if ((edge & 1) != 0) piece = min(matrixBlend(at, piece, -1, inside), 11);
          else {
            float deep = (matrixSize.z + clamp(at.z, 0.5, matrixSize.z - 0.5)) / (3.0 * matrixSize.z);
            float side = ((textureLod(matrixGrid, vec3(at.xy / matrixSize.xy, deep), 0.0).r * 255.0 - 1.0) / 4.0 - 32.0) / 31.0;
            // (Positive in the lower-numbered piece of the two; bit 1: this cell's piece is that one.)
            inside = abs(side) * 2.5; even = true;
            if ((side > 0.0) != ((edge & 2) != 0)) {
              // Across the smooth border, still in this piece's cell: the other piece is kept for the cell (the
              // last third of the texture), one read.
              int across = int(texelFetch(matrixGrid, ivec3(cell) + ivec3(0, 0, 2 * int(matrixSize.z)), 0).r * 255.0 + 0.5);
              if (across < 12) piece = across;
            }
          }
          // (While a pull is turned: the piece across this border, for the line's sake below. One read, or the
          // cells' vote where three pieces meet; nothing of it while no pull is turned.)
          if (matrixTurn.x > 0.5) {
            int cellOwn = min(label & 15, 11);
            if ((edge & 1) != 0) { float unused; int other = min(matrixBlend(at, piece, piece, unused), 11); if (other != piece) beside = other; }
            else if (piece != cellOwn) beside = cellOwn;
            else { int other = int(texelFetch(matrixGrid, ivec3(cell) + ivec3(0, 0, 2 * int(matrixSize.z)), 0).r * 255.0 + 0.5); if (other < 12) beside = other; }
          }
        }
        // Paint the check has not answered for yet (matrix-preview.ts): the surface within the brush's reach of the
        // strokes is the painted piece's at once, with a clean edge, and red where it turns from that piece's pull.
        bool live = false;
        for (int n = 0; n < ${MATRIX_LIVE_POINTS}; n++) {
          if (n >= matrixLiveCount) break;
          vec4 to = matrixLive[n];
          // (A negative radius: a stroke begins here, with no band from the point before.)
          vec3 from = to.w < 0.0 || n == 0 ? to.xyz : matrixLive[n - 1].xyz, along = to.xyz - from;
          vec3 off = point - from - along * clamp(dot(point - from, along) / max(dot(along, along), 1e-12), 0.0, 1.0);
          if (dot(off, off) < to.w * to.w) { live = true; break; }
        }
        if (live) {
          if (matrixLivePiece >= 0) piece = matrixLivePiece;
          state = matrixLivePiece >= 0 && dot(normal, matrixPull(piece)) < 0.0 ? 6 : 1;
          inside = 8.0;
        }
        // A pull turned since the check answered: each surface goes at once to the piece whose pull now releases it
        // better (matrixKeeps), so the border slides under the hand; the check's answer, when it lands, changes only
        // what a pixel cannot know. Arithmetic alone, and none of it while no pull is turned.
        float moved = 1.0;
        if (matrixTurn.x > 0.5 && !live) {
          int cellPiece = piece, to = piece, count = int(matrixTurn.y + 0.5);
          float least = 0.0, ownWas = dot(normal, matrixPull0(cellPiece)), ownNow = dot(normal, matrixPull(cellPiece));
          for (int q = 0; q < 12; q++) {
            if (q >= count) break;
            if (q == cellPiece) continue;
            float keeps = matrixKeeps(normal, ownWas, ownNow, q);
            if (keeps < least) { least = keeps; to = q; }
          }
          if (to != cellPiece) {
            // Gone to another piece: free surface of that piece (its heat map says the rest), with no border line
            // of the old border; the new border is drawn as a line where the margin runs out, a pixel or two wide.
            piece = to; state = 1; inside = 8.0;
            // (By how fast the margin changes from pixel to pixel, so the line is as wide on screen wherever it
            // runs; no faster than a surface turns, though: where the old border was, the pixel beside this one
            // did not come over, and the margin jumps there. That is no border now, and gets no line.)
            moved = -least / max(min(fwidth(least), 0.02) * 1.5, 1e-5);
          } else if (beside >= 0 && beside < count && beside != cellPiece && inside < 8.0) {
            // Stayed, beside the old border: where the surface across it (the piece there, and no other) has come
            // over to this piece, the old line is gone.
            if (matrixKeeps(normal, dot(normal, matrixPull0(beside)), dot(normal, matrixPull(beside)), cellPiece) < 0.0) inside = 8.0;
          }
        }
        colour = live && matrixLivePiece < 0 ? vec3(0.62, 0.64, 0.66) : MATRIX_PALETTE[piece];
        // (In the canvas's pixels: the stripes and dots keep their size on screen while a moving frame is drawn at
        // fewer, and their share of the surface: matrixBand.)
        vec2 f = gl_FragCoord.xy * matrixShade.y;
        float wide = matrixShade.y;
        // Where the surface turns from its piece's pull, that is the reason it does not release, and the heat map
        // below shows it per pixel, the same while a pull is being turned as after the check has answered. So the
        // check's own marks for such surface (trapped, unresolved, painted and trapped), which come in cells, are
        // not drawn over it: they are kept for surface that faces its pull and is held all the same, by something
        // further along the pull, which only the check can know.
        if ((state == 4 || state == 5 || state == 6) && dot(normal, matrixPull(piece)) < -0.005) state = 1;
#ifdef MATRIX_HELD
        // The piece that is out: whether the form holds this surface further along the pull is told here, at the
        // pixel (matrixHeld), so its picture follows the pull the moment it is turned and is as fine as the pixels.
        // Held: the check's stripes (or the harsh red, for paint). Free: the heat map, whatever the cell says. Not
        // told: the cell's answer stands. So it does for surface that does not face the pull, which no ray is sent
        // from, and for what the check lets pass (dots, state 3), which a ray neither stripes nor clears. The ray is
        // not sent either where its answer could change nothing (already striped, where it may only add stripes).
        float facing = dot(normal, matrixPull(piece));
        if (matrixSolo >= 0.0 && piece == int(matrixSolo + 0.5) && facing > 0.0 && state != 3 && !(matrixRay.x > 1.5 && (state == 4 || state == 6)) && !(live && matrixLivePiece < 0)) {
          float held = matrixHeld(point, normal, matrixPull(piece), facing);
          if (held > 0.5) state = state == 6 || live ? 6 : 4;
          else if (held > -0.5 && matrixRay.x < 1.5 && (state == 4 || state == 5 || state == 6)) state = 1;
        }
#endif
        // The Thermal look, for the piece that is out: its colour is the run above, and the check's marks lie
        // faintly over it (dark dots, which show on every colour of the run). Surface held further along the pull
        // leaves the run: white-hot under a faint stripe (so it is told from surface merely turned away, and without
        // colour); paint its pull cannot release keeps its harsh red.
        bool thermal = matrixShade.z > 0.5 && matrixSolo >= 0.0 && piece == int(matrixSolo + 0.5) && !(live && matrixLivePiece < 0);
        if (thermal && state != 6) {
          colour = matrixThermal(dot(normal, matrixPull(piece)));
          if (state == 4) colour = mix(vec3(1.0, 0.95, 0.84), vec3(0.80, 0.16, 0.10), 0.5 * matrixBand(f.x + f.y + 0.5, wide, 9.0, 4.0));
          else if (state == 3) colour = mix(colour, vec3(0.10, 0.08, 0.10), 0.5 * matrixBand(f.x - 2.0, wide, 7.0, 3.0) * matrixBand(f.y - 2.0, wide, 7.0, 3.0));
          else if (state == 5) colour = mix(colour, vec3(0.55), 0.3 + 0.3 * matrixBand(f.x, wide, 4.0, 1.0) * matrixBand(f.y, wide, 4.0, 1.0));
        } else {
        // Painted onto a piece whose pull cannot release it: a harsh red, so paint that asks too much of a pull is seen at once.
        // (Stripes two pixels in six, and four in nine, across the diagonal; dots three pixels square every seven,
        // and one pixel every four.)
        if (state == 6) colour = mix(vec3(0.93, 0.11, 0.09), colour, 0.12 + 0.1 * matrixBand(f.x + f.y + 0.5, wide, 6.0, 2.0));
        else if (state == 4) colour = mix(colour * 0.6, vec3(0.66, 0.28, 0.26), matrixBand(f.x + f.y + 0.5, wide, 9.0, 4.0));
        else if (state == 3) colour = mix(colour, vec3(0.86, 0.56, 0.3), matrixBand(f.x - 2.0, wide, 7.0, 3.0) * matrixBand(f.y - 2.0, wide, 7.0, 3.0));
        else if (state == 5) colour = mix(colour, vec3(0.55), 0.45 + 0.4 * matrixBand(f.x, wide, 4.0, 1.0) * matrixBand(f.y, wide, 4.0, 1.0));
        else {
          // Every piece as a heat map of its draft at every pixel: its own colour where the draft is comfortable,
          // warming to amber as the draft runs out, and red where the surface turns from its pull. From the
          // surface's direction alone, so it is smooth, costs no reads, and follows a pull the moment it is turned:
          // the check's answer then moves only the borders. What the check finds blocked further along the pull is
          // hatched as before (above).
          float draft = dot(normal, matrixPull(piece));
          colour = mix(colour, vec3(0.90, 0.70, 0.36), 0.8 * (1.0 - smoothstep(0.0, abs(matrixSize.w) * 1.5, draft)));
          colour = mix(colour, vec3(0.93, 0.11, 0.09), 0.85 * (1.0 - smoothstep(-0.035, -0.005, draft)));
        }
        }
        if (label >= 128) colour = mix(colour, vec3(0.06, 0.07, 0.09), matrixSeam(inside, even));
        // (The line of a border that has moved with a pull: on the side that came over.)
        if (moved < 1.0) colour = mix(colour, vec3(0.06, 0.07, 0.09), 0.82 * (1.0 - smoothstep(0.5, 1.0, moved)));
        // One piece singled out: the others fade to a pale ghost.
        if (matrixSolo >= 0.0 && piece != int(matrixSolo + 0.5)) colour = mix(colour, vec3(0.80, 0.80, 0.78), 0.84);
      }
    }
    return mix(colour, vec3(1.0), step(matrixSize.w, 0.0) * 0.35);
  }

  // A shape's colour where a ray meets it, as MeshMatcapMaterial shades: its
  // slot's matcap, by the normal (the field's gradient) seen from the eye.
  // The matcap is read at its finest level, by the pixel's own normal, as a
  // light shades it: its picture is smooth, and needs no filtering. A
  // footprint from the pixels beside it (derivatives) is undefined where one
  // of them drew nothing or met another surface: on a silhouette, the
  // blurred level it chose drew pixels lighter than the rim (dots along the
  // edge), and where neighbours chose different slots, a hairline.
  // (shadeAt: from the matcap's level \`lod\`, a blurred copy of the picture: its light without sharp reflections.)
  vec3 shadeAt(vec3 point, vec3 gradient, float owner, float lod) {
    vec3 normal = normalize((viewMatrix * vec4(normalize(gradient), 0.0)).xyz);
    vec3 viewDir = normalize(-(viewMatrix * vec4(point, 1.0)).xyz);
    vec3 x = normalize(vec3(viewDir.z, 0.0, -viewDir.x));
    vec3 y = cross(viewDir, x);
    // A surface seen faces the eye, or is seen edge on. Where the gradient
    // faces away (beside a crease, where the shading point lies just past
    // the rim), the matcap would read it as its mirror, facing the eye, and
    // draw it lighter than the rim: it is turned edge on.
    float facing = dot(normal, viewDir);
    if (facing < 0.0) { vec3 side = normal - facing * viewDir; normal = dot(side, side) > 1e-12 ? normalize(side) : x; }
    vec2 uv = vec2(dot(x, normal), dot(y, normal)) * 0.495 + 0.5;
    float slot = mod(extras[int(owner + 0.5)].z, 4.0);
    vec4 matcap = slot < 0.5 ? textureLod(matcap0, uv, lod) : slot < 1.5 ? textureLod(matcap1, uv, lod)
      : slot < 2.5 ? textureLod(matcap2, uv, lod) : textureLod(matcap3, uv, lod);
    vec3 color = slot < 0.5 ? colors[0] : slot < 1.5 ? colors[1] : slot < 2.5 ? colors[2] : colors[3];
    return color * matcap.rgb;
  }
  vec3 shade(vec3 point, vec3 gradient, float owner) { return shadeAt(point, gradient, owner, 0.0); }

  // How much a surface point is closed in by the shapes about it, read from
  // the distance field (world space, unlike the screen-space occlusion: it
  // sees what the view does not, and has no edge where a screen radius ends).
  // At heights along the normal, how much nearer the surfaces are than the
  // height (none of it on a lone convex shape), the nearer heights weighing
  // more (after Quilez's distance-field occlusion).
  float occlusionAt(vec3 p, vec3 n, float radius) {
    // Open all along, exactly, where the farthest height is far enough from
    // every surface: the field's slope is at most lipschitz, so each nearer
    // height is then at least its own height away (one evaluation instead
    // of five, over most of a convex shape).
    float far = field(p + n * radius).x;
    if (far >= radius * (0.8 * max(lipschitz, 1.0) + 0.2)) return 0.0;
    float closed = 0.0, weight = 1.0, total = 0.0;
    for (int i = 1; i <= 5; i++) {
      float height = radius * float(i) * 0.2;
      closed += weight * clamp(1.0 - (i == 5 ? far : field(p + n * height).x) / height, 0.0, 1.0);
      total += weight;
      weight *= 0.7;
    }
    return closed / total;
  }

  // A ray-traced occlusion pixel's surface point, from the occlusion's
  // depth (z: 0 where there is none), a pixel's footprint there, and this
  // frame's low-discrepancy numbers for it (a sequence in four dimensions,
  // turned for each pixel): its direction's (xy) and its spot's within the
  // pixel (zw). The same in every group's program, so each traces the ray
  // the pixel's own group set up.
  vec3 occlusionPoint(ivec2 cell, out float z, out float footprint) {
    ivec2 at = min(ivec2((vec2(cell) + 0.5) * aoDepthSize / aoBufferSize), ivec2(aoDepthSize) - 1);
    z = texelFetch(aoDepth, at, 0).r;
    vec2 xy = ((vec2(at) + 0.5) / aoDepthSize * 2.0 - 1.0) * aoUnproject.xy + aoUnproject.zw;
    footprint = pixel * mix(1.0, z, aoPerspective);
    return (cameraWorld * vec4(xy * mix(1.0, z, aoPerspective), -z, 1.0)).xyz;
  }
  // Each pixel's place along a Hilbert curve filling 64 by 64 pixels
  // (occlusion-pass.ts hilbertIndex): neighbours lie near each other on it.
  uint hilbertIndex(ivec2 cell) {
    int x = cell.x & 63, y = cell.y & 63, index = 0;
    for (int level = 32; level > 0; level >>= 1) {
      int rx = (x & level) > 0 ? 1 : 0, ry = (y & level) > 0 ? 1 : 0;
      index += level * level * ((3 * rx) ^ ry);
      if (ry == 0) {
        if (rx == 1) { x = 63 - x; y = 63 - y; }
        int t = x; x = y; y = t;
      }
    }
    return uint(index);
  }
  // A pixel's ray this frame: its own low-discrepancy sequence (R4: the
  // generalized golden ratio in four dimensions), each frame a step on, from
  // a start that is its place along the Hilbert curve stepped through
  // another (R5's first four), so neighbours start far apart in every
  // dimension and their errors cancel in a small filter, as blue noise's
  // do, where independent starts left clumps (a blotchy, dirty look).
  // (Different steps: with R4's, a pixel's frames would be its neighbour's,
  // one frame later, and the filter would average the same rays.) In 32-bit
  // fixed point, a turn to 2^32, so that it is exact on every graphics card
  // (a sine hash, as before, is not).
  vec4 occlusionTurn(ivec2 cell) {
    uvec4 turn = 0x80000000u + hilbertIndex(cell) * uvec4(${R5_START.join('u, ')}u)
      + uint(aoFrame + 1.0) * uvec4(${R4_STEP.join('u, ')}u);
    return vec4(turn >> 8u) * (1.0 / 16777216.0);
  }

  // Each frame's ray leaves from another spot of its occlusion pixel, so a
  // resting view's frames add up the pixel's whole surface: at a crease,
  // each face with its own normal. (Their bisector alone sees more open sky
  // than either face: a light line.)
  vec3 occlusionSpot(vec3 point, float footprint, vec4 u) {
    return point + (cameraWorld[0].xyz * (u.z - 0.5) + cameraWorld[1].xyz * (u.w - 0.5)) * footprint * aoDepthSize.y / aoBufferSize.y;
  }

  // A unit normal in two numbers (octahedral) and back.
  vec2 octahedral(vec3 n) {
    n /= abs(n.x) + abs(n.y) + abs(n.z);
    return n.z >= 0.0 ? n.xy : (1.0 - abs(n.yx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
  }
  vec3 fromOctahedral(vec2 e) {
    vec3 n = vec3(e, 1.0 - abs(e.x) - abs(e.y));
    float t = max(-n.z, 0.0);
    n.xy += vec2(n.x >= 0.0 ? -t : t, n.y >= 0.0 ? -t : t);
    return normalize(n);
  }

  // A cosine-weighted direction about a unit normal.
  vec3 cosineDirection(vec3 normal, vec2 u) {
    vec3 tangent = normalize(cross(normal, abs(normal.x) < 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0)));
    float r = sqrt(u.x), angle = 6.283185307179586 * u.y;
    return normalize(tangent * (r * cos(angle)) + cross(normal, tangent) * (r * sin(angle)) + normal * sqrt(max(0.0, 1.0 - u.x)));
  }

  // Ray-traced occlusion, step 1 (main, SETUP_PASS): a pixel of this group's
  // surface sets up its ray (the normal at its spot, octahedral; how far off
  // the spot it starts, two pixels off the surface wherever the spot lies;
  // and where its point is new to the traced occlusion, the occlusion read
  // from the field there, which the filter joins to its rays: the traced
  // occlusion grows out of what the field showed). A pixel whose rays have
  // converged (the 95% interval of their mean within ${TRACED_CONVERGED.toFixed(4)} either way,
  // after ${TRACED_MIN_RAYS}), as its carried average says (occlusion-pass.ts), is marked
  // done (-1).

  // Step 2: every pixel's ray (from step 1, in aoHistory's place) marched
  // through this group's shapes where it crosses their box within the
  // reach (aoRadius): how open the nearest hit leaves it, (t/R)^2, a near
  // surface closing it and a far one barely (MIN over the groups keeps the
  // nearest). Steps are at least a 32nd of the reach, so a ray running
  // along a surface, or down a crease, crosses it in the steps it has; a
  // step that lands inside a shape meets it there.
  void traceOcclusion() {
    ivec2 cell = ivec2(gl_FragCoord.xy);
    vec4 ray = texelFetch(aoHistory, cell, 0);
    if (ray.z <= 0.0) discard;
    float z, footprint;
    vec3 point = occlusionPoint(cell, z, footprint);
    // Farther from this group's box than the reach (and the few pixels a
    // ray starts off its point, a generous count): its rays cannot meet the
    // group. Most of the box grown by the reach covers such pixels.
    vec3 outside = max(max(boxMin - point, point - boxMax), 0.0);
    float limit = aoRadius + 16.0 * max(lipschitz, 1.0) * footprint * aoDepthSize.y / aoBufferSize.y;
    if (dot(outside, outside) > limit * limit) discard;
    vec4 u = occlusionTurn(cell);
    vec3 normal = fromOctahedral(ray.xy);
    vec3 origin = occlusionSpot(point, footprint, u) + normal * ray.z, direction = cosineDirection(normal, u.xy);
    vec3 reciprocal = 1.0 / direction, a = (boxMin - origin) * reciprocal, b = (boxMax - origin) * reciprocal, lo = min(a, b), hi = max(a, b);
    float t = max(max(max(lo.x, lo.y), lo.z), 0.0), leave = min(min(min(hi.x, hi.y), hi.z), aoRadius);
    float least = aoRadius / 32.0, epsilon = 0.5 * footprint;
    for (int i = 0; i < 33; i++) {
      if (t > leave) discard;
      float d = field(origin + direction * t).x / lipschitz;
#ifdef FLOWS
      bool swept;
      float room = warpRoom(origin + direction * t, swept);
      if (swept && d > 0.0) d = max(d, epsilon);
      d = min(d, max(room, epsilon));
#else
#ifdef WARPED
      d = min(d, max(stepCap, epsilon));
#endif
#endif
      if (d < epsilon) { float share = t / aoRadius; gl_FragColor = vec4(share * share, 0.0, 0.0, 1.0); return; }
      t += max(d, least);
    }
    discard;
  }

#ifdef SHADOW_PASS
  // What casts shadows (traceShadow), as discs of light, a row each: toward
  // it, a vector as long as 1 and its angular radius (radians) together
  // (all zero: none); and its light (0: the key; 1 to 3: the room's lights)
  // with, after the point, its part of that light (just under 1 for all of
  // it). The first is the key; the others the room's lights, a broad one as
  // several discs side by side. (A key whose light is below 0 is there, and
  // takes its share of the light, but casts nothing this frame.) (The floor's height and whether it catches
  // shadows ride in aoFrame and aoShare, which this pass leaves free: every
  // row counts against the fragment shader's limit.)
  #define SHADOW_CONES ${SHADOW_CONES}
  uniform vec4 shadowLights[SHADOW_CONES];
  // How the studio's light divides among the lights (ceramic.ts
  // shadowShares): by the normal in the view's frame, laid out
  // stereographically; each room light's share of all the light but the
  // key's (rgb), and all but the key's over the key's (a).
  uniform sampler2D shadowShares;
  // (A disc of light a value: the first four in gl_FragColor, the rest here.)
  layout(location = 1) out highp vec4 shadowMore;

  // How much a disc of light lights a surface: by its middle's cosine to the
  // normal, eased to nothing as the disc sets behind the surface (reach:
  // its radius's sine).
  float discFacing(float facing, float reach) {
    return facing >= reach ? facing : facing <= -reach ? 0.0 : (facing + reach) * (facing + reach) / (4.0 * max(reach, 1e-4));
  }

  // Cast shadows (drawShadow), from a depth one to one with the buffer: a
  // depth pixel's point, and its surface's normal from the depth about it (of
  // each pair of neighbours, the nearer in depth: beside an edge, the other
  // lies on another surface; with none, it faces the eye).
  vec3 depthPoint(ivec2 at, float z) {
    vec2 xy = ((vec2(at) + 0.5) / aoDepthSize * 2.0 - 1.0) * aoUnproject.xy + aoUnproject.zw;
    return (cameraWorld * vec4(xy * mix(1.0, z, aoPerspective), -z, 1.0)).xyz;
  }
  vec3 depthNormal(ivec2 at, vec3 point, float z) {
    ivec2 top = ivec2(aoDepthSize) - 1;
    ivec2 l = clamp(at - ivec2(1, 0), ivec2(0), top), r = clamp(at + ivec2(1, 0), ivec2(0), top);
    ivec2 d = clamp(at - ivec2(0, 1), ivec2(0), top), u = clamp(at + ivec2(0, 1), ivec2(0), top);
    float zl = texelFetch(aoDepth, l, 0).r, zr = texelFetch(aoDepth, r, 0).r, zd = texelFetch(aoDepth, d, 0).r, zu = texelFetch(aoDepth, u, 0).r;
    float gl = zl > 0.0 && l != at ? abs(zl - z) : 1e30, gr = zr > 0.0 && r != at ? abs(zr - z) : 1e30;
    float gd = zd > 0.0 && d != at ? abs(zd - z) : 1e30, gu = zu > 0.0 && u != at ? abs(zu - z) : 1e30;
    vec3 eye = aoPerspective > 0.5 ? cameraPosition - point : cameraWorld[2].xyz;
    if (min(gl, gr) > 1e29 || min(gd, gu) > 1e29) return normalize(eye);
    vec3 dx = gr < gl ? depthPoint(r, zr) - point : point - depthPoint(l, zl);
    vec3 dy = gu < gd ? depthPoint(u, zu) - point : point - depthPoint(d, zd);
    vec3 n = cross(dx, dy);
    if (dot(n, n) < 1e-30) return normalize(eye);
    n = normalize(n);
    return dot(n, eye) < 0.0 ? -n : n;
  }

  // Each pixel's surface point, or where it shows none, the floor's under it
  // (y = aoFrame, when aoShare is 1: a catcher that shows only shadows),
  // marched toward each disc of light (shadowLights) through this group's
  // shapes where the ray crosses their box: how much of the disc shows past
  // them, from the ray's nearest pass by them over its distance (Quilez's
  // soft shadows: sharp where a shadow meets its caster, softer away from
  // it, as an area light's). One disc tells only what its middle clears: a
  // disc whose middle is hidden is taken as all hidden, so a broad light (a
  // sky, a wide window) is several discs side by side, and its shadow the
  // sum of theirs. A shadow takes its light away and leaves the rest of the
  // studio's (ceramic.ts shadowShares): little where the light grazes or the
  // rest is bright, none from a light that gives none. On a group's own
  // surface the key's is never darker than its material at the key's
  // terminator. Written: what each disc keeps of all the light here (the
  // key, then the room's lights' discs, a value each); MIN over the groups
  // keeps each disc's darkest, and the display adds up what all have taken.
  // (One loop holds all of it, and the one place it reads the field: whether
  // the point is on this group's surface, that surface's slope, then each
  // disc's march in turn.)
  void traceShadow() {
    ivec2 at = min(ivec2(gl_FragCoord.xy), ivec2(aoDepthSize) - 1);
    float z = texelFetch(aoDepth, at, 0).r, footprint;
    vec3 point, normal;
    if (z > 0.0) {
      point = depthPoint(at, z); footprint = pixel * mix(1.0, z, aoPerspective);
      normal = depthNormal(at, point, z);
    } else {
      if (aoShare < 0.5) discard;
      vec2 xy = ((vec2(at) + 0.5) / aoDepthSize * 2.0 - 1.0) * aoUnproject.xy + aoUnproject.zw;
      // The pixel's ray: from the eye (perspective) or its spot on the view plane (orthographic).
      vec3 from = (cameraWorld * vec4(xy * (1.0 - aoPerspective), 0.0, 1.0)).xyz;
      vec3 ray = (cameraWorld * vec4(xy * aoPerspective, -1.0, 0.0)).xyz;
      // (Seen from above only: from below, the light the floor would catch is on its other side.)
      float s = ray.y < -1e-9 ? (aoFrame - from.y) / ray.y : -1.0;
      if (!(s > 0.0)) discard;
      point = from + ray * s; footprint = pixel * mix(1.0, s, aoPerspective);
      normal = vec3(0.0, 1.0, 0.0);
    }
    // On (or in) this group's own surface, its field's exact normal, and the
    // point moved onto the surface along it: a ray's depth can end a little
    // inside the surface (an over-relaxed step's landing, rarely), and the
    // march would start inside it, wholly shadowed (a black speck). A point
    // seen is never deep in a solid, which would hide it. Elsewhere the
    // surface is another's, its normal read from the depth about it.
    // (Outside this group's box the surface is another's: no field read for it.)
    const int WHOSE = 0, SLOPE = 1, LIGHTS = 2, MARCH = 3;
    int task = z > 0.0 && all(greaterThan(point, boxMin - 4.0 * footprint)) && all(lessThan(point, boxMax + 4.0 * footprint)) ? WHOSE : LIGHTS, k = 0;
    float owner = -1.0, off = 0.0, lean = max(footprint, normalStep);
    vec3 slope = vec3(0.0);
    vec4 owned = vec4(0.0), facings = vec4(0.0), taken = vec4(0.0), more = vec4(0.0), mask = vec4(0.0);
    vec3 origin = point, light = vec3(0.0);
    // (None of this group's shapes lies farther than away from here; breadth: about how wide they are, as a radius.)
    vec3 extent = boxMax - boxMin, middle = vec3(0.0);
    float epsilon = 0.5 * footprint, bound = 0.5 * length(extent), away = 0.0, breadth = (extent.x + extent.y + extent.z) / 6.0;
#ifdef FLOWS
    bool before = false;
#endif
    float t = 1.0, leave = 0.0, visible = 1.0, previous = 1e20, share = 0.0, spread = 1.0, width = 1.0, rise = 0.0, passed = 1e20;
    // (The last sample's place, and the one before it with its distance: what an estimate is checked against.)
    float last = 0.0, beforeT = -1e9, beforeD = 0.0;
    int cone = -1, steps = 0, most = 0;
#ifdef WARPED
    // (Through squeezed space a ray goes finely, and along a bent form's side in short steps: four times the steps, or it
    // would run out of them there and count as lit. For every bent form, or its shadow would change as its own program
    // takes over.)
    for (int i = 0; i < ${5 + 4 * SHADOW_STEPS + 1 + (SHADOW_CONES - 1) * (4 * ROOM_STEPS + 1) + 1}; i++) {
#else
    for (int i = 0; i < ${5 + SHADOW_STEPS + 1 + (SHADOW_CONES - 1) * (ROOM_STEPS + 1) + 1}; i++) {
#endif
      if (task == LIGHTS) {
        // (The normal in the view's frame: cameraWorld's rotation, transposed.
        // The map is stereographic: even out to the ball's rim, where a floor's
        // normal lies.)
        vec3 seen = normal * mat3(cameraWorld);
        vec4 shares = textureLod(shadowShares, clamp(seen.xy / (1.0 + max(seen.z, 0.0)) * 0.5 + 0.5, 0.0, 1.0), 0.0);
        // The key's share of the light here, from its exact facing; the rest is the others'.
        // (Its row holds its direction as long as 1 and its radius; no key: nothing.)
        vec3 key = shadowLights[0].xyz;
        float keyLong = length(key);
        key = keyLong > 0.5 ? key / keyLong : vec3(0.0);
        float keyFacing = max(dot(normal, key), 0.0), keyShare = keyFacing / max(keyFacing + shares.a, 1e-6), take = keyShare;
        // On this group's own surface its material is known: the key's shadow
        // leaves it no darker than its own picture at the key's terminator (the
        // normal turned there, the rest of its bearing kept). In a hollow the
        // shadow then meets the side turned away, and a soft clay's softened
        // terminator, without a lighter band between them. (Both read from a
        // blurred level of the picture, 16 texels across: its broad light, not a
        // window's sharp reflection, which would let a sliver of light into the
        // shadow. The picture is read as light, as the display reads it: its
        // texture is sRGB's, decoded by the read; what is kept here is a share of
        // the light too, encoded when the shadows are laid over the view.)
        // (Not where the key is left out of this frame: a refining frame's, its shadow drawn already.)
        if (owner >= 0.0 && keyShare > 0.004 && shadowLights[0].w >= 0.0) {
          vec3 edge = normal - dot(normal, key) * key;
          float across = length(edge);
          if (across > 1e-3) {
            const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
            float lit = dot(shadeAt(point, normal, owner, 4.0), LUMA), turned = dot(shadeAt(point, edge / across, owner, 4.0), LUMA);
            take = min(take, 1.0 - clamp(turned / max(lit, 1e-4), 0.0, 1.0));
          }
        }
        // Each light's share of all the light here: the key's, and the room's lights' of the rest.
        owned = vec4(take, clamp(shares.rgb, 0.0, 1.0) * (1.0 - keyShare));
        // A room light's share divides among its discs by how much each lights the surface.
        for (int c = 1; c < SHADOW_CONES; c++) {
          vec4 toward = shadowLights[c];
          float span = length(toward.xyz);
          if (span < 0.5) continue;
          facings += vec4(equal(vec4(floor(toward.w)), vec4(0.0, 1.0, 2.0, 3.0))) * (fract(toward.w) * discFacing(dot(normal, toward.xyz) / span, sin(span - 1.0)));
        }
        origin = point + normal * (2.0 * footprint); middle = 0.5 * (boxMin + boxMax) - origin; away = length(middle) + bound;
        task = MARCH;
      }
      if (task == MARCH && t > leave) {
        // A march is over (or none has begun): what its disc took, then the
        // next disc. (Shapes far enough to look smaller than the disc hide
        // only part of it, however near its middle the ray passes them: no
        // more than their own breadth against the disc's, there. A far
        // shadow fades; it does not stay a dark core.)
        visible = clamp(visible, 0.0, 1.0);
        float covers = min(1.0, breadth / (width * max(passed, 1e-6))), took = share * covers * covers * (1.0 - visible * visible * (3.0 - 2.0 * visible));
        taken += vec4(equal(vec4(float(cone)), vec4(0.0, 1.0, 2.0, 3.0))) * took;
        more += vec4(equal(vec4(float(cone)), vec4(4.0, 5.0, 6.0, 7.0))) * took;
        if (++cone >= SHADOW_CONES) break;
        share = 0.0; visible = 1.0; previous = 1e20; passed = 1e20; steps = 0; beforeT = -1e9; beforeD = 0.0;
#ifdef FLOWS
        before = false;
#endif
        vec4 toward = shadowLights[cone];
        float span = length(toward.xyz);
        if (span < 0.5) continue;
        mask = vec4(equal(vec4(floor(toward.w)), vec4(0.0, 1.0, 2.0, 3.0)));
        light = toward.xyz / span;
        float radius = span - 1.0, facing = dot(normal, light), mine = dot(owned, mask);
        if (cone == 0) { if (facing <= 0.0) continue; }
        else {
          mine *= fract(toward.w) * discFacing(facing, sin(radius)) / max(dot(facings, mask), 1e-6);
          // Where part of the disc lies behind the surface, only the part in
          // front lights it and can be shadowed: the ray leans to that
          // part's middle, and the disc narrows to it.
          float angle = acos(clamp(facing, -1.0, 1.0));
          if (angle + radius > 1.5708) {
            float open = 0.5 * (1.5708 - angle + radius);
            if (open < 0.02) continue;
            vec3 along = light - facing * normal;
            float l = length(along);
            light = l > 1e-4 ? normal * sin(open) + along / l * cos(open) : normal;
            radius = open;
          }
        }
        if (mine < ${SHADOW_LEAST}) continue;
        // How far the ray's nearest pass must clear the shapes for the whole
        // disc to show (ROOM_SPREAD; at most 50 degrees: wider, the estimate
        // means little).
        width = max(sin(min(radius, ${SHADOW_WIDEST})), 1e-3);
        spread = max(sin(min(cone == 0 ? radius : ${ROOM_SPREAD.toFixed(2)} * radius, ${SHADOW_WIDEST})), 1e-3); rise = dot(light, normal);
        // (On a shape's surface, no wider than the ray rises over the
        // surface's own plane: what lies beyond is left out below, and a
        // wider fade would end in a step. The floor has no such plane in the
        // field: its shadows fade to their full width.)
        if (z > 0.0) spread = min(spread, max(0.98 * rise, 1e-3));
        most = cone == 0 ? ${SHADOW_STEPS} : ${ROOM_STEPS};
        // Not where the ray clears a ball about this group's box by more
        // than the disc's shadow spreads by there: most of the floor, and
        // most of another group's surfaces.
        float along = dot(middle, light);
        if (along + bound <= 0.0 || sqrt(max(dot(middle, middle) - along * along, 0.0)) - bound >= spread * (along + bound)) continue;
        // Through this group's box, grown by how far to the side this disc's
        // soft shadow has spread by the farthest of its shapes from here.
        vec3 pad = vec3(spread * away), safe = light + vec3(equal(light, vec3(0.0))) * 1e-7;
        vec3 reciprocal = 1.0 / safe, a = (boxMin - pad - origin) * reciprocal, b = (boxMax + pad - origin) * reciprocal, lo = min(a, b), hi = max(a, b);
        float enter = max(max(max(lo.x, lo.y), lo.z), 0.0), depart = min(min(hi.x, hi.y), hi.z);
        if (enter > depart) continue;
        share = mine; t = enter; leave = depart;
        continue;
      }
      vec3 place = task == MARCH ? origin + light * t : task == WHOSE ? point : point + corner(k) * lean;
#ifdef FLOWS
      bool swept = false;
      float room = task == MARCH ? warpRoom(place, swept) : stepCap;
#endif
      vec2 here = field(place);
      if (task == WHOSE) {
        off = here.x / lipschitz;
        if (off < 4.0 * footprint) { owner = here.y; task = SLOPE; } else task = LIGHTS;
        continue;
      }
      if (task == SLOPE) {
        slope += corner(k) * here.x;
        if (++k == 4) { normal = normalize(slope); point -= normal * off; task = LIGHTS; }
        continue;
      }
      float d = here.x / lipschitz;
#ifdef FLOWS
      if (swept && d > 0.0) d = max(d, epsilon);
#endif
      if (d < epsilon) { visible = 0.0; passed = t; t = leave + 1.0; continue; }
      // The nearest pass between this sample and the last, from their two
      // distances, where it lies ahead; but for what the surface's own plane
      // explains (a face is not its own shadow: its turning from the light
      // is in its share already; nor is a neighbour's top flush with it).
      // The floor is no surface of the field: nothing of its plane to leave out.
      float y = d * d / (2.0 * previous), ahead = t - y;
#ifdef FLOWS
      // (Where a Field that flows has swept, on the floor, how near the ray passes is told by the distance as it was before
      // it was told short. On a surface only the form itself stops the ray there: its own nearness would shade it.)
      if (swept || before) {
        ahead = -1.0;
        float shows = swept ? here.x / (squeezed(here.y) * spread * max(t, 1e-6)) : 1.0;
        if (z <= 0.0 && shows < visible) { visible = max(shows, 0.0); passed = t; }
      }
      before = swept;
#endif
      if (ahead > 0.0 && (z <= 0.0 || d < 0.98 * (2.0 * footprint + t * rise) / lipschitz)) {
        // The pass is that far to the side of the ray. Where a cutter has
        // opened a shape the field tells of less room than there is, and
        // two samples can agree on a pass that the sample before them had
        // ruled out (nothing lay within its distance of it), or one behind
        // it: no shape's, and left out. (They drew arcs about a bowl's
        // shadow, and a lid's shadow over its mouth.)
        float aside = sqrt(max(d * d - y * y, 0.0)), back = ahead - beforeT;
        if (back > 0.0 && aside * aside + back * back >= 0.96 * beforeD * beforeD) {
          float shows = aside / (spread * ahead);
          if (shows < visible) { visible = shows; passed = ahead; }
        }
      }
      // (A march's first sample has none before it.)
      if (previous < 1e19) { beforeD = previous; beforeT = last; }
      last = t; previous = d;
#ifdef WARPED
#ifdef FLOWS
      // (Where a Field that flows has swept, by a twentieth of the way it has come at least, up to a thirtieth of the reach,
      // whose tenth is its room there: pixel by pixel a ray took hundreds of steps. Near where it starts it must go
      // finely, or a form that shades itself is streaked.)
      d = min(max(d, swept ? min(0.05 * t, 0.3 * room) : 0.0), room);
#else
      d = min(d, stepCap);
#endif
#endif
      t += max(d, footprint);
#ifdef WARPED
      if (++steps >= most * 4) t = leave + 1.0;
#else
      if (++steps >= most) t = leave + 1.0;
#endif
    }
    if (dot(taken + more, vec4(1.0)) < 0.002) discard;
    gl_FragColor = 1.0 - taken; shadowMore = 1.0 - more;
  }
#endif

#ifdef ONE_READING
  // What the one reading of the field is for (main). Those up to SHADE ask how much room there is at the place.
  const int MARCH = 0, NEARER = 1, PASSED = 2, THROUGH = 3, SHADE = 4, POINT = 5, SPOT = 6, THERE = 7, SLOPE = 8;
#ifdef WARPED
  // (Looking along a long pull a ray crosses many pixels of squeezed space, half a pixel at a time; and along any bent
  // form's flat side it goes in short steps, its distances being told short. One that gives up draws an edge too soft
  // and an outline too wide. The same for every bent form, or its picture would change as its own program takes over.)
  const int MARCH_MOST = 512, THROUGH_MOST = 512;
#else
  const int MARCH_MOST = 192, THROUGH_MOST = 128;
#endif
#ifdef SETUP_PASS
  const int READINGS = 2 + 8 + 5;
#else
#ifdef DATA_PASS
  const int READINGS = MARCH_MOST + 3 + THROUGH_MOST + 8;
#else
  const int READINGS = MARCH_MOST + 3 + 5 + 8 + 5;
#endif
#endif
  // One sample of the march: 1 where the ray is at the surface, 2 where it has left, else 0, and t is where to look next.
  int marched(vec2 value, float exit, float shown, inout float t, inout float nearest, inout float nearestT, inout float previous, inout float stepped, inout float plain
#ifdef FLOWS
    , bool swept, float room, inout float passing, inout bool before
#endif
  ) {
${marchSample('return 1;', 'return 0;', 'return 2;')}      return 0;
  }
#endif

  void picture() {
#ifdef SHADOW_PASS
    traceShadow();
#else
#ifdef TRACE_PASS
    traceOcclusion();
#else
#ifndef SETUP_PASS
    vec3 direction, origin;
    if (isOrthographic) {
      direction = normalize(-vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]));
      origin = vWorld - direction * 2.0 * length(boxMax - boxMin);
    } else {
      origin = cameraPosition;
      direction = normalize(vWorld - cameraPosition);
    }
    vec3 reciprocal = 1.0 / direction;
    vec3 t0 = (boxMin - origin) * reciprocal, t1 = (boxMax - origin) * reciprocal;
    vec3 lo = min(t0, t1), hi = max(t0, t1);
    float t = max(max(max(lo.x, lo.y), lo.z), 0.0), exit = min(min(hi.x, hi.y), hi.z);
    // The ray is marched only where the surface can be: from the first
    // solid's box and sphere it enters (both, at once) to the last it leaves.
    // One that enters none passes farther from the surface than its
    // antialiased edge and outline reach: it draws nothing.
#ifndef WARPED
    if (cullCount > 0) {
      float first = 1e30, last = -1e30;
      for (int i = 0; i < CULLS; i++) {
        if (i >= cullCount) break;
        vec3 low = cullLow[i].xyz, high = cullHigh[i].xyz;
        vec3 a = (low - origin) * reciprocal, b = (high - origin) * reciprocal;
        vec3 near = min(a, b), far = max(a, b);
        vec3 centre = 0.5 * (low + high) - origin;
        float along = dot(centre, direction), radius = cullLow[i].w;
        vec3 off = centre - along * direction;
        float inside = radius * radius - dot(off, off);
        if (inside < 0.0) continue;
        float chord = sqrt(inside);
        float enter = max(max(max(near.x, near.y), near.z), along - chord), leave = min(min(min(far.x, far.y), far.z), along + chord);
        if (enter <= leave) { first = min(first, enter); last = max(last, leave); }
      }
      // A ray that enters none has no room to march, where it stands. (It used to be sent to the far distance
      // first, 1e30 along itself. A blended group's distance there is not a number, and a graphics card that
      // goes on running a pixel it has discarded then marched that ray for all 192 steps. Software WebGL does:
      // there a moving frame of a converted mesh with a sphere blended on cost about 2,500 ms of processor
      // before, and about 1,050 since. The pixels drawn are the same: the rays discarded are the very same ones.)
      if (first > last) exit = -1.0; else { t = max(t, first); exit = min(exit, last); }
      if (t > exit) discard;
    }
#endif
#endif
#ifdef ONE_READING
    // Each place that reads the field holds the whole form, inlined: in a bent group's program its whole bend, in the
    // general program all that any group can be made of. With six of them (the march, the nearest pass, a look beside
    // it, the slope, the soft shade's two) the graphics driver took seconds to build the program, the page standing
    // still the while. So here is one, in one loop, each reading for the task in hand. The arithmetic is that of an
    // unbent group's own colour (below, surfaceGradient, occlusionAt), where its reasons stand.
    vec3 at, point = vec3(0.0), gradient = vec3(0.0), broad = vec3(0.0), sharp = vec3(0.0), normal = vec3(0.0);
    vec4 four = vec4(0.0);
    bool gone = false, told = false;
    float fineStep = 1e-5, h = 1e-5, own = 0.0, occluded = 0.0, reach = aoRadius, far = 0.0, closed = 0.0, weight = 1.0, total = 0.0;
    int task = MARCH, k = 0;
#ifdef SETUP_PASS
    ivec2 cell = ivec2(gl_FragCoord.xy);
    float z, footprint;
    point = occlusionPoint(cell, z, footprint);
    if (z <= 0.0) discard;
    // Done: its mean square negated, less one; new: no depth.
    vec4 carried = texelFetch(aoHistory, cell, 0);
    if (carried.a < 0.0) { gl_FragColor = vec4(0.0, 0.0, -1.0, 1.0); return; }
    // While the view moves, one pixel of each two by two traces a frame (a
    // point new to the occlusion, at once); the others keep what they carry (-2).
    if (aoShare > 1.5 && carried.g > 0.0 && (cell.x & 1) + 2 * (cell.y & 1) != int(mod(aoFrame, 4.0))) { gl_FragColor = vec4(0.0, 0.0, -2.0, 1.0); return; }
    vec3 spot = occlusionSpot(point, footprint, occlusionTurn(cell));
    task = POINT; at = point;
#else
    vec4 ring = vec4(0.0);
    vec2 value = vec2(1.0, 0.0);
    bool hit = false;
    float nearest = 1e9, nearestT = t, previous = 1e9, stepped = 0.0, plain = 0.0, shown = max(1.5, 0.5 + outline) + 1.0;
    float coverage = 1.0, thickness = 1.0;
    at = origin + direction * t;
#endif
#ifdef FLOWS
    float passing = 1e9, apart = 0.0;
    bool before = false;
#endif
#ifdef DATA_PASS
    float s = 0.0;
#endif
#ifdef LIT
    vec3 lit = vec3(0.0);
    float took = 0.0;
#endif
    for (int reading = 0; reading < READINGS; reading++) {
      vec2 here = field(at);
#ifdef FLOWS
      bool swept = false;
      float room = stepCap;
      if (task <= SHADE) room = warpRoom(at, swept);
#endif
#ifdef SETUP_PASS
      if (task == POINT) {
        // Another group's surface (or none of this one's): its own pass sets it
        // up. Judged at the pixel's point, on the surface its depth was drawn
        // from, not at the spot its ray leaves from: on a surface seen edge on,
        // the spot lies off it by its slope times the spot's offset, and judged
        // there such a pixel was set up by no group, and so started afresh every
        // frame it was (its rays never added up: a band of noise along walls
        // seen edge on).
        if (abs(here.x) > 2.0 * footprint * lipschitz) { gone = true; break; }
        task = SPOT; at = spot; continue;
      }
      if (task == SPOT) {
        // A converted mesh's normal is read a voxel wide (normalStep), which
        // along a crisp edge a cutter leaves is neither face's: within a voxel
        // of a cut rim's edges the rays leaned over the edge and met the wall
        // beside it, and the flat rim was shaded darker toward both, as if
        // hollowed. There the surface's own normal is the fine one, as the
        // display shades it (surfaceGradient).
        point = spot; own = here.x; fineStep = 0.25 * footprint; h = max(fineStep, normalStep);
        task = SLOPE; at = point + corner(0) * h; continue;
      }
#else
      float footprint = pixel * (isOrthographic ? 1.0 : max(t, 1e-3));
      if (task == MARCH) {
        value = here;
#ifdef FLOWS
        int now = marched(value, exit, shown, t, nearest, nearestT, previous, stepped, plain, swept, room, passing, before);
#else
        int now = marched(value, exit, shown, t, nearest, nearestT, previous, stepped, plain);
#endif
        if (now == 0 && reading < MARCH_MOST - 1) { at = origin + direction * t; continue; }
        hit = now == 1;
        if (!hit) {
          // (Analysis softens its lines by how its angle turns from one pixel to the next: a pixel just beside the
          // form's edge has one too, drawn or not.)
          gone = nearest >= max(1.5, 0.5 + outline) || depthPass > 0.5 || pickPass > 0.5;
          if (gone && (analysis == 0 || nearest >= 4.0 || depthPass > 0.5 || pickPass > 0.5)) break;
          t = nearestT; task = PASSED; at = origin + direction * t; continue;
        }
        if (depthPass > 0.5 || pickPass > 0.5) { task = NEARER; at = origin + direction * t; continue; }
      } else if (task == NEARER) {
        value = here;
#ifdef LIT
        // (And for a slope, the field at the point itself, which the rule that lights a grid judges by.)
        if (k < 2) t += value.x / lipschitz;
        if (++k < (pickPass > 1.5 ? 3 : 2)) { at = origin + direction * t; continue; }
#else
        t += value.x / lipschitz;
        if (++k < 2) { at = origin + direction * t; continue; }
#endif
      } else if (task == PASSED) {
        value = here;
#ifdef FLOWS
        // Where a Field that flows has swept, distances are told too short, by as much as space is squeezed there, and the
        // outline and the edge would swell: how near the ray passes is judged by the field and its slope at the pass. By
        // the distance as it was before it was told short; and as that can grow a hundredfold in a pixel or two, not by
        // its slope alone: that says which way the surface lies, and a look as far that way as the outline is wide,
        // whether it is there.
        if (!swept) nearest = passing;
        else { apart = value.x / squeezed(value.y); task = THERE; k = 0; at = origin + direction * t + corner(0) * footprint; continue; }
      } else if (task == THERE) {
        float beside = here.x / squeezed(here.y), wide = max(1.5, 0.5 + outline);
        if (k < 4) {
          sharp += corner(k) * beside; k++;
          at = origin + direction * t + (k < 4 ? corner(k) : -wide * sharp / max(length(sharp), 1e-12)) * footprint; continue;
        }
        nearest = max(nearest, beside <= 0.0 && apart > 0.0 ? wide * apart / (apart - beside) : 1e9);
        sharp = vec3(0.0);
#endif
      }
#ifdef DATA_PASS
      else if (task == THROUGH) {
        float inside = -here.x;
#ifdef FLOWS
        // (Where a Field that flows has swept, depths are told too short: out only where the form says so.)
        bool out_ = s > exit || (swept ? inside <= 0.0 : inside < 0.25 * footprint);
#else
#ifdef WARPED
        float room = stepCap;
#else
        float room = 1e30;
#endif
        bool out_ = s > exit || inside < 0.25 * footprint;
#endif
        if (!out_) s += min(max(inside / lipschitz, 0.5 * footprint), room);
        if (!out_ && ++k < THROUGH_MOST) { at = origin + direction * s; continue; }
        thickness = min(s, exit) - t;
        task = SLOPE; k = 0; at = point + corner(0) * h;
        if (!told) continue;
      }
#endif
      // The surface found, or an edge or an outline beside it.
      if (task < SLOPE && task != SHADE) {
        if (!hit) {
          coverage = clamp(1.5 - nearest, 0.0, 1.0);
          float selected = extras[int(value.y + 0.5)].w;
          if (selected > 0.5 && nearest < 0.5 + outline) {
            ring = selected > 1.5 ? outlineActive : outlineSelected;
            coverage = clamp(1.5 + outline - nearest, 0.0, 1.0);
          }
          if (coverage <= 0.0) { gone = true; if (analysis == 0) break; }
        }
        point = origin + direction * t;
        // (A depth, or a pick's place: no slope is asked for.)
        if (depthPass > 0.5 || (pickPass > 0.5 && pickPass < 1.5)) break;
        own = value.x; fineStep = max(0.5 * pixel * (isOrthographic ? 1.0 : t), 1e-5); h = max(fineStep, normalStep);
        k = 0;
#ifdef LIT
        // (Where the rule that lights a grid has all of the light, the slope is told: volume-shading.ts.)
        took = litSlope(point, value, lit);
        if (took > 0.9999) { gradient = lit; told = true; }
#endif
#ifdef DATA_PASS
        s = t + pixel * (isOrthographic ? 1.0 : max(t, 1e-3)); task = THROUGH; at = origin + direction * s; continue;
#else
        task = SLOPE; at = point + corner(0) * h;
        if (!told) continue;
#endif
      }
#endif
      if (task == SLOPE) {
        if (!told) {
          if (k < 4) { broad += corner(k) * here.x; four[k] = here.x; } else sharp += corner(k - 4) * here.x;
          k++;
          if (k == 4) {
            broad /= 4.0 * h; gradient = broad;
            told = h <= 1.5 * fineStep || abs(0.25 * (four.x + four.y + four.z + four.w) - own) <= 0.025 * h * length(broad);
          } else if (k == 8) {
            sharp /= 4.0 * fineStep;
            float off = 0.0;
            for (int c = 0; c < 4; c++) off = max(off, abs(four[c] - own - dot(sharp, corner(c)) * h));
            gradient = mix(broad, sharp, smoothstep(0.1, 0.3, off / (h * max(length(sharp), 1e-6))));
            told = true;
          }
          if (!told) { at = point + corner(k < 4 ? k : k - 4) * (k < 4 ? h : fineStep); continue; }
#ifdef LIT
          gradient = mix(gradient, lit, took);
#endif
        }
#ifdef SETUP_PASS
        // (Where the field has no slope, as at the bottom of a slit, the ray
        // starts toward the eye: a NaN would stay in the average.)
        normal = dot(gradient, gradient) > 1e-30 ? normalize(gradient) : normalize(cameraPosition - spot);
        if (carried.g > 0.0) break;
        point = spot - normal * own; reach = aoRadius / ${TRACED_REACH.toFixed(1)};
#else
        if (pickPass > 0.5 || !(aoStrength > 0.0 && analysis == 0)) break;
        normal = normalize(gradient);
#endif
        task = SHADE; k = 0; at = point + normal * reach; continue;
      }
      // SHADE: the farthest height first, which may tell that all is open.
#ifdef FLOWS
      float height = swept ? here.x / squeezed(here.y) : here.x;
#else
      float height = here.x;
#endif
      if (k == 0) { far = height; if (far >= reach * (0.8 * max(lipschitz, 1.0) + 0.2)) break; }
      else { closed += weight * clamp(1.0 - height / (reach * float(k) * 0.2), 0.0, 1.0); total += weight; weight *= 0.7; }
      if (++k < 5) { at = point + normal * (reach * float(k) * 0.2); continue; }
      closed += weight * clamp(1.0 - far / (reach * float(k) * 0.2), 0.0, 1.0); total += weight;
      occluded = closed / total;
      break;
    }
    if (gone) discard;
#ifdef SETUP_PASS
    gl_FragColor = vec4(octahedral(normal), max(2.0 * footprint - own, footprint), occluded);
#endif
#else
    // A ray that passes within a pixel of the surface still covers part of
    // it: the nearest pass, in pixels, sets the coverage (alpha to coverage),
    // so the outline is antialiased like a mesh's.
    bool hit = false;
    vec2 value = vec2(1.0, 0.0);
    // plain: the last sample's safe step, its distance; stepped: the step
    // taken from it, longer far from the surface (below); shown: how near, in
    // pixels, the edge's antialiasing and the outline can show.
    float nearest = 1e9, nearestT = t, previous = 1e9, stepped = 0.0, plain = 0.0, shown = max(1.5, 0.5 + outline) + 1.0;
    for (int iteration = 0; iteration < 192; iteration++) {
      value = field(origin + direction * t);
${marchSample('{ hit = true; break; }', 'continue;', 'break;')}    }
    // A hit is within half a pixel of the surface; for the occlusion's depth,
    // two more steps take it far closer, so neighbouring pixels' depths are
    // as smooth as the surface (the occlusion reads small steps in them as
    // ledges), and for a pick, to where the ray meets it. The colour's
    // shading and depth need no more than the half pixel.
    if (hit && (depthPass > 0.5 || pickPass > 0.5)) for (int i = 0; i < 2; i++) { value = field(origin + direction * t); t += value.x / lipschitz; }
    float coverage = hit ? 1.0 : clamp(1.5 - nearest, 0.0, 1.0);
    // A ray passing just outside a selected solid draws its outline there.
    vec4 ring = vec4(0.0);
    if (!hit) {
      // Neither an antialiased edge nor an outline (nor a depth or a pick, which only a hit has).
      if (nearest >= max(1.5, 0.5 + outline) || depthPass > 0.5 || pickPass > 0.5) discard;
      t = nearestT; value = field(origin + direction * t);
      float selected = extras[int(value.y + 0.5)].w;
      if (selected > 0.5 && nearest < 0.5 + outline) {
        ring = selected > 1.5 ? outlineActive : outlineSelected;
        // Full coverage but for its outer pixel: partial coverage dithers.
        coverage = clamp(1.5 + outline - nearest, 0.0, 1.0);
      }
    }
    if (coverage <= 0.0) discard;
    vec3 point = origin + direction * t;
#endif
#ifndef SETUP_PASS
    vec4 view = viewMatrix * vec4(point, 1.0);
    // For the occlusion, the surface's view depth where a ray meets it, as a
    // mesh's covers the pixels whose centres it covers (occlusion-pass.ts):
    // not the antialiased edge, whose nearest pass lies behind the surface
    // beside it, nor the outline; no shading.
    if (depthPass > 0.5) {
      if (!hit) discard;
      gl_FragColor = vec4(-view.z, 0.0, 0.0, 1.0);
      vec4 clip = projectionMatrix * view;
      gl_FragDepth = 0.5 * clip.z / clip.w + 0.5;
      return;
    }
#ifndef ONE_READING
    float fineStep = max(0.5 * pixel * (isOrthographic ? 1.0 : t), 1e-5), h = max(fineStep, normalStep);${smooth ? `
    // (Asked for once, for the picture and for a render's normals: with a copy in each branch, and in the second one
    // more of the field, the shader took an eighth longer to compile.)
    vec2 there = value;
    if (pickPass > 0.5) there = field(point);
    vec3 gradient = shadedGradient(point, fineStep, h, there);` : ''}
#endif
    if (pickPass > 0.5) {
      if (!hit) discard;
      // (3: the normal, and how far the ray runs inside the solid before it
      // leaves it, marched by the field's distances inside, a render pass's
      // thickness: render-mode.ts.)
#ifndef ONE_READING
      float thickness = 1.0;
#ifdef DATA_PASS
      if (pickPass > 2.5) {
        float footprint = pixel * (isOrthographic ? 1.0 : max(t, 1e-3)), s = t + footprint;
        for (int i = 0; i < 128; i++) {
          float inside = -field(origin + direction * s).x;
          if (inside < 0.25 * footprint || s > exit) break;
          s += max(inside / lipschitz, 0.5 * footprint);
        }
        thickness = min(s, exit) - t;
      }
#endif
#else
      gl_FragColor = pickPass < 1.5 ? vec4(point, 1.0 + value.y + 32.0 * pickIndex) : vec4(normalize(gradient), thickness);
#endif
#ifndef ONE_READING
      gl_FragColor = pickPass < 1.5 ? vec4(point, 1.0 + value.y + 32.0 * pickIndex) : vec4(normalize(${smooth ? 'gradient' : 'surfaceGradient(point, fineStep, h, value.x)'}), thickness);
#endif
      vec4 clip = projectionMatrix * view;
      gl_FragDepth = 0.5 * clip.z / clip.w + 0.5;
      return;
    }
${smooth ? '' : `#ifndef ONE_READING
    vec3 gradient = surfaceGradient(point, fineStep, h, value.x);
#endif
`}    vec3 shaded = shade(point, gradient, value.y);
#ifdef ONE_READING
    if (aoStrength > 0.0 && analysis == 0) shaded *= mix(1.0, pow(1.0 - occluded, aoPower), aoStrength);
#else
    if (aoStrength > 0.0 && analysis == 0) shaded *= mix(1.0, pow(1.0 - occlusionAt(point, normalize(gradient), aoRadius), aoPower), aoStrength);
#endif
    gl_FragColor = ring.a > 0.0 ? vec4(ring.rgb, coverage) : vec4(shaded, coverage);
    #include <tonemapping_fragment>
    // Analysis colours by the exact normal instead, as surface-analysis.ts
    // colours a mesh (not tone mapped); the outline stays.
    if (analysis > 0) {
      float length2 = dot(gradient, gradient);
      float alignment = length2 > 0.0 ? dot(gradient, pull) * inversesqrt(length2) : 0.0;
      float width = fwidth(alignment);
#ifdef MATRIX_HELD
      matrixAbove = value.x / lipschitz;
#endif
      if (ring.a <= 0.0) gl_FragColor = vec4(analysis == 3 ? pieces(point, gradient * inversesqrt(max(length2, 1e-30))) : zone(alignment, width), coverage);
      // Matrix's colours with a little of the form's shading under them, so the form reads through the pieces:
      // a soft light from above the viewer's left shoulder, by the normal alone (no further reads). The colours
      // keep their hue. How much is the user's to set (matrixShade: 0 flat colours, 1 the most, which is where it starts).
      if (analysis == 3 && ring.a <= 0.0 && length2 > 0.0) {
        // (The light wraps a little round the form, so faces turned from it still fall away by degrees and do not
        // go to one flat dark; from 0.14 of the colour at the darkest to 1.1 facing the light.)
        float lit = clamp(dot(mat3(viewMatrix) * (gradient * inversesqrt(length2)), vec3(-0.3288, 0.4698, 0.8192)) * 0.8 + 0.2, 0.0, 1.0);
        gl_FragColor.rgb *= mix(1.0, 0.14 + 0.96 * lit, matrixShade.x);
      }
    }
#ifdef SOFT_TINT
    // A soft selection's gradient: each pixel of the surface by how much of the move it would take, were a point
    // of the cage there: yellow where nearly all, through orange to a dim red, fading into the clay at the reach's
    // end. The form's own light and shade stay under it. Once a pixel, after the march: no reading of the distances.
    if (analysis == 0 && ring.a <= 0.0 && softLook.x > 0.5) {
      float most = softLook.y < 0.0 && softLook.y > -1.5 ? softOwn[int(value.y + 0.5)] : 0.0;
      if (softLook.y < -1.5) {
        vec3 at = vec3(dot(softA[0], vec4(point, 1.0)), dot(softA[1], vec4(point, 1.0)), dot(softA[2], vec4(point, 1.0)));
        most = softFall(min(1.0, 2.0 * textureLod(matrixGrid, at, 0.0).r));
      }
      for (int i = 0; i < ${SOFT_STRETCHES}; i++) {
        if (float(i) >= softLook.x || softLook.y < 0.0) break;
        vec3 a = softA[i].xyz, along = softB[i].xyz - a, from = point - a;
        float t = clamp(length(from - along * clamp(dot(from, along) / max(dot(along, along), 1e-20), 0.0, 1.0)) / softLook.y, 0.0, 1.0);
        most = max(most, softA[i].w * softFall(t));
      }
      vec3 hue = most > 0.5 ? mix(vec3(0.89, 0.17, 0.01), vec3(1.0, 0.69, 0.033), 2.0 * most - 1.0) : mix(vec3(0.32, 0.01, 0.005), vec3(0.89, 0.17, 0.01), 2.0 * most);
      float light = dot(gl_FragColor.rgb, vec3(0.2126, 0.7152, 0.0722));
      gl_FragColor.rgb = mix(gl_FragColor.rgb, hue * (0.3 + 1.1 * light), softLook.w * smoothstep(0.0, 0.12, most));
    }
#endif
    #include <colorspace_fragment>
    vec4 clip = projectionMatrix * view;
    gl_FragDepth = 0.5 * clip.z / clip.w + 0.5;
#endif
#endif
#endif
  }
  // All of it inside a condition that always holds. Mesa's OpenGL driver for Radeon cards looks for a loop that each pixel
  // leaves by itself, as these march, but not inside conditions. Where it finds one it runs the program on 32 pixels at a time
  // and not on 64, and these then took a third longer (measured on 31 December). (Nor does the condition ask a uniform: that
  // driver bakes such values into its programs, another one for each.)
  void main() { if (vWorld.x < 1e30) picture(); }
`;

/** The preview's drawable objects, one per group, kept for reuse. With a
 * renderer that can solve warps (sdf-warp.ts), bent shapes are drawn too. */
export function createRaymarchPreview(scene: THREE.Scene, renderer?: THREE.WebGLRenderer, options: {
  /** Whether groups may be drawn by programs of their own (Settings → Troubleshooting). */
  compiled?: boolean | (() => boolean);
  /** Asks for a frame: a program that this one lacked is built. */
  onCompiled?: () => void;
  /** Whether programs are built between frames, or each in the frame that first draws with it: not told, that goes by whether the browser has a graphics card to draw with. */
  between?: boolean;
  /** Whether nothing on the page is moving: a program that can wait is built then (program-queue.ts). */
  quiet?: () => boolean;
  /** Whether a hand or a tool holds the page: it is drawn again once they let go. */
  held?: () => boolean;
  /** Whether a bend is on its way (a soft pull would leave a Field): the programs for bent groups are then built ahead. */
  bends?: () => boolean;
  /** How many converted meshes and Cages the scene shows that are no copies of each other. More than the usual programs
   * hold, and one form may hold them all from one frame to the next (two forms drawn into each other, a shape between
   * them, a project opened): the larger programs are then built ahead. */
  grids?: () => number;
  /** The page's timer, and its clock; stand-ins in tests. `later` hands back what calls it off. */
  later?: (run: () => void, ms: number) => () => void; now?: () => number;
} = {}) {
  const later = options.later ?? ((run: () => void, ms: number) => { const timer = setTimeout(run, ms); return () => clearTimeout(timer); });
  const box = new THREE.BoxGeometry(1, 1, 1);
  const warpPass = renderer && warpsSupported(renderer) ? createWarpPass(renderer) : null;
  const pool: THREE.Mesh<THREE.BoxGeometry, THREE.ShaderMaterial>[] = [];
  let shown = 0, shownCompiled = 0;
  // Occlusion from the distance field (setOcclusion): strength 0 is none.
  const occlusion = { strength: 0, radius: 12.5, power: 2.2 };
  // Cast shadows' discs of light (traceShadow), one array each for every group's program.
  const shadowLights = new Float32Array(SHADOW_CONES * 4);
  const applyOcclusion = (u: Record<string, THREE.IUniform>) => {
    u.aoStrength.value = occlusion.strength; u.aoRadius.value = occlusion.radius; u.aoPower.value = occlusion.power;
  };
  // The shown groups' shapes in rows of PICK_ROW, as a pick's code names
  // them (the shader's 1 + its shape + 32 times pickIndex: a place in a row,
  // and the row), and each box's first row, its pickIndex. A group of more
  // than PICK_ROW shapes (the larger programs hold 48) takes a row for each
  // PICK_ROW, so its later shapes are not read as the next group's.
  const PICK_ROW = 32;
  let shownShapes: THREE.Mesh[][] = [], shownRows: number[] = [];
  // What a group is drawn with. A program of its own (specializedProgram),
  // which holds that group's shapes and steps and nothing else, is several
  // times faster than the general program, which can draw any group; but a
  // graphics driver takes a tenth of a second or more to build one, and
  // everything on the screen waits behind it. So the general program draws
  // whatever is new or changed, at once, and a group's own takes over as soon
  // as it has been built, between frames, while nothing moves
  // (program-queue.ts). Adding a shape, or changing how one combines, changes
  // a group's own program; a drag only changes its uniforms.
  //
  // One general program draws every unbent group, another every bent one, and
  // each has a larger one for a group of many shapes: once a session has built
  // them, nothing that is added, joined or bent waits for a program again.
  //
  // Each picture has a program that draws it alone (Picture): every place the
  // field is read is the whole form, inlined, and a program that held every
  // picture was built as many times over as there are pictures.
  /** Which general program draws a group, and which lines its own holds: bent, by a Field that flows
   * (field.ts fieldSteps, FLOWS), by more than three deformers (MANY); and of more shapes than the usual programs hold. */
  type Kind = { warped: boolean; large: boolean; flows: boolean; many: boolean };
  /** What a program draws, by the shader's define of that name: the group's colour (none), its other pictures, and the
   * colour with Matrix's look along a pull or a soft selection's gradient in it. */
  type Pass = 'DEPTH_PASS' | 'SETUP_PASS' | 'TRACE_PASS' | 'SHADOW_PASS' | 'PICK_PASS' | 'DATA_PASS';
  type Picture = 'COLOUR' | Pass | 'MATRIX_HELD' | 'SOFT_TINT';
  type Uniforms = Record<string, THREE.IUniform>;
  /** A general program, or a group's own (`source`: its steps, and the texture slots read with Crisp edges, shaded
   * smooth or widened outside: crispSlots, smoothSlots, widenedSlots): a material a picture, made when first asked for,
   * all on the same uniforms, a box's. Two of one name are the same programs: three.js shares what is the same text. */
  type Programs = { name: string; kind: Kind; source: { code: string; crisp: number; smooth: number; wide: number } | null; uniforms: Uniforms; materials: Map<Picture, THREE.ShaderMaterial> };
  /** Where a program draws: three.js makes the one for the screen another than the one for a render target. */
  type Place = 'target' | 'screen';
  // (Bent groups are all of one kind to the general program: with the lines for a Field that flows and, where the card
  // has the room, for many. The first pull, the first Field and the first Lattice then find the same one built.)
  const roomy = (renderer?.capabilities?.maxFragmentUniforms ?? 0) >= ROOMY_UNIFORMS;
  const generalKind = (warped: boolean, large: boolean): Kind => ({ warped, large, flows: warped, many: warped && roomy });
  // What can be had of the larger programs. A kind of which one did not link is given up, and so is their one texture for a
  // group's grids where the card takes none as long, or had no memory for it. What needs that is then drawn from its mesh, as
  // on a card without the room; all else goes on. (Drawn with a program that does not link, it would cost the page the display
  // for the session: main.ts, standDown. So each is asked before it is first drawn with: canStand.)
  let larger = roomy ? { ...ALL_LARGER, atlas: deepest(renderer!) >= ATLAS_SIDE } : NO_LARGER;
  function giveUpLarger(part: keyof Larger) {
    if (!larger[part]) return;
    larger = { ...larger, [part]: false };
    if (part !== 'atlas') queue?.drop(job => !!job.of?.kind.large && job.of.kind.warped === (part === 'bent'));
    options.onCompiled?.();
  }
  let generalText: string | null = null;
  function materialFor(programs: Programs, picture: Picture = 'COLOUR'): THREE.ShaderMaterial {
    const kept = programs.materials.get(picture);
    if (kept) return kept;
    const { kind, source } = programs;
    const made = new THREE.ShaderMaterial({
      vertexShader, fragmentShader: source ? fragmentShader(source.code, source.crisp, source.smooth, source.wide) : generalText ??= fragmentShader(null), side: THREE.BackSide,
      defines: { [SDF_DISPLAY_SHADER]: '', ...(kind.warped ? { WARPED: '' } : {}), ...(kind.flows ? { FLOWS: '' } : {}), ...(kind.many ? { MANY: '' } : {}), ...(source ? { ESPER_SDF_COMPILED: '' } : {}),
        ...(kind.large ? { [LARGE]: '' } : {}), ...(picture === 'COLOUR' ? {} : { [picture]: '' }) },
    });
    made.uniforms = programs.uniforms;
    // (Another picture's alpha is no coverage: what they write are numbers, one sample a pixel. A shadow's values are
    // discs of light's, and each disc's darkest of the groups' is kept (MIN); of the occlusion's rays, the nearest hit.
    // Set here, not at the draw: the program built ahead is then the one drawn, for three.js keys a program by whether
    // its material is opaque.)
    made.alphaToCoverage = picture === 'COLOUR' || picture === 'MATRIX_HELD' || picture === 'SOFT_TINT';
    if (picture === 'SHADOW_PASS' || picture === 'TRACE_PASS') {
      made.blending = THREE.CustomBlending; made.blendEquation = THREE.MinEquation;
      made.blendSrc = THREE.OneFactor; made.blendDst = THREE.OneFactor;
    }
    programs.materials.set(picture, made);
    whose.set(made, { programs, picture });
    return made;
  }
  const whose = new WeakMap<THREE.Material, { programs: Programs; picture: Picture }>();
  function makeUniforms(large: boolean): Uniforms {
    const shapes = large ? PREVIEW_SHAPES_MORE : PREVIEW_SHAPES, steps = large ? PREVIEW_STEPS_MORE : PREVIEW_STEPS, culls = large ? PREVIEW_CULLS_MORE : PREVIEW_CULLS;
    return {
      // Arrays as the shader takes them, filled in place each frame: three.js
      // uploads typed arrays as they are (arrays of vectors it flattens anew).
      head: { value: new Float32Array(shapes * 4) }, inverseRows: { value: new Float32Array(shapes * 12) },
      sizes: { value: new Float32Array(shapes * 4) }, radii: { value: new Float32Array(shapes * 4) }, extras: { value: new Float32Array(shapes * 4) },
      program: { value: new Float32Array(steps * 4) }, steps: { value: 0 },
      boxMin: { value: new THREE.Vector3() }, boxMax: { value: new THREE.Vector3() },
      cullLow: { value: new Float32Array(culls * 4) }, cullHigh: { value: new Float32Array(culls * 4) }, cullCount: { value: 0 },
      lipschitz: { value: 1 }, pixel: { value: 1e-3 }, normalStep: { value: 0 },
      aoStrength: { value: 0 }, aoRadius: { value: 12.5 }, aoPower: { value: 2.2 },
      aoDepth: { value: null }, aoDepthSize: { value: new THREE.Vector2(1, 1) }, aoBufferSize: { value: new THREE.Vector2(1, 1) },
      aoUnproject: { value: new THREE.Vector4() }, aoPerspective: { value: 1 }, aoHistory: { value: null }, aoFrame: { value: 0 }, aoShare: { value: 1 },
      cameraWorld: { value: new THREE.Matrix4() }, shadowLights: { value: shadowLights }, shadowShares: { value: null },
      pickPass: { value: 0 }, pickIndex: { value: 0 },
      matcap0: { value: null }, matcap1: { value: null }, matcap2: { value: null }, matcap3: { value: null },
      colors: { value: [new THREE.Color(), new THREE.Color(), new THREE.Color(), new THREE.Color()] },
      outline: { value: 1.5 }, outlineSelected: { value: new THREE.Vector4(0.871, 0.188, 0.048, 0.8) }, outlineActive: { value: new THREE.Vector4(1, 0.62, 0.18, 0.95) },
      contour: { value: null },
      analysis: { value: 0 }, pull: { value: new THREE.Vector3(0, 0, 1) }, threshold: { value: 0 },
      softA: { value: Array.from({ length: SOFT_STRETCHES }, () => new THREE.Vector4()) }, softB: { value: Array.from({ length: SOFT_STRETCHES }, () => new THREE.Vector4()) }, softLook: { value: new THREE.Vector4() }, softOwn: { value: new Float32Array(shapes) },
      matrixGrid: { value: null }, matrixFrame: { value: new THREE.Vector4(0, 0, 0, 1) }, matrixSize: { value: new THREE.Vector4() },
      matrixPulls: { value: Array.from({ length: 9 }, () => new THREE.Vector4()) }, matrixPulls0: { value: Array.from({ length: 9 }, () => new THREE.Vector4()) }, matrixTurn: { value: new THREE.Vector2(0, 0) }, matrixSolo: { value: -1 }, matrixRay: { value: new THREE.Vector2(1, 0) }, matrixShade: { value: new THREE.Vector3(matrixLook.shade, 1, matrixLook.thermal ? 1 : 0) }, matrixLive: { value: Array.from({ length: MATRIX_LIVE_POINTS }, () => new THREE.Vector4()) }, matrixLiveCount: { value: 0 }, matrixLivePiece: { value: -1 },
      ...large ? { volumeFars: { value: null }, volumeFarsSize: { value: new THREE.Vector3(1, 1, 1) } } : {},
      ...Object.fromEntries(Array.from({ length: large ? PREVIEW_VOLUMES_MORE : PREVIEW_VOLUMES }, (_, slot) => [
        [`volumeNear${slot}`, { value: null }], large ? [`volumeFarPlace${slot}`, { value: new THREE.Vector3(.5, .5, .5) }] : [`volumeFar${slot}`, { value: null }],
        [`volumeNearFrame${slot}`, { value: new THREE.Vector4(0, 0, 0, 1) }], [`volumeNearCounts${slot}`, { value: new THREE.Vector4(1, 1, 1, 0) }],
        [`volumeFarFrame${slot}`, { value: new THREE.Vector4(0, 0, 0, 1) }], [`volumeFarCounts${slot}`, { value: new THREE.Vector4(1, 1, 1, 0) }],
        [`volumeRange${slot}`, { value: new THREE.Vector4(1, 0, 1, 0) }]]).flat()),
      ...deformerUniformValues(roomy), warp0: { value: null }, warp1: { value: null },
      warpMin: { value: Array.from({ length: PREVIEW_WARPS }, () => new THREE.Vector3()) },
      warpMax: { value: Array.from({ length: PREVIEW_WARPS }, () => new THREE.Vector3(1, 1, 1)) },
      mirrorCount: { value: 0 }, mirrorInverses: { value: [new THREE.Matrix4(), new THREE.Matrix4()] }, mirrorFrames: { value: [new THREE.Matrix4(), new THREE.Matrix4()] },
      warpCount: { value: 0 }, warpWhole: { value: 0 }, stepCap: { value: 1e9 }, warpTolerance: { value: 0 }, warpMargin: { value: 0 },
      zones: { value: [ANALYSIS_COLORS.positive, ANALYSIS_COLORS.negative, ANALYSIS_COLORS.near, ANALYSIS_COLORS.neutral, ANALYSIS_COLORS.severe]
        .map(color => new THREE.Color(color)) },
    };
  }
  /** What a box draws with: its uniforms, one set for the usual programs and one for the larger (every program of the box
   * reads the same), the general programs on them, its group's latest few of its own (so that going back is instant),
   * and what draws it now: its own only once built (`own`). */
  type Drawn = { uniforms: (Uniforms | undefined)[]; general: Map<string, Programs>; own: Map<string, Programs>; now: { general: Programs; own: Programs | null } };
  const boxes = new WeakMap<THREE.Mesh, Drawn>();
  const KEPT_PROGRAMS = 4;
  // (The general programs as they are built ahead: on uniforms no box reads, and held on to, so that they are never let go of.)
  const keeper = { uniforms: [] as (Uniforms | undefined)[], general: new Map<string, Programs>() };
  function generalPrograms(of: Pick<Drawn, 'uniforms' | 'general'>, warped: boolean, large: boolean): Programs {
    const name = `general ${large ? 'large ' : ''}${warped ? 'bent' : 'plain'}`;
    let programs = of.general.get(name);
    if (!programs) of.general.set(name, programs = { name, kind: generalKind(warped, large), source: null, uniforms: of.uniforms[Number(large)] ??= makeUniforms(large), materials: new Map() });
    return programs;
  }
  // Whether programs can be built apart from drawing with them. (Not by a stand-in renderer: there each is built where it is
  // first drawn, and no group has its own.)
  const builds = typeof renderer?.compile === 'function';
  // And whether that is done between frames. Not where the browser draws without a graphics card, on the processor: there a
  // general program takes ten times as long over a frame as an unbent form's own (1.9 s against 0.2), more than its own
  // takes to be built, and the browser lets seventeen such frames pile up under a hand that holds the form. So there each
  // is built in the frame that first draws with it (`drawable`), and a group has its own from its first.
  const between = builds && (options.between ?? !drawsInSoftware(renderer!.getContext()));
  const owns = () => builds && options.compiled !== false && (typeof options.compiled === 'function' ? options.compiled() : true);
  /** A group's own programs; none where they are not allowed, or did not link. */
  function ownPrograms(drawn: Drawn, group: PreviewGroup, warped: boolean): Programs | null {
    if (!owns()) return null;
    const kind: Kind = { warped, large: group.large, flows: warped && !!group.deformers?.flows, many: warped && !!group.deformers?.many };
    const name = `own ${kind.large ? 'large ' : ''}${kind.many ? 'much ' : ''}${kind.flows ? 'flowing' : warped ? 'bent' : 'plain'} ${programKey(group)}`;
    if (failed.has(`${name} COLOUR`)) return null;
    let own = drawn.own.get(name);
    if (own) drawn.own.delete(name);
    else {
      // (Under a bend a grid's smooth light stands aside: volume-shading.ts.)
      own = { name, kind, source: { code: specializedProgram(group).code, crisp: crispSlots(group.volumes), smooth: warped ? 0 : smoothSlots(group), wide: widenedSlots(group) },
        uniforms: drawn.uniforms[Number(group.large)]!, materials: new Map() };
      for (const [old, entry] of drawn.own) {
        if (drawn.own.size < KEPT_PROGRAMS) break;
        letGo(entry); drawn.own.delete(old);
      }
    }
    drawn.own.set(name, own);
    return own;
  }
  function letGo(programs: Programs) {
    queue?.forget(job => job.of === programs);
    for (const material of programs.materials.values()) material.dispose();
    programs.materials.clear();
    // (three.js has let go of those that no other material holds. What is kept of them here holds on to their whole text.)
    const living = renderer?.info?.programs;
    if (living) for (const [name, program] of built) if (!living.includes(program as never)) built.delete(name);
  }

  // The turns that programs are built in: the general programs' pictures that a frame goes without meanwhile (its traced
  // occlusion, its cast shadows: ready); what the next press or turn of the view reads (a pick; the general colour in a
  // moving view's target); a group's own colour; its other pictures; a variant of its colour; what is not needed yet but
  // may be at any moment (ahead); and last a colour's copy for where frames do not go now, so that Matrix finds one for
  // the screen.
  const LACKED = 0, NEXT = 1, COLOUR = 2, PICTURE = 3, VARIANT = 4, AHEAD = 5, ELSEWHERE = 6;
  // (What a frame goes without, or shows otherwise, until its program is built: it is then drawn again.)
  const redraws = (turn: number) => turn === COLOUR || turn === VARIANT || turn === LACKED && without.size > 0;
  type Job = ProgramJob & { of: Programs | null };
  const queue = between ? createProgramQueue<Job>({ gl: () => renderer!.getContext() as WebGL2RenderingContext, later, now: options.now ?? (() => performance.now()), quiet: options.quiet ?? (() => true), held: options.held }) : null;
  const reset = () => queue?.lose();
  renderer?.domElement?.addEventListener?.('webglcontextlost', reset);
  type Program = { isReady(): boolean; program: WebGLProgram };
  // Those that cost a frame nothing more, built ahead or by a frame that drew with them, by what they are and for where;
  // and those that did not link. (three.js lets a program go once no material holds it.)
  const built = new Map<string, Program>(), failed = new Set<string>();
  // Whether frames draw the groups' colour straight to the screen: what the page says of the one it is about to draw
  // (show), and what the last one did.
  let toScreen = false;
  const elsewhere = (): Place => toScreen ? 'target' : 'screen';
  const placeOf = (picture: Picture): Place => toScreen && (picture === 'COLOUR' || picture === 'MATRIX_HELD' || picture === 'SOFT_TINT') ? 'screen' : 'target';
  function isBuilt(programs: Programs, picture: Picture, place = placeOf(picture)): boolean {
    const name = `${programs.name} ${picture} ${place}`, program = built.get(name), living = renderer?.info?.programs;
    if (!program) return false;
    if (!living || living.includes(program as never)) return true;
    built.delete(name);
    return false;
  }
  /** Whether a frame can draw with it now. Where nothing is built between frames, or the picture waits for it (`here`: a
   * render's), it is built here, if it was not. */
  function drawable(programs: Programs, picture: Picture, place = placeOf(picture), here = !between): boolean {
    if (isBuilt(programs, picture, place)) return true;
    if (!here || !builds || failed.has(`${programs.name} ${picture}`)) return false;
    const program = handOver(materialFor(programs, picture), place);
    if (hasLinked(program)) { if (program) built.set(`${programs.name} ${picture} ${place}`, program); return true; }
    // (The asking can be what finds the card gone, which says nothing of the program.)
    if (!renderer!.getContext().isContextLost?.()) notToBeHad(programs, picture, logOf(program));
    return false;
  }
  /** A frame has drawn with `material`: its program is built, if it was not. */
  function drawnWith(renderer: THREE.WebGLRenderer, material: THREE.Material) {
    const entry = whose.get(material), program = entry && (renderer.properties.get(material) as { currentProgram?: Program }).currentProgram;
    if (program) built.set(`${entry.programs.name} ${entry.picture} ${renderer.getRenderTarget() ? 'target' : 'screen'}`, program);
  }
  // What every box tells as it is drawn. (Drawn with the scene, that is its colour: its other pictures are drawn by
  // themselves. Made here and not in `show`, where they would hold on to the group they were made for: a deleted
  // Cage's textures then stayed for the session.)
  const beforeDrawn: THREE.Object3D['onBeforeRender'] = (renderer, drawn) => { if (drawn === scene) toScreen = renderer.getRenderTarget() === null; };
  const afterDrawn: THREE.Object3D['onAfterRender'] = (renderer, _scene, _camera, _geometry, material) => drawnWith(renderer, material);
  // What builds one: a box behind the camera, which covers no pixel, drawn into a small target of each kind that its
  // picture is drawn into, one a step: some drivers build it again for each. (Never into the canvas itself, which would
  // then show an empty view.)
  const compileTarget = builds ? new THREE.WebGLRenderTarget(1, 1) : null, compileCamera = new THREE.PerspectiveCamera();
  const unseen = new THREE.Mesh<THREE.BoxGeometry, THREE.ShaderMaterial>(box); unseen.frustumCulled = false; unseen.position.z = 1e3;
  const unseenTargets = new Map<Picture | 'screen', THREE.WebGLRenderTarget[]>();
  function targetsFor(picture: Picture, place: Place): THREE.WebGLRenderTarget[] {
    const kind = place === 'screen' ? place : picture === 'MATRIX_HELD' || picture === 'SOFT_TINT' ? 'COLOUR' : picture;
    let targets = unseenTargets.get(kind);
    if (!targets) unseenTargets.set(kind, targets = kind === 'COLOUR' ? SCENE_SAMPLES.map(sceneTarget) : [kind === 'screen' ? canvasTarget(renderer!) : kind === 'DEPTH_PASS' ? depthTarget()
      : kind === 'SETUP_PASS' ? occlusionBuffer(1, 1, THREE.RGBAFormat) : kind === 'TRACE_PASS' ? occlusionBuffer(1, 1, THREE.RedFormat) : kind === 'SHADOW_PASS' ? shadowTarget(true) : pickTarget()]);
    return targets;
  }
  function drawUnseen(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget) {
    const previous = renderer!.getRenderTarget(), layer = renderer!.getActiveCubeFace(), autoClear = renderer!.autoClear;
    unseen.material = material; renderer!.autoClear = false;
    try { renderer!.setRenderTarget(target); renderer!.render(unseen, compileCamera); }
    finally { renderer!.setRenderTarget(previous, layer); renderer!.autoClear = autoClear; }
  }
  /** Hands `material`'s program to the driver, as it is drawn into a render target or to the screen. */
  function handOver(material: THREE.ShaderMaterial, place: Place, target = compileTarget): Program | undefined {
    const previous = renderer!.getRenderTarget(), layer = renderer!.getActiveCubeFace();
    unseen.material = material;
    try {
      renderer!.setRenderTarget(place === 'screen' ? null : target);
      renderer!.compile(unseen, compileCamera, scene);
      return (renderer!.properties.get(unseen.material) as { currentProgram?: Program }).currentProgram;
    } finally { renderer!.setRenderTarget(previous, layer); }
  }
  /** (Asking waits until the driver is done with it.) */
  const hasLinked = (program: Program | undefined) => { const gl = renderer!.getContext(); return !program || !!gl.getProgramParameter(program.program, gl.LINK_STATUS); };
  const logOf = (program: Program | undefined) => (program && renderer!.getContext().getProgramInfoLog(program.program)) ?? '';
  /** It did not link here, and is not asked for again. */
  function notToBeHad(programs: Programs, picture: Picture, log: string) {
    failed.add(`${programs.name} ${picture}`);
    didNotLink(programs, picture, log);
    programs.materials.get(picture)?.dispose(); programs.materials.delete(picture);
  }
  /** Asks for a program, in its turn: `material`'s, for `place` (a render target: like `target`), first drawn into each of `draws`. */
  function ask(job: Pick<Job, 'name' | 'turn' | 'of'>, material: () => THREE.ShaderMaterial, place: Place, target: THREE.WebGLRenderTarget | null, draws: THREE.WebGLRenderTarget[],
    done: (program: Program | null, log: string, turn: number) => void) {
    let program: Program | undefined;
    const asked: Job = { ...job, patience: job.turn === LACKED || job.turn === COLOUR ? PATIENCE_MS : job.turn === PICTURE && !job.of?.kind.warped ? FOLLOWS_MS : Infinity, rest: job.of?.source ? SETTLE_MS : 0,
      quickens: job.turn === COLOUR,
      build() { program = handOver(material(), place, target); },
      finished: () => program?.isReady() !== false,
      linked: () => hasLinked(program),
      draws: draws.map(each => () => drawUnseen(material(), each)),
      done(well) {
        if (well) { if (program) done(program, '', asked.turn); }
        else done(null, logOf(program), asked.turn);
        // (What a frame goes without comes in pieces, a program each: only the last of them shows anything.)
        let news = redraws(asked.turn);
        if (well && asked.turn === LACKED) { news = false; for (const what of without) if (!lacking(what).length) { without.delete(what); news = true; } }
        if (news) options.onCompiled?.();
      } };
    queue!.add(asked);
  }
  /** Asks for the program of a group's picture; it is built once (one of its name that waits already is that one). */
  function want(programs: Programs, picture: Picture, turn: number, place = placeOf(picture)) {
    const name = `${programs.name} ${picture} ${place}`, asked = queue?.find(name);
    if (!queue || asked && asked.turn <= turn || failed.has(`${programs.name} ${picture}`)) return;
    ask({ name, turn, of: programs }, () => materialFor(programs, picture), place, compileTarget, targetsFor(picture, place), (program, log, turn) => {
      if (!program) { notToBeHad(programs, picture, log); return; }
      built.set(name, program);
      // (A colour's other pictures follow, those that frames have drawn: at rest none may be drawn again before the next
      // movement, which would then begin without them.)
      if (turn === COLOUR) for (const pass of drawnPictures) if (!isBuilt(programs, pass)) want(programs, pass, PICTURE);
    });
  }
  const said = new Set<string>();
  function didNotLink(programs: Programs, picture: Picture, log: string) {
    const kind = [heldKind, programs.kind.warped ? softBentKind : softKind].find(kind => kind.picture === picture);
    // (Of a variant, said once a session: the next that fails is the last asked for.)
    if (kind) { kind.failures++; if (!said.has(kind.failed)) { said.add(kind.failed); console.warn(`${kind.failed}\n${log}`); } return; }
    const what = picture === 'COLOUR' ? '' : ` for ${PICTURE_NAMES[picture as Pass]}`;
    console.warn(programs.source ? `A group's own program${what} did not link here; the general one draws it.\n${log}` : `The display's general program${what} did not link here.\n${log}`);
    if (!programs.source && programs.kind.large) giveUpLarger(programs.kind.warped ? 'bent' : 'unbent');
  }
  // The pictures besides the colour that frames have drawn: what a group's own program is followed by. (Until a first
  // frame has drawn any: those of a view with its occlusion and shadows, as a new page has.)
  const drawnPictures = new Set<Pass>(), USUAL_PICTURES: readonly Pass[] = ['DEPTH_PASS', 'SETUP_PASS', 'TRACE_PASS', 'SHADOW_PASS'];
  // What a frame can go without, each with the pictures it is made of, and which of them the last one did (ready).
  const NEEDS = { depth: ['DEPTH_PASS'], occlusion: ['DEPTH_PASS', 'SETUP_PASS', 'TRACE_PASS'], shadow: ['DEPTH_PASS', 'SHADOW_PASS'] } satisfies Record<string, Pass[]>;
  type Need = keyof typeof NEEDS;
  const without = new Set<Need>();
  /** The pictures it is made of that some group shown has no program for yet, neither its own nor a general one. */
  function lacking(what: Need) {
    const missing: { own: Programs | null; general: Programs; pass: Pass }[] = [];
    for (let i = 0; i < shown; i++) {
      const { own, general } = boxes.get(pool[i])!.now;
      for (const pass of NEEDS[what]) if (!(own && isBuilt(own, pass)) && !isBuilt(general, pass)) missing.push({ own, general, pass });
    }
    return missing;
  }
  // (Set by chosenMaterial: the general program it has just chosen only stands in for a group's own on its way. And how
  // many times as long the pictures drawn by one since the frame began can have taken, at most.)
  let standingIn = false, slower = 1;
  const standsIn = ({ kind }: Programs, where: 'colour' | 'beside') => { slower = Math.max(slower, STANDS_IN_SLOWER[kind.warped ? 'bent' : 'unbent'][where]); };
  // The names of the groups' own programs this frame draws with, or waits for: one whose group is drawn no more waits no more (show).
  const inUse = new Set<string>();
  /** Whether a general program can be drawn with. A larger one that has not been built ahead is built here, and asked: what it
   * was to draw is left out where it did not link, and is a mesh from the next frame on (giveUpLarger). (The usual ones are not
   * asked: without them there is no display, which main.ts finds as it first draws with them, standDown.) */
  const canStand = (general: Programs, picture: Picture) => !general.kind.large || !builds || drawable(general, picture, placeOf(picture), true);
  /** The material a box draws its group with: its own program once built, the general one until then; or none (canStand). */
  function chosenMaterial(mesh: THREE.Mesh<THREE.BoxGeometry, THREE.ShaderMaterial>, group: PreviewGroup, warped: boolean): THREE.ShaderMaterial | null {
    const drawn = boxes.get(mesh)!, general = generalPrograms(drawn, warped, group.large), own = ownPrograms(drawn, group, warped);
    const ready = !!own && drawable(own, 'COLOUR');
    if (!ready && !canStand(general, 'COLOUR')) return null;
    if (own && (ready || !group.held)) {
      inUse.add(own.name);
      // (Its copy for where frames do not go now, last: Matrix, or a frame without soft shade and shadows, then finds it.)
      if (!ready) want(own, 'COLOUR', COLOUR); else if (!isBuilt(own, 'COLOUR', elsewhere())) want(own, 'COLOUR', ELSEWHERE, elsewhere());
    }
    drawn.now = { general, own: ready ? own : null };
    // (Where each is built in its frame, one that is not there now did not link: the general one stands in for none.)
    standingIn = between && !!own && !ready; if (standingIn) standsIn(general, 'colour');
    return materialFor(drawn.now.own ?? general);
  }
  /** The material a box draws one of its other pictures with: its group's own program's once built, the general one's
   * until then (built in the frame, where it has not been: `ready` says so before a frame asks for a picture it can do without);
   * or none (canStand). */
  function pictureMaterial(mesh: THREE.Mesh, pass: Pass): THREE.ShaderMaterial | null {
    const { own, general } = boxes.get(mesh)!.now;
    drawnPictures.add(pass);
    if (own && drawable(own, pass)) return materialFor(own, pass);
    if (own && !failed.has(`${own.name} ${pass}`)) { standsIn(general, 'beside'); want(own, pass, PICTURE); }
    return canStand(general, pass) ? materialFor(general, pass) : null;
  }
  // Two of a colour's variants, each behind a define of its own, on the display's own uniforms: Matrix's look along a
  // pull (matrixHeld in the shader, MATRIX_HELD), while its tick is on (matrixLook.blocked) and Matrix has a piece out;
  // and a soft selection's gradient on the clay (SOFT_TINT, soft-tint.ts), for a group that holds the shape being
  // edited. Until one is built the clay is drawn without it: the check's cells answer for the first, the handles' own
  // tint shows for the second. A group's own is let go of with its other programs, so ticking and unticking builds
  // nothing twice and shapes that change leave none behind.
  // - A group's own variant is asked for only once its own colour is built: shapes added one after another each bring a
  //   new program, and a variant for each doubled what the graphics driver had waiting.
  // - The gradient is drawn by the general program meanwhile, once that has its variant (ahead): slower, but it stays
  //   under the hand when a pull changes what the group is. Matrix's look costs too much for that.
  // - Bent groups have none of Matrix's: their distances cost too much to march here, and their cells stand.
  // - One that does not link is not tried again, and a warning says so. After ${HELD_TRIES} that did not, none is asked for
  //   again this session: where the march does not compile, every new program's variant would fail alike, each
  //   another wait. The plain programs draw, and Stats says the look is not to be had here.
  /** A kind of variant: how many did not link this session, the frame's tally, and what is said of the first that fails;
   * `both`: drawn on the screen and in a render target from one frame to the next (Matrix, as its resolution adapts). */
  type Variants = { picture: 'MATRIX_HELD' | 'SOFT_TINT'; both: boolean; failures: number; shown: { wanted: boolean; drawn: number; waiting: number; without: number }; failed: string };
  // (What the shown groups' rays came to this frame: how many draw with the variant, wait for it, or cannot have it.)
  const heldShown = { wanted: false, drawn: 0, waiting: 0, without: 0 };
  const heldKind: Variants = { picture: 'MATRIX_HELD', both: true, failures: 0, shown: heldShown,
    failed: 'Matrix\'s look along a pull at each pixel did not compile here; the check\'s cells are drawn instead.' };
  const softShown = { wanted: false, drawn: 0, waiting: 0, without: 0 };
  // (The ways out along a cage, told in a grid: one texture, written again as they change.)
  let tintGrid: { of: SoftTintGrid; texture: THREE.Data3DTexture } | null = null;
  function tintTexture(grid: SoftTintGrid): THREE.Data3DTexture {
    if (tintGrid?.of === grid) return tintGrid.texture;
    const [w, h, d] = grid.dims, fits = tintGrid && tintGrid.of.dims.every((size, k) => size === grid.dims[k]);
    if (!fits) tintGrid?.texture.dispose();
    const texture = fits ? tintGrid!.texture : new THREE.Data3DTexture(grid.data as Uint8Array<ArrayBuffer>, w, h, d);
    texture.image.data = grid.data as Uint8Array<ArrayBuffer>; texture.format = THREE.RedFormat; texture.type = THREE.UnsignedByteType;
    texture.minFilter = texture.magFilter = THREE.LinearFilter; texture.unpackAlignment = 1; texture.needsUpdate = true;
    tintGrid = { of: grid, texture };
    return texture;
  }
  const softKind: Variants = { picture: 'SOFT_TINT', both: false, failures: 0, shown: softShown,
    failed: 'The soft selection\'s gradient on the surface did not compile here; the points\' own tint shows it instead.' };
  // (A bent group's own, counted apart: its programs are the longest there are, and where one does not link here the
  // plain groups' still may.)
  const softBentKind: Variants = { ...softKind };
  /** The material a box draws its group with in a variant of its colour, or without it until that is built; the frame's tally kept. */
  function variantMaterial(mesh: THREE.Mesh, kind: Variants): THREE.ShaderMaterial {
    const { own, general } = boxes.get(mesh)!.now, tally = kind.shown, { picture } = kind;
    const can = (programs: Programs) => kind.failures < HELD_TRIES && !failed.has(`${programs.name} ${picture}`);
    const first = own ?? (standingIn ? null : general), stands = picture === 'SOFT_TINT' && first !== general && can(general);
    // (Nothing shows the gradient yet. The general program's variant is the sooner built: it need not wait to see whether
    // the group stays as it is.)
    if (stands && !isBuilt(general, picture)) want(generalPrograms(keeper, general.kind.warped, general.kind.large), picture, VARIANT);
    if (first && can(first)) {
      if (!builds || drawable(first, picture)) {
        if (kind.both && builds && !isBuilt(first, picture, elsewhere())) want(first, picture, ELSEWHERE, elsewhere());
        tally.drawn++;
        return materialFor(first, picture);
      }
      want(first, picture, VARIANT);
    }
    if (stands && drawable(general, picture)) { if (first && can(first)) standsIn(general, 'colour'); tally.drawn++; return materialFor(general, picture); }
    if (!first || can(first)) tally.waiting++; else tally.without++;
    return materialFor(own ?? general);
  }
  // General programs that will be wanted at any moment, each asked for once: they are built when all that the view waits
  // for has been, and only while nothing moves. (Also one that a frame has drawn with already: into one kind of target,
  // where the next frame may draw into another.)
  const foreseen = new Set<string>();
  let foreseenFor: unknown = null;
  function foresee(warped: boolean, large: boolean, picture: Picture, turn = AHEAD, place = placeOf(picture)) {
    const programs = generalPrograms(keeper, warped, large), name = `${programs.name} ${picture} ${place}`;
    if (foreseen.has(name)) return;
    foreseen.add(name);
    want(programs, picture, turn, place);
  }
  function lookAhead(groups: PreviewGroup[], tinted: boolean) {
    if (!queue) return;
    // (A graphics card that was reset has forgotten them all.)
    if (foreseenFor !== renderer!.info?.programs) { foreseenFor = renderer!.info?.programs; foreseen.clear(); }
    // (One that fell over a program with nothing on show would be asked for it again after every reset, for ever: from
    // then on each is built where it is first needed, and the page draws meshes if it falls with a shape on show.)
    if (queue.fell) return;
    // (Whether some form may hold more grids than the usual programs do, from one frame to the next, and be drawn all the same.)
    const grids = options.grids?.() ?? 0, many = (bent: boolean) => grids > PREVIEW_VOLUMES && largerDraws(larger, bent, grids);
    // (Before there is anything to draw: the first shape of a session then waits for nothing.)
    if (!groups.length) { foreseeAll(false, false, false); if (many(false)) foreseeAll(false, true, false); return; }
    const kinds = pool.slice(0, groups.length).map(mesh => boxes.get(mesh)!.now.general.kind), soon = tinted || !!options.bends?.();
    for (const { warped, large } of kinds) {
      foresee(warped, large, 'PICK_PASS', NEXT);
      foresee(warped, large, 'COLOUR', NEXT);
      foresee(warped, large, 'COLOUR', ELSEWHERE, elsewhere());
      if (soon) foresee(warped, large, 'SOFT_TINT');
    }
    // (A soft pull leaves a Field, and its group is bent from the first of it; a group near the most that the usual
    // programs hold goes over to the larger with its next shape or two.)
    if (warpPass && soon) {
      if (!foreseen.has('bend')) {
        foreseen.add('bend');
        const { material, target } = warpPass.ahead(roomy);
        ask({ name: 'bend', turn: NEXT, of: null }, () => material, 'target', target, [target], () => {});
      }
      // (The colour first: a pull's first frame draws with it, and goes without the rest.)
      const bent = groups.flatMap(({ large, volumes }) => !large || largerDraws(larger, true, volumes.length) ? large : []);
      for (const large of new Set([...bent, ...many(true) ? [true] : []])) { foresee(true, large, 'COLOUR', NEXT); foreseeAll(true, large, true); }
    }
    for (const [i, { warped }] of kinds.entries()) if (many(warped) || nearLarge(groups[i], warped, larger)) foreseeAll(warped, true, tinted);
  }
  function foreseeAll(warped: boolean, large: boolean, tinted: boolean) {
    foresee(warped, large, 'COLOUR'); foresee(warped, large, 'COLOUR', ELSEWHERE, elsewhere());
    if (tinted) foresee(warped, large, 'SOFT_TINT');
    for (const pass of drawnPictures.size ? drawnPictures : USUAL_PICTURES) foresee(warped, large, pass);
    foresee(warped, large, 'PICK_PASS');
  }
  // Each drawn box's contour texture, replaced only when it needs more rows,
  // and its lattices' offsets.
  const contours = new WeakMap<THREE.Mesh, THREE.DataTexture>(), offsets = new WeakMap<THREE.Mesh, THREE.DataTexture>();
  const startsWith = (data: Float32Array, values: Float32Array) => { for (let i = 0; i < values.length; i++) if (data[i] !== values[i]) return false; return true; };
  function contourTexture(mesh: THREE.Mesh, points: Float32Array) {
    const rows = Math.max(1, Math.ceil(points.length / 2 / CONTOUR_WIDTH));
    let texture = contours.get(mesh);
    const fresh = !texture || texture.image.height < rows;
    if (!texture || texture.image.height < rows) {
      texture?.dispose();
      texture = new THREE.DataTexture(new Float32Array(CONTOUR_WIDTH * rows * 2), CONTOUR_WIDTH, rows, THREE.RGFormat, THREE.FloatType);
      texture.minFilter = texture.magFilter = THREE.NearestFilter;
      contours.set(mesh, texture);
    }
    // Uploaded again only when its points change (most frames they do not).
    const data = texture.image.data as Float32Array;
    if (fresh || !startsWith(data, points)) { data.set(points); texture.needsUpdate = true; }
    return texture;
  }
  // Each drawn box's far textures in one, for the larger programs.
  const atlases = new WeakMap<THREE.Mesh, ReturnType<typeof createFarAtlas>>();
  let atlasesSent: THREE.Data3DTexture[] = [];
  const send = typeof renderer?.copyTextureToTexture === 'function'
    ? (from: THREE.Data3DTexture, into: THREE.Data3DTexture, place: THREE.Vector3) => renderer.copyTextureToTexture(from, into, null, place) : undefined;
  function farAtlas(mesh: THREE.Mesh) {
    let atlas = atlases.get(mesh);
    if (!atlas) atlases.set(mesh, atlas = createFarAtlas(send, texture => { atlasesSent.push(texture); }));
    return atlas;
  }
  /** Lets go of the grids' textures in those of a box's uniforms that it does not draw with now (its group has left the
   * larger programs, or come to them), or in all where it draws nothing: a near one is 16 MB at the finest Detail. */
  function letGridsGo(mesh: THREE.Mesh, uses: Uniforms | null) {
    if (!uses?.volumeFars?.value) atlases.get(mesh)?.dispose();
    // (They fill the slots from the first on.)
    for (const uniforms of boxes.get(mesh)!.uniforms) if (uniforms && uniforms !== uses && uniforms.volumeNear0.value)
      for (const [name, uniform] of Object.entries(uniforms)) if (/^volume(Near\d+|Far\d+|Fars)$/.test(name)) uniform.value = null;
  }
  // What each drawn box's surface is: its group's shapes and program, its
  // box and textures, but not its materials or selection. A change counts
  // up `revision`, which keys the occlusion (occlusion-pass.ts DepthExtra).
  // Each box keeps its surface's numbers, and a frame compares its own with
  // them as it writes them down: no list is made anew for every frame.
  const surfaces = new WeakMap<THREE.Mesh, { values: Float64Array; length: number }>(), textureIds = new WeakMap<object, number>();
  let revision = 0, nextTexture = 0;
  const textureId = (volume: PreviewVolume) => { let id = textureIds.get(volume); if (id === undefined) textureIds.set(volume, id = ++nextTexture); return id; };
  /** Whether `mesh`'s surface differs from the one it last drew (then kept in its place). */
  function surfaceChanged(mesh: THREE.Mesh, group: PreviewGroup, bounds: THREE.Box3): boolean {
    let kept = surfaces.get(mesh);
    if (!kept) surfaces.set(mesh, kept = { values: new Float64Array(512), length: -1 });
    const d = group.deformers, count = group.count;
    const needed = 12 + count * 31 + group.steps * 4 + group.contour.length + group.volumes.length + group.mirrorCount * 16
      + (d ? 1 + d.inverses.length + d.transforms.length + d.lasts.length + d.data.length + d.stacks.length + d.offsets.length : 0);
    if (kept.values.length < needed) { const grown = new Float64Array(needed * 2); grown.set(kept.values); kept.values = grown; }
    const values = kept.values;
    let at = 0, changed = false;
    // (A value that is not a number differs from itself, as it did compared in a list.)
    const put = (value: number) => { if (values[at] !== value) { values[at] = value; changed = true; } at++; };
    const span = (array: ArrayLike<number>, length: number) => { for (let i = 0; i < length; i++) put(array[i]); };
    put(count); put(group.steps);
    span(group.head, count * 4); span(group.inverses, count * 16); span(group.sizes, count * 4); span(group.radii, count * 4);
    for (let i = 0; i < count; i++) { put(group.extras[i * 4]); put(group.extras[i * 4 + 1]); put(Math.floor(group.extras[i * 4 + 2] / 4)); }
    span(group.program, group.steps * 4); span(group.contour, group.contour.length);
    put(bounds.min.x); put(bounds.min.y); put(bounds.min.z); put(bounds.max.x); put(bounds.max.y); put(bounds.max.z);
    for (const volume of group.volumes) put(textureId(volume));
    put(Number(group.whole)); put(group.mirrorCount); span(group.mirrorFrames, group.mirrorCount * 16);
    if (d) { put(d.count); span(d.inverses, d.inverses.length); span(d.transforms, d.transforms.length); span(d.lasts, d.lasts.length); span(d.data, d.data.length); span(d.stacks, d.stacks.length); span(d.offsets, d.offsets.length); }
    if (at !== kept.length) { kept.length = at; changed = true; }
    return changed;
  }
  const same = (a: number[] | undefined, b: number[]) => !!a && a.length === b.length && a.every((value, i) => value === b[i]);
  // What the cast shadows read of each drawn box's look (traceShadow keeps a
  // shadow no darker than the surface's own picture at the key's terminator):
  // its materials' pictures, as drawn now, and which each shape shows. A
  // change counts up `looked`, which keys the shadows beside `revision`.
  const looks = new WeakMap<THREE.Mesh, number[]>();
  let looked = 0;
  const look = (group: PreviewGroup) => [
    ...group.materials.flatMap(source => [source.matcap?.id ?? -1, source.matcap?.version ?? -1, source.color.getHex()]),
    ...Array.from({ length: group.count }, (_, i) => group.extras[i * 4 + 2] % 4),
  ];
  let pickedInto: THREE.WebGLRenderTarget | null = null;
  const api = {
    /** Groups drawn this frame; `pixel`: a pixel's size one unit from the camera
     * (perspective) or in world units (orthographic); `outline`: the selection
     * outline's width in pixels; `camera`: where it is, for perspective
     * (none for orthographic); `analysis`: Analysis's colours instead of the
     * matcaps (surface-analysis.ts), or none; `straight`: whether the frame
     * goes straight to the canvas, whose programs are others than a render
     * target's (as the last one did, where that is not said). Others are hidden.
     * Hands back those it draws: all, but for one whose larger program is found
     * not to link here (canStand). */
    show(groups: PreviewGroup[], pixel: number, outline = 1.5, camera?: THREE.Vector3, analysis: AnalysisShading | null = null, straight = toScreen): PreviewGroup[] {
      const warps = new Set<string>();
      toScreen = straight; slower = 1; without.clear(); queue?.look();
      inUse.clear();
      // Matrix's piece that is out looks along its pull at each pixel only while its tick is on (variantMaterial, heldKind).
      heldShown.wanted = matrixLook.blocked && !!analysis?.pieces && analysis.pieces.solo >= 0;
      heldShown.drawn = heldShown.waiting = heldShown.without = 0;
      // A soft selection's gradient, on the groups that hold the shape being edited (variantMaterial, softKind):
      // not under Analysis or Matrix, whose colours are the surface's then, and not in a render, which shows no
      // selection (it is drawn with no outline: main.ts).
      const tint = analysis || !(outline > 0) ? null : softTint.tint;
      softShown.wanted = !!tint;
      softShown.drawn = softShown.waiting = softShown.without = 0;
      const drawn: PreviewGroup[] = [];
      for (const group of groups) {
        const i = drawn.length;
        let mesh = pool[i];
        if (!mesh) {
          const of: Pick<Drawn, 'uniforms' | 'general'> = { uniforms: [], general: new Map() }, general = generalPrograms(of, false, false);
          mesh = new THREE.Mesh(box, materialFor(general)); mesh.frustumCulled = false; mesh.name = 'GPU drag preview';
          mesh.userData.gpuPreview = true; pool.push(mesh); scene.add(mesh); boxes.set(mesh, { ...of, own: new Map(), now: { general, own: null } });
          mesh.onBeforeRender = beforeDrawn; mesh.onAfterRender = afterDrawn;
        }
        // Bent shapes need the bent variant, and this renderer's warps.
        const deformers = warpPass ? group.deformers : null;
        // A few pixels beyond the shapes, so their antialiased edge and
        // outline are drawn where a shape touches its box.
        const reach = camera ? camera.distanceTo(group.bounds.getCenter(new THREE.Vector3())) + group.bounds.getSize(new THREE.Vector3()).length() / 2 : 1;
        const edge = (outline + 2) * pixel * reach, bounds = group.bounds.clone().expandByScalar(edge);
        // Boxes are planes while the drawn box, and a normal's samples about
        // it, lie where their plane holds (boxPlane); beyond, boxes again.
        if (1.5 * edge > group.planeReach) group.shortcuts.forEach((shortcut, index) => { if (shortcut === 2) group.shortcuts[index] = 0; });
        const plain = chosenMaterial(mesh, group, !!deformers);
        if (!plain) continue;
        drawn.push(group);
        const tinted = !!tint && !group.held && (tint.shares ? group.shapes.some(shape => tint.shares!.has(shape)) : tint.holds ? tint.holds.some(shape => group.shapes.includes(shape as THREE.Mesh)) : group.shapes.includes(tint.object as THREE.Mesh));
        const chosen = heldShown.wanted ? (deformers ? (heldShown.without++, plain) : variantMaterial(mesh, heldKind))
          : tinted ? variantMaterial(mesh, deformers ? softBentKind : softKind) : plain;
        if (mesh.material !== chosen) mesh.material = chosen;
        const u = mesh.material.uniforms;
        // (The tint's own numbers, on the uniforms the variant shares with the program it was made from.)
        const shares = tinted ? tint!.shares : undefined, grid = tinted && !shares ? tint!.grid : undefined, count = tinted && !shares && !grid ? Math.min(SOFT_STRETCHES, Math.floor(tint!.stretches.length / 7)) : 0;
        if (shares) group.shapes.forEach((shape, k) => { (u.softOwn.value as Float32Array)[k] = shares.get(shape) ?? 0; });
        if (grid) for (let k = 0; k < 3; k++) (u.softA.value as THREE.Vector4[])[k].fromArray(grid.rows as number[], 4 * k);
        (u.softLook.value as THREE.Vector4).set(shares || grid ? 1 : count, shares ? -1 : grid ? -2 : tinted ? Math.max(tint!.reach, 1e-6) : 1, tinted ? tint!.curve : 0, SOFT_TINT_STRENGTH * (tint?.look ?? 1));
        for (let k = 0; k < count; k++) {
          const s = tint!.stretches, at = 7 * k;
          (u.softA.value as THREE.Vector4[])[k].set(s[at], s[at + 1], s[at + 2], s[at + 6]); (u.softB.value as THREE.Vector4[])[k].set(s[at + 3], s[at + 4], s[at + 5], 0);
        }
        (u.head.value as Float32Array).set(group.head);
        // Each inverse's three rows (its column-major elements read across).
        const rows = u.inverseRows.value as Float32Array;
        for (let i = 0; i < group.count; i++) for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) rows[i * 12 + r * 4 + c] = group.inverses[i * 16 + c * 4 + r];
        (u.program.value as Float32Array).set(group.program); u.steps.value = group.steps;
        u.contour.value = contourTexture(mesh, group.contour);
        (u.sizes.value as Float32Array).set(group.sizes); (u.radii.value as Float32Array).set(group.radii); (u.extras.value as Float32Array).set(group.extras);
        u.boxMin.value.copy(bounds.min); u.boxMax.value.copy(bounds.max);
        // Each solid's box and sphere grown as far (the culls).
        const low = u.cullLow.value as Float32Array, high = u.cullHigh.value as Float32Array;
        for (let c = 0; c < group.cullCount * 4; c += 4) {
          for (let axis = c; axis < c + 3; axis++) { low[axis] = group.cullLow[axis] - edge; high[axis] = group.cullHigh[axis] + edge; }
          low[c + 3] = group.cullLow[c + 3] + edge;
        }
        u.cullCount.value = group.cullCount;
        u.lipschitz.value = group.lipschitz; u.pixel.value = pixel; u.outline.value = outline; u.normalStep.value = group.normalStep;
        applyOcclusion(u);
        u.mirrorCount.value = group.mirrorCount;
        (u.mirrorInverses.value as THREE.Matrix4[]).forEach((matrix, m) => matrix.fromArray(group.mirrorInverses, m * 16));
        (u.mirrorFrames.value as THREE.Matrix4[]).forEach((matrix, m) => matrix.fromArray(group.mirrorFrames, m * 16));
        // (The larger programs read every converted mesh's far texture from one.)
        const fars = group.large && group.volumes.length ? farAtlas(mesh).of(group.volumes) : null;
        if (group.large) { u.volumeFars.value = fars?.texture ?? null; if (fars) (u.volumeFarsSize.value as THREE.Vector3).fromArray(fars.size); }
        group.volumes.forEach((volume, slot) => {
          u[`volumeNear${slot}`].value = volume.near;
          if (fars) (u[`volumeFarPlace${slot}`].value as THREE.Vector3).fromArray(fars.places[slot]).addScalar(.5); else u[`volumeFar${slot}`].value = volume.far;
          (u[`volumeNearFrame${slot}`].value as THREE.Vector4).set(volume.nearOrigin.x, volume.nearOrigin.y, volume.nearOrigin.z, volume.nearSpacing);
          // (w: how far outside its surface its near texture holds exact distances, and in the far one's how far
          // inside, as it is drawn: PreviewGroup volumeReach. Its hand-over a texel short of the farther.)
          const reach = group.volumeReach[slot] ?? [volume.band, volume.band], widened = reach[0] > volume.band || reach[1] > volume.band;
          (u[`volumeNearCounts${slot}`].value as THREE.Vector4).set(volume.nearCounts.x, volume.nearCounts.y, volume.nearCounts.z, reach[0]);
          (u[`volumeFarFrame${slot}`].value as THREE.Vector4).set(volume.farOrigin.x, volume.farOrigin.y, volume.farOrigin.z, volume.farSpacing);
          (u[`volumeFarCounts${slot}`].value as THREE.Vector4).set(volume.farCounts.x, volume.farCounts.y, volume.farCounts.z, reach[1]);
          (u[`volumeRange${slot}`].value as THREE.Vector4).set(volume.band, widened ? Math.max(0, Math.max(...reach) - volume.nearSpacing)
            : volume.reach ? Math.max(0, volume.band - volume.nearSpacing) : volume.threshold,
            volume.cap, group.volumeWide[slot] ?? 0);
        });
        for (let slot = group.volumes.length; slot < (group.large ? PREVIEW_VOLUMES_MORE : PREVIEW_VOLUMES); slot++) { u[`volumeNear${slot}`].value = null; if (!group.large) u[`volumeFar${slot}`].value = null; }
        letGridsGo(mesh, u);
        // Bent shapes: the lattices' offsets, and each stack's warp, solved
        // again when its deformers change.
        u.warpCount.value = deformers?.stackCount ?? 0; u.warpWhole.value = deformers && group.whole ? 1 : 0;
        const diagonal = group.warpBounds.getSize(new THREE.Vector3()).length();
        u.stepCap.value = deformers ? diagonal / 12 : 1e9;
        // A step of a hundredth of a texel lands well within a hundredth of
        // a pixel; a guess's value is off by a texel or so (the margin).
        const size = group.warpBounds.getSize(new THREE.Vector3()), texel = Math.max(size.x, size.y, size.z) / WARP_RESOLUTION;
        u.warpTolerance.value = (texel * .01) ** 2;
        u.warpMargin.value = 1.5 * texel;
        if (deformers) {
          const texture = offsetsTexture(deformers, offsets.get(mesh));
          offsets.set(mesh, texture);
          setDeformerUniforms(u, deformers, texture);
          for (let stack = 0; stack < PREVIEW_WARPS; stack++) {
            const used = stack < deformers.stackCount;
            if (used) { const key = `${i}:${stack}`; warps.add(key); u[`warp${stack}`].value = warpPass!.warp(key, deformers, texture, stack, group.warpBounds); }
            else u[`warp${stack}`].value = null;
            (u.warpMin.value as THREE.Vector3[])[stack].copy(group.warpBounds.min); (u.warpMax.value as THREE.Vector3[])[stack].copy(group.warpBounds.max);
          }
        } else { u.warp0.value = null; u.warp1.value = null; setDeformerUniforms(u, null, null); }
        u.analysis.value = analysis?.mode ?? 0;
        if (analysis) { u.pull.value.copy(analysis.direction); u.threshold.value = analysis.threshold; }
        const pieces = analysis?.pieces;
        if (pieces) {
          u.matrixGrid.value = pieces.grid; u.matrixSolo.value = pieces.solo; (u.matrixShade.value as THREE.Vector3).set(matrixLook.shade, matrixLook.pixels, matrixLook.thermal ? 1 : 0);
          // (For the ray along the pull, where a program holds it: whether its answer decides or only adds stripes,
          // and the check's allowance for a shallow overlap, in scene units. An answer from before the allowance
          // was carried: the figure used then, 0.15% of the labels' grid.)
          (u.matrixRay.value as THREE.Vector2).set(groups.length === 1 && matrixLook.whole ? 1 : 2,
            pieces.allowance && pieces.allowance > 0 ? pieces.allowance : 0.0015 * Math.max(pieces.dims.x, pieces.dims.y, pieces.dims.z) * pieces.cell);
          const live = pieces.live, liveCount = live ? Math.min(MATRIX_LIVE_POINTS, live.points.length / 4) : 0;
          u.matrixLiveCount.value = liveCount; u.matrixLivePiece.value = live?.piece ?? -1;
          for (let n = 0; n < liveCount; n++) (u.matrixLive.value as THREE.Vector4[])[n].fromArray(live!.points, n * 4);
          (u.matrixFrame.value as THREE.Vector4).set(pieces.origin.x, pieces.origin.y, pieces.origin.z, pieces.cell);
          const packed = u.matrixPulls.value as THREE.Vector4[], parts = pieces.pulls.slice(0, 12).flatMap(p => [p.x, p.y, p.z]);
          for (let row = 0; row < 9; row++) packed[row].set(parts[row * 4] ?? 0, parts[row * 4 + 1] ?? 0, parts[row * 4 + 2] ?? 0, parts[row * 4 + 3] ?? 0);
          // (The pulls the labels answer for, only where one has been turned since: else nothing is moved, and nothing reckoned.)
          const answered = pieces.answered && pieces.answered.length === pieces.pulls.length && pieces.answered.some((pull, n) => pull.dot(pieces.pulls[n]) < 0.999999) ? pieces.answered : null;
          (u.matrixTurn.value as THREE.Vector2).set(answered ? 1 : 0, Math.min(12, pieces.pulls.length));
          // (Labels waiting for an update are drawn paler; not where the borders are being moved with the pulls: that picture is the one to come.)
          (u.matrixSize.value as THREE.Vector4).set(pieces.dims.x, pieces.dims.y, pieces.dims.z, (pieces.stale && !answered ? -1 : 1) * Math.max(1e-6, pieces.comfortable));
          if (answered) {
            const before = u.matrixPulls0.value as THREE.Vector4[], was = answered.slice(0, 12).flatMap(p => [p.x, p.y, p.z]);
            for (let row = 0; row < 9; row++) before[row].set(was[row * 4] ?? 0, was[row * 4 + 1] ?? 0, was[row * 4 + 2] ?? 0, was[row * 4 + 3] ?? 0);
          }
        } else u.matrixGrid.value = grid ? tintTexture(grid) : null;
        group.materials.forEach((source, slot) => { u[`matcap${slot}`].value = source.matcap; (u.colors.value as THREE.Color[])[slot].copy(source.color); });
        for (let slot = group.materials.length; slot < PREVIEW_MATERIALS; slot++) u[`matcap${slot}`].value = group.materials[0].matcap;
        bounds.getCenter(mesh.position); bounds.getSize(mesh.scale).max(new THREE.Vector3(1e-6, 1e-6, 1e-6));
        mesh.updateMatrixWorld(); mesh.visible = true;
        // (Its shapes' own box: the margin for the edge and outline follows
        // the view, which the occlusion carries across.)
        if (surfaceChanged(mesh, group, group.bounds)) revision++;
        const seen = look(group);
        if (!same(looks.get(mesh), seen)) { looks.set(mesh, seen); looked++; }
      }
      for (let i = drawn.length; i < pool.length; i++) { pool[i].visible = false; letGridsGo(pool[i], null); }
      // (A program of a group no longer drawn, a shape since added or changed, waits no more.)
      queue?.drop(job => !!job.of?.source && !inUse.has(job.of.name));
      shown = drawn.length; shownShapes = []; shownRows = [];
      softTintShown(!softShown.wanted || !shown ? 'off' : softShown.waiting ? 'waiting' : softShown.drawn ? 'ready' : 'unavailable');
      for (const group of drawn) {
        shownRows.push(shownShapes.length);
        if (group.shapes.length <= PICK_ROW) shownShapes.push(group.shapes);
        else for (let at = 0; at < group.shapes.length; at += PICK_ROW) shownShapes.push(group.shapes.slice(at, at + PICK_ROW));
      }
      shownCompiled = pool.slice(0, shown).filter(mesh => boxes.get(mesh)!.now.own).length;
      warpPass?.retain(warps);
      lookAhead(drawn, softShown.wanted);
      return drawn;
    },
    /** Whether every shown group can draw what an occlusion or cast shadows need without a program built in the frame,
     * which would hold it up. Those that are missing are asked for, before any other: a frame goes without that
     * picture meanwhile, and another is asked for once they are built. ('depth': the depth alone, which the
     * screen-space occlusion reads too.) */
    ready(what: Need): boolean {
      if (!queue) return true;
      const missing = lacking(what);
      if (missing.length) without.add(what);
      for (const { own, general, pass } of missing) {
        // (Where the general one did not link here, the group's own, much the shorter, still may.)
        if (own && failed.has(`${general.name} ${pass}`)) want(own, pass, LACKED);
        else want(generalPrograms(keeper, general.kind.warped, general.kind.large), pass, LACKED);
      }
      return !missing.length;
    },
    /** Whether no program is on its way that a frame will be drawn again with. */
    get settled() { return !queue?.jobs.some(job => redraws(job.turn)); },
    /** Whether the frames of a view at rest come as fast as they can, so that something may be learned from their times
     * for good: not while any program waits, since those drawn between two steps of its building come late, and a
     * general one, which is slower, may stand in for it. */
    get timed() { return !queue?.jobs.length; },
    /** How many times as long as its groups' own programs would the last frame can have taken, at most: more than once
     * where a general one stood in for one on its way. (While the view moves, a bent group's other pictures wait for its rest.) */
    get slower() { return slower; },
    /** Whether bent shapes can be drawn here (their warps solved on this GPU). */
    get warps() { return !!warpPass; },
    /** Whether this card has the uniforms for the programs that bend a group through many deformers; and whether the larger ones can be
     * had (for a group of more than PREVIEW_SHAPES shapes, or of more than PREVIEW_VOLUMES grids), which need them too. */
    get roomy() { return roomy; }, get larger(): Larger { return larger; },
    /** The textures sent to the card since this was last asked in which larger forms' far textures lie together, for the page
     * to ask whether the card took them; and what it says where it did not. */
    takeAtlases() { const sent = atlasesSent; if (sent.length) atlasesSent = []; return sent; },
    giveUpAtlas() { giveUpLarger('atlas'); },
    /** The bytes of all of those in use. */
    get atlasBytes() { return pool.reduce((sum, mesh) => sum + (atlases.get(mesh)?.bytes ?? 0), 0); },
    hide() { queue?.drop(job => !!job.of?.source); without.clear(); slower = 1; for (const mesh of pool) mesh.visible = false; shown = 0; shownCompiled = 0; shownShapes = []; shownRows = []; softTintShown(softTint.tint ? 'unavailable' : 'off'); },
    /** Whether picks can read the shown groups here (float render targets). */
    get picks() { return !!renderer && typeof renderer.readRenderTargetPixels === 'function' && renderer.extensions.has('EXT_color_buffer_float'); },
    /** The shape the pixel at (x, y) (from the top left of a view `width` ×
     * `height`) shows, among the groups shown last, where the ray through it
     * meets its surface (world space), and the surface's normal there; null
     * where it shows none of them. The groups are drawn for that one pixel,
     * as they are drawn on screen, and read back: it waits for the GPU. */
    pick(camera: THREE.Camera, x: number, y: number, width: number, height: number): PreviewPick | null {
      if (!renderer || !shown || !api.picks) return null;
      pickedInto ??= pickTarget();
      // The camera's view of that pixel alone: rays as the full view casts them.
      const view = (camera as THREE.PerspectiveCamera | THREE.OrthographicCamera).clone();
      view.matrixWorldAutoUpdate = false;
      view.matrixWorld.copy(camera.matrixWorld); view.matrixWorldInverse.copy(camera.matrixWorldInverse);
      view.setViewOffset(width, height, x - .5, y - .5, 1, 1);
      const previous = renderer.getRenderTarget(), autoClear = renderer.autoClear, color = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
      const read = new Float32Array(4), found: number[][] = [];
      try {
        renderer.setRenderTarget(pickedInto); renderer.autoClear = false; renderer.setClearColor(0x000000, 0);
        for (const pass of [1, 2]) {
          renderer.clear(true, true, false);
          pool.slice(0, shown).forEach((mesh, index) => {
            // (By the general program always: for a pixel its speed is nothing, and it is built once a session, where a
            // group's own would be built anew for the first click after every shape added.)
            const display = mesh.material, u = display.uniforms, { general } = boxes.get(mesh)!.now;
            if (!canStand(general, 'PICK_PASS')) return;
            u.pickPass.value = pass; u.pickIndex.value = shownRows[index];
            mesh.material = materialFor(general, 'PICK_PASS');
            try { renderer.render(mesh, view); } finally { u.pickPass.value = 0; mesh.material = display; }
          });
          renderer.readRenderTargetPixels(pickedInto, 0, 0, 1, 1, read);
          found.push([...read]);
        }
      } finally { renderer.setRenderTarget(previous); renderer.autoClear = autoClear; renderer.setClearColor(color, alpha); }
      const [[px, py, pz, code], [nx, ny, nz]] = found;
      if (!(code >= 1)) return null;
      const row = Math.floor((code - 1) / PICK_ROW), owner = Math.round(code - 1 - PICK_ROW * row), mesh = shownShapes[row]?.[owner];
      const point = new THREE.Vector3(px, py, pz), normal = new THREE.Vector3(nx, ny, nz);
      if (!mesh || !Number.isFinite(point.lengthSq()) || !(normal.lengthSq() > .5)) return null;
      return { mesh, point, normal: normal.normalize() };
    },
    /** The shown groups' surface data into the bound target, depth tested
     * (render-mode.ts): 1, where each pixel's ray meets them (world space)
     * and whose surface it is (1 + its place in its row of `shapes` + 32
     * times that row; the background 0); 3, the surface's normal there and
     * how far the ray runs inside the solid. */
    drawData(renderer: THREE.WebGLRenderer, camera: THREE.Camera, pass: 1 | 3) {
      pool.slice(0, shown).forEach((mesh, index) => {
        // (3 by a program of its own, which a render waits for: the thickness's march is no other picture's.)
        const display = mesh.material, u = display.uniforms, { own, general } = boxes.get(mesh)!.now, picture = pass === 3 ? 'DATA_PASS' : 'PICK_PASS';
        const by = pass === 3 && own && (!builds || drawable(own, picture, 'target', true)) ? own : canStand(general, picture) ? general : null;
        if (!by) return;
        u.pickPass.value = pass; u.pickIndex.value = shownRows[index];
        mesh.material = materialFor(by, picture);
        try { renderer.render(mesh, camera); } finally { u.pickPass.value = 0; mesh.material = display; }
      });
    },
    /** The shown groups' shapes, by group, in rows of 32 (a group of more
     * takes a row for each 32): what a surface code names. */
    get shapes(): readonly THREE.Mesh[][] { return shownShapes; },
    /** The boxes the shown groups are drawn in (scene children). */
    get boxes(): readonly THREE.Object3D[] { return pool.slice(0, shown); },
    /** Draws with every shown group in one matcap and colour (a render's
     * greyball), as `draw` does, then as they were. */
    withLook(matcap: THREE.Texture, color: THREE.Color, draw: () => void) {
      const meshes = pool.slice(0, shown), kept = meshes.map(mesh => {
        const u = mesh.material.uniforms;
        return { matcaps: Array.from({ length: PREVIEW_MATERIALS }, (_, slot) => u[`matcap${slot}`].value as THREE.Texture), colors: (u.colors.value as THREE.Color[]).map(entry => entry.clone()) };
      });
      try {
        for (const mesh of meshes) {
          const u = mesh.material.uniforms;
          for (let slot = 0; slot < PREVIEW_MATERIALS; slot++) { u[`matcap${slot}`].value = matcap; (u.colors.value as THREE.Color[])[slot].copy(color); }
        }
        draw();
      } finally {
        meshes.forEach((mesh, i) => {
          const u = mesh.material.uniforms;
          for (let slot = 0; slot < PREVIEW_MATERIALS; slot++) { u[`matcap${slot}`].value = kept[i].matcaps[slot]; (u.colors.value as THREE.Color[])[slot].copy(kept[i].colors[slot]); }
        });
      }
    },
    /** How many of the shown groups are drawn by their own compiled programs. */
    get compiled() { return shownCompiled; },
    /** Matrix's look along a pull at each pixel, as the groups shown last were drawn: 'off' (not asked for: the
     * tick is off, or no piece is out), 'waiting' (a program for it is being compiled, or waits its turn to be;
     * the check's cells are drawn meanwhile), 'ready' (drawn with it), or 'unavailable' (no group shown can have
     * it: bent shapes, or it did not compile here, this program's or twice this session). */
    get matrixRay(): 'off' | 'waiting' | 'ready' | 'unavailable' {
      return !heldShown.wanted || !shown ? 'off' : heldShown.waiting ? 'waiting' : heldShown.drawn ? 'ready' : 'unavailable';
    },
    /** Draws the shown groups' view depth into the bound target, after the
     * meshes, for the ambient occlusion (occlusion-pass.ts DepthExtra). */
    drawDepth(renderer: THREE.WebGLRenderer, camera: THREE.Camera) {
      for (const mesh of pool.slice(0, shown)) {
        const display = mesh.material, material = pictureMaterial(mesh, 'DEPTH_PASS'), visible = mesh.visible;
        if (!material) continue;
        // The occlusion's own pass hides what is not a model; this draws it alone.
        mesh.material = material; mesh.visible = true;
        try { renderer.render(mesh, camera); } finally { mesh.material = display; mesh.visible = visible; }
      }
    },
    /** What the shown groups' surfaces are, for the occlusion's key. */
    depthKey(out: number[]) { out.push(shown, revision); },
    /** What the cast shadows read besides the surfaces: their materials' pictures, as drawn now. */
    shadowKey(out: number[]) { out.push(looked); },
    /** Occlusion read from the distance field as the colour is drawn, for
     * frames whose every surface is the GPU display's (the screen-space
     * occlusion is then off): `strength` 0 is none; `radius` is how far it
     * reaches, in world units; `power` its darkening curve. */
    setOcclusion(strength: number, radius: number, power: number) {
      occlusion.strength = strength; occlusion.radius = Math.max(radius, 1e-6); occlusion.power = power;
      for (const mesh of pool.slice(0, shown)) applyOcclusion(mesh.material.uniforms);
    },
    /** Ray-traced occlusion (occlusion-pass.ts DepthExtra.occlude), into the
     * bound buffer. 'setup' (setupOcclusion): each shown group sets up the
     * rays of the pixels its surface covers in `depth`, or marks them done
     * once `input` (the running average) has converged. 'trace'
     * (traceOcclusion): each group marches every pixel's ray (`input`) that
     * crosses its box through its shapes, keeping the nearest hit (MIN); where
     * another group lies within the reach (`radius`), its box is drawn grown
     * by the reach, so it covers every pixel whose ray can reach it, its own
     * and its neighbours'. */
    drawOcclusion(renderer: THREE.WebGLRenderer, camera: THREE.Camera, stage: 'setup' | 'trace', o: TracedInputs) {
      const trace = stage === 'trace', size = new THREE.Vector3(), meshes = pool.slice(0, shown), reach = Math.max(o.radius, 1e-6);
      // A group's box is grown only where another group lies within the
      // reach of it: alone, its rays meet only its own shapes, and its own
      // box covers its pixels.
      const gap = (a: THREE.Mesh, b: THREE.Mesh, axis: 'x' | 'y' | 'z') =>
        Math.max(0, Math.abs(a.position[axis] - b.position[axis]) - (a.scale[axis] + b.scale[axis]) / 2);
      const neighboured = (mesh: THREE.Mesh) => meshes.some(other => other !== mesh && Math.hypot(gap(mesh, other, 'x'), gap(mesh, other, 'y'), gap(mesh, other, 'z')) < reach);
      for (const mesh of meshes) {
        const display = mesh.material, material = pictureMaterial(mesh, trace ? 'TRACE_PASS' : 'SETUP_PASS'), u = display.uniforms, visible = mesh.visible, radius = u.aoRadius.value;
        if (!material) continue;
        u.aoDepth.value = o.depth; u.aoHistory.value = o.input;
        (u.aoDepthSize.value as THREE.Vector2).copy(o.depthSize); (u.aoBufferSize.value as THREE.Vector2).copy(o.bufferSize);
        (u.aoUnproject.value as THREE.Vector4).copy(o.unproject); u.aoPerspective.value = o.perspective;
        u.aoFrame.value = o.frame; u.aoShare.value = o.share; u.aoRadius.value = Math.max(o.radius, 1e-6);
        (u.cameraWorld.value as THREE.Matrix4).copy(camera.matrixWorld);
        const grown = trace && neighboured(mesh);
        if (grown) { size.copy(mesh.scale); mesh.scale.addScalar(2 * reach); mesh.updateMatrixWorld(); }
        mesh.material = material; mesh.visible = true;
        try { renderer.render(mesh, camera); }
        finally {
          // Unbound once drawn: the depth pass draws into the depth read
          // here, and a texture a draw reads from where it draws (a
          // feedback loop) makes the graphics card refuse the draw.
          mesh.material = display; u.aoRadius.value = radius; mesh.visible = visible; u.aoDepth.value = null; u.aoHistory.value = null;
          if (grown) { mesh.scale.copy(size); mesh.updateMatrixWorld(); }
        }
      }
    },
    /** Cast shadows (occlusion-pass.ts DepthExtra.shadow), into the bound
     * buffer, one to one with `depth`: each shown group marches every
     * pixel's rays toward the discs of light that cross its box through its
     * shapes (traceShadow), each disc's darkest kept (MIN, a value a disc,
     * in the buffer's two textures). Its box is drawn swept away from each disc, down to the floor
     * and at least across all the groups, and grown to the sides by how far
     * a wide disc's soft shadow spreads, so it covers every pixel its
     * shadows can fall on: other shapes', and the floor's. */
    drawShadow(renderer: THREE.WebGLRenderer, camera: THREE.Camera, o: ShadowInputs) {
      const meshes = pool.slice(0, shown);
      if (!meshes.length) return;
      const all = new THREE.Box3(), low = new THREE.Vector3(), high = new THREE.Vector3(), position = new THREE.Vector3(), size = new THREE.Vector3();
      for (const mesh of meshes) all.expandByPoint(low.copy(mesh.scale).multiplyScalar(-0.5).add(mesh.position)).expandByPoint(high.copy(mesh.scale).multiplyScalar(0.5).add(mesh.position));
      const across = Math.max(all.getSize(size).length(), 1e-6);
      // The discs, and how far each one's shadows are swept at most (a box's
      // corners moved along the light) and spread to the sides (by the sine
      // of the angle its shadow fades over: traceShadow's).
      shadowLights.fill(0);
      const count = Math.min(o.cones.length, SHADOW_CONES), sweeps = new Float32Array(count * 3);
      // (The heights a shadow can be caught at: from the floor, or the lowest shape, to the highest.)
      const bottom = Math.min(all.min.y, o.floor ? o.floorY : Infinity), top = all.max.y;
      for (let c = 0; c < count; c++) {
        // (A row a disc: its direction as long as 1 and its radius; its light, and after the point its part of it.)
        const cone = o.cones[c], toward = cone.direction, long = 1 + Math.max(0, cone.radius);
        shadowLights[c * 4] = toward.x * long; shadowLights[c * 4 + 1] = toward.y * long; shadowLights[c * 4 + 2] = toward.z * long;
        shadowLights[c * 4 + 3] = c === 0 && o.skipKey ? -1 : Math.round(cone.light) + 0.9999 * Math.min(1, Math.max(0, cone.part));
        // (A key left out sweeps nothing.)
        if (c === 0 && o.skipKey) continue;
        // To the floor, as far as its shadow falls: to where the lower edge
        // of its fade lands, which is farther than its middle does (but no
        // more than twice as far: a fade that grazes the floor runs on
        // faintly for ever). A room's disc that crosses the floor's horizon
        // is cast from the middle of its part above it (traceShadow's lean).
        let reach = across;
        const elevation = Math.asin(Math.max(-1, Math.min(1, toward.y))), fade = Math.min(cone.light ? ROOM_SPREAD * cone.radius : cone.radius, SHADOW_WIDEST);
        const lift = cone.light ? Math.max(elevation, 0.5 * (elevation + cone.radius)) : elevation, rise = Math.sin(lift);
        if (o.floor && rise > 0.02) reach = Math.max(reach, (all.max.y - o.floorY) / Math.max(Math.sin(Math.max(lift - fade, 0)), 0.5 * rise));
        sweeps[c * 3] = Math.min(reach, 50 * across); sweeps[c * 3 + 1] = Math.sin(fade); sweeps[c * 3 + 2] = rise;
      }
      for (const mesh of meshes) {
        // Cast by the shadow's own program, on the display's uniforms.
        const display = mesh.material, material = pictureMaterial(mesh, 'SHADOW_PASS'), u = display.uniforms, visible = mesh.visible;
        if (!material) continue;
        const frame = u.aoFrame.value, share = u.aoShare.value;
        u.aoDepth.value = o.depth;
        (u.aoDepthSize.value as THREE.Vector2).copy(o.depthSize); (u.aoBufferSize.value as THREE.Vector2).copy(o.depthSize);
        (u.aoUnproject.value as THREE.Vector4).copy(o.unproject); u.aoPerspective.value = o.perspective;
        (u.cameraWorld.value as THREE.Matrix4).copy(camera.matrixWorld);
        u.aoShare.value = o.floor ? 1 : 0; u.aoFrame.value = o.floorY; u.shadowShares.value = o.shares;
        position.copy(mesh.position); size.copy(mesh.scale);
        low.copy(size).multiplyScalar(-0.5).add(position); high.copy(size).multiplyScalar(0.5).add(position);
        const lowX = low.x, lowY = low.y, lowZ = low.z, highX = high.x, highY = high.y, highZ = high.z;
        for (let c = 0; c < count; c++) {
          const reach = sweeps[c * 3], spread = sweeps[c * 3 + 1], rise = sweeps[c * 3 + 2], toward = o.cones[c].direction;
          if (!(reach > 0)) continue;
          // This group's shadow goes no farther than where the lower edge
          // of its fade, from the group's top, has left the heights anything
          // could catch it at (twice as far as its middle does, at most:
          // the sweep's rule), or its upper edge from the group's bottom,
          // for a light from below: often much nearer than the sweep's most,
          // which is every group's.
          const edge = spread * Math.sqrt(Math.max(0, 1 - toward.y * toward.y)), fall = Math.max(toward.y - edge, 0.5 * rise);
          const own = fall > 1e-6 ? (highY - bottom) / fall : toward.y + edge < -1e-6 ? (top - lowY) / -(toward.y + edge) : Infinity;
          const far = Math.min(reach, own);
          // Along each axis: the sweep, and the fade's breadth across it there.
          const x = -toward.x * far, y = -toward.y * far, z = -toward.z * far;
          const sideX = spread * far * Math.sqrt(Math.max(0, 1 - toward.x * toward.x)), sideY = spread * far * Math.sqrt(Math.max(0, 1 - toward.y * toward.y)), sideZ = spread * far * Math.sqrt(Math.max(0, 1 - toward.z * toward.z));
          low.set(Math.min(low.x, lowX + Math.min(x - sideX, 0)), Math.min(low.y, lowY + Math.min(y - sideY, 0)), Math.min(low.z, lowZ + Math.min(z - sideZ, 0)));
          high.set(Math.max(high.x, highX + Math.max(x + sideX, 0)), Math.max(high.y, highY + Math.max(y + sideY, 0)), Math.max(high.z, highZ + Math.max(z + sideZ, 0)));
        }
        // (Nothing above the highest shape or below the floor catches a shadow.)
        low.y = Math.max(low.y, Math.min(lowY, bottom - 1e-3 * across)); high.y = Math.min(high.y, Math.max(highY, top + 1e-3 * across));
        mesh.position.addVectors(low, high).multiplyScalar(0.5); mesh.scale.subVectors(high, low); mesh.updateMatrixWorld();
        mesh.material = material; mesh.visible = true;
        try { renderer.render(mesh, camera); }
        finally {
          mesh.material = display; u.aoDepth.value = null; u.aoFrame.value = frame; u.aoShare.value = share; mesh.visible = visible;
          mesh.position.copy(position); mesh.scale.copy(size); mesh.updateMatrixWorld();
        }
      }
    },
    get shown() { return shown; },
    dispose() {
      for (const mesh of pool) {
        mesh.removeFromParent();
        const { general, own } = boxes.get(mesh)!;
        for (const programs of [...general.values(), ...own.values()]) letGo(programs);
        contours.get(mesh)?.dispose(); offsets.get(mesh)?.dispose(); atlases.get(mesh)?.dispose();
      }
      renderer?.domElement?.removeEventListener?.('webglcontextlost', reset);
      queue?.dispose(); for (const programs of keeper.general.values()) letGo(programs);
      for (const target of [...unseenTargets.values()].flat()) target.dispose();
      tintGrid?.texture.dispose(); tintGrid = null;
      warpPass?.dispose(); box.dispose(); compileTarget?.dispose(); pickedInto?.dispose(); pool.length = 0;
    },
  };
  return api;
}
