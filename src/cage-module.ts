// The cage engine (the lab's Rust in cage/) as Esper's cage helper will call it.
//
// scripts/build-wasm.mjs builds the engine as a WebAssembly module of its own,
// without its optional project parts: src/generated/cage.wasm with WebAssembly
// SIMD, and cage-plain.wasm for where SIMD is missing. This file starts one from
// its bytes and makes the calls the lab's own page makes (cage/editor.js,
// prepareField and buildSurfaceCage): the lab's shared scripts pack the cage and
// sample its surface, and the engine builds its grid of distances from those
// samples, either settled or as the quicker preview the lab shows while a point
// is dragged. It adds the true-distance pass (cage/true_distance.rs), the
// cage's points on its surface, which the engine places (cage/surface-cage.js),
// and its surface as the lab exports it (cage/glb.rs).
//
// Nothing here runs on import, and nothing here needs a page: the helper passes
// in the module's bytes and a set of the lab's scripts (src/generated/cage-scripts.js,
// which scripts/build-wasm.mjs wraps from cage/ word for word).

// (The least round a Cage's joins have is the page's choice, made with its others in volume-quality.ts; the page
// itself may not bring this module in: scripts/cage-lazy.test.mjs.)
import { CAGE_LEAST_ROUND } from './volume-quality';
import { cageOuterEdges, cageOuterFaces, cagePartKey } from './cage-parts';

/** A cage as the lab writes it (the model in its files), in the lab's units. */
export interface CageModel {
  verts: number[][];
  cells: number[][];
  creases: Record<string, number>;
  blend: number;
  freeform?: boolean;
  [more: string]: unknown;
}

/** A cage's surface sampled by the lab's scripts, for the engine. */
export interface CageSamples {
  data: Float32Array;
  /** Where the samples' coordinates start: zero, unless the cage lies far out. */
  origin: ArrayLike<number>;
  triangles: number;
}

/**
 * The parts of the lab's shared scripts this module calls (cage.js, subdivision.js,
 * surface-cage.js and junction-blend.js). Each set of scripts holds one engine at a time,
 * so each module needs a set of its own.
 */
/** A face as the lab's topology names it: its cell, which of the cell's six faces, and its four points. */
export type CageLabFace = { ci: number; fi: number; ids: number[] };
/** The lab's topology of a cage, as far as Esper reads it: every face by its key (`count`: how many cells have it; one,
 * for a face of the outside) and every edge. */
export type CageLabTopology = { all: Map<string, CageLabFace & { count: number }>; surface: CageLabFace[]; edges: { ids: number[] }[] };
export interface CageScripts {
  Cage: {
    setKernel(engine: CageEngine): void;
    topology(model: CageModel): unknown;
    /** The pose as the surface is made from it, or the frozen guide where the model has one: it throws where a cell
     * is spoilt. */
    pack(model: CageModel, top: unknown): { contacts: ArrayLike<unknown>; creases: Record<string, number> };
    /** A part's key: its point numbers, ascending, joined by "/". */
    key(ids: readonly number[]): string;
    /** A copy of `model` that an edit may change: its own points, cells and creases. */
    checkpoint(model: CageModel): CageModel;
    /** The structural edits (cage-build.ts editedCage): each changes `model` itself, and throws, in the lab's words,
     * where it refuses. Faces as the topology names them (`ci`, `fi`: the cell and which of its faces). */
    extrudeRegion(model: CageModel, faces: CageLabFace[], distance?: number): CageLabFace[];
    /** An Extrude as it begins (extrudeRegion's own first part, which joins nothing to a facing part): `model` gets the
     * new cells, their end faces `caps` a first step out (`distance`, the lab's own). `frame.corners`: each point of
     * the end faces with the point it left and the way it goes, for each unit of the distance. */
    beginExtrusion(model: CageModel, faces: CageLabFace[]): { caps: CageLabFace[]; distance: number; frame: { corners: { source: number; cap: number; dir: number[] }[] } };
    insetRegion(model: CageModel, faces: CageLabFace[], amount?: number): CageLabFace[];
    split(model: CageModel, edge: { ids: number[] }, at?: number): number;
    /** `base`'s local junction widths and welds carried to `next`, by the engine. */
    transferJunctions(base: CageModel, next: CageModel): void;
  };
  Subdivision: {
    setKernel(engine: CageEngine): void;
    samples(packed: unknown): CageSamples;
    /** The surface's places (`vertices`), and each outer face's chart of them: `n` + 1 a side, row by row. */
    patches(packed: unknown): { vertices: number[][]; grids: ArrayLike<number>[]; n: number };
  };
  SurfaceCage: {
    build(
      model: CageModel, top: unknown, field: CageEngine['field'], sampled: CageSamples, engine: CageEngine,
    ): { points: (ArrayLike<number> | null)[]; vertices: Map<number, number>; edges: Map<string, ArrayLike<number>>; faces: Map<string, ArrayLike<number>>; n: number };
  };
  JunctionBlend: {
    resolved(model: CageModel, origin: ArrayLike<number>): Float32Array;
    configure(engine: CageEngine, bindings: Float32Array): void;
  };
  /** The lab's Slide (cage/edge-slide.js): the rails of a chain or loop of edges, and the cage with it slid. */
  EdgeSlideTool: {
    plan(engine: CageEngine, model: CageModel, edges: { ids: number[] }[], pins?: number[], allowCrossing?: boolean): CageSlide;
  };
}
/** A slide the engine has planned. `rails`: for each point that moves, the point it nears below zero, itself, and
 * the point it nears above. `at`: the cage with the edges slid by a percentage of the way to those points (the model
 * itself at 0); it throws, in the lab's words, where a cell would be spoilt. */
