// Make Panels and Make blocks, cut out of main.ts (docs/main-ts-split.md): the form cut along its Panel cuts into
// meshes of their own, and Matrix's blocks made printable solids in the Scene list. main() makes it where this code
// stood, and hands it what it may reach (main-context.ts).
import * as THREE from 'three';
import { withDescendants, parentOf } from './hierarchy';
import { isPanelNull, normalizePanelSDF, sdfShells } from './sdf-scope';
import { type FieldAt, panelPlane, panelPieces, bendReach, panelKeys, pieceCutters, planeCrosses, pieceNames, samePlane } from './panel-cuts';
import { isLocator } from './locator';
import { isObjectVisible, setObjectsHidden, applyObjectVisibility, cagesAwaited, cagesComing, cagesLeftOut, cagesTakingPart, eyeClosed, formsAwaited } from './object-visibility';
import { holdCageGrids, type CageLeftOut } from './cage-volumes';
import { STANDARD_104, type createHUD } from './hud';
import { mouldScale, keptNamed, keptSet, addKeptWhenFree, keptSaid } from './matrix-kept';
import { setWireDisplay, type WireDisplay } from './wire-display';
import { isSDF, sdfBentWhole, sdfFieldAt, type SDFWasm, sdfFieldAtAsync, sdfSolidBounds, meshSDFAsync, sdfAddingParts } from './sdf';
import { bakeSDFPiece } from './sdf-slice';
import { type Shading, type ModelMesh } from './scene-state';
import type { CeramicSettings } from './ceramic';
import type { createMatrixPreview } from './matrix-preview';
import type { createSDFWorker } from './sdf-worker-client';
import type { Stage, Edits, Chosen, Busy, Registry } from './main-context';

export type MakeCommandsDeps =
  Pick<Stage, 'objects' | 'wasm' | 'sdf' | 'workplane' | 'selection' | 'modifiers'> &
  Pick<Edits, 'report' | 'beginEdit' | 'getHistory' | 'commitEdit'> &
  Pick<Chosen, 'getSelected'> &
  Pick<Busy, 'isInteracting' | 'finishDrawing' | 'setSceneBusy'> &
  Pick<Registry, 'cuttingSDFs' | 'registerObject' | 'updateObjectCount' | 'worldBounds'> & {
  sdfWorker: ReturnType<typeof createSDFWorker>;
  arrivingWire: (shading: Shading) => WireDisplay;
  getMatrixPreview(): ReturnType<typeof createMatrixPreview>;
  matrixParts(): ModelMesh[];
  getHud(): ReturnType<typeof createHUD>;
  geometries: Record<'sphere' | 'cube' | 'cylinder' | 'suzanne' | 'null', THREE.BufferGeometry>;
  shadingMaterial: (shading?: Shading, ceramic?: CeramicSettings) => THREE.MeshMatcapMaterial;
  getActiveShading(): Shading;
  NULL_SIZE: number;
  getSpawnScale(): number;
  modelMaterial: (mesh?: boolean) => THREE.MeshMatcapMaterial;
};

