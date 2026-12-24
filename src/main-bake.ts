// Bake SDF, cut out of main.ts (docs/main-ts-split.md): a form as it is shown made one new SDF object, and the host
// Mesh Master and the Hollower are given (what Export STL would write of the form, the form stowed as they bake).
// main() makes it where this code stood, and hands it what it may reach (main-context.ts).
import * as THREE from 'three';
import { withDescendants, parentOf } from './hierarchy';
import { sdfAssemblies, sdfShells, sdfScopeGroups, sdfAssemblyReaches, sdfScopeReaches, sdfPiecesApart } from './sdf-scope';
import { stlTriangles, downloadSTL } from './stl';
import { createMeshMasterPanel } from './mesh-master-panel';
import { createHollowerPanel } from './hollower-panel';
import { hollowVoxelSize, bakeFailure, bakeTriangleRefusal, bakeVoxelSize, bakeWall, formatLength, BAKE_WALL_VOXELS, MESHER_LIMIT } from './hollower';
import { geometryFromMeshData, weldPositions } from './mesh-data';
import { isLocator } from './locator';
import { sourceGeometry } from './modifiers';
import { isModifier } from './modifier-objects';
import { cageFormless, cagesFormless, cageRefused, cageUnmade, cagesAwaited, cagesComing, cagesLeftOut, formsAwaited, formsComingSaid, formsComingWhen, isObjectHidden, isObjectVisible, setObjectsHidden, applyObjectVisibility } from './object-visibility';
import { cageAwaited, cageBounds, cageBuilt, cageGuessBounds, cagesSettled, cageTroubled, type CageLeftOut } from './cage-volumes';
import { isCage, isGridShape } from './grid-shape';
import { resolveInstanceSources, instanceModels } from './instances';
import { exportCages, exportObjects, shellForm, exportSDFSources, onePieceAtATime } from './export-selection';
import { panelRefusal, panelRefused } from './panel-refusal';
import { outOfMemory } from './worker-stop';
import { setWireDisplay } from './wire-display';
import { isSDF, normalizeSDF, sdfCutReach, sdfOperationCode, volumeAsk, type SDFMeshing } from './sdf';
import { bendsOf, changedBendsLine, keepingBends, scopedModifiers } from './sdf-deformation';
import { keysFor } from './hotkeys';
import { normalizeVolumeSettings, MAX_VOLUME_MEMORY_MB } from './volume-types';
import { prepareVolumeConversion } from './volume-conversion';
import { VOLUME_DETAIL_PRESETS, volumeDetailId } from './volume-quality';
import { volumeSourcePositions, volumeDescriptor } from './volume-source';
import { setupSDFGuide } from './sdf-guide';
import { type ModelMesh, type Shading } from './scene-state';
import type { createSDFWorker } from './sdf-worker-client';
import type { createVolumeTextures } from './volume-textures';
import type { BakeJob, Work, Stage, Edits, Chosen, Busy, Registry } from './main-context';

export type BakeDeps =
  Pick<Stage, 'objects' | 'workplane' | 'selection' | 'modifiers' | 'sdf' | 'renderer' | 'scene'> &
  Pick<Edits, 'beginEdit' | 'commitEdit' | 'report' | 'invalidate'> &
  Pick<Chosen, 'getSelected'> &
  Pick<Busy, 'isInteracting' | 'finishDrawing' | 'setSceneBusy'> &
  Pick<Registry, 'rootCutters' | 'cuttersNear' | 'worldBounds' | 'groupUnder' | 'registerObject' | 'updateObjectCount' | 'cuttingSDFs'> & {
  selectionSTL: (chosen?: readonly ModelMesh[], meshing?: Partial<SDFMeshing>, spared?: ReadonlySet<THREE.Mesh>) => Promise<DataView<ArrayBuffer>>;
  slicedSolids: (chosen?: readonly ModelMesh[]) => Promise<number>;
  modelMaterial: (mesh?: boolean) => THREE.MeshMatcapMaterial;
  getActiveShading(): Shading;
  work: Work;
  sdfWorker: ReturnType<typeof createSDFWorker>;
  sdfDisplayOn: () => boolean;
  volumeTextures: ReturnType<typeof createVolumeTextures>;
  module: WebAssembly.Module;
  activeMatcap: () => THREE.Texture | null;
};