export type CageSlide = { rails: [number, number, number][]; at(percent: number): CageModel };

/** The engine's calls this module makes (the lab's scripts make more). */
export interface CageEngine {
  memory: WebAssembly.Memory;
  input_ptr(length: number): number;
  prepare(triangles: number, pairs: number, blend: number): void;
  prepare_for_view(triangles: number, pairs: number, blend: number, pixel: number): void;
  prepare_exact_edit(triangles: number, pairs: number, blend: number): void;
  set_detail(factor: number): void;
  set_least_round(steps: number): void;
  set_folds_allowed(allowed: number): void;
  subdivision_folded(plan: number, vertices: number): number;
  grid_layout(triangles: number, pairs: number, factor: number): number;
  field(x: number, y: number, z: number): number;
  grid_size(axis: number): number;
  grid_spacing(): number;
  grid_origin(axis: number): number;
  orbit_distances(): number;
  true_distances(): number;
  true_distance_kept(): number;
  export_glb(fine: boolean): number;
  export_buffer_ptr(): number;
  release_obj(): void;
}

/**
 * A cage's grid of distances, in the lab's units. Node (i, j, k) sits at
 * frame + origin + spacing * (i, j, k).
 */
export interface CageGrid {
  /**
   * Where the grid's own coordinates start: zero, unless the cage lies far from zero, when the
   * lab's scripts pick a rounded point near it (Cage.surfaceOrigin in cage/cage.js), so that the
   * engine keeps its precision.
   */
  frame: [number, number, number];
  /** Where the first node sits, from the frame. */
  origin: [number, number, number];
  /** The distance between neighbouring nodes. */
  spacing: number;
  /** Nodes along x, y and z. */
  dims: [number, number, number];
  /**
   * One value per node, x fastest, then y, then z: the distance to the surface, negative inside.
   * A copy, so later builds leave it as it is.
   */
  values: Float32Array;
}

/**
 * Where the settled grid of a cage's samples lies at a Detail factor, as the engine works it out
 * without building it (grid_layout: the very code that builds), in the lab's units.
 */
export interface CageLayout {
  /** Nodes along x, y and z. */
  dims: [number, number, number];
  /** The distance between neighbouring nodes. */
  spacing: number;
  /** Where the first node sits, from the frame. */
  origin: [number, number, number];
  /** The box of the surface's samples, from the frame: least x, y and z, then greatest. */
  bounds: [number, number, number, number, number, number];
}

