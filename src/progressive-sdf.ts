import * as THREE from 'three';
import { createSDF, normalizeSDFMeshing, DEFAULT_SDF_MESHING, isSDF, sdfGroups, type SDFMeshing, type SDFWasm } from './sdf';
import { createModifiers, sourceGeometry, evaluatedGeometry, type Evaluation } from './modifiers';
import { pinGeometry } from './geometry-leases';
import { instanceModels, isInstance, resolveInstanceSources } from './instances';
import { withDescendants } from './hierarchy';
import { isCage, isGridShapeKind } from './grid-shape';
import { cageCopied, cageGridsCame, cageShowsNewest } from './cage-volumes';
import type { SDFRunner } from './sdf-job';
import type { Softened } from './thin-shape';
import type { CapturedSurface, DisplayGroup } from './display-snapshots';

// (A Cage's copy carries its record and its Detail: its grid is found by them, cage-volumes.ts. Without its Detail the
// copy asked for a Balanced grid of its own whenever the Cage was at another level.)
const fields = ['kind', 'parentId', 'instanceSourceId', 'sliceId', 'sliceFirst', 'sdf', 'volume', 'field', 'fieldTargets', 'unbentBy', 'lattice', 'curve', 'radial', 'scatter', 'hidden', 'isolatedOut', 'shading',
  'cage', 'cageDetail'];
type Row = { model: THREE.Mesh; geometry: THREE.BufferGeometry; matrix: number[]; data: Record<string, unknown>; visible: boolean; name: string };
type Input = { revision: number; key: string; rows: Row[]; quality: SDFMeshing; interacting: boolean; required: THREE.Mesh[]; skipped: THREE.Mesh[]; release: () => void;
  /** A drag began while this settled revision was still being made: it stops
   * waiting, publishes nothing, and leaves the scheduler to the drag. */
  superseded?: boolean };