export function createBake(deps: BakeDeps) {
  const {
    getSelected, objects, rootCutters, selectionSTL, slicedSolids, cuttersNear, worldBounds, isInteracting, workplane, finishDrawing, setSceneBusy, modelMaterial,
    getActiveShading, groupUnder, beginEdit, registerObject, selection, modifiers, updateObjectCount, commitEdit, work, sdfWorker, sdfDisplayOn,
    volumeTextures, sdf, renderer, cuttingSDFs, report, module, activeMatcap, scene, invalidate,
  } = deps;
  // What a bake (the Bake SDF command's, the Hollower's) stands in for, read
  // before any meshing, as the selection can change while that runs. `form`:
  // the selection, or with nothing selected the scene's top-level objects
  // that are shown and hold something exported (not an empty null, a mood
  // board, or what is hidden already). `chosen`: what it meshes, as Export
  // STL would write it; for a bake, which hides `form` and everything beneath
  // it, a selected shape's children too, as a group's are (each shown one
  // that is no cutter: those still cut it, as for a shape alone), so that
  // what is baked and what is hidden are the same (a knob beneath a ball
  // was hidden with it and not baked: lost, unsaid). Mesh Master hides
  // nothing, and starts from what Export STL writes: a selected shape alone.
  // `label`: what it meshes, as the Scene list names it (`written`, less
  // nulls and modifiers). `sources`: the SDFs its mesh is made
  // of. `held`: the finest detail a To SDF object or a Cage among them holds,
  // in scene units (one scaled unevenly: as fine as keeps the count of its
  // voxels).
  // `walled`: some of them are hollowed already (a Shell, a wall of their own).
  // `blend`: the largest blend among its solids. A group meets what is around
  // it with that (its neighbours, and the cutters that cut it:
  // rust/src/sdf.rs scoped_group), so the new object takes it, and what
  // stays live around it meets it as it met the form.
  // `spared`: a cutter at the scene's root that is not part of the form will
  // reach the new object too, which lands at the root; baked in as well, it
  // would cut twice (a smooth one deeper than before: 8% of a sphere's volume
  // gone in one measured case). So it is left out of the bake's mesh and goes
  // on cutting, live (those of them that reach the form are named when it is
  // baked: cuttersNear). Cutters grouped with the form's shapes stop reaching
  // what is baked, and are baked in; so are those the form holds.
  // `slice`: the Slice's mark it keeps, if any (bakeSlice).
  // `taken`: for a bake that hides what it stands for, the cuts it would take away from shapes it leaves out (cutsTaken).
  // `grows`: for such a bake, the neighbours whose fillet with it may grow (filletsGrown).
  const listed = (meshes: readonly THREE.Mesh[]) => meshes.length <= 2 ? meshes.map(mesh => mesh.name).join(' and ') : `${meshes[0].name} and ${meshes.length - 1} more`;
  type BakeSubject = { chosen: ModelMesh[]; form: ModelMesh[]; label: string; written: ModelMesh[]; sources: ModelMesh[]; spared: ModelMesh[];
    held: { voxel: number; name: string } | null; walled: boolean; blend: number; slice: BakeSlice | null; taken: CutsTaken | null; grows: ModelMesh[] };
  // A bake must never take a cut away from a shape it leaves out (the review of 19 December): it hides what it stands
  // for (`stowed`), the cutters there with it, and a hidden cutter cuts nothing. With a cutter selected that had a knob
  // beneath it, the bake took the two and hid the cutter, and the hole it made in a ball not selected closed, unsaid
  // (3.65% more in the file). Such a bake does nothing, and says which (bakeRefusal; the Hollower as it opens). A cutter
  // cuts a shape here as a cut's reach is judged: by its scope (sdf-scope.ts: a grouped one only its own branch), then
  // as far as the Blend the cut is made with, the largest of its own and the shapes' it cuts (sdf.ts sdfCutReach: a
  // cutter of Blend 0 among shapes of Blend 10 mm bit a neighbour 8 mm clear of it). Where a Field, Lattice, mirror or
  // array moves the cutter or the shape, by the cut's reach too, never as fact: a Symmetry, a Radial or a path copies the
  // finished mesh, cut where its original stands (modifiers.ts), and a bent shape is judged by its box grown as far as it
  // can be moved. (Judged by scope alone, such a shape stopped a bake or the Hollower wherever it was: Pot 300 mm off in a
  // hidden Symmetry group, the review of track P, 21 December; and Bake SDF of Ball and Cut, which bite Ball alone, held
  // in a Symmetry with Other, refused for Other, where the bake leaves all 33,458 samples of Other as they were.) The
  // shapes are all that stay live, hidden ones too (as the cut tools judge them: shown again, a shape hidden by its owner
  // or isolated out of view was found with its cut gone, unsaid), but not one inside a bake's hidden originals, at any
  // depth: a copy put by, which takes no part (main-tools.ts).
  // `may`: some cut is told only by boxes, and so is said not as fact; `pairs`: which cutter may cut which shape. Null
  // with none. `hiding`: cutters it hides besides (the Hollower's own, panelOwn); `counts`: which shapes left out are
  // asked about.
  type CutsTaken = { cutters: ModelMesh[]; shapes: ModelMesh[]; may: boolean; pairs: { cutter: ModelMesh; shape: ModelMesh }[] };
  const putBy = (mesh: THREE.Mesh) => {
    for (let at: THREE.Mesh | null = mesh; at; at = parentOf(at, objects)) if (at.userData.bakeOriginals === true && at.userData.hidden === true) return true;
    return false;
  };
  // `meshes` in the Scene list's order (outliner.ts): each object beneath its parent, depth first, siblings in the
  // scene's order; any the walk never reaches after them, in the scene's order.
  const inSceneList = <T extends THREE.Mesh>(meshes: readonly T[]): T[] => {
    const children = new Map<THREE.Mesh | null, THREE.Mesh[]>();
    for (const object of objects) {
      const parent = parentOf(object, objects);
      let some = children.get(parent);
      if (!some) children.set(parent, some = []);
      some.push(object);
    }
    const at = new Map<THREE.Mesh, number>(), stack = [...children.get(null) ?? []].reverse();
    for (let object = stack.pop(); object; object = stack.pop()) {
      if (at.has(object)) continue;
      at.set(object, at.size);
      const below = children.get(object) ?? [];
      for (let i = below.length - 1; i >= 0; i--) stack.push(below[i]);
    }
    const place = (mesh: THREE.Mesh) => at.get(mesh) ?? at.size + objects.indexOf(mesh as ModelMesh);
    return [...meshes].sort((a, b) => place(a) - place(b));
  };
  // How a cutter cuts the shapes that stay live, judged as said above (cutsTaken). `cut`: those that cut now, as main.ts
  // cuttingSDFs has them (a hidden one cuts nothing); `solids()`: the shapes that can keep a cut; `cuts(cutter, shape)`:
  // 'no', 'may' or 'yes'. Both worked out when first asked (most bakes hide no cutter). `gone`: what a bake would hide
  // with its form, which cuts nothing then. (The Hollower judges a shape on show by it too: collectForm.)
  function cutJudge(gone: (model: THREE.Mesh) => boolean) {
    const models = objects.filter(isSDF), held = sdfAssemblies(models, objects);
    const cut = (model: THREE.Mesh) => (normalizeSDF(model.userData.sdf).operation !== 'union' || held.has(model)) && !isObjectHidden(model, objects);
    // (A Cage whose form could not be made takes no part, whatever its eye says: it has no form to keep a cut in, and
    // the bake leaves it out and says so, bakeSDFCommand. One with no grid yet has no box: any cut there "may". Bake SDF
    // and the Hollower wait for such a Cage first, where it counts (unmadeMet), so that after the wait it is one the
    // helper could not make just now, in trouble, which is asked for again after a wait and takes part once it comes: a
    // cut there lost would be lost unsaid. One drawn from a grid it showed before, its newest still to come (its points
    // just moved, or its Detail just chosen), is judged by the box its newest surface may reach, its guess box
    // (cage-volumes.ts cageGuessBounds), with the box it shows, each grown by the cut's whole reach (sdf.ts sdfCutReach):
    // judged by the grid it showed, a cut its newest form had moved into was baked away, unsaid (the final review of 22
    // December). Where a cut may reach it, Bake SDF and the Hollower wait for it too (unmadeMet), and judge again.)
    let found: typeof models | null = null, judged: ((cutter: THREE.Mesh, shape: THREE.Mesh) => 'no' | 'may' | 'yes') | null = null;
    const solids = () => found ??= models.filter(model => !held.has(model) && normalizeSDF(model.userData.sdf).operation === 'union' && !putBy(model)
      && !cageRefused(model));
    const judge = () => {
      const awaitedBox = (mesh: THREE.Mesh) => isCage(mesh) && cageAwaited(mesh) && !cageBounds(mesh).isEmpty() ? cageGuessBounds(mesh).union(cageBounds(mesh)) : undefined;
      const paths = sdfScopeGroups(models, objects), reach = sdfCutReach([...solids(), ...models.filter(cut)], objects, mesh => !gone(mesh), awaitedBox);
      const moved = (mesh: THREE.Mesh) => scopedModifiers(mesh, objects).length > 0, unknown = (mesh: THREE.Mesh) => isCage(mesh) && cageBounds(mesh).isEmpty();
      return (cutter: THREE.Mesh, shape: THREE.Mesh) => {
        const assembly = held.get(cutter)?.[0];
        if (!(assembly ? sdfAssemblyReaches(assembly.scope, paths.get(shape)) : sdfScopeReaches(paths.get(cutter), paths.get(shape)))) return 'no';
        if (unknown(shape)) return 'may';
        if (!moved(cutter) && !moved(shape)) return reach(cutter, shape);
        return reach(cutter, shape) === 'no' ? 'no' : 'may';
      };
    };
    return { models, cut, solids, cuts: (cutter: THREE.Mesh, shape: THREE.Mesh) => (judged ??= judge())(cutter, shape) };
  }
  function cutsTaken(stowed: ReadonlySet<THREE.Mesh>, hiding: readonly THREE.Mesh[] = [], counts: (shape: THREE.Mesh) => boolean = () => true): CutsTaken | null {
    const gone = (model: THREE.Mesh) => stowed.has(model) || hiding.includes(model);
    const { models, cut, solids, cuts } = cutJudge(gone);
    const cutters = models.filter(model => gone(model) && cut(model));
    if (!cutters.length) return null;
    const left = solids().filter(model => !gone(model) && counts(model));
    const pairs = cutters.flatMap(cutter => left.flatMap(shape => { const how = cuts(cutter, shape); return how === 'no' ? [] : [{ cutter, shape, how }]; }));
    // (Each in the Scene list's order, beneath its parent, not cutter by cutter as found: the fourth round's check found
    // them named in the scene's own list's order, a group's shapes after a shape below the group.)
    const bitten = new Set(pairs.map(pair => pair.shape));
    return pairs.length ? { cutters: inSceneList([...new Set(pairs.map(pair => pair.cutter))]), shapes: inSceneList(left.filter(shape => bitten.has(shape))),
      may: pairs.some(pair => pair.how === 'may'), pairs: pairs.map(({ cutter, shape }) => ({ cutter, shape })) } : null;
  }
  // A bake of a piece of a Slice keeps the Slice's mark (docs/slice-pieces-apart.md), and so stays apart from the
  // Slice's other pieces, as the piece was: the new object lands at the scene's root, and with no mark it blended with
  // them as any shape does, and the welt along the cut came back (2.5 mm proud all round on a ball 100 mm across of
  // Blend 10 mm). The mark is that of the outermost piece holding what it bakes that keeps it so where it lands (a
  // quarter of a ball sliced twice: the second Slice's, which keeps it apart from the other three). Only where another
  // piece of that Slice is left, shown or hidden (a bake of the whole form makes one form, as before; but after a bake
  // of one piece that bake's original, hidden, is a piece still, and the whole form keeps the mark, which does nothing
  // while the other pieces stay hidden), and never where the mark would keep apart a shape it blended with (part of a
  // piece, the rest of which stays): then no mark. Worked out on the scene as it will be (sdfScopeGroups): the form
  // hidden with its originals, a stand-in in the new object's place, hidden shapes as they will be when shown again.
  // `sliceFirst` where the piece that was there before the Slice is baked: the set then stands in the fold where the
  // new object stands. That is where its own new id sorts (shapes fold in the order of their ids), not where the form
  // stood: like any bake, sliced or not, it can move the form in the fold, and with it fillets against shapes of other
  // Blends folded beside it. `apart`: the pieces it was apart from that it
  // blends with now, as the Scene list names them (the mark could not keep it apart from them there, as when its
  // pieces stand in a group with a cutter of its own: it is outside that group now): those shown (a hidden piece takes
  // no part), that a Blend reaches (the largest of the new object's own, `blend`, and of the shapes shown that stay; a
  // piece's box grown by it meets what is baked). With no Blend about them they only meet, and nothing is said.
  // A Cage on show whose form is still being made (object-visibility.ts cageFormless) counts as shown, by its guess box
  // (formBox): counted as hidden, with no box, the other piece of a sliced Cage went unnamed, and once made it blended
  // with the baked piece, unsaid (item E's report, 20 December: a bake waits only for the Cages it bakes). `unmade`: such
  // Cages a Blend may reach, which Bake SDF and the Hollower wait for first (unmadeMet), and then judge by their forms;
  // one the cage helper could not make just now is still judged by its guess box.
  // `still`: the shapes it stays apart from. Null in a scene with no Slice.
  type BakeSlice = { mark: { sliceId: string; sliceFirst?: true } | null; apart: THREE.Mesh[]; unmade: THREE.Mesh[]; still: ReadonlySet<THREE.Mesh> };
  // A Cage with no grid yet (object-visibility.ts cageUnmade), or one whose newest grid is still to come (cage-volumes.ts
  // cageAwaited: drawn from a grid it showed before), which Bake SDF and the Hollower wait for where their rules meet it.
  const awaitedCage = (model: THREE.Mesh) => isCage(model) && (cageUnmade(model) || cageAwaited(model));
  // A shape's box in the world: a Cage with no grid yet by its guess box (cage-volumes.ts cageGuessBounds), which holds
  // its surface once it comes; one whose newest grid is still to come by that with the box it shows.
  const formBox = (model: THREE.Mesh) => {
    if (!awaitedCage(model)) return worldBounds(model);
    model.updateWorldMatrix(true, false);
    const guess = cageGuessBounds(model).applyMatrix4(model.matrixWorld);
    return cageUnmade(model) ? guess : guess.union(worldBounds(model));
  };
  function bakeSlice(sources: readonly ModelMesh[], stowed: ReadonlySet<THREE.Mesh>, blend: number): BakeSlice | null {
    const marked = (object: THREE.Object3D) => typeof object.userData.sliceId === 'string';
    if (!objects.some(marked)) return null;
    const models = objects.filter(isSDF), cutting = sdfAssemblies(models, objects);
    const adds = (model: THREE.Mesh) => normalizeSDF(model.userData.sdf).operation === 'union' && !cutting.has(model);
    // (A hidden cutter cuts nothing, and makes no group of its own.)
    const counted = models.filter(model => adds(model) || !isObjectHidden(model, objects));
    const baked = sources.filter(adds), kept = counted.filter(model => adds(model) && !stowed.has(model) && !sources.includes(model));
    // The pieces a shape stands in, outermost first.
    const piecesOf = (model: THREE.Mesh) => {
      const pieces: THREE.Mesh[] = [];
      for (let at: THREE.Mesh | null = model; at; at = parentOf(at, objects)) if (marked(at)) pieces.unshift(at);
      return pieces;
    };
    const before = sdfScopeGroups(counted, objects);
    const apart = new Set(kept.filter(model => baked.some(shape => sdfPiecesApart(before.get(shape), before.get(model)))));
    const blended = new Set(kept.filter(model => baked.some(shape => !sdfPiecesApart(before.get(shape), before.get(model)))));
    const marks = [...new Set(baked.flatMap(shape => piecesOf(shape).map(piece => piece.userData.sliceId as string)))];
    const outermost = (mark: string) => Math.min(...baked.map(shape => piecesOf(shape).findIndex(piece => piece.userData.sliceId === mark)).filter(at => at >= 0));
    const shown = new Set<THREE.Mesh>(kept.filter(model => !isObjectHidden(model, objects) || cageFormless(model, objects) === 'coming'));
    const reach = Math.max(blend, ...[...shown].map(model => normalizeSDF(model.userData.sdf).blend));
    const box = baked.reduce((all, shape) => all.union(worldBounds(shape)), new THREE.Box3());
    const meets = (model: THREE.Mesh) => reach > 0 && shown.has(model) && formBox(model).expandByScalar(reach).intersectsBox(box);
    const named = (models: THREE.Mesh[]) => [...new Set(models.filter(meets).map(model => piecesOf(model).at(-1) ?? model))];
    const unmadeOf = (models: THREE.Mesh[]) => models.filter(model => meets(model) && awaitedCage(model));
    for (const mark of marks.sort((a, b) => outermost(a) - outermost(b))) {
      if (!kept.some(model => piecesOf(model).some(piece => piece.userData.sliceId === mark))) continue;
      const standIn = new THREE.Mesh();
      standIn.userData = { kind: 'sdf-volume', sdf: normalizeSDF({ operation: 'union' }), sliceId: mark };
      const after = sdfScopeGroups([...counted.filter(model => !stowed.has(model)), standIn], objects);
      const apartNow = (model: THREE.Mesh) => sdfPiecesApart(after.get(standIn), after.get(model));
      if (kept.some(model => blended.has(model) && apartNow(model))) continue;
      const first = [...stowed].some(object => object.userData.sliceId === mark && object.userData.sliceFirst === true && !isObjectHidden(object, objects));
      const near = kept.filter(model => apart.has(model) && !apartNow(model));
      return { mark: { sliceId: mark, ...(first ? { sliceFirst: true as const } : {}) }, apart: named(near), unmade: unmadeOf(near), still: new Set(kept.filter(apartNow)) };
    }
    return { mark: null, apart: named([...apart]), unmade: unmadeOf([...apart]), still: new Set() };
  }
  // A baked form has one Blend, the largest of what it bakes (bakeSubject), so a fillet with a neighbour left out can
  // grow where the baked shapes' Blends differ (the review of 19 December): a ball of Blend 0 with a knob of Blend 10 mm
  // beneath it, beside a neighbour of Blend 0 touching the ball, had no fillet there in some fold orders (each fillet
  // takes the largest Blend folded so far: rust/src/sdf.rs) and has one of 10 mm after the bake. The rule stays, so
  // that the rest meets the baked form as it met the form; the bake's line says so (bakeLine). Only where it may: a
  // neighbour left out, of a smaller Blend than `blend` (the new object's), whose box grown by it meets the box of a
  // baked shape of a smaller Blend too (as bakeSlice judges reach); not a piece it stays apart from. One hidden by its
  // owner or isolated out of view counts, as cutsTaken counts such a shape (the fourth round's check: shown again after
  // the bake, it met the grown fillet, unsaid); not one in a bake's hidden originals, a copy put by (putBy), nor a Cage
  // whose form could not be made (cutsTaken). A Cage with no grid yet (cutsTaken's: hidden and never made, still being
  // made, or one the helper could not make just now) has no box: it is judged by its guess box (cage-volumes.ts
  // cageGuessBounds), which holds its surface once it comes. (Judged by its middle, one whose middle lay beyond the
  // Blend's reach was not said; then, said wherever it stood, a Cage 250 mm away was named in a line of 330 characters:
  // the final review of 20 December.)
  function filletsGrown(sources: readonly ModelMesh[], stowed: ReadonlySet<THREE.Mesh>, blend: number, slice: BakeSlice | null): ModelMesh[] {
    const models = objects.filter(isSDF), held = sdfAssemblies(models, objects);
    const adds = (model: THREE.Mesh) => normalizeSDF(model.userData.sdf).operation === 'union' && !held.has(model);
    const below = (model: THREE.Mesh) => normalizeSDF(model.userData.sdf).blend < blend;
    const low = sources.filter(model => adds(model) && below(model)).map(model => worldBounds(model));
    if (!low.length) return [];
    return models.filter(model => adds(model) && below(model) && !stowed.has(model) && !sources.includes(model) && !putBy(model)
      && !cageRefused(model) && !slice?.still.has(model) && low.some(box => formBox(model).expandByScalar(blend).intersectsBox(box)));
  }
  // What a bake (`hiding`: one that hides what it stands for) or Mesh Master meshes of the selection: bakeSubject's `chosen`.
  function chosenOf(hiding: boolean): ModelMesh[] {
    const selected = [...getSelected()], cutting = sdfAssemblies(objects.filter(isSDF), objects);
    const cuts = (mesh: THREE.Mesh) => isSDF(mesh) && (normalizeSDF(mesh.userData.sdf).operation !== 'union' || cutting.has(mesh));
    return !hiding ? selected : [...new Set(selected.flatMap(object => withDescendants([object], objects)
      .filter(mesh => mesh === object || !(isLocator(mesh) || isModifier(mesh) || cuts(mesh)))))];
  }
  // Whether the selection is still `picked`, the one made at the press: the same rows, in the same order. Bake SDF,
  // the Hollower and Mesh Master look after each wait for a Cage's form, and stop where it is not (bakeSDFCommand,
  // collectExport), as the Slice and Make Panels do. The Scene list takes clicks while the scene is held, and all three
  // read the selection afresh once the wait is over: a row clicked meanwhile was baked, or opened, in place of what was
  // selected at the press, and its own Cages were never waited for. (Told by their ids, not as the objects they are: a
  // scene made anew under its own ids, as the undo history makes it, has the same rows selected. A Detail that the engine
  // refused was once put back so while a command waited, and it stopped though nobody had clicked; the levels alone go
  // back now, main.ts putCageDetailBack.)
  const stillSelected = (picked: readonly THREE.Mesh[]) => getSelected().length === picked.length && getSelected().every((mesh, i) => mesh.uuid === picked[i].uuid);
  function bakeSubject(hiding = true): BakeSubject {
    const selected = [...getSelected()], cutting = sdfAssemblies(objects.filter(isSDF), objects);
    const chosen = chosenOf(hiding);
    const written = exportObjects(chosen, objects).filter(mesh => !isLocator(mesh) && !isModifier(mesh)), holds = new Set(written);
    const form = shellForm(selected, objects).filter(root => !isObjectHidden(root, objects) && withDescendants([root], objects).some(mesh => holds.has(mesh)));
    const label = selected.length ? listed(written) : 'The scene';
    const sources = exportSDFSources(written, objects, isSDF), stowed = new Set(withDescendants(form, objects));
    let held: BakeSubject['held'] = null;
    // (A converted mesh holds its voxels, and a Cage its grid's step, at its Detail: cage-volumes.ts.)
    for (const mesh of sources) if (isGridShape(mesh)) {
      const step = isCage(mesh) ? cageBuilt(mesh)?.voxel ?? 0 : normalizeVolumeSettings(mesh.userData.volume).voxelSize;
      mesh.updateWorldMatrix(true, false);
      const voxel = step * Math.cbrt(Math.abs(mesh.matrixWorld.determinant()));
      if (voxel > 0 && !(held && held.voxel <= voxel)) held = { voxel, name: mesh.name };
    }
    const blend = Math.max(0, ...sources.map(mesh => normalizeSDF(mesh.userData.sdf)).filter((sdf, i) => sdf.operation === 'union' && !cutting.has(sources[i])).map(sdf => sdf.blend));
    // (A form with a wall in it is baked with no blend: bakeSDFObject.)
    const walled = sdfShells(sources, objects).size > 0;
    const slice = bakeSlice(sources, stowed, walled ? 0 : blend);
    return { chosen, form, label, written, sources, spared: rootCutters().filter(mesh => !stowed.has(mesh) && !sources.includes(mesh)), held, walled, blend,
      slice, taken: hiding ? cutsTaken(stowed) : null, grows: hiding ? filletsGrown(sources, stowed, walled ? 0 : blend, slice) : [] };
  }
  // What a bake that would take a cut away says (cutsTaken): `where`, what it leaves them out of. Every shape is named,
  // and whether it is hidden: each is to be selected or shown (the review of 19 December: "Select them too" named two
  // of three); the cutters may be summed up. Where boxes alone tell, "may also cut". A Cage with no grid made yet, nor
  // refused (object-visibility.ts cageUnmade), is said so, its eye open or closed, never hidden: `coming`, still being
  // made, to be baked again in a moment, when it has come (a hidden one was to be shown and selected too, and done as
  // told, a Cage 250 mm off was baked in, though a moment later the bake went ahead: the review of 20 December; Bake SDF
  // waits for such a Cage first, unmadeMet); `trouble`, one the cage helper could not make just now (cage-volumes.ts
  // cageTroubled): shown, it would take no part either, and "Show it" led the owner in a circle (the reviews of 20
  // December).
  const every = (meshes: readonly THREE.Mesh[]) => meshes.length > 1 ? `${meshes.slice(0, -1).map(mesh => mesh.name).join(', ')} and ${meshes.at(-1)!.name}` : meshes[0]?.name ?? '';
  const unseen = (mesh: THREE.Mesh) => awaitedCage(mesh) ? cageTroubled(mesh) ? 'trouble' : 'coming'
    : isObjectHidden(mesh, objects) ? 'hidden' : isObjectVisible(mesh, objects) ? '' : 'isolated out of view';
  const unmade = (why: string) => why === 'coming' || why === 'trouble';
  const unmadeSaid = (some: readonly THREE.Mesh[], names: string, why: string) => `${names}, whose form${some.length === 1 ? '' : 's'} ${why === 'trouble'
    ? 'the cage helper could not make just now' : some.length === 1 ? 'is still being made' : 'are still being made'}`;
  // (Words that say so, for bakeSDFCommand.)
  const HELPER_SAID = /the cage helper could not make/;
  const takenSaid = ({ cutters, shapes, may }: CutsTaken, where: string) => {
    const said = [`not in ${where}`, 'hidden', 'isolated out of view', 'coming', 'trouble'].flatMap(why => {
      const some = shapes.filter(shape => (unseen(shape) || `not in ${where}`) === why);
      return !some.length ? [] : unmade(why) ? [unmadeSaid(some, every(some), why)] : [`${every(some)}, which ${some.length === 1 ? 'is' : 'are'} ${why}`];
    });
    return `${listed(cutters)} ${may ? 'may also cut' : `also cut${cutters.length === 1 ? 's' : ''}`} ${said.map((part, i) => i && i === said.length - 1 ? `and ${part}` : part).join(', ')}`;
  };
  // The neighbours whose fillet may grow (filletsGrown), each hidden or isolated out of view said to be so, as takenSaid
  // says them: "Its fillet with N, which is hidden".
  const filletsSaid = (grows: readonly THREE.Mesh[]) => {
    const said = ['', 'hidden', 'isolated out of view', 'coming', 'trouble'].flatMap(why => {
      const some = grows.filter(mesh => unseen(mesh) === why);
      return !some.length ? [] : unmade(why) ? [unmadeSaid(some, listed(some), why)] : [`${listed(some)}${why && `, which ${some.length === 1 ? 'is' : 'are'} ${why}`}`];
    });
    return `Its fillet${grows.length === 1 ? '' : 's'} with ${said.join(', and with ')}${grows.some(unseen) ? ',' : ''}`;
  };
  // (Shown, one is in a bake of everything shown; else it is to be selected too. `again`: what to do then. A Cage still
  // being made comes in a moment, and is then judged as any shape. One the cage helper could not make just now is asked
  // for again after a wait, and may not come then either: no moment is promised, and with `leave` (Bake SDF's) the way
  // out that works at once is given too, the cutters left out of the bake, cutting still. Not the Hollower's: its bakes
  // hide a cutter left out that cuts nothing else on show.)
  const takenFix = ({ cutters, shapes }: CutsTaken, again: string, leave = false) => {
    const formless = shapes.filter(shape => unmade(unseen(shape))), rest = shapes.filter(shape => !formless.includes(shape));
    const show = rest.filter(unseen), seen = rest.filter(shape => !unseen(shape)), it = show.length === 1 ? 'it' : 'them';
    const fix = !rest.length ? '' : !show.length ? `Select ${rest.length === 1 || formless.length ? every(rest) : 'them'} too`
      : !getSelected().length ? `Show ${every(show)}` : `Show ${every(show)} and select ${seen.length ? `${it} and ${every(seen)}` : it} too`;
    const when = !formless.length ? again : !formless.some(shape => unseen(shape) === 'trouble') ? `${again} in a moment`
      : `${again} later${leave ? `, or leave ${listed(cutters)} out of the bake: ${cutters.length === 1 ? 'it goes' : 'they go'} on cutting` : ''}`;
    return fix ? `${fix}, and ${when}` : `${when[0].toUpperCase()}${when.slice(1)}`;
  };
  // A Cage on show with no form, after a bake's wait, beneath what the bake hides (`form`, at any depth): one the cage
  // helper could not make just now, which is asked for again after a wait and takes part once it comes. The bake would
  // leave it out and hide it with its originals, so that once it came the baked form lacked it, or kept a cut it makes
  // (the review of 20 December: 382 samples of 89,603 lost with it set to Add, 355 more with it set to Subtract). Such a
  // bake does nothing, and says so (bakeRefusal; the Hollower as it opens), as one that would close a cut does. Not one
  // whose form could not be made, for good: it takes no part before or after, and waiting would not make it. Nor would
  // the baked form ever have one that a linked copy in the form shows, in a copied group beside shapes that have a form
  // (cagesFormless): such a bake does nothing either.
  const unbakedOf = (form: readonly ModelMesh[]) => [...cagesFormless(withDescendants([...form], objects), objects)].filter(([, why]) => why === 'coming').map(([cage]) => cage);
  // What such a bake says, `where` it hides them ("the bake", "the Hollower's bakes"): why plainly, then (unbakedFix)
  // when to try again, and where the cage helper could not make one just now, the way out that works at once: each taken
  // out of what it is beneath, or the linked copy that shows it left out.
  const unbakedSaid = (unbaked: readonly THREE.Mesh[], where: string) => `${formsComingSaid(unbaked)}, and ${where} would hide ${unbaked.length === 1 ? 'it' : 'them'} unbaked`;
  const unbakedFix = (unbaked: readonly THREE.Mesh[], form: readonly ModelMesh[], again: string) => {
    const under = new Set<THREE.Mesh>(withDescendants([...form], objects)), beneath = unbaked.filter(mesh => under.has(mesh)), copied = unbaked.filter(mesh => !under.has(mesh));
    const holding = (cages: readonly THREE.Mesh[], held: (root: ModelMesh) => Iterable<THREE.Mesh>) => listed(form.filter(root => [...held(root)].some(mesh => cages.includes(mesh))));
    const out = !unbaked.some(cageTroubled) ? [] : [
      beneath.length ? `take ${beneath.length === 1 ? 'it' : 'them'} out of ${holding(beneath, root => withDescendants([root], objects))}` : '',
      copied.length ? `leave ${holding(copied, root => cagesFormless(withDescendants([root], objects), objects).keys())} out of it` : ''].filter(Boolean);
    return `${again} ${formsComingWhen(unbaked)}${out.length ? `, or ${out.join(' and ')}` : ''}`;
  };
  // Cages whose grids have not been made (object-visibility.ts cageUnmade), hidden by their eye (a project just opened,
  // say) or on show (still being made: a bake waits first only for the Cages that go into what it writes, exportCages),
  // among those a bake's cutters may cut (cutsTaken, by scope: any cut there "may") or whose fillets with it may grow
  // (filletsGrown, by their guess boxes), or pieces of a Slice it may now blend with (bakeSlice, by their guess boxes);
  // and among those, Cages whose newest grids are still to come, drawn from grids they showed before (awaitedCage: by
  // their guess boxes with the boxes they show). Bake SDF and the Hollower wait for them, and judge the bake again by their
  // forms (the review of 20 December: the first Bake SDF was refused for a Cage 250 mm off, which a press a moment later
  // was not). Their forms are not the bake's: one that could not be made is not said to be left out.
  const unmadeMet = ({ taken, grows, slice }: BakeSubject) => [...new Set([...taken?.shapes ?? [], ...grows, ...slice?.unmade ?? []])].filter(awaitedCage);
  // What the Hollower says as it opens where its bakes would take a cut away (cutsTaken), as Bake SDF says it (bakeRefusal),
  // and `fix`, what to do.
  const hollowerTaken = (taken: CutsTaken, fix = takenFix(taken, 'open the Hollower again')) => panelRefusal(`${takenSaid(taken, 'this form')}: the Hollower's bakes would hide ${
    listed(taken.cutters)}, and ${taken.may ? 'any cut there' : 'the cut'} would close.`, `${fix}.`);
  // What to do where a cutter at the scene's root that its bakes would hide may cut a shape out of view (collectForm):
  // show each such shape, which keeps the cutter, as any shape on show does, and the Hollower opens with it staying. Not
  // "and select it too", which hollowed that shape with the form, and for a piece of a Slice led to a second stop, one
  // piece at a time (the review of track P, 21 December); and for a Cage the cage helper could not make just now, not
  // "later", for its trouble may last: shown, it counts by its guess box at once. Shown, a shape keeps any cutter that may
  // cut it, also one that reaches it only by the form's Blend or as either is bent (collectForm), so "Show it" alone keeps
  // its cut. `select`: those to be selected too, so that the bake keeps their cut as shown: one on show already, or one
  // that on show would still not keep the cutter (a guard: none is known).
  const shownFix = ({ shapes }: CutsTaken, select: readonly ModelMesh[]) => {
    const show = shapes.filter(unseen), both = select.length === show.length && select.every(shape => show.includes(shape));
    const chosen = both ? show.length === 1 ? 'it' : 'them' : every(select);
    return `${!show.length ? `Select ${chosen} too` : `Show ${every(show)}${select.length ? ` and select ${chosen} too` : ''}`}, and open the Hollower again`;
  };
  // What a panel says where the selection changed while it waited for Cages' forms (stillSelected; `awaited`, the forms
  // it waited for: "Cage 1's form"), as it says its other stops: the sentence, then what to do. Its own line says only
  // that it is meshing the selection, so the sentence names what it waited for.
  const selectionChanged = (hollowing: boolean, awaited: string) => {
    const panel = hollowing ? 'the Hollower' : 'Mesh Master';
    return panelRefusal(`The selection changed while ${panel} waited${awaited ? ` for ${awaited}` : ''}.`, `Open ${panel} again.`);
  };
  // Mesh Master (mesh-master-panel.ts) and the Hollower (hollower-panel.ts)
  // start from what Export STL would write, hold the scene still while open,
  // show their own meshes and bake new mesh objects.
  // What the Hollower was opened on (bakeSubject), for its bakes: the
  // selection changes while it is open (its own Bake mesh selects the baked
  // mesh, a click in the Scene list another object). Cutters at the scene's
  // root can cut the form it shows without being part of it. The Hollower shows the form as they cut it, a wall around
  // each cut, and its bakes make what it shows: those that cut nothing else
  // (`panelOwn`) are hidden with what the form was made of, since left
  // cutting they would cut the baked wall again (a blended cut eats into it:
  // 8% more of a sphere, measured). One that cuts other shapes too stays,
  // for them, and so still reaches what is baked: said before and after.
  let panelSubject: BakeSubject | null = null, panelOwn: ModelMesh[] = [];
  async function collectExport(hollowing = false) {
    // (The grids still coming of the Cages that go into what it meshes are waited for (exportCages): they take part once
    // they have come. Those that could not be made are left out, and said, by name. For the Hollower, whose bakes hide
    // its form, then those with no grid yet where its rules meet them (unmadeMet), before it is judged, and once the form
    // is meshed, those a cutter its bakes would hide may cut (collectForm). The wait is a job
    // of the panel's (`panel`: the page's Escape leaves it to the panel, main-arrange.ts), which the panel's closing stops
    // (cancelBake), and nothing is meshed: closed, the panel held the scene until the forms came, and then the selection
    // was meshed for nothing. After each of these two waits the panel takes the selection it was opened on, or stops and
    // says so (stillSelected): what it meshes is read once they are over. Not after collectForm's wait: by then the form
    // is meshed, and the panel keeps what it was opened on, panelSubject.)
    const job: BakeJob = { cancelled: false, panel: true }, picked = [...getSelected()];
    const waited = async (wait: Promise<CageLeftOut[]>) => {
      work.baking ??= job;
      try { return await cagesAwaited(wait, job); } finally { if (work.baking === job) work.baking = null; }
    };
    const cages = exportCages(chosenOf(hollowing), objects), coming = cagesComing(objects, cages), forms = formsAwaited(objects, cages);
    const left = coming ? await waited(coming) : [];
    if (!stillSelected(picked)) throw selectionChanged(hollowing, forms);
    const unmade = hollowing ? unmadeMet(bakeSubject(true)) : [];
    if (unmade.length) {
      const met = formsAwaited(objects, unmade);
      await waited(cagesSettled(unmade));
      if (!stillSelected(picked)) throw selectionChanged(hollowing, met);
    }
    // (Where nothing could be meshed, what stopped it is said with the Cages left out, as Export STL's line says them, not
    // with those that would have been meshed as drawn: they were lost, "Mesh Master stopped: There are no objects to
    // export." of a Cage whose form could not be made, alone selected.)
    const collected = await collectForm(hollowing, waited).catch(error => { throw stoppedWith(error, cagesLeftOut(left)); });
    // (One still drawn from a grid it showed before is meshed as drawn, and said so: cagesLeftOut.)
    const leftOut = cagesLeftOut(left, 'meshed');
    return leftOut ? { ...collected, note: collected.note ? `${collected.note}. ${leftOut}` : leftOut } : collected;
  }
  // `error`, what stopped a panel's form being collected, with `leftOut` said after it (collectExport); a refusal worded
  // for the panel, and a stop by Escape or the panel's closing, as they are. So is a failure for want of memory: the
  // panel says the page's own sentence for it, alone (worker-stop.ts), and with the Cages left out said after it here
  // the panel no longer knew it ("Mesh Master stopped: Array buffer allocation failed · Cage 1 was left out: …").
  const stoppedWith = (error: unknown, leftOut: string) => !leftOut || !(error instanceof Error) || error.name === 'AbortError' || panelRefused(error)
    || outOfMemory(error) ? error : new Error(`${error.message} · ${leftOut}`, { cause: error });
  // (`waited`: collectExport's wait for Cages' forms, which the panel's closing stops.)
  async function collectForm(hollowing: boolean, waited: (wait: Promise<CageLeftOut[]>) => Promise<CageLeftOut[]>) {
    // (The Hollower's bakes hide its form; Mesh Master's bake hides nothing.)
    const subject = bakeSubject(hollowing);
    if (hollowing) { panelSubject = subject; panelStowed = null; panelOwn = []; }
    // The pieces of a Slice go in one at a time (the owner, 14 December): handed over together they would be the form
    // as drawn, cut healed, which is neither piece. Said in the panel, before anything is meshed.
    const pieces = await slicedSolids(subject.chosen);
    if (pieces) throw onePieceAtATime(pieces, hollowing ? 'The Hollower' : 'Mesh Master');
    // (Its bakes hide the form: a Cage on show beneath it with no form yet would be hidden unbaked, unbakedOf.)
    const unbaked = hollowing ? unbakedOf(subject.form) : [];
    if (unbaked.length) {
      const said = unbakedSaid(unbaked, 'the Hollower\'s bakes');
      throw panelRefusal(`${said[0].toUpperCase()}${said.slice(1)}.`, `${unbakedFix(unbaked, subject.form, 'Open the Hollower again')}.`);
    }
    // (Its bakes hide the form with its cutters: one that cuts a shape left out would take that cut away. Said before
    // anything is meshed.)
    // (The cutters named again: "would hide it" after "Ball, which is hidden" read as Ball.)
    if (subject.taken) throw hollowerTaken(subject.taken);
    const positions = stlTriangles(await selectionSTL(subject.chosen));
    if (!hollowing || !subject.spared.length) return { positions, label: subject.label };
    // (Those that reach the form as collected, with a voxel's slack: a cut face lies on its cutter's own surface.)
    const box = new THREE.Box3().setFromArray(positions), cutters = cuttersNear(subject.spared, box, hollowVoxelSize(box.getSize(new THREE.Vector3()).toArray()));
    if (!cutters.length) return { positions, label: subject.label };
    const one = cutters.length === 1;
    // (A mesh is cut by nothing, until it is an SDF.)
    if (!subject.sources.length) return { positions, label: subject.label,
      note: `${listed(cutters)} will cut what Bake SDF makes of this form, as ${one ? 'it cuts every SDF it reaches' : 'they cut every SDF they reach'} (hide ${one ? 'it' : 'them'} first to keep the form whole)` };
    // Its own: a plain cutter (not one of a cutting null's) that reaches no other solid that is shown and stays.
    const models = objects.filter(isSDF), held = sdfAssemblies(models, objects), form = new Set<THREE.Mesh>(withDescendants(subject.form, objects));
    const stays = (model: THREE.Mesh) => !form.has(model) && !subject.sources.includes(model as ModelMesh) && !held.has(model)
      && normalizeSDF(model.userData.sdf).operation === 'union';
    // A Cage that stays, on show but for its grid, has no box while its own grid is still to come: whether a plain cutter
    // here cuts it nobody can tell, and hidden with the originals the cutter would cut it no more, so that once the Cage
    // came its cut was filled in, unsaid (7% more of a Cage beside Ball, still being made as the Hollower opened: the
    // review of 20 December; stage 1 waited for every Cage on show first). Those whose guess box (cage-volumes.ts
    // cageGuessBounds, which holds the surface each will have) such a cutter reaches are waited for here, and then judged
    // by their forms; not a Cage out of every such cutter's reach. One the cage helper could not make just now, still
    // with no form, is asked for again later and takes part once it comes: judged by its guess box, it keeps its cutter.
    // (One whose form could not be made takes no part, and keeps nothing.) One hidden by its eye or isolated out of view
    // is waited for alike, to be judged by its form below (`taken`).
    const guessed = (mesh: THREE.Mesh) => { mesh.updateWorldMatrix(true, false); return cageGuessBounds(mesh).applyMatrix4(mesh.matrixWorld); };
    const plain = cutters.filter(cutter => !held.has(cutter)), awaited = models.filter(model => stays(model) && isCage(model) && cageAwaited(model)
      && cuttersNear(plain, guessed(model)).length > 0);
    if (awaited.length) await waited(cagesSettled(awaited));
    const formless = (model: THREE.Mesh) => cageFormless(model, objects) === 'coming' && model.userData.isolatedOut !== true;
    const others = models.filter(model => stays(model) && (isObjectVisible(model, objects) || formless(model))), seen = new Set<THREE.Mesh>(others);
    // A shape on show keeps a cutter that may cut it: one whose box, grown by its own Blend, meets the shape's (its guess
    // box while it has no form), as before, or whose cut reaches it as a shape out of view is judged (cutJudge): through
    // the form's Blend, the largest of the form it cuts, and as far as a Field or a Lattice may bend the cutter or the
    // shape. (Judged by the boxes alone, a cutter whose cut reached a shape on show only so was hidden with
    // the originals, and the bite there filled when baked, unsaid: all 152 samples of Pot's bite 2 mm clear of Dent at
    // Blend 10 mm, all 1,423 of one bent 30 mm into Dent's reach; track P's fault (a), 21 December, so on main too.)
    const { solids, cuts } = cutJudge(model => form.has(model)), cutting = new Set<THREE.Mesh>(solids());
    const keeps = (cutter: ModelMesh, other: THREE.Mesh) => isCage(other) && cageUnmade(other) ? cuttersNear([cutter], guessed(other)).length > 0
      : cuttersNear([cutter], worldBounds(other)).length > 0 || cutting.has(other) && cuts(cutter, other) !== 'no';
    panelOwn = plain.filter(cutter => !others.some(other => keeps(cutter, other)));
    // A shape hidden by its owner or isolated out of view counts too, as Bake SDF counts it (cutsTaken): hidden with the
    // originals, its own cutter cut it no more, and shown again it was found with its cut gone, unsaid (Pot, bitten by
    // Dent beside Ball, hidden: the review of item E, 20 December, and so on main with no Cage in the scene). Such a bake
    // does nothing, and the Hollower says so as it opens, as for a cutter in its form ("Stop and say", the owner, 19
    // December). Judged as Bake SDF judges a cut, by its reach (sdf.ts sdfCutReach: a cut of the form's Blend reaches past
    // the cutter's box grown by its own), and so too a shape or cutter that a Field, Lattice, mirror or array moves; not a
    // Cage still with no form whose guess box none of them reaches. (One the cage helper could not make
    // just now, within reach, is asked for again later: any cut there may close.) What to do is said (shownFix): show
    // them, which keeps the cutter (`keeps`, above), and select too any that on show would still not keep it.
    const taken = panelOwn.length ? cutsTaken(form, panelOwn, shape => !seen.has(shape)
      && !(isCage(shape) && cageUnmade(shape) && !cuttersNear(panelOwn, guessed(shape)).length)) : null;
    if (taken) {
      const lost = taken.pairs.filter(({ cutter }) => !panelOwn.includes(cutter) || !taken.shapes.some(shape => stays(shape) && keeps(cutter, shape))).map(pair => pair.shape);
      const select = taken.shapes.filter(shape => !unseen(shape) || lost.includes(shape) && !cageUnmade(shape));
      panelOwn = [];
      throw hollowerTaken(taken, shownFix(taken, select));
    }
    const kept = cutters.filter(cutter => !panelOwn.includes(cutter)), notes: string[] = [];
    if (panelOwn.length) { const one = panelOwn.length === 1; notes.push(`${listed(panelOwn)} ${one ? 'cuts' : 'cut'} this form: a bake keeps the cut as shown, walled, and hides ${one ? 'it' : 'them'} with the originals (to open the wall there instead, cut the baked form)`); }
    if (kept.length) { const one = kept.length === 1; notes.push(`${listed(kept)} ${one ? 'cuts' : 'cut'} this form and other shapes: a bake keeps the cut as shown, walled, and ${one ? 'it stays' : 'they stay'}, still reaching what is baked`); }
    return { positions, label: subject.label, note: notes.join('. ') };
  }
  function holdForPanel() {
    if (isInteracting()) return false;
    workplane.cancel(); finishDrawing(); setSceneBusy(true);
    return true;
  }
  function meshFromTriangles(positions: Float32Array, index: Uint32Array) {
    // Flat, as the panels show it and as an STL holds it: corners apart, a normal per triangle.
    const flat = new Float32Array(index.length * 3), normals = new Float32Array(index.length * 3);
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    for (let t = 0; t < index.length; t += 3) {
      a.fromArray(positions, index[t] * 3); b.fromArray(positions, index[t + 1] * 3); c.fromArray(positions, index[t + 2] * 3);
      const n = new THREE.Vector3().subVectors(b, a).cross(c.clone().sub(a)).normalize();
      for (let k = 0; k < 3; k++) {
        flat.set(positions.subarray(index[t + k] * 3, index[t + k] * 3 + 3), (t + k) * 3);
        normals.set([n.x, n.y, n.z], (t + k) * 3);
      }
    }
    const mesh = new THREE.Mesh(geometryFromMeshData({ positions: flat, normals }), modelMaterial());
    mesh.geometry.computeBoundingBox(); mesh.geometry.computeBoundingSphere();
    mesh.userData = { kind: 'stl', shading: getActiveShading() };
    return mesh;
  }
  // What a bake stands in for (`form`) goes into one group, hidden (hidden,
  // it takes no part in the scene: nothing of it blends with or cuts the
  // baked form), less anything no longer in the scene. Part of the caller's
  // edit: one Undo brings it back. The group, or null with nothing to stow.
  // (What stowForm hides of `form`.)
  const stowedOf = (form: readonly ModelMesh[]) => shellForm([], objects, form);
  // A Field or Lattice beside them that bends nothing else, and holds nothing
  // else, goes in with them, so that shown again they are bent as they were;
  // one that bends or holds what stays too stays with it, and `stowBends`
  // says what lost its bend, or came to be bent (sdf-deformation.ts
  // keepingBends).
  let stowBends = '';
  function stowForm(form: readonly ModelMesh[], label: string): ModelMesh | null {
    const originals = stowedOf(form);
    if (!originals.length) return null;
    const tops = originals.filter(mesh => !originals.some(other => other !== mesh && withDescendants([other], objects).includes(mesh))), bent = bendsOf(objects);
    const also = keepingBends(tops, objects, false).moving.filter(mesh => !tops.includes(mesh));
    const group = groupUnder([...originals, ...also], `${label} · originals`);
    stowBends = changedBendsLine(bent, objects, keysFor('undo')[0] ?? 'Undo');
    // (Marked so, kept with it: a cut that takes in the group it stands in is not refused for what it holds, which is
    // hidden only as a bake's originals: main-tools.ts.)
    group.userData.bakeOriginals = true;
    setObjectsHidden([group], true); applyObjectVisibility(objects);
    return group;
  }
  // The Hollower's form is stowed once per opening, by whichever of its bakes comes first.
  let panelStowed: ModelMesh | null = null;
  const panelForm = () => panelStowed || !panelSubject ? [] : [...panelSubject.form, ...panelOwn];
  function stowPanelForm() { return panelStowed ??= panelSubject && stowForm(panelForm(), panelSubject.label); }
  // `stow`: the baked mesh stands in for the Hollower's form (Mesh Master's
  // bake leaves the scene as it is).
  function bakeTriangles(positions: Float32Array, index: Uint32Array, name: string, stow = false) {
    const mesh = meshFromTriangles(positions, index);
    beginEdit();
    if (stow) stowPanelForm();
    registerObject(mesh, false, name);
    selection.select(mesh);
    modifiers.update(); updateObjectCount(); commitEdit();
  }
  const bakeCancelled = () => Object.assign(new Error('Bake SDF cancelled'), { name: 'AbortError' });
  // A bake's own refusal, in its own words already (bakeSaid).
  const refusedBake = (why: string) => Object.assign(new Error(why), { name: 'BakeRefusal' });
  // Why a bake failed, in its words: the mesher's and the converter's are put into them (bakeFailure).
  const bakeSaid = (error: unknown) => error instanceof Error ? error.name === 'BakeRefusal' ? error.message : bakeFailure(error.message) : String(error);
  function cancelBake() {
    if (!work.baking) return;
    work.baking.cancelled = true; work.baking.stop?.();
    if (work.exporting) sdfWorker.cancel?.('export');
    if (work.volumeConversionKey) sdfWorker.cancel?.(work.volumeConversionKey);
  }
  // A bake: a form as it is shown (`positions`: the triangles Export STL
  // would write of it, world space, three corners each: cutters cut, blends
  // blended) becomes one new SDF object at the scene's root, as To SDF makes
  // of a mesh, named `<label> · <suffix>`. `wall`: a wall of its own (0:
  // solid), which follows its whole surface, across a cut face and around a
  // cut hole too, and stays exact and live (the Inspector sets it; a cutter
  // that reaches it opens it). Its detail is To SDF's Fine, or as fine as
  // the form's To SDF objects hold (bakeVoxelSize). Converted, and so
  // checked, and with the GPU display on its textures made, before anything
  // changes: its first frame draws it finished (without them it showed as
  // its triangles, faceted, for half a second). Then one edit, one Undo:
  // it hides what it was made of, `stowing` (given to stowForm; asked once
  // beforehand, for its textures, and again as it hides it), in a group of its
  // own, or (`stowed`) in one an earlier edit made (`hid`: in this edit, not an
  // earlier one). Cancelled (`job`) or refused, nothing has changed.
  // It takes the form's blend (BakeSubject), so what is left live around it
  // meets it as before: with none, a cutter with no blend of its own, left
  // cutting a sphere blended at 0.25, cut it square where it had cut it
  // round (0.7% of its volume), and a blended join with a neighbour not
  // selected became a crease (1.3%). Not a form with a wall in it: its
  // cavity is part of the solid now, and any blend would let every cutter
  // eat into the wall (bakeRefusal).
  // (`cutters`: those not hidden with its form that reach it, and so cut it.
  // `coarse`: its triangles are the mesher's lowest detail, all it took.
  // `bakedIn`: those whose cut is in its triangles and that are hidden with what it was made of.)
  type Baked = { mesh: ModelMesh; group: ModelMesh | null; hid: boolean; voxel: number; wall: number; raised: boolean; lowered: boolean; cutters: ModelMesh[]; bakedIn: ModelMesh[]; coarse: boolean; subject: BakeSubject; lost: string };
  async function bakeSDFObject(positions: Float32Array, subject: BakeSubject, job: BakeJob,
    options: { wall?: number; deepest?: number; suffix: string; coarse?: boolean; bakedIn?: readonly ModelMesh[]; stowing: () => readonly ModelMesh[];
      stowed?: (group: ModelMesh | null) => ModelMesh | null }): Promise<Baked> {
    // (Counted here, before the converter refuses it without saying how many.)
    const many = bakeTriangleRefusal(positions.length / 9, listed(subject.sources.filter(mesh => mesh.userData.kind === 'sdf-volume')));
    if (many) throw refusedBake(many);
    // Its source mesh is kept for good (a new Detail or a wider band converts
    // it again) and saved with the project: with its corners welded where
    // they coincide, in a third of the bytes that corners apart take. The
    // converter reads the same triangles, bit for bit (volume-source.ts
    // gives it corners again). It is drawn only until the object's own
    // surface is ready (with its meshes drawn, about a second): smooth, it
    // is near what follows, where flat it showed its facets.
    const welded = weldPositions(positions);
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(welded.positions, 3)).setIndex(new THREE.BufferAttribute(welded.index, 1));
    const mesh = new THREE.Mesh(geometry, modelMaterial()) as ModelMesh;
    mesh.userData = { kind: 'stl', shading: getActiveShading() };
    const blend = subject.walled ? 0 : subject.blend;
    let voxel = 0, wall = 0, raised = false, lowered = false, cutters: ModelMesh[] = [];
    try {
      // Its pivot at its middle, where its handles belong.
      geometry.computeBoundingBox();
      const centre = geometry.boundingBox!.getCenter(new THREE.Vector3());
      cutters = cuttersNear(subject.spared.filter(cutter => !options.bakedIn?.includes(cutter)), geometry.boundingBox!);
      geometry.translate(-centre.x, -centre.y, -centre.z); mesh.position.copy(centre); mesh.updateMatrixWorld();
      geometry.computeVertexNormals(); geometry.computeBoundingBox(); geometry.computeBoundingSphere();
      const extent = geometry.boundingBox!.getSize(new THREE.Vector3()).toArray(), asked = options.wall ?? 0;
      ({ voxel, lowered } = bakeVoxelSize(extent, subject.held?.voxel, asked));
      const walled = bakeWall(asked, voxel, options.deepest);
      if (!walled) {
        const deep = formatLength(options.deepest!), floor = BAKE_WALL_VOXELS * voxel;
        throw refusedBake(asked < floor
          ? `the form is ${deep} deep at most, and the thinnest wall this detail holds is ${formatLength(floor)} (two voxels): no cavity would be left inside it. `
            + 'Bake SDF in command search bakes it solid; a finer Detail in the Inspector then takes a thinner wall'
          : `the form is ${deep} deep at most: a wall of ${formatLength(asked)} leaves no cavity its voxels can hold. A thinner wall leaves one`);
      }
      ({ wall, raised } = walled);
      if (sdfDisplayOn()) volumeTextures.prepare(volumeSourcePositions(mesh));
      work.volumeConversionKey = `convert:${mesh.uuid}`;
      // (With its wall, so that its grid's band holds the wall from the
      // start; finer than Fine, with the allowance Extra fine gets.)
      const converted = await prepareVolumeConversion(mesh, [...objects, mesh], sdf.meshing, sdfWorker, work.volumeConversionKey,
        { voxelSize: voxel, wall, ...(voxel < hollowVoxelSize(extent) ? { memoryLimitMB: MAX_VOLUME_MEMORY_MB } : {}) });
      if (job.cancelled) throw bakeCancelled();
      mesh.userData.kind = 'sdf-volume';
      mesh.userData.volume = converted.settings; mesh.userData.volumeMetrics = converted.metrics;
      mesh.userData.sdf = normalizeSDF({ blend, operation: 'union', wall });
      // (A piece of a Slice keeps the Slice's mark: bakeSlice. Before its textures are asked for, as they depend on it.)
      if (subject.slice?.mark) Object.assign(mesh.userData, subject.slice.mark);
      if (sdfDisplayOn()) {
        // (As its first frame will ask for them: through the same function (sdf.ts volumeAsk), in the scene as it
        // will be once what it stows is hidden and it is placed, with whatever is left live about it; else as
        // deep as its wall and as far as the cutters left cutting it blend.)
        const { settings, source } = volumeDescriptor(mesh, [...objects, mesh]), stowed = new Set(withDescendants(stowedOf(options.stowing()), objects));
        const asked = volumeAsk([...objects.filter(other => !stowed.has(other)), mesh], mesh)
          ?? { reach: Math.max(wall, blend, ...cutters.map(cutter => normalizeSDF(cutter.userData.sdf).blend)), near: undefined };
        if (!volumeTextures.get(mesh.uuid, source.key, source.grid, source.positions, asked.reach, settings.voxelSize, settings.bandVoxels * settings.voxelSize, false, asked.near))
          await Promise.race([volumeTextures.built(source.key), new Promise<never>((_resolve, reject) => { job.stop = () => reject(bakeCancelled()); })]);
        if (job.cancelled) throw bakeCancelled();
      }
    } catch (error) {
      geometry.dispose(); mesh.material.dispose();
      throw error;
    } finally { work.volumeConversionKey = null; job.stop = undefined; }
    beginEdit();
    const made = stowForm(options.stowing(), subject.label), group = options.stowed ? options.stowed(made) : made, hid = group === made, lost = made ? stowBends : '';
    // An SDF: drawn from its volume, with no edges.
    setWireDisplay(mesh.material, 'off');
    registerObject(mesh, false, `${subject.label} · ${options.suffix}`);
    setupSDFGuide(mesh, renderer.domElement);
    selection.select(mesh);
    modifiers.update(); updateObjectCount(); commitEdit();
    return { mesh, group, hid, voxel, wall, raised, lowered, cutters, bakedIn: [...options.bakedIn ?? []], coarse: !!options.coarse, subject, lost };
  }
  // What a bake did, in one line, what is unusual first: the status bar
  // cuts a long line short (about 190 characters fit a laptop's window).
  // `leftOut`: what it says of the Cages it left out, and of those baked as drawn (cagesLeftOut), a warning too, after the
  // fillets', as Export STL says it after the sliced pieces' warnings (it was said last, past what the footer shows).
  // `lost`: a shape it hid that a Field or Lattice left on show no longer bends, or one that a Field hidden with it
  // now bends (stowForm), said before them all.
  function bakeLine({ mesh, group, hid, voxel, wall, raised, lowered, cutters, bakedIn, coarse, subject, lost }: Baked, leftOut = '') {
    const exact = (value: number) => `${Number(value.toPrecision(3)).toLocaleString(undefined, { maximumSignificantDigits: 3 })} mm`;
    const held = subject.held, cut = `cut${cutters.length === 1 ? 's' : ''} it`;
    const first = [
      lost,
      subject.slice?.apart.length ? `Not kept apart from ${listed(subject.slice.apart)}: they blend where they meet` : '',
      subject.grows.length ? `${filletsSaid(subject.grows)} may grow: the baked form has one Blend, ${formatLength(normalizeSDF(mesh.userData.sdf).blend)}` : '',
      leftOut,
      // (A mesh was cut by nothing: the SDF made of it is.)
      bakedIn.length ? `Cut${bakedIn.length === 1 ? '' : 's'} of ${listed(bakedIn)} baked in` : '',
      cutters.length ? `${listed(cutters)} ${subject.sources.length ? `still ${cut}` : `${cut} now`}` : '',
      raised ? `Wall raised to ${formatLength(wall)}: two voxels, the thinnest this detail holds` : '',
      // (The finest one grid of the whole form can be: bakeVoxelSize.)
      lowered && held ? `Detail lowered to voxels of ${exact(voxel)} (${held.name} holds ${exact(held.voxel)})` : '',
      subject.walled ? 'Its wall is now part of the form' : '',
      coarse ? 'Meshed at Low detail, the most the mesher takes of this form' : '',
    ].filter(Boolean);
    const box = sourceGeometry(mesh).boundingBox!.getSize(new THREE.Vector3());
    const preset = VOLUME_DETAIL_PRESETS.find(entry => entry.id === volumeDetailId(Math.max(box.x, box.y, box.z), normalizeVolumeSettings(mesh.userData.volume)));
    // (Hidden by an earlier edit, the Hollower's Bake mesh: this one's Undo leaves them hidden.)
    return [...first, `Bake SDF · ${mesh.name}`, ...(group ? [hid ? `originals hidden in "${group.name}" (Undo restores)` : `originals already hidden in "${group.name}"`] : []),
      wall ? `${formatLength(wall)} wall` : 'solid', preset?.label ?? `voxels of ${exact(voxel)}`, 'Wall and Detail: Inspector'].join(' · ');
  }
  // Why the Bake SDF command cannot take a form, by what it holds, before
  // anything is meshed; null when it can. (The Hollower shows a form first,
  // and says there what it cannot take.)
  function bakeRefusal({ written, form, sources, spared, walled, taken }: BakeSubject): string | null {
    const links = resolveInstanceSources(objects), models = objects.filter(isSDF), held = sdfAssemblies(models, objects);
    const mesh = written.find(object => instanceModels(object, objects, links).some(model => !isSDF(model) && !isLocator(model) && !isModifier(model)));
    if (mesh) return `${mesh.name} is a mesh: To SDF makes an SDF of it first`;
    if (!sources.length) return 'Nothing shown to bake';
    if (!sources.some(model => normalizeSDF(model.userData.sdf).operation === 'union' && !held.has(model)))
      return `${listed(written)} only cut${written.length === 1 ? 's' : ''}: select the shapes ${written.length === 1 ? 'it cuts' : 'they cut'} too`;
    // (A Cage on show with no form yet beneath what it hides would be hidden unbaked: unbakedOf.)
    const unbaked = unbakedOf(form);
    if (unbaked.length) return `Nothing changed: ${unbakedSaid(unbaked, 'the bake')} · ${unbakedFix(unbaked, form, 'Bake again')}`;
    // (Hidden with what it bakes, a cutter would cut them no longer: cutsTaken.)
    if (taken) return `Nothing changed: ${takenSaid(taken, 'the bake')} · ${takenFix(taken, 'bake again', true)}`;
    // One To SDF object with nothing a bake would add to it (no cutter baked
    // in, no deformer, mirror or array, no Shell around it): a bake would
    // only copy it, and its Wall and Detail are live already.
    const [lone] = sources;
    if (sources.length === 1 && written.length === 1 && written[0] === lone && lone.userData.kind === 'sdf-volume') {
      const paths = sdfScopeGroups(models, objects), left = new Set<THREE.Mesh>(spared);
      const cut = [...cuttingSDFs()].some(cutter => !left.has(cutter) && (held.has(cutter)
        ? sdfAssemblyReaches(held.get(cutter)![0].scope, paths.get(lone)) : sdfScopeReaches(paths.get(cutter), paths.get(lone))));
      const around = new Set<THREE.Mesh>(objects.filter(object => parentOf(object, objects) === lone));
      for (let parent = parentOf(lone, objects); parent && !around.has(parent); parent = parentOf(parent, objects)) around.add(parent);
      const shelled = (sdfShells([lone], objects).get(lone) ?? []).some(shell => shell.id !== lone.uuid);
      if (!cut && !shelled && !scopedModifiers(lone, objects).length && ![...around].some(isModifier)) {
        // (A cutter left cutting it is no part of the bake: with it, there is a cut to bake in.)
        const near = cuttersNear(spared, worldBounds(lone));
        return `${lone.name} is already an SDF object: ${near.length ? `select ${listed(near)} too, to bake ${near.length === 1 ? 'its cut' : 'their cuts'} in` : 'Wall and Detail are in the Inspector'}`;
      }
    }
    // A form with a wall in it, and a smooth cutter that would go on cutting
    // what is baked. Live, a Shell's wall rounds such a cut's rim by half
    // the wall at most (rust/src/scope.rs); baked, the cavity is part of a
    // solid, the cut blends as deep as the cutter's own blend and eats the
    // wall back around its hole (a default cylinder through a Shell 0.1
    // thick took 85% more: 3.1% of the form). Selected with the form, its
    // cut is baked as it shows. (One with no blend of its own cuts square
    // after, where the live wall rounded its rim: a quarter of a percent.)
    if (walled) {
      const solids = sources.filter(model => normalizeSDF(model.userData.sdf).operation === 'union' && !held.has(model));
      const box = solids.reduce((all, model) => all.union(worldBounds(model)), new THREE.Box3());
      const smooth = cuttersNear(spared, box).filter(cutter => { const cut = held.get(cutter)?.[0] ?? normalizeSDF(cutter.userData.sdf); return !cut.hardCut && sdfOperationCode(cut) !== 4 && cut.blend > 0; });
      if (smooth.length) {
        const one = smooth.length === 1;
        return `${listed(smooth)} cut${one ? 's' : ''} this hollow form: select ${one ? 'it' : 'them'} too, so the cut is baked in (left cutting, ${one ? 'it' : 'they'} would eat into the baked wall)`;
      }
    }
    return null;
  }
  // The bake's own mesh detail, whatever View's mesh detail and Decimation
  // say: those are for exports, and its time and the size of what it keeps
  // should not follow them (the default detail is already invisible in its
  // grid: half a hundredth of a voxel from the shapes' surface, at the median).
  const BAKE_MESHING: SDFMeshing = { resolution: 2, decimation: 0 };
  // Bake SDF (command search, or a key): the selection, or with nothing
  // selected everything shown, becomes one new solid SDF object (bakeSDFObject)
  // and is hidden in a group. The Hollower's Bake SDF is the same bake of
  // the form it shows, with the wall it previews.
  async function bakeSDFCommand() {
    if (isInteracting()) return;
    workplane.cancel(); finishDrawing();
    // (The grids still coming of the Cages that go into what it bakes are waited for (exportCages), the scene held
    // meanwhile: they take part once they have come. Escape stops the wait, and nothing changes: the bake's job stands
    // for it, main-arrange.ts. Then those with no grid yet where the bake's rules meet them (unmadeMet), and the bake is
    // judged again. What it bakes is read after each wait: it is the selection made at the press, or nothing, stillSelected.)
    const job: BakeJob = { cancelled: false, panel: false }, picked = [...getSelected()];
    // (Null where Escape stopped it, or the selection changed meanwhile: said so. While a form is still to come, it says
    // so, and that Escape stops it: it said nothing, so nobody was told.)
    const waited = async (wait: Promise<CageLeftOut[]>, awaited: string) => {
      work.baking = job; setSceneBusy(true);
      if (awaited) report(`Bake SDF · Waiting for ${awaited} · Escape cancels`);
      try {
        const left = await cagesAwaited(wait, job);
        if (stillSelected(picked)) return left;
        report('Bake SDF cancelled · The selection changed while it waited · nothing changed'); return null;
      } catch (error) {
        if ((error as Error)?.name !== 'AbortError') throw error;
        report('Bake SDF cancelled · nothing changed'); return null;
      } finally { if (work.baking === job) work.baking = null; setSceneBusy(false); }
    };
    const cages = exportCages(chosenOf(true), objects), coming = cagesComing(objects, cages);
    // (`leftOut`: the Cages left out, said whatever comes of the bake; `asDrawn`, with those baked as drawn, once baked.)
    let leftOut = '', asDrawn = '';
    if (coming) {
      const left = await waited(coming, formsAwaited(objects, cages));
      if (!left) return;
      leftOut = cagesLeftOut(left); asDrawn = cagesLeftOut(left, 'baked');
    }
    let subject = bakeSubject();
    const unmade = unmadeMet(subject);
    if (unmade.length) {
      if (!await waited(cagesSettled(unmade), formsAwaited(objects, unmade))) return;
      subject = bakeSubject();
    }
    // (A Cage left out is said whether the bake goes ahead or not: a bake of nothing but a Cage whose form could not be
    // made said only that nothing shown was there to bake. Not after a refusal that says already that the cage helper
    // could not make a Cage's form just now, unless the form of a Cage left out could not be made for good: it named the
    // Cage twice, the end past what the footer shows. Judged by the Cages left out, not by every Cage: one with no part
    // in the bake, its form refused, brought the note back, naming only the Cage the refusal named.)
    const refused = bakeRefusal(subject);
    const andLeftOut = leftOut && !(refused && HELPER_SAID.test(refused) && !cages.some(cageRefused)) ? ` · ${leftOut}` : '';
    if (refused) { report(`Bake SDF · ${refused}${andLeftOut}`); return; }
    work.baking = job; work.exporting = true; setSceneBusy(true);
    report(`Bake SDF · Meshing ${subject.label} · Escape cancels`);
    try {
      // A form past the mesher's limits at that detail (a plate 25 times as
      // wide as it is thick) is meshed at the lowest instead, which takes
      // more, and the status line says so: better than no bake.
      const spared = new Set(subject.spared);
      let coarse = false;
      const data = await selectionSTL(subject.chosen, BAKE_MESHING, spared).catch(error => {
        if (job.cancelled || !MESHER_LIMIT.test(error instanceof Error ? error.message : '')) throw error;
        coarse = true;
        return selectionSTL(subject.chosen, { ...BAKE_MESHING, resolution: 1 }, spared);
      });
      if (job.cancelled) throw bakeCancelled();
      work.exporting = false;
      report(`Bake SDF · Converting ${subject.label} · Escape cancels`);
      report(bakeLine(await bakeSDFObject(stlTriangles(data), subject, job, { suffix: 'baked', coarse, stowing: () => subject.form }), asDrawn));
    } catch (error) {
      report((error as Error)?.name === 'AbortError' ? 'Bake SDF cancelled · nothing changed' : `Bake SDF · Nothing changed: ${bakeSaid(error)}${andLeftOut}`);
    } finally { work.exporting = false; if (work.baking === job) work.baking = null; setSceneBusy(false); }
  }
  const panelHost = {
    module,
    collect: () => collectExport(),
    hold: holdForPanel,
    release: () => setSceneBusy(false),
    bake: (positions: Float32Array, index: Uint32Array, name: string) => bakeTriangles(positions, index, name),
    download: (data: DataView<ArrayBuffer>) => downloadSTL(data),
    matcap: () => activeMatcap() ?? null,
    background: () => scene.background as THREE.Color | THREE.Texture | null,
    invalidate,
    // (Stops the wait for the Cages' forms as the panel closes: collectExport.)
    cancelBake,
  };
  // Mesh Master: fewer triangles, print legal at every count.
  const meshMaster = createMeshMasterPanel(panelHost);
  document.querySelector<HTMLButtonElement>('#mesh-master')!.onclick = () => { void meshMaster.open(); };
  // The Hollower: walls of a chosen thickness inside the form, the inner
  // surface as true to the outer or as much simpler as asked.
  const hollower = createHollowerPanel({
    ...panelHost,
    collect: () => collectExport(true),
    release: () => { panelOwn = []; setSceneBusy(false); },
    bake: (positions, index, name) => bakeTriangles(positions, index, name, true),
    bakeSDF: async (positions, wall, deepest) => {
      const subject = panelSubject!, job: BakeJob = { cancelled: false, panel: true };
      work.baking = job;
      try {
        // The form as it shows it, its cutters' cuts in its triangles.
        const done = await bakeSDFObject(positions, subject, job, { wall, deepest, suffix: 'hollow', bakedIn: panelOwn, stowing: panelForm,
          stowed: made => panelStowed ??= made });
        return { name: done.mesh.name, said: bakeLine(done) };
      } catch (error) {
        throw (error as Error)?.name === 'AbortError' ? error : new Error(bakeSaid(error));
      } finally { if (work.baking === job) work.baking = null; }
    },
    report,
    clipping: on => { renderer.localClippingEnabled = on; },
  });
  document.querySelector<HTMLButtonElement>('#hollower')!.onclick = () => { void hollower.open(); };
  return { cancelBake, meshMaster, hollower, bakeSDFCommand };
}