export interface CageModule {
  /** Whether the engine running is the SIMD build. */
  readonly simd: boolean;
  /** The bytes the engine's memory holds: it grows to fit the largest grid built, and never shrinks (Stats; a fresh
   * engine starts small again, restart). */
  readonly heap: number;
  /** After trueGrid, the deepest value its grid keeps inside at a corner of a cell the surface crosses (the engine's
   * own, as it places the surface), in the lab's units; 0 before any. No corner lies further from the surface than a
   * cell's diagonal where the engine's values beside it are right; were one to read deeper, a Shell wall much thinner
   * than that would open there (cage/true_distance.rs). */
  readonly kept: number;
  /**
   * Build the settled grid, as the lab does when a drag ends. Throws as the lab's scripts do on a
   * cage they refuse (a fold, for one, in a cage that is not freeform). `detail`: how many times
   * finer than the lab's own rule its grid is made (the Cage's Detail); 1, the lab's own, unless
   * given. `choose`, where given, picks the factor once the cage is sampled, from the grid each
   * factor would give (`layout`, as the method of that name), before anything is built. Returns
   * the factor built at.
   */
  settle(model: CageModel, detail?: number, choose?: (layout: (detail: number) => CageLayout) => number): number;
  /**
   * Build the grid while a point is dragged, as the lab does: the engine's quicker preview, on a
   * slightly coarser grid, where no branches touch and no crease is above 0.6; otherwise its exact
   * build, which reuses the drag's earlier work. Returns which it made. `pixel` is the size of a
   * pixel of the view at the form, in the lab's units (the lab passes the view's height over at
   * most 340 rows: cage/editor.js, paint). `detail` as for settle.
   */
  preview(model: CageModel, pixel: number, detail?: number): 'preview' | 'exact';
  /**
   * The grid a settle of the latest build's samples makes at Detail `detail`, worked out by the
   * engine without building it: the same nodes and spacing as that settle's grid, by construction.
   */
  layout(detail: number): CageLayout;
  /**
   * The latest build's grid, with the engine's own values: true near the surface, and too large
   * beyond a few grid steps.
   */
  grid(): CageGrid;
  /**
   * The latest build's grid with true distances (cage/true_distance.rs): the engine's sign
   * everywhere and its values at every corner of a cell the surface crosses, to the bit, so the
   * surface is the engine's; within 4 grid steps its values where they lie within a tenth of a
   * step of the distance to the nearest surface point, and that distance from four tenths of a
   * step on, passing over from the one to the other between; and further off that distance,
   * carried out from the places where the grid's sign changes.
   */
  trueGrid(): CageGrid;
  /**
   * Each control point's place on the latest build's surface, in the cage's own coordinates, or
   * null where it has none: a point inside the cage, and a point whose part of the surface lies
   * buried in another branch (the lab reaches those through its control cage). Where a freeform
   * cage has collapsed so that none has a place, the lab offers the control points themselves.
   */
  surfacePoints(): ([number, number, number] | null)[];
  /**
   * Where the latest build's surface has the cage's outer edges and faces (cage-parts.ts, in its order), in the
   * lab's units: each edge as the places along it, from its lower point to its higher, the same number for every
   * edge, null for a place the surface does not have (one buried where branches run together); each face as its
   * middle, or null.
   */
  surfaceParts(): { edges: (([number, number, number] | null)[] | null)[]; faces: ([number, number, number] | null)[] };
  /**
   * The latest build's whole outer surface, patch by patch: a place for each corner of each outer face's chart (`at`,
   * three numbers each in the lab's units, where the patch itself has it, not brought to the form's surface as
   * `surfaceParts` are: what is buried in another part would be brought out onto that part's), and for each face of the cage
   * (cage-parts.ts cageOuterFaces, in its order) its chart's corners, `side` rows of `side` (`charts`), and which of
   * the cage's points stands at the first and the last of its first row, then of its last (`corners`; -1 for none).
   */
  surfaceSkin(): { side: number; at: Float32Array; charts: Uint32Array; corners: Int32Array };
  /**
   * A fresh engine of the same build in place of this one, which is not used again: the lab's
   * scripts are given to it. (An engine whose run stopped part way, out of memory, say, cannot be
   * trusted after; and an engine's memory never shrinks.)
   */
  restart(): CageModule;
  /** The lab's Slide planned for `edges` of `model` (each by its two points); folds allowed, as Esper's drags are
   * free. It throws, in the lab's words, where the edges are no chain or loop that can slide. */
  slide(model: CageModel, edges: number[][]): CageSlide;
  /** `edit` run with the lab's scripts told that cells may be folded, as Esper's drags leave them (`cells`), or that the
   * surface's own charts may be too (`charts`): for an edit they have refused. */
  folding<T>(may: 'cells' | 'charts', edit: () => T): T;
  /** The latest build's field at a point in the lab's units, the frame included: below zero inside. */
  field(x: number, y: number, z: number): number;
  /**
   * The latest build's surface as the lab exports it, at its usual density: nine numbers a triangle,
   * its corners, in the lab's units, the frame included.
   */
  surface(): Float32Array;
}

