import * as THREE from 'three';
import './mesh-master.css';
import { createMeshMaster, type MasterMesh, type MasterPrepared } from './mesh-master-client';
import { countAt, positionOf, RANGE, stepFor } from './mesh-master';
import { describePrintReport, type PrintReport } from './print-check';
import { trianglesSTL } from './stl';
import { boxHoldsPage } from './box-presses';
import { panelRefused } from './panel-refusal';
import { moduleStopped, noRoom, OUT_OF_MEMORY, outOfMemory, stoppedUnexpectedly } from './worker-stop';

// Mesh Master's panel. It takes what Export STL would write for the
// selection, cleans and decimates it in its worker, and shows the mesh at
// any triangle count in the viewport, flat, with its edges. What it hands
// out (Bake mesh, Export STL) has passed the 3D print check first.

export type MeshMasterHost = {
  module: WebAssembly.Module;
  /** The triangles Export STL would write for the selection, what they are of, and what else to say of them (`note`:
   * Cages left out, their forms not made). */
  collect(): Promise<{ positions: Float32Array; label: string; note?: string }>;
  /** Holds the scene still while Mesh Master works on a copy of it; false if it is busy. */
  hold(): boolean;
  release(): void;
  /** A new mesh object of the triangles (world space). */
  bake(positions: Float32Array, index: Uint32Array, name: string): void;
  download(data: DataView<ArrayBuffer>): void;
  matcap(): THREE.Texture | null;
  background(): THREE.Color | THREE.Texture | null;
  invalidate(): void;
  /** Stops the wait for the Cages' forms before the selection is meshed (`collect`): it rejects, and nothing is
   * meshed. */
  cancelBake(): void;
};

const number = (n: number) => n.toLocaleString();
const plural = (n: number, one: string, many: string) => `${number(n)} ${n === 1 ? one : many}`;