// One immutable evaluation in flight, one coalesced input, one published result.
// Exact-current validation stays inside createSDF, against the captured graph.
// Only this coordinator advances live presentation to an intermediate revision.
export function createProgressiveSDF(wasm: SDFWasm, objects: THREE.Mesh[], report: (message: string) => void, runner: SDFRunner, invalidate: () => void,
  softenedWords?: (softened: Softened) => string) {
  let lifetime = new AbortController();
  let shared = new Map<THREE.Mesh, Evaluation>();
  let managed = new Set<THREE.Mesh>();
  let required: THREE.Mesh[] = [];
  // Models drawn without a mesh (the GPU display); those a command waiting on
  // the current geometry needs meshed after all (see `withCurrent`); and
  // those the latest evaluation asked left unmeshed.
  let drawn: ReadonlySet<THREE.Mesh> = new Set(), demanded = new Set<THREE.Mesh>(), unmeshed = new Set<THREE.Mesh>();
  let drawnNow: () => ReadonlySet<THREE.Mesh> = () => new Set();
  let quality = { ...DEFAULT_SDF_MESHING }, serial = 0, epoch = 0, disposed = false;
  let translationProof: { rows: Row[]; quality: string } | undefined;
  let desired: Input | undefined, active: Promise<void> | undefined, activeInput: Input | undefined;
  let attempted = '', previous = '', structure = '', identities: THREE.Mesh[] = [];
  let clones: THREE.Mesh[] = [], originals = new Map<THREE.Mesh, THREE.Mesh>();
  let core: ReturnType<typeof createSDF> | undefined, modifiers: ReturnType<typeof createModifiers> | undefined;
  let observed = 0, published = 0, output = new Map<THREE.Mesh, THREE.BufferGeometry>(), captures = new Map<THREE.Mesh, CapturedSurface>();
  let groups: DisplayGroup[] = [], releases: (() => void)[] = [];
  let stats = { triangles: 0, limited: false, limitReason: undefined as string | undefined };
  // The last update's key and its parts (see `update`): the matrices, the rest, and the Cages' grids come and levels.
  const keyed = { key: '', matrices: '[]', rest: '', came: '', values: new Float64Array(0) };
  // The matrices and the rest of the key the last evaluation was asked for with (none after a reset or a retry), and how
  // many evaluations have been asked for by a change of the scene's own, not by Cages' grids alone (see `withCurrent`).
  let asked: { matrices: string; rest: string } | undefined, changes = 0;
  // The models that the evaluation begun last left to the GPU (`attempted` is its key); and which the one published last
  // was, with those it left there, while its surfaces are here (`meshedSince`); and the one begun last, once it has failed
  // (`failedSince`).
  type Taken = { revision: number; without: ReadonlySet<THREE.Mesh> };
  let leftOut: readonly THREE.Mesh[] = [], made: Taken | undefined, failure: Taken & { error: Error } | undefined;
  function clearGraph() {
    core?.dispose(); modifiers?.dispose();
    for (const clone of clones) for (const material of new Set(Array.isArray(clone.material) ? clone.material : [clone.material])) material.dispose();
    core = undefined; modifiers = undefined; clones = []; originals.clear();
  }
  function reset() {
    lifetime.abort(); lifetime = new AbortController(); shared.clear(); translationProof = undefined;
    epoch++; desired?.release(); desired = undefined; activeInput?.release(); activeInput = undefined; active = undefined;
    clearGraph(); releases.forEach(release => release()); releases = []; captures = new Map(); output = new Map(); groups = [];
    previous = ''; attempted = ''; failure = undefined; stats = { triangles: 0, limited: false, limitReason: undefined }; unmeshed = new Set();
    asked = undefined; made = undefined;
  }
  function start(input: Input) {
    const generation = epoch; attempted = input.key; leftOut = input.skipped; activeInput = input; failure = undefined;
    if (!core) {
      clones = input.rows.map(row => {
        const clone = new THREE.Mesh(row.geometry); clone.uuid = row.model.uuid; clone.matrixAutoUpdate = false; originals.set(clone, row.model);
        // (A Cage's copy is shown its drag's previews while the Cage's points are dragged: cage-volumes.ts cageShown.)
        if (isCage(row.model)) cageCopied(clone, row.model);
        return clone;
      });
      const keys = new Set<string>(), prefix = `revision:${generation}:`;
      core = createSDF(wasm, clones, report, {
        run(job, key) { const scoped = prefix + key; keys.add(scoped); return runner.run(job, scoped).finally(() => keys.delete(scoped)); },
        cancel(key) { const scoped = prefix + key; runner.cancel?.(scoped); keys.delete(scoped); },
        // (A warm-up still waiting when a drag begins: sdf.ts warmDrag. Its promise settles, and its key goes, as it is let go.)
        drop(key) { runner.drop?.(prefix + key); },
        dispose() { for (const key of keys) runner.cancel?.(key); keys.clear(); },
      }, softenedWords);
      modifiers = createModifiers(clones, report, core.geometry);
    }
    input.rows.forEach((row, i) => {
      const clone = clones[i]; if (sourceGeometry(clone) !== row.geometry) clone.geometry = row.geometry; clone.userData = row.data; clone.visible = row.visible; clone.name = row.name;
      clone.matrix.fromArray(row.matrix); clone.matrixWorldNeedsUpdate = true;
    });
    core.setMeshing(input.quality);
    core.requireSources(input.required.map(model => clones[input.rows.findIndex(row => row.model === model)]).filter(Boolean));
    core.skip(new Set(input.skipped.map(model => clones[input.rows.findIndex(row => row.model === model)]).filter(Boolean)));
    const evaluator = core, effects = modifiers!, capturedClones = [...clones], origin = new Map(originals);
    evaluator.update(input.interacting);
    const mappedGroups = () => evaluator.displayGroups.map(group => ({ members: group.members.map(mesh => origin.get(mesh)!), dependencies: group.dependencies.map(mesh => origin.get(mesh)!), ready: false, captured: captures }));
    groups = mappedGroups();
    const pending = evaluator.whenIdle(input.interacting, () => !input.superseded).then(() => {
      if (disposed || generation !== epoch || input.revision <= published || input.superseded) return;
      const nextShared = new Map<THREE.Mesh, Evaluation>();
      const next = new Map<THREE.Mesh, CapturedSurface>(), raw = new Map<THREE.Mesh, THREE.BufferGeometry>();
      // (A Cage with no form is in no group, but its surface, none, is given out too, and so what a linked copy of it
      // shows: both stayed on screen in the form the Cage had before, though it takes no part.)
      const links = resolveInstanceSources(capturedClones), owners = new Set([...evaluator.displayGroups.flatMap(group => group.members), ...evaluator.formless]);
      const included = (mesh: THREE.Mesh, visited = new Set<THREE.Mesh>()): boolean => {
        if (owners.has(mesh)) return true;
        if (!isInstance(mesh) || visited.has(mesh)) return false;
        visited.add(mesh); const source = links.get(mesh); return !!source && included(source, visited);
      };
      const dependencies = new Set(evaluator.displayGroups.flatMap(group => group.dependencies));
      effects.update(capturedClones.filter(mesh => included(mesh) || dependencies.has(mesh)));
      const retained: (() => void)[] = [];
      for (const clone of capturedClones) {
        const model = origin.get(clone)!, geometry = evaluator.geometry(clone);
        if (geometry) { raw.set(model, geometry); retained.push(pinGeometry(geometry)); }
        if (!included(clone) && !dependencies.has(clone)) continue;
        const evaluation = evaluatedGeometry(clone);
        if (evaluation) nextShared.set(model, { ...evaluation, source: sourceGeometry(model), owned: false, release: undefined,
          frames: evaluation.frames.map(frame => origin.get(frame)!), arrays: evaluation.arrays.map(entry => ({ ...entry, modifier: origin.get(entry.modifier)! })) });
        const operands = evaluator.displayGroups.find(group => group.members.includes(clone))?.dependencies ?? [];
        const frames = new Map<THREE.Mesh, THREE.Matrix4>();
        for (const frame of new Set([...effects.frames(clone), ...operands, ...operands.flatMap(effects.frames)])) {
          frame.updateWorldMatrix(true, false); frames.set(origin.get(frame)!, frame.matrixWorld.clone());
        }
        clone.updateWorldMatrix(true, false);
        const unmade = evaluator.standsIn(clone);
        next.set(model, { geometry: clone.geometry, pose: clone.matrixWorld.clone(), frames, ...unmade && { unmade } }); retained.push(pinGeometry(clone.geometry));
        if (clone.userData.volumeMetrics) model.userData.volumeMetrics = structuredClone(clone.userData.volumeMetrics);
      }
      releases.forEach(release => release()); releases = retained;
      shared = nextShared; output = raw; captures = next; published = input.revision; made = { revision: input.revision, without: new Set(input.skipped) };
      translationProof = evaluator.displayGroups.length === input.rows.length &&
        evaluator.displayGroups.every(group => group.members.length === 1 && group.dependencies.length === 1)
        ? { rows: input.rows, quality: JSON.stringify(input.quality) } : undefined;
      stats = { triangles: evaluator.triangles, limited: evaluator.limited, limitReason: evaluator.limitReason };
      groups = mappedGroups();
    }).catch(error => {
      if (generation === epoch && !disposed && !input.superseded) {
        translationProof = undefined; failure = { error: error instanceof Error ? error : new Error(String(error)), revision: input.revision, without: new Set(input.skipped) };
      }
    }).finally(() => {
      input.release();
      if (generation !== epoch || disposed || input.superseded) return;
      activeInput = undefined; active = undefined;
      invalidate();
      // Do not capture again here: pending input already owns its click-time graph.
      // (One of the same scene is begun all the same where it needs a model that the one just made left to the GPU: a
      // command asked for that model's mesh meanwhile. Let go of as nothing new, it left the command to read the
      // surface the model was born with, and Drop to Floor put a 24 mm ball down as the 50 mm ball it was made as.)
      // What is let go of so has been made, or has failed, with the one before it: what waits for it by its number
      // (`meshedSince`, `failedSince`) would wait for good.
      if (desired) {
        const next = desired, spared = new Set(next.skipped); desired = undefined;
        if (next.key !== attempted || leftOut.some(mesh => !spared.has(mesh))) start(next);
        else { const told = failure ?? made; if (told?.revision === input.revision) told.revision = next.revision; next.release(); }
      }
    });
    active = pending;
  }
  const api = {
    sharedEvaluation(mesh: THREE.Mesh): Evaluation | null | undefined {
      return managed.has(mesh) ? shared.get(mesh) ?? null : undefined;
    },
    currentGuard() {
      api.update(false); const generation = epoch, key = previous, revision = serial;
      return () => { api.update(false); return !disposed && generation === epoch && revision === serial && key === previous && !active && !failure; };
    },
    /** Runs `action` once the geometry of `targets` (every model's, where none is named) is current, the models a
     * command reads meshed for it; cancelled (an AbortError) if the scene changes while it waits. A Cage's grid that
     * comes meanwhile is no change of the scene's (nobody changed anything): what it brings is waited for too, and the
     * command runs on the scene as it then is (cage-volumes.ts cageGridsCame). */
    async withCurrent(action: () => void, signal?: AbortSignal, targets: THREE.Mesh[] = []) {
      const aborted = () => new DOMException('Geometry command cancelled because its scene changed.', 'AbortError');
      const live = new Set(objects);
      if (disposed || signal?.aborted || targets.some(mesh => !live.has(mesh))) throw aborted();
      const links = resolveInstanceSources(objects);
      // These models evaluate synchronously from source buffers and modifier
      // parameters. Instances inherit their source's readiness, not their kind.
      // Modifier helpers/unknown sources and an unspecified scope retain the full barrier.
      const ordinary = new Set(['sphere', 'cube', 'cylinder', 'suzanne', 'stl', 'null']);
      // An instance is ready when every model it shows is (a picked group's
      // members, through instance chains); one showing none keeps the barrier.
      const independent = (mesh: THREE.Mesh): boolean => {
        if (!live.has(mesh)) return false;
        if (!isInstance(mesh)) return ordinary.has(mesh.userData.kind);
        const models = instanceModels(mesh, objects, links);
        return models.length > 0 && models.every(model => live.has(model) && ordinary.has(model.userData.kind));
      };
      const synchronous = targets.length > 0 && withDescendants(targets, objects).every(mesh => independent(mesh));
      // Hidden SDF models the targets show are meshed for the command, still hidden.
      required = [...new Set(targets.flatMap(mesh => instanceModels(mesh, objects, links).filter(model => isSDF(model) && !model.visible)))];
      // The command reads its targets' surfaces: those drawn without a mesh
      // are meshed for it (with the shapes they meet, sdf.ts), every one
      // when it names none.
      demanded = new Set(targets.length ? withDescendants(targets, objects).flatMap(mesh => isInstance(mesh) ? instanceModels(mesh, objects, links) : [mesh]) : objects);
      api.update(false);
      // (Every evaluation asked for since, but those asked for by Cages' grids alone, is a change of the scene's.)
      const generation = epoch, changed = changes;
      const scope = AbortSignal.any([lifetime.signal, ...(signal ? [signal] : [])]);
      let listener: () => void = () => {};
      try {
        if (scope.aborted || disposed) throw aborted();
        if (synchronous) await Promise.resolve(); // Preserve the cancellation/context-check boundary.
        else await Promise.race([api.whenIdle(), new Promise<never>((_, reject) => { listener = () => reject(aborted()); scope.addEventListener('abort', listener, { once: true }); })]);
        api.update(false);
        if (scope.aborted || disposed || generation !== epoch || changes !== changed || (!synchronous && (active || failure))) throw aborted();
        action();
      } finally { scope.removeEventListener('abort', listener); required = []; demanded = new Set(); }
    },
    /** The models the GPU draws, asked at each update: they need no mesh
     * unless a command asks (see `withCurrent`), and the groups it draws of
     * them alone are not meshed (sdf.ts `skip`). One newly drawn keeps the
     * mesh it has (made no more); one no longer drawn is meshed at once. */
    setDrawn(models: () => ReadonlySet<THREE.Mesh>) { drawnNow = models; },
    /** The models drawn without a mesh at the latest update. */
    get drawn() { return drawn; },
    geometry: (mesh: THREE.Mesh) => output.get(mesh),
    get displayGroups() { return groups; },
    /** Whether those are of the scene as it is made up now. Not once all has been let go of (an Undo, an object more or less)
     * and nothing has been begun since, in a `hold`: what is on show then stays as it is (display-snapshots.ts). */
    get begun() { return !!core; },
    get publishedRevision() { return published; },
    /** The number of the scene as the latest update found it: a surface made for it, or for a later one, bears that number
     * or a higher. And whether the surface of `mesh` has been made since `revision`: the latest evaluation whose surfaces
     * are here is of that scene or a later one, and did not leave the model to the GPU. (One with no surface left, cut
     * away whole, has been made too.) */
    get askedRevision() { return serial; },
    meshedSince: (mesh: THREE.Mesh, revision: number) => !!made && made.revision >= revision && !made.without.has(mesh),
    /** Whether that has failed instead, with nothing begun since: no surface of it is coming until something changes. (One
     * form that cannot be meshed keeps the surfaces of all the scene from being given out.) */
    failedSince: (mesh: THREE.Mesh, revision: number) => !!failure && failure.revision >= revision && !failure.without.has(mesh),
    get pendingInputs() { return Number(!!activeInput) + Number(!!desired); },
    get busy() { return !!active; },
    get meshing() { return { ...quality }; },
    get triangles() { return stats.triangles; }, get limited() { return stats.limited; }, get limitReason() { return stats.limitReason; },
    /** The worker's times for the latest updates (see createSDF). */
    get timing() { return core?.timing ?? {}; },
    setMeshing(patch: Partial<SDFMeshing>) { quality = normalizeSDFMeshing({ ...quality, ...patch }); },
    invalidate() { reset(); invalidate(); },
    retry() { translationProof = undefined; core?.retry(); attempted = ''; previous = ''; asked = undefined; failure = undefined; invalidate(); },
    // `hold`: while interacting, start no new evaluation; something else
    // shows the changing shapes (the GPU drag preview), and the release
    // evaluates as usual.
    update(interacting = false, hold = false) {
      if (disposed) return false;
      const completed = observed !== published; observed = published;
      // The models' settings as they are; copied below only when they differ
      // from the last update's (this runs every frame and pointer move).
      const rows = objects.map(model => {
        model.updateWorldMatrix(true, false);
        return { model, geometry: sourceGeometry(model), matrix: model.matrixWorld.toArray(), visible: model.visible, name: model.name,
          data: Object.fromEntries(fields.filter(key => model.userData[key] !== undefined).map(key => [key, model.userData[key]])) as Record<string, unknown> };
      });
      const links = resolveInstanceSources(objects);
      const dependsOnSDF = (mesh: THREE.Mesh, seen = new Set<THREE.Mesh>()): boolean => {
        if (isSDF(mesh)) return true;
        if (!isInstance(mesh) || seen.has(mesh)) return false;
        seen.add(mesh); const source = links.get(mesh); return !!source && dependsOnSDF(source, seen);
      };
      managed = new Set(objects.filter(mesh => dependsOnSDF(mesh)));
      const nextStructure = JSON.stringify(rows.map(row => [row.model.uuid, row.geometry.uuid, row.data.kind, row.data.parentId, (row.data.sdf as { operation?: string })?.operation, row.visible]));
      if (nextStructure !== structure || objects.length !== identities.length || objects.some((mesh, i) => mesh !== identities[i])) {
        reset(); structure = nextStructure; identities = [...objects];
      }
      // The key: every matrix written out (most of its length), then the
      // rest. The matrices are written again only when one differs from the
      // last update's as a number, and while no part changes the key is
      // the last update's own text: an update that finds nothing changed
      // (every frame of a turning view) writes out no matrix.
      // (And, last, with a Cage in the scene, how many Cages' grids have come or been refused: a Cage's grid comes from the
      // cage helper with nothing in its settings changing, and it is meshed from that grid then, or, refused, not at all.
      // cage-volumes.ts cageGridsCame. With it each Cage's level, which changes nothing until its grid comes. Kept apart
      // from the rest: as a grid comes nobody has changed the scene, nor as a level that could not be made goes back
      // (main.ts putCageDetailBack), and a command waiting for the current geometry waits for what it brings,
      // withCurrent. Nobody can choose a level meanwhile: the Inspector's list is held with the scene.)
      const cages = rows.filter(row => isCage(row.model));
      const rest = JSON.stringify([rows.map(row => [row.data.cageDetail === undefined ? row.data : { ...row.data, cageDetail: undefined }, row.name]),
        quality, interacting, required.map(mesh => mesh.uuid)]);
      const came = cages.length ? `${cageGridsCame()} ${cages.map(row => row.data.cageDetail ?? '').join()}` : '';
      let moved = keyed.values.length !== rows.length * 16;
      if (moved) keyed.values = new Float64Array(rows.length * 16);
      for (let i = 0, at = 0; i < rows.length; i++) {
        const matrix = rows[i].matrix;
        for (let j = 0; j < 16; j++, at++) if (keyed.values[at] !== matrix[j]) { keyed.values[at] = matrix[j]; moved = true; }
      }
      if (moved) keyed.matrices = JSON.stringify(rows.map(row => row.matrix));
      if (moved || rest !== keyed.rest || came !== keyed.came) { keyed.rest = rest; keyed.came = came; keyed.key = `${keyed.matrices}${rest}${came}`; }
      // Drawn without a mesh, unless a command needs it. Only a model left
      // unmeshed that now needs one evaluates again: a guard on the current
      // geometry (currentGuard) stays good as the command lets go of it.
      drawn = drawnNow();
      const skipped = objects.filter(mesh => drawn.has(mesh) && !demanded.has(mesh)), skipping = new Set(skipped);
      // The key, with a mark while a Cage whose points are dragged, meshed here, shows the hand's newest pose
      // (cage-volumes.ts cageShowsNewest). A drag's preview comes from the cage helper with nothing above changing, so
      // it was taken up only at the hand's next pose, or as the meshing's own helper answered: with the hand held
      // still, the mesh stayed a preview or more behind the Cage until the point was let go. Now the newest pose's
      // preview counts as it comes. One with a newer pose behind it is taken up as before, so a drag that keeps moving
      // is meshed just as often, job for job. Where a preview comes before the next pose, its job is sent as it comes
      // and the next pose's look then finds nothing to mesh: a pass more, no job more
      // (scripts/cage-drag-meshes.test.mjs). No mark where the GPU draws the Cage, or shows what moves (`hold`):
      // nothing is meshed of it there while its points are dragged.
      const newest = interacting && !hold && objects.some(mesh => !skipping.has(mesh) && cageShowsNewest(mesh));
      const key = newest ? `${keyed.key}+` : keyed.key;
      const needless = [...unmeshed].every(mesh => skipping.has(mesh));
      if (key === previous && needless) return completed;
      // (Asked for by Cages' grids alone, or by a level put back: the matrices and the rest as the last evaluation was
      // asked for, and nothing left unmeshed that a command now needs.)
      const gridsAlone = needless && asked !== undefined && asked.matrices === keyed.matrices && asked.rest === keyed.rest;
      previous = key; asked = { matrices: keyed.matrices, rest: keyed.rest };
      if (!gridsAlone) changes++;
      // The evaluation keeps its own copy: the models may change under it.
      for (const row of rows) row.data = structuredClone(row.data);
      // Presentation already applies a common translation to a completed surface.
      // Only defer work for an entirely independent analytic scene. Exact-command
      // and release updates pass interacting=false and always use the normal path.
      const proof = translationProof;
      const translationOnly = interacting && !active && !desired && !failure && proof &&
        proof.quality === JSON.stringify(quality) && rows.length === proof.rows.length && rows.length > 0 &&
        rows.every((row, i) => {
          const old = proof.rows[i];
          return row.model === old.model && row.geometry === old.geometry && row.visible && old.visible &&
            isSDF(row.model) && !isGridShapeKind(row.data.kind) && !row.data.parentId &&
            JSON.stringify([row.data, row.name]) === JSON.stringify([old.data, old.name]) &&
            captures.has(row.model) && Math.abs(captures.get(row.model)!.pose.determinant()) >= 1e-12 &&
            row.matrix.every((value, j) => Number.isFinite(value) && ([12, 13, 14].includes(j) || value === old.matrix[j]));
        }) && (() => {
          const independent = sdfGroups(objects, objects);
          return independent.length === rows.length && independent.every(group => group.length === 1 && group[0].operation === 0);
        })();
      if (translationOnly || interacting && hold) { serial++; return true; }
      const pins = [...new Set(rows.map(row => row.geometry))].map(pinGeometry); let released = false;
      const input: Input = { revision: ++serial, key, rows, quality: { ...quality }, interacting, required: [...required], skipped, release() { if (!released) { released = true; pins.forEach(release => release()); } } };
      unmeshed = skipping;
      desired?.release(); desired = undefined;
      // A drag that begins while the last release's settled result is still
      // being made starts at once: that result would be stale before it
      // arrived, and waiting for it froze the preview for up to a second. Its
      // jobs supersede the settled ones, which the worker then drops.
      if (active && interacting && activeInput && !activeInput.interacting) {
        activeInput.superseded = true; activeInput = undefined; active = undefined;
      }
      if (active) desired = input; else start(input);
      return true;
    },
    async whenIdle() {
      api.update(false);
      while (active) await active;
      if (failure) throw failure.error;
    },
    dispose() { disposed = true; reset(); },
  };
  return api;
}