/**
 * A binary glTF of one mesh, as the engine writes it (cage/glb.rs: positions, normals, then the
 * triangles' corners), as triangles: nine numbers each, moved by `frame`.
 */
export function glbTriangles(view: DataView, frame: ArrayLike<number>): Float32Array {
  const length = view.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(view.buffer, view.byteOffset + 20, length)));
  const [positions, , corners] = json.accessors as { bufferView: number; componentType: number; count: number }[];
  const start = (accessor: { bufferView: number }) => 28 + length + (json.bufferViews[accessor.bufferView].byteOffset ?? 0);
  const at = start(positions), from = start(corners), wide = corners.componentType === 5125;
  if (corners.count % 3) throw new Error('The cage\'s surface is not made of triangles.');
  const triangles = new Float32Array(corners.count * 3);
  for (let i = 0; i < corners.count; i++) {
    const corner = wide ? view.getUint32(from + 4 * i, true) : view.getUint16(from + 2 * i, true);
    if (corner >= positions.count) throw new Error('The cage\'s surface names a corner it does not have.');
    for (let axis = 0; axis < 3; axis++) triangles[i * 3 + axis] = view.getFloat32(at + 12 * corner + 4 * axis, true) + frame[axis];
  }
  return triangles;
}

/**
 * Start the cage engine from the bytes of its builds, as the lab's page does: the SIMD build where
 * this WebAssembly takes it, otherwise the plain one. Give one alone to start that one.
 */
export async function loadCageModule(
  builds: { simd?: BufferSource; plain?: BufferSource }, scripts: CageScripts,
): Promise<CageModule> {
  const simd = !!builds.simd && WebAssembly.validate(builds.simd);
  const source = simd ? builds.simd : builds.plain;
  if (!source) {
    throw new Error(builds.simd ? 'This browser cannot run the cage engine with SIMD, and no plain build was given.'
      : 'No build of the cage engine was given.');
  }
  const { module, instance } = await WebAssembly.instantiate(source, {});
  return startCageModule(module, simd, scripts, instance);
}