export function createMeshMasterPanel(host: MeshMasterHost) {
  const dialog = document.createElement('dialog');
  dialog.id = 'mesh-master-panel';
  dialog.setAttribute('aria-label', 'Mesh Master');
  dialog.innerHTML = `
    <div class="panel-heading"><h2>Mesh Master</h2><button type="button" id="mm-close" aria-label="Close Mesh Master" title="Close · Escape">✕</button></div>
    <div class="option-fields">
      <p class="mm-source" id="mm-source"></p>
      <p class="mm-cleaned" id="mm-cleaned"></p>
      <div class="mm-target" id="mm-target" hidden>
        <label for="mm-count">Triangles</label><input id="mm-count" type="number" min="4" step="1" aria-label="Target triangles">
        <input id="mm-slider" type="range" min="0" max="${RANGE}" step="1" value="0" aria-label="Fewer triangles" title="Fewer triangles to the right">
        <span id="mm-share"></span><span id="mm-error" title="How far the surface has moved, at most, as the decimation estimates it (millimetres)"></span>
      </div>
      <p class="mm-report" id="mm-report" data-state="busy" role="status"></p>
      <label class="check"><input id="mm-wire" type="checkbox" checked> Edges</label>
      <div class="tools"><button id="mm-bake" type="button" disabled title="A new mesh object of these triangles; what it came from stays">Bake mesh</button><button id="mm-export" type="button" disabled title="Download these triangles as esper.stl">Export STL</button></div>
    </div>`;
  document.body.append(dialog);
  const field = <T extends HTMLElement>(id: string) => dialog.querySelector<T>(`#${id}`)!;
  const source = field<HTMLElement>('mm-source'), cleaned = field<HTMLElement>('mm-cleaned');
  const target = field<HTMLElement>('mm-target'), count = field<HTMLInputElement>('mm-count'), slider = field<HTMLInputElement>('mm-slider');
  const share = field<HTMLElement>('mm-share'), error = field<HTMLElement>('mm-error'), report = field<HTMLElement>('mm-report');
  const wire = field<HTMLInputElement>('mm-wire'), bake = field<HTMLButtonElement>('mm-bake'), exportButton = field<HTMLButtonElement>('mm-export');

  // The preview: its own scene, drawn with the viewport's camera.
  const scene = new THREE.Scene();
  const surface = new THREE.MeshMatcapMaterial({ flatShading: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1 });
  const edgeMaterial = new THREE.MeshBasicMaterial({ color: 0x1b1f26, wireframe: true, transparent: true, opacity: .45 });
  let geometry = new THREE.BufferGeometry();
  const solid = new THREE.Mesh(geometry, surface), edges = new THREE.Mesh(geometry, edgeMaterial);
  scene.add(solid, edges);

  const master = createMeshMaster(host.module);
  // One session per opening; a closed one's late answers are dropped.
  type Session = {
    prepared?: MasterPrepared; label: string; step: number; shown?: MasterMesh;
    checked?: { step: number; report: PrintReport }; closed: boolean;
    /** Export's meshing for it is under way: the scene stays held until it ends. */
    collecting: boolean;
    /** The worker's module stopped (worker-stop.ts): what it held is gone, and the opening ends with what was said. */
    stopped?: boolean;
  };
  let session: Session | null = null;
  let wanted = -1, fetching = false;

  function setReport(state: 'busy' | 'pass' | 'fail', text: string, detail = '') {
    report.dataset.state = state;
    report.textContent = text;
    if (detail) { const small = document.createElement('small'); small.textContent = detail; report.append(small); }
  }
  function ready(): boolean {
    const s = session;
    return !!s?.shown && !s.stopped && s.checked?.step === s.step && s.shown.step === s.step && s.checked.report.passes;
  }
  function syncButtons() { bake.disabled = exportButton.disabled = !ready(); }
  // A request the worker, or the page, could not answer, in `said`'s words; out of memory, the page's own sentence,
  // alone (it says what to do). After a stop of its module the worker holds nothing: the count goes, and the panel says
  // why until it is closed (the next opening starts afresh); not for want of memory, in plain words, the cause kept.
  function failed(failure: unknown, said: string) {
    const s = session;
    if (!s || s.stopped || (failure as Error)?.name === 'AbortError') return;
    const stopped = moduleStopped(failure);
    setReport('fail', outOfMemory(failure) ? OUT_OF_MEMORY : stopped ? stoppedUnexpectedly(said, failure) : `${said}: ${(failure as Error).message}`);
    if (stopped) { s.stopped = true; target.hidden = true; syncButtons(); }
  }

  function show(mesh: MasterMesh) {
    const next = new THREE.BufferGeometry();
    next.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
    next.setIndex(new THREE.BufferAttribute(mesh.index, 1));
    next.computeBoundingSphere();
    solid.geometry = edges.geometry = next;
    geometry.dispose(); geometry = next;
    host.invalidate();
  }
  // The latest step asked for is fetched; steps passed over meanwhile are not.
  async function fetchStep(step: number) {
    wanted = step;
    if (fetching) return;
    fetching = true;
    try {
      while (session && !session.closed && !session.stopped && session.shown?.step !== wanted) {
        const s = session, asked = wanted, mesh = await master.mesh(asked);
        if (s.closed || s !== session) return;
        s.shown = mesh; show(mesh); syncButtons();
      }
    } catch (failure) {
      failed(failure, 'Mesh Master stopped');
    } finally { fetching = false; }
  }
  async function checkStep(step: number) {
    const s = session;
    if (!s?.prepared || s.stopped) return;
    setReport('busy', `Checking ${number(s.prepared.counts[step])} triangles for printing…`);
    syncButtons();
    try {
      const result = await master.check(step);
      if (s.closed || s !== session || s.step !== step) return;
      s.checked = { step, report: result };
      const detail = `Smallest angle ${result.minAngle.toFixed(1)}° · volume ${result.volume.toPrecision(5)} · ${result.shells} shell${result.shells === 1 ? '' : 's'}`;
      if (result.passes) setReport('pass', describePrintReport(result), detail);
      else setReport('fail', describePrintReport(result), 'Mesh Master hands out only meshes that pass. Try another count.');
      syncButtons();
    } catch (failure) {
      failed(failure, 'The check stopped');
    }
  }
  // A step from a triangle count: the slider, the field and the readouts follow it.
  function go(triangles: number, settle: boolean) {
    const s = session, p = s?.prepared;
    if (!s || !p || s.stopped) return;
    const step = stepFor(p.counts, p.base, triangles), most = p.counts[p.base];
    s.step = step;
    count.value = String(p.counts[step]);
    share.textContent = `${(100 * p.counts[step] / most).toFixed(p.counts[step] < most / 100 ? 2 : 1)}% of ${number(most)}`;
    error.textContent = `Moved ≤ ${p.errors[step].toPrecision(2)} mm`;
    void fetchStep(step);
    if (settle) void checkStep(step);
    else if (s.checked?.step !== step) { setReport('busy', 'Let go to check it for printing.'); syncButtons(); }
  }
  slider.addEventListener('input', () => {
    const p = session?.prepared;
    if (p) go(countAt(slider.valueAsNumber, p.counts[p.base], p.counts[p.counts.length - 1]), false);
  });
  slider.addEventListener('change', () => {
    const p = session?.prepared;
    if (p) go(countAt(slider.valueAsNumber, p.counts[p.base], p.counts[p.counts.length - 1]), true);
  });
  count.addEventListener('change', () => {
    const p = session?.prepared;
    if (!p || !Number.isFinite(count.valueAsNumber)) return;
    const most = p.counts[p.base], fewest = p.counts[p.counts.length - 1];
    slider.value = String(positionOf(count.valueAsNumber, most, fewest));
    go(count.valueAsNumber, true);
  });
  wire.addEventListener('change', () => { edges.visible = wire.checked; host.invalidate(); });

  function handOut(give: (mesh: MasterMesh, triangles: number) => void) {
    const s = session;
    if (!s?.shown || !ready()) return;
    // (The file, and the scene's copy for a bake, are made here, on the page: a browser with no room for one is told in
    // the page's own sentence. The count stays, for fewer triangles.)
    try { give(s.shown, s.prepared!.counts[s.step]); } catch (failure) {
      if (!noRoom(failure)) throw failure;
      setReport('fail', OUT_OF_MEMORY);
    }
  }
  bake.onclick = () => handOut((mesh, triangles) => {
    // The scene's own copy: the preview's buffers stay with the preview.
    host.bake(mesh.positions.slice(), mesh.index.slice(), `${session!.label} · ${number(triangles)} triangles`);
    setReport('pass', `Baked: a new mesh object, ${number(triangles)} triangles, print ready.`, 'Mesh Master stays open for another count; close it to see the scene.');
  });
  exportButton.onclick = () => handOut(mesh => host.download(trianglesSTL(mesh.positions, mesh.index)));

  // Over the viewport's right side, below its view gizmo.
  function place() {
    const viewport = document.querySelector('#viewport')?.getBoundingClientRect();
    if (!viewport) return;
    dialog.style.top = `${Math.round(viewport.top + Math.min(180, viewport.height * .25))}px`;
    dialog.style.right = `${Math.round(Math.max(16, window.innerWidth - viewport.right + 12))}px`;
  }
  async function open() {
    if (session) { dialog.show(); return; }
    if (!host.hold()) return;
    const s: Session = { label: '', step: 0, closed: false, collecting: true };
    session = s;
    target.hidden = true; source.textContent = ''; cleaned.textContent = '';
    bake.disabled = exportButton.disabled = true;
    surface.matcap = host.matcap(); surface.needsUpdate = true;
    scene.background = host.background();
    setReport('busy', 'Meshing the selection as Export STL would…');
    place();
    dialog.show();
    try {
      let collected: Awaited<ReturnType<MeshMasterHost['collect']>>;
      try { collected = await host.collect(); } finally {
        s.collecting = false;
        // Closed meanwhile: the scene was held for this meshing; let it go now.
        if (s.closed) host.release();
      }
      if (s.closed) return;
      const { positions, label, note } = collected;
      s.label = label;
      source.textContent = `${label} · ${plural(positions.length / 9, 'triangle', 'triangles')} as exported${note ? `. ${note}` : ''}`;
      setReport('busy', `Cleaning and decimating ${plural(positions.length / 9, 'triangle', 'triangles')}…`);
      const result = await master.prepare(positions);
      if (s.closed) return;
      const input = result.input;
      if (result.type === 'refused') {
        // A mesh made elsewhere: Repair Mesh closes simple holes; Convert
        // to SDF turns any mesh into a solid, which exports closed.
        setReport('fail', `Mesh Master cannot take this: ${result.reason}`,
          `As exported: ${describePrintReport(input)}. Repair Mesh closes simple holes; Convert to SDF makes any mesh a closed solid.`);
        return;
      }
      s.prepared = result;
      const most = result.counts[result.base], fewest = result.counts[result.counts.length - 1];
      // (The crossings cleaning could not undo are told after, not counted as fixed.)
      const undone = Math.max(0, input.counts.intersecting - result.tangled);
      const fixed = [input.counts.sliver && plural(input.counts.sliver, 'sliver', 'slivers'), undone && plural(undone, 'folded speck', 'folded specks')]
        .filter(Boolean).join(' and ');
      cleaned.textContent = `Cleaned to ${number(most)} triangles${fixed ? `: ${fixed} fixed` : ''}${result.unfixed
        ? ` · ${plural(result.unfixed, 'stays under 10° where the shape needs it', 'stay under 10° where the shape needs them')}` : ''}${result.tangled
        ? ` · ${plural(result.tangled, 'crossing', 'crossings')} could not be undone` : ''}. As low as ${number(fewest)}.`;
      count.min = String(fewest); count.max = String(most);
      target.hidden = false;
      slider.value = '0';
      go(most, true);
    } catch (failure) {
      // (A refusal worded for the panel, as sliced pieces handed over together are, is shown as it is.)
      const refused = panelRefused(failure);
      if (!s.closed && refused) setReport('fail', refused.message, refused.detail);
      else if (!s.closed) failed(failure, 'Mesh Master stopped');
    }
  }
  function close() {
    const s = session;
    if (!s) return;
    s.closed = true; session = null;
    // A wait for the Cages' forms stops, before the scene is let go: nothing is meshed for a panel closed.
    host.cancelBake();
    // The worker stops: what it was doing, and its memory (WebAssembly's
    // never shrinks), go with it; the next opening starts a fresh one.
    master.cancel();
    const empty = new THREE.BufferGeometry();
    solid.geometry = edges.geometry = empty;
    geometry.dispose(); geometry = empty;
    dialog.close();
    if (!s.collecting) host.release();
    host.invalidate();
  }
  field<HTMLButtonElement>('mm-close').onclick = close;
  // Escape from the viewport too (after orbiting it), unless something else took it, or a box that holds the page is
  // open (the rename box, Hotkeys): that Escape is the box's, which it closes, and the panel stays, with what it shows.
  window.addEventListener('keydown', event => {
    if (session && event.key === 'Escape' && !event.defaultPrevented && !dialog.contains(event.target as Node) && !boxHoldsPage()) close();
  });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); close(); }
    // Keys typed here are the panel's, not the viewport's shortcuts.
    event.stopPropagation();
  });

  return {
    open, close,
    get active() { return !!session; },
    /** Whether the viewport shows Mesh Master's mesh instead of the scene. */
    get showing() { return !!session?.shown; },
    scene,
  };
}