export function createMakeCommands(deps: MakeCommandsDeps) {
  const {
    isInteracting, objects, report, getSelected, cuttingSDFs, wasm, sdfWorker, sdf, workplane, finishDrawing, setSceneBusy, arrivingWire, beginEdit,
    getHistory, selection, registerObject, updateObjectCount, modifiers, commitEdit, getMatrixPreview, matrixParts, getHud, worldBounds, geometries,
    shadingMaterial, getActiveShading, NULL_SIZE, getSpawnScale, modelMaterial,
  } = deps;
  // Make Panels: the form cut along every Panel cut (panel-cuts.ts), each
  // piece a mesh of its own with the cuts' joints, spread a little apart to
  // show them; the form and the cuts are hidden, and one Undo brings them
  // back. The form: the selected SDFs (the cuts aside), or the scene's.
  // While it runs, Escape (keydown below) stops it: `stopPanels`.
  let panelling = false, stopPanels: (() => void) | null = null;
  async function makePanels() {
    if (isInteracting() || panelling) return;
    if (!objects.some(mesh => isPanelNull(mesh) && isObjectVisible(mesh, objects))) { report('Make Panels · Add a Panel cut first (Create, Panel cut) and place it across the form'); return; }
    // The Cages the form takes in are waited for first, as Export STL waits for its own, the scene held: its shapes with
    // no eye closed over them, a Cage still being made counted as shown, and the Cages that cut them (object-visibility.ts
    // cagesTakingPart). A Cage still being made was left out of the form, unsaid, and one just moved, or at a Detail just
    // chosen, was cut from the grid it still showed (the final review of 22 December). Escape stops the wait as it stops
    // the rest. Then every piece, and the search for them, takes one grid of each, though another comes meanwhile
    // (cage-volumes.ts holdCageGrids); one the cage helper could not make just now is cut as drawn, and said so.
    const picked = [...getSelected()], chosen = picked.filter(mesh => !isPanelNull(mesh));
    const cages = cagesTakingPart((chosen.length ? withDescendants(chosen, objects) : objects).filter(mesh => isSDF(mesh) && !eyeClosed(mesh, objects)), objects, isSDF);
    const coming = cagesComing(objects, cages);
    let left: CageLeftOut[] = [];
    if (coming) {
      workplane.cancel(); finishDrawing();
      panelling = true; setSceneBusy(true);
      const job: { stop?: () => void } = {};
      stopPanels = () => job.stop?.();
      const awaited = formsAwaited(objects, cages);
      if (awaited) report(`Make Panels · Waiting for ${awaited} · Escape cancels`);
      try { left = await cagesAwaited(coming, job); } catch (error) {
        report((error as Error)?.name === 'AbortError' ? 'Make Panels cancelled · the form is as it was' : `Make Panels · ${error instanceof Error ? error.message : String(error)}`);
        return;
      } finally { panelling = false; stopPanels = null; setSceneBusy(false); }
      // (The Scene list takes clicks while the scene is held: a selection changed meanwhile is not cut.)
      if (getSelected().length !== picked.length || getSelected().some((mesh, i) => mesh !== picked[i])) {
        report('Make Panels cancelled · The selection changed while it waited · the form is as it was'); return;
      }
    }
    const release = holdCageGrids(cages);
    try { await panelForm(left); } finally { release(); }
  }
  // Make Panels once the Cages' forms have come: `left`, those left out or cut as drawn (cagesComing's answer).
  async function panelForm(left: readonly CageLeftOut[]) {
    const cuts = objects.filter(mesh => isPanelNull(mesh) && isObjectVisible(mesh, objects));
    if (!cuts.length) { report('Make Panels · Add a Panel cut first (Create, Panel cut) and place it across the form'); return; }
    const chosen = getSelected().filter(mesh => !isPanelNull(mesh));
    const cutting = cuttingSDFs();
    const targets = (chosen.length ? withDescendants(chosen, objects) : objects)
      .filter(mesh => isSDF(mesh) && !cutting.has(mesh) && isObjectVisible(mesh, objects));
    // (Where nothing is left to cut, the Cages left out are said, as Export STL says them where it writes nothing.)
    const leftOut = cagesLeftOut(left);
    if (!targets.length) { report(`Make Panels · No SDF form to cut: select one, or nothing for the scene${leftOut ? ` · ${leftOut}` : ''}`); return; }
    const constraints = objects.filter(mesh => cutting.has(mesh)), parts = [...targets, ...constraints];
    // A lattice that bends the finished surface leaves no field to cut where it shows.
    if (sdfBentWhole(parts, objects).size) { report('Make Panels · A lattice bends the finished surface of this form: its pieces would not lie where it shows (Split into Two can cut one in two)'); return; }
    // Primitives' field here; with converted meshes or bent primitives, the worker's.
    // (Its shapes are packed here, which refuses what the mesher only reports, such as more groups with their own
    // cutters than can meet: said as this command's own message, not as an unexpected error.)
    let primitive: ReturnType<typeof sdfFieldAt>;
    try { primitive = sdfFieldAt(wasm as unknown as SDFWasm, parts, objects); }
    catch (error) { report(`Make Panels · ${error instanceof Error ? error.message : String(error)}`); return; }
    // Those mesh on one lattice across the form, which small keys would make
    // finer than any RAM allowance holds (key size / 28 everywhere).
    const keyed = cuts.filter(cut => normalizePanelSDF(cut.userData.sdf)?.joint === 'keys');
    if (!primitive && keyed.length) {
      report(`Make Panels · Keys need finer sampling than a form holding a converted mesh or a bent shape can be meshed at yet: set ${keyed.map(cut => cut.name).join(', ')} to Butt to cut it into pieces`);
      return;
    }
    const formField: FieldAt = primitive ?? sdfFieldAtAsync(parts, objects, sdfWorker, sdf.meshing);
    workplane.cancel(); finishDrawing();
    panelling = true; setSceneBusy(true);
    // Escape: the piece being meshed is cancelled at once; the search stops at its next request for the field.
    let cancelled = false, meshing = '';
    stopPanels = () => { cancelled = true; if (meshing) sdfWorker.cancel?.(meshing); };
    const stopped = () => { if (cancelled) throw Object.assign(new Error('Make Panels cancelled'), { name: 'AbortError' }); };
    const field: FieldAt = (points, reach) => { stopped(); return formField(points, reach); };
    report('Make Panels · Finding the pieces and their keys… · Escape cancels');
    try {
      const planes = cuts.map(cut => panelPlane(cut, normalizePanelSDF(cut.userData.sdf)!));
      const bounds = sdfSolidBounds(targets), size = bounds.getSize(new THREE.Vector3());
      const walls = [...sdfShells(targets, objects).values()].flat().map(shell => shell.wall);
      const step = Math.min(walls.length ? Math.min(...walls) / 2 : Infinity, Math.max(size.x, size.y, size.z) / 64);
      const padded = bounds.clone().expandByScalar(step);
      // (Where the form reaches past its shapes' box, searched on as far as a Field or lattice can pull it.)
      const pieces = await panelPieces(planes, field, padded, step, bendReach(targets, objects));
      if (pieces.length < 2) throw new Error('the Panel cuts do not cross the form: move them through it');
      const keys = await panelKeys(planes, field, padded), reach = 4 * size.length() + 1;
      const formCentre = bounds.getCenter(new THREE.Vector3());
      // (`kept`: the sides of the pieces that meshed, beside their geometries.)
      const geometries: THREE.BufferGeometry[] = [], kept: typeof pieces = [];
      try {
        for (const [i, sides] of pieces.entries()) {
          stopped();
          report(`Make Panels · Meshing piece ${i + 1} of ${pieces.length}… · Escape cancels`);
          const { shapes, nulls } = pieceCutters(planes, keys, sides, reach, formCentre);
          meshing = `panels-${i}`;
          const surfaces = await meshSDFAsync([...parts, ...shapes], sdf.meshing, undefined, sdfWorker, false,
            meshing, 'export', [...objects, ...nulls, ...shapes]);
          const geometry = bakeSDFPiece(surfaces, targets, objects);
          if (geometry) { geometries.push(geometry); kept.push(sides); }
        }
      } catch (error) { geometries.forEach(geometry => geometry.dispose()); throw error; }
      const named = (plane: typeof planes[number]) => objects.find(mesh => mesh.uuid === plane.id)?.name ?? 'a cut';
      // A piece found but meshed to nothing (the cap a cut just below the top of a form takes off, or the slab between
      // two cuts close together, thinner than the mesher's cells) is lost. The cuts that cut it off are named: one it
      // meets a piece made across, or one whose pieces on a side all came to nothing. They do not miss the form, and
      // smaller keys would not bring it back; a finer mesh detail may (the mesher's grid is set by the form, not the
      // cut, and the thinnest caps make nothing at any detail), and moving the cut does. The line speaks of the pieces
      // made, and counts the pieces lost.
      const lost = pieces.filter(sides => !kept.includes(sides));
      const thin = planes.filter((_, index) => (planeCrosses(pieces, index) && !planeCrosses(kept, index))
        || lost.some(sides => kept.some(other => other.every((above, k) => (above === sides[k]) === (k !== index))))).map(named);
      const them = lost.length === 1 ? 'it' : 'them', moved = thin.length === 1 ? 'the cut' : 'the cuts';
      const tooThin = `${thin.join(', ')} ${thin.length === 1 ? 'cuts' : 'cut'} off ${lost.length === 1 ? 'a piece' : 'pieces'} too thin to make `
        + (targets.some(mesh => mesh.userData.kind === 'sdf-volume') ? `at this detail: a finer Detail on the converted mesh (Inspector) may keep ${them}, or move ${moved}`
          : sdf.meshing.resolution >= 4 ? `even at the highest Primitive mesh detail (View): move ${moved}`
          : `at this Primitive mesh detail (View): a higher one may keep ${them}, or move ${moved}`);
      if (geometries.length < 2) {
        geometries.forEach(geometry => geometry.dispose());
        throw new Error(thin.length ? tooThin : 'the Panel cuts do not cross the form: move them through it');
      }
      const source = targets[0], form = parentOf(source, objects)?.name ?? source.name;
      const center = bounds.getCenter(new THREE.Vector3()), gap = Math.max(size.x, size.y, size.z) * .08;
      const names = pieceNames(geometries.length);
      const made = geometries.map(geometry => {
        const middle = geometry.boundingBox!.getCenter(new THREE.Vector3());
        geometry.translate(-middle.x, -middle.y, -middle.z);
        const mesh = new THREE.Mesh(geometry, source.material.clone());
        setWireDisplay(mesh.material, arrivingWire(source.userData.shading as Shading));
        mesh.userData = { kind: 'stl', shading: source.userData.shading };
        const away = middle.clone().sub(center);
        if (away.lengthSq() > 1e-12) away.setLength(gap);
        mesh.position.copy(middle).add(away);
        return mesh;
      });
      beginEdit(); selection.select(null);
      setObjectsHidden([...targets, ...cuts], true);
      for (const [index, mesh] of made.entries()) registerObject(mesh, false, `${form} · ${names[index]}`, false);
      applyObjectVisibility(objects);
      updateObjectCount(); modifiers.update(); selection.select(made); commitEdit();
      const keyed = planes.filter(plane => plane.settings.joint === 'keys');
      // (A cut that misses the form has no keys either, but smaller keys would not help it.)
      const missing = planes.filter((_, index) => !planeCrosses(pieces, index)).map(named);
      // (Nor one on another cut, which keeps its keys off both: a cut on an earlier one, where either has keys.)
      const stacked = planes.flatMap((plane, index) => {
        const under = planes.find((other, k) => k < index && samePlane(other, plane));
        return under && planeCrosses(kept, index) && (keyed.includes(plane) || keyed.includes(under)) ? [[plane, under]] : [];
      });
      const roomless = keyed.filter(plane => planeCrosses(kept, planes.indexOf(plane)) && !keys.some(key => planes[key.plane] === plane)
        && !stacked.some(pair => pair.includes(plane))).map(named);
      // (A Cage left out, or cut as drawn, said straight after what was made, as Export STL says it: cagesLeftOut.)
      const cagesSaid = cagesLeftOut(left, 'cut into panels');
      report(`Make Panels · ${made.length} panels${keyed.length ? `, ${keys.length} ${keys.length === 1 ? 'key' : 'keys'}` : ''}, spread a little apart${cagesSaid ? ` · ${cagesSaid}` : ''} · the form and its cuts are hidden; Undo brings them back · Mesh Master each panel before printing`
        + (roomless.length ? ` · No room for keys at ${roomless.join(', ')}: smaller keys fit a thinner wall` : '')
        + (stacked.length ? ` · ${stacked.map(([plane, under]) => `${named(plane)} lies on ${named(under)}`).join(', ')}: move or turn ${stacked.length === 1 ? 'it' : 'them'}` : '')
        + (thin.length ? ` · ${tooThin}` : '')
        + (missing.length ? ` · ${missing.join(', ')} ${missing.length === 1 ? 'misses' : 'miss'} the form and cut nothing` : ''));
    } catch (error) {
      report((error as Error)?.name === 'AbortError' ? 'Make Panels cancelled · the form is as it was'
        : `Make Panels · ${error instanceof Error ? error.message : String(error)}${leftOut ? ` · ${leftOut}` : ''}`);
    } finally { panelling = false; stopPanels = null; setSceneBusy(false); }
  }
  // Make blocks (docs/matrix-blocks.md, step 5): the blocks or the pieces with their backs that Matrix's Wall shows,
  // made on Matrix's worker as closed solids (matrix-make.ts) and added under a new group named for the form, one
  // object a piece, at the mould's size (Stats' size basis and the clay's shrinkage), beside the form (matrix-kept.ts).
  // The form stays as it is: it is not hidden, grouped or changed. One Undo takes the set away. A press while they
  // are made stops it, as Escape does; nothing is added then. Pieces in doubt ask for a second press first. With the
  // Mother tick and pieces with backs, the mother mould's halves come too, each section an object in the same group
  // (docs/matrix-mother.md, step 5).
  let makeAsked = '', makeWaiting = false;
  async function makeBlocks() {
    if (getMatrixPreview().making) { getMatrixPreview().cancelMake(); report('Make blocks cancelled · nothing was added'); return; }
    if (makeWaiting) { report('Make blocks · The set just made waits to be added until what is under way is finished'); return; }
    if (isInteracting()) return;
    const state = getMatrixPreview().makeState();
    if (!state.ready) { report(`Make blocks · ${state.why}`); return; }
    if (state.doubt.length && makeAsked !== state.key) {
      makeAsked = state.key;
      const grouped = new Map<string, number[]>();
      for (const { piece, words } of state.doubt) grouped.set(words, [...(grouped.get(words) ?? []), piece + 1]);
      const said = [...grouped].map(([words, pieces]) => `${pieces.length === 1 ? `piece ${pieces[0]}` : `pieces ${pieces.slice(0, -1).join(', ')} and ${pieces.at(-1)}`} (${words})`).join('; ');
      report(`Make blocks · In doubt: ${said}. Press Make blocks again to make them anyway: the doubt goes into their names`);
      return;
    }
    makeAsked = '';
    const started = performance.now();
    report('Make blocks · Checking the form once more, then closing each piece… press Cancel (or Escape) to stop');
    try {
      // (The preview passes on only this press's progress, and none once it has stopped: a late word never covers "cancelled".)
      const { made, signature, scale: madeAt, cut, as: madeAs } = await getMatrixPreview().make((done, total) => report(`Make blocks · ${done} of ${total} made… press Cancel (or Escape) to stop`));
      if ('refused' in made) { report(`Make blocks · Nothing made: ${made.refused}`); return; }
      if (!made.solids.some(solid => !solid.failed && solid.triangles > 0)) {
        report(`Make blocks · Nothing added: ${made.solids.map(solid => `piece ${solid.piece + 1}: ${solid.failed || 'nothing of it was meshed'}`).join('; ')}`);
        return;
      }
      const parts = sdfAddingParts(matrixParts(), objects);
      const bounds = sdfSolidBounds(parts);
      // (With the mother mould's halves, the pieces and halves together at the size the halves were cut and checked for
      // the printer at, the press's (pick 51): the preview refuses them only where Stats' size basis changed meanwhile
      // and the halves would be cut otherwise at the size it gives now.)
      const scale = made.mother && 'sections' in made.mother ? madeAt : mouldScale(getHud().basis, STANDARD_104.shrinkage);
      // (Named for the form: the one group its shapes are all in, or its one shape; otherwise "Form".)
      const roots = [...new Set(parts.map(mesh => { let root: ModelMesh = mesh; for (let up = parentOf(root, objects) as ModelMesh | null; up; up = parentOf(up, objects) as ModelMesh | null) root = up; return root; }))];
      const form = roots.length === 1 ? roots[0].name : 'Form';
      // (Clear of the form by a wall's thickness: 25 mm.)
      const gap = 25;
      // (Pressed again, past those of the sets already made from this form that stand in its way, each where it stands
      // now, clear of each by the same gap (pick 44): a set is known by its group's name, as keptSet names it; hidden, it
      // still counts. A group with no pieces under it, only groups or nothing (its pieces deleted, the group kept),
      // stands in no one's way: an empty box, which still counts in the new set's number.)
      const before = objects.filter(mesh => isLocator(mesh) && keptNamed(mesh.name, form)).map(group => {
        const held = withDescendants([group], objects);
        return { name: group.name, bounds: held.some(mesh => !isLocator(mesh)) ? held.reduce((box, mesh) => box.union(worldBounds(mesh)), new THREE.Box3()) : new THREE.Box3() };
      });
      const set = keptSet(made, form, bounds, gap, scale, before);
      // (Added only once nothing else is under way: a drag or a stroke begun while the blocks were made has its own undo
      // step, and the set never joins it. Waited for a frame at a time; if the form changed meanwhile, nothing is added.)
      if (isInteracting() || getHistory()?.editing) report('Make blocks · Made: added as soon as what is under way is finished');
      makeWaiting = true;
      // (The step begins with the selection there was, which Undo puts back, and ends with the set selected, which Redo
      // selects again.)
      let keptGroup: ModelMesh | null = null;
      const added = await addKeptWhenFree<ModelMesh>(set, {
        busy: () => isInteracting() || !!getHistory()?.editing || getMatrixPreview().dragging,
        // (A set with the mother mould's halves: also the Mother tick and Stats' size basis as at the press, where the
        // halves would be cut otherwise; said in words. And for any set, the pieces slider, the buttons' and joggle's
        // sizes and the Wall and Mother ticks as at the press, said in words too.)
        stale: () => !getMatrixPreview().stillShows(signature) || getMatrixPreview().halvesStale(cut, madeAt) || getMatrixPreview().madeUnlike(madeAs),
        wait: () => new Promise(resolve => requestAnimationFrame(() => resolve())),
        begin: () => { beginEdit(); selection.select(null); },
        group: (name, position) => {
          const group = new THREE.Mesh(geometries.null, shadingMaterial());
          group.userData = { kind: 'null', shading: getActiveShading(), parentId: null, displayScale: [NULL_SIZE * getSpawnScale(), NULL_SIZE * getSpawnScale(), NULL_SIZE * getSpawnScale()] };
          group.position.copy(position);
          registerObject(group, false, name, false);
          keptGroup = group;
          return group;
        },
        piece: (piece, group, name) => {
          const mesh = new THREE.Mesh(piece.geometry, modelMaterial());
          mesh.userData = { kind: 'stl', shading: getActiveShading(), parentId: group.uuid };
          mesh.position.copy(piece.position);
          registerObject(mesh, false, name, false);
          return mesh;
        },
        commit: () => { applyObjectVisibility(objects); updateObjectCount(); modifiers.update(); if (keptGroup) selection.select(keptGroup); commitEdit(); },
      });
      makeWaiting = false;
      if ('refused' in added) { for (const piece of set.pieces) piece.geometry.dispose(); report(`Make blocks · ${added.refused}`); return; }
      report(keptSaid(set, made, 'mm', (performance.now() - started) / 1000));
    } catch (error) {
      makeWaiting = false;
      const message = error instanceof Error ? error.message.replace(/^Matrix: /, '') : String(error);
      report((error as Error)?.name === 'AbortError' ? (/changed/.test(message) ? `Make blocks stopped · ${message}; nothing was added` : 'Make blocks cancelled · nothing was added')
        : `Make blocks · ${message}`);
    }
  }
  return { getStopPanels: () => stopPanels, makeBlocks, makePanels, getPanelling: () => panelling };
}