/** The cage engine of the build `compiled` (`instance`: one started already), with the lab's scripts. */
function startCageModule(compiled: WebAssembly.Module, simd: boolean, scripts: CageScripts,
  instance = new WebAssembly.Instance(compiled, {})): CageModule {
  const engine = instance.exports as unknown as CageEngine;
  scripts.Cage.setKernel(engine);
  scripts.Subdivision.setKernel(engine);
  let latest: { model: CageModel; top: unknown; sampled: CageSamples; pairs: number } | undefined;
  /** The samples, as the engine takes them, in its input. */
  function input(sampled: CageSamples) {
    const at = engine.input_ptr(sampled.data.length);
    new Float32Array(engine.memory.buffer, at, sampled.data.length).set(sampled.data);
  }

  /** The grid a settle of the samples in the engine's input (`triangles` of them, `pairs` contacts) makes at `detail`. */
  function layoutOf(triangles: number, pairs: number, detail: number): CageLayout {
    const at = engine.grid_layout(triangles, pairs, detail);
    const [nx, ny, nz, spacing, ...rest] = new Float32Array(engine.memory.buffer, at, 13);
    return { dims: [nx, ny, nz], spacing, origin: [rest[0], rest[1], rest[2]], bounds: [rest[3], rest[4], rest[5], rest[6], rest[7], rest[8]] };
  }

  // cage/editor.js, prepareField: a pixel above zero asks for the grid while dragging. The Detail
  // factor is set before every build, so each is made at its own; the least round with it.
  function build(model: CageModel, pixel: number, detail = 1, choose?: (layout: (detail: number) => CageLayout) => number) {
    const top = scripts.Cage.topology(model);
    const packed = scripts.Cage.pack(model, top);
    const sampled = scripts.Subdivision.samples(packed);
    input(sampled);
    const pairs = packed.contacts.length;
    const quick = pixel > 0 && !pairs && !Object.values(packed.creases).some(weight => weight > .6);
    if (choose) detail = choose(factor => layoutOf(sampled.triangles, pairs, factor));
    scripts.JunctionBlend.configure(engine, scripts.JunctionBlend.resolved(model, sampled.origin));
    engine.set_detail(detail);
    engine.set_least_round(CAGE_LEAST_ROUND);
    if (quick) engine.prepare_for_view(sampled.triangles, pairs, model.blend, pixel);
    else if (pixel > 0) engine.prepare_exact_edit(sampled.triangles, pairs, model.blend);
    else engine.prepare(sampled.triangles, pairs, model.blend);
    latest = { model, top, sampled, pairs };
    return { quick, detail };
  }
  function built() {
    if (!latest) throw new Error('The cage has not been built yet.');
    return latest;
  }
  // cage/editor.js, buildSurfaceCage: the engine places each corner of the latest build's charts. (Once a build:
  // its points' places and its edges' and faces' are read from the same charts.)
  type Charted = ReturnType<CageScripts['SurfaceCage']['build']>;
  let chartedOf: typeof latest, chartedAs: Charted | undefined;
  function charted(): Charted {
    const now = built();
    if (chartedOf === now && chartedAs) return chartedAs;
    const { model, top, sampled } = now;
    // (The lab looks for a point's place as far from its chart as the Junction blend reaches; the fillet laid is
    // no narrower than the least round of the grid just built, and a point is placed by what was laid.)
    const laid = { ...model, blend: Math.max(model.blend, CAGE_LEAST_ROUND * engine.grid_spacing()) };
    chartedAs = scripts.SurfaceCage.build(laid, top, engine.field, sampled, engine); chartedOf = now;
    return chartedAs;
  }
  const place = (surface: Charted, index: number | undefined): [number, number, number] | null => {
    const point = index === undefined ? null : surface.points[index];
    return point ? [point[0], point[1], point[2]] : null;
  };
  /** Where the patches themselves have the places of the charts, as SurfaceCage.build has them: the samples' own guide,
   * but for a cage whose form is held from before a cut (`frozen`), whose guide is the old cage's, numbered otherwise. */
  function skinPlaces(model: CageModel, top: unknown, sampled: CageSamples): ArrayLike<number>[] {
    const guide = (sampled as CageSamples & { guide?: { vertices: ArrayLike<number>[] } }).guide;
    return (!model.frozen && guide || scripts.Subdivision.patches({ vertices: model.verts, creases: model.creases, detail: model.detail, freeform: model.freeform, quads: (top as { surface: { ids: number[]; ci: number; fi: number }[] }).surface.map(face => ({ ids: face.ids, owner: face.ci, face: face.fi })) })).vertices;
  }
  function read(values: () => number): CageGrid {
    const { sampled } = built();
    const dims = [0, 1, 2].map(axis => engine.grid_size(axis)) as [number, number, number];
    // The call may grow the engine's memory, so the view is made after it.
    const pointer = values();
    return {
      frame: [0, 1, 2].map(axis => sampled.origin[axis]) as [number, number, number],
      origin: [0, 1, 2].map(axis => engine.grid_origin(axis)) as [number, number, number],
      spacing: engine.grid_spacing(),
      dims,
      values: new Float32Array(engine.memory.buffer, pointer, dims[0] * dims[1] * dims[2]).slice(),
    };
  }
  return {
    simd,
    get heap() { return engine.memory.buffer.byteLength; },
    get kept() { return latest ? engine.true_distance_kept() : 0; },
    settle: (model, detail, choose) => build(model, 0, detail, choose).detail,
    preview: (model, pixel, detail) => {
      if (!(pixel > 0)) throw new Error('A preview needs the size of a pixel at the form.');
      return build(model, pixel, detail).quick ? 'preview' : 'exact';
    },
    // (Its samples put back in the engine's input first, whatever has used it since.)
    layout: detail => {
      const { sampled, pairs } = built();
      input(sampled);
      return layoutOf(sampled.triangles, pairs, detail);
    },
    restart: () => startCageModule(compiled, simd, scripts),
    slide: (model, edges) => scripts.EdgeSlideTool.plan(engine, model, edges.map(ids => ({ ids: [...ids] })), model.pins as number[] | undefined, true),
    folding: (may, edit) => {
      engine.set_folds_allowed(1);
      // (An engine of another name to the scripts: what they keep of the charts was made with folds told of.)
      if (may === 'charts') scripts.Subdivision.setKernel({ ...engine, subdivision_folded: () => 0 });
      try { return edit(); } finally { engine.set_folds_allowed(0); if (may === 'charts') scripts.Subdivision.setKernel(engine); }
    },
    grid: () => read(() => engine.orbit_distances()),
    trueGrid: () => read(() => engine.true_distances()),
    // cage/editor.js, buildSurfaceCage: the engine places each corner of the surface's charts.
    surfacePoints: () => {
      const { model } = built(), surface = charted();
      return model.verts.map((_, id) => place(surface, surface.vertices.get(id)));
    },
    // The lab's charts again (cage/surface-cage.js chartLayout): an edge is a row of its face's chart, a face's
    // middle the middle of its chart (of the four about it, where the chart has an even number of places a side).
    surfaceParts: () => {
      const { model } = built(), surface = charted(), side = surface.n + 1, half = surface.n >> 1;
      const edges = cageOuterEdges(model).map(edge => {
        const row = surface.edges.get(cagePartKey(edge));
        const along = row ? Array.from(row, index => place(surface, index)) : [];
        return along.length === side ? along : null;
      });
      const faces = cageOuterFaces(model).map(ids => {
        const chart = surface.faces.get(cagePartKey(ids));
        if (!chart || chart.length !== side * side) return null;
        const about = surface.n % 2 ? [half * side + half, half * side + half + 1, (half + 1) * side + half, (half + 1) * side + half + 1] : [half * side + half];
        const places = about.map(index => place(surface, chart[index]));
        if (!places.every(Boolean)) return null;
        return [0, 1, 2].map(axis => places.reduce((sum, at) => sum + at![axis], 0) / places.length) as [number, number, number];
      });
      return { edges, faces };
    },
    surfaceSkin: () => {
      const { model, top, sampled } = built(), surface = charted(), side = surface.n + 1, faces = cageOuterFaces(model), guide = skinPlaces(model, top, sampled);
      const at = new Float32Array(3 * surface.points.length).fill(NaN), charts = new Uint32Array(side * side * faces.length), corners = new Int32Array(4 * faces.length).fill(-1);
      for (let i = 0; i < surface.points.length; i++) { const point = guide[i] ?? place(surface, i); if (point) at.set([point[0], point[1], point[2]], 3 * i); }
      faces.forEach((ids, f) => {
        const chart = surface.faces.get(cagePartKey(ids));
        if (!chart || chart.length !== side * side) return;
        charts.set(chart, side * side * f);
        [0, side - 1, side * (side - 1), side * side - 1].forEach((i, k) => { corners[4 * f + k] = ids.find(id => surface.vertices.get(id) === chart[i]) ?? -1; });
      });
      return { side, at, charts, corners };
    },
    field: (x, y, z) => {
      const { origin } = built().sampled;
      return engine.field(x - origin[0], y - origin[1], z - origin[2]);
    },
    // cage/surface-export.js, bake: the engine extracts the surface of its latest grid, at the density the
    // lab exports unless Fine is asked for, in the samples' own coordinates; the frame moves it back.
    surface: () => {
      const { sampled } = built();
      const length = engine.export_glb(false);
      if (!length) throw new Error('The cage\'s surface could not be made.');
      try {
        return glbTriangles(new DataView(engine.memory.buffer, engine.export_buffer_ptr(), length), sampled.origin);
      } finally { engine.release_obj(); }
    },
  };
}
