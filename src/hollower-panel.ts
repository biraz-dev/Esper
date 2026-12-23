import * as THREE from 'three';
import './hollower.css';
import { createHollower, type HollowInner } from './hollower-client';
import { formatLength, positionOfThickness, RANGE, simplicityRadius, thicknessAt, thicknessRange, wallColour, type HollowInfo, type ThicknessRange } from './hollower';
import { describePrintReport } from './print-check';
import { trianglesSTL } from './stl';
import { boxHoldsPage } from './box-presses';
import { panelRefused } from './panel-refusal';
import { moduleStopped, noRoomInWorker, OUT_OF_MEMORY, outOfMemory, stoppedUnexpectedly } from './worker-stop';

// The Hollower's panel. It takes what Export STL would write for the
// selection, samples its distance once in its worker, and shows the inner
// surface for any wall thickness and simplicity in the viewport: the outer
// surface see-through, the cavity solid and coloured by how thick the wall
// is around it, or the whole cut in half. What it hands out (Bake mesh,
// Export STL) has passed the 3D print check first.

export type HollowerHost = {
  module: WebAssembly.Module;
  /** The triangles Export STL would write for the selection, and what they
   * are of. `note`: what else to say of them before anything is baked. */
  collect(): Promise<{ positions: Float32Array; label: string; note?: string }>;
  /** Holds the scene still while the Hollower works on a copy of it; false if it is busy. */
  hold(): boolean;
  release(): void;
  /** A new mesh object of the triangles (world space); what the form was
   * made of is grouped and hidden. */
  bake(positions: Float32Array, index: Uint32Array, name: string): void;
  /** The form (`positions`: its triangles, world space, three corners each)
   * as one new SDF object hollowed by `wall`, its own; what it was made of
   * grouped and hidden. `deepest`: how deep the form's deepest point lies.
   * Its name, and what to say of it. Rejects, saying why, for a wall its
   * grid cannot hold or a form it cannot bake; with an AbortError once
   * cancelled. */
  bakeSDF(positions: Float32Array, wall: number, deepest: number): Promise<{ name: string; said: string }>;
  /** Stops a bakeSDF under way, or the wait for the Cages' forms before the form is collected (`collect`): nothing is
   * changed, and nothing meshed. */
  cancelBake(): void;
  download(data: DataView<ArrayBuffer>): void;
  matcap(): THREE.Texture | null;
  background(): THREE.Color | THREE.Texture | null;
  /** A line in the status bar, after the Hollower closes. */
  report?(text: string): void;
  /** Lets materials clip (the cut view) while the Hollower shows. */
  clipping(on: boolean): void;
  invalidate(): void;
};

/** Samples in the grid: about 0.7 mm apart for a 10 cm pot. */
export const HOLLOW_SAMPLES = 3_000_000;
const CUT_COLOUR = 0xb8643f;

const number = (n: number) => n.toLocaleString();
const plural = (n: number, one: string, many: string) => `${number(n)} ${n === 1 ? one : many}`;

export function createHollowerPanel(host: HollowerHost) {
  const dialog = document.createElement('dialog');
  dialog.id = 'hollower-panel';
  dialog.setAttribute('aria-label', 'Hollower');
  dialog.innerHTML = `
    <div class="panel-heading"><h2>Hollower</h2><button type="button" id="hw-close" aria-label="Close the Hollower" title="Close · Escape">✕</button></div>
    <div class="option-fields">
      <p class="hw-source" id="hw-source"></p>
      <p class="hw-size" id="hw-size"></p>
      <div class="hw-controls" id="hw-controls" hidden>
        <label for="hw-thickness">Wall</label>
        <span class="hw-field"><input id="hw-thickness" type="number" data-quantity="length" data-step="0.5" step="0.5" aria-label="Wall thickness"><span id="hw-unit"></span></span>
        <input id="hw-thickness-slider" type="range" min="0" max="${RANGE}" step="1" value="0" aria-label="Wall thickness" title="Thicker to the right">
        <label for="hw-simplicity">Simplicity</label><span id="hw-simplicity-value">0%</span>
        <input id="hw-simplicity" type="range" min="0" max="100" step="1" value="0" aria-label="Simplicity" title="A simpler inner surface to the right">
        <small id="hw-hint"></small>
      </div>
      <p class="hw-report" id="hw-report" data-state="busy" role="status"></p>
      <div class="hw-checks">
        <label class="check" title="Cut the form in half through its middle, facing you, to see the wall's section"><input id="hw-cut" type="checkbox"> Cut in half</label>
        <label class="check" title="Colour the cavity by the wall's thickness: pale as thin as asked, terracotta at 1.6 times that and more"><input id="hw-colours" type="checkbox" checked> Thickness colours</label>
      </div>
      <div class="tools"><button id="hw-bake" type="button" disabled title="A new mesh object of the hollow form, checked for printing; what it was made of is grouped and hidden">Bake mesh</button><button id="hw-bake-sdf" type="button" disabled title="A new SDF object of the form as it is here, hollowed by this wall everywhere (across cut faces and around cut holes too); the wall stays live in the Inspector, and a shape set to Subtract opens it; what it was made of is grouped and hidden. Bake SDF in command search is the same bake without a wall">Bake SDF</button><button id="hw-export" type="button" disabled title="Download the hollow form as esper.stl, checked for printing">Export STL</button></div>
    </div>`;
  document.body.append(dialog);
  const field = <T extends HTMLElement>(id: string) => dialog.querySelector<T>(`#${id}`)!;
  const source = field<HTMLElement>('hw-source'), size = field<HTMLElement>('hw-size'), controls = field<HTMLElement>('hw-controls');
  const thickness = field<HTMLInputElement>('hw-thickness'), unit = field<HTMLElement>('hw-unit'), thicknessSlider = field<HTMLInputElement>('hw-thickness-slider');
  const simplicity = field<HTMLInputElement>('hw-simplicity'), simplicityValue = field<HTMLElement>('hw-simplicity-value'), hint = field<HTMLElement>('hw-hint');
  const report = field<HTMLElement>('hw-report'), cut = field<HTMLInputElement>('hw-cut'), colours = field<HTMLInputElement>('hw-colours');
  const bake = field<HTMLButtonElement>('hw-bake'), bakeSDF = field<HTMLButtonElement>('hw-bake-sdf'), exportButton = field<HTMLButtonElement>('hw-export');

  // The preview: its own scene, drawn with the viewport's camera. The outer
  // surface see-through and the cavity as a solid (its inside faces, which
  // look out of it); cut in half, every surface's front shaded and its back,
  // seen only through the cut, the colour of the wall's section.
  const scene = new THREE.Scene();
  const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  const planes = [plane];
  // Glass: nearly clear face on, brighter toward the silhouette.
  const outerGlass = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { colour: { value: new THREE.Color(0xdde6f0) } },
    vertexShader: `varying vec3 vNormal; varying vec3 vView;
      void main() { vec4 p = modelViewMatrix * vec4(position, 1.); vView = -p.xyz; vNormal = normalMatrix * normal; gl_Position = projectionMatrix * p; }`,
    fragmentShader: `uniform vec3 colour; varying vec3 vNormal; varying vec3 vView;
      void main() { float rim = 1. - abs(dot(normalize(vNormal), normalize(vView))); gl_FragColor = vec4(colour, .06 + .5 * pow(rim, 2.5)); }`,
  });
  const outerFront = new THREE.MeshMatcapMaterial({ color: 0xe8e4dc, flatShading: true, clippingPlanes: planes });
  const innerSolid = new THREE.MeshMatcapMaterial({ vertexColors: true, side: THREE.BackSide });
  const innerFront = new THREE.MeshMatcapMaterial({ vertexColors: true, clippingPlanes: planes });
  const section = new THREE.MeshBasicMaterial({ color: CUT_COLOUR, side: THREE.BackSide, clippingPlanes: planes });
  let outerGeometry = new THREE.BufferGeometry(), innerGeometry = new THREE.BufferGeometry();
  const outer = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(outerGeometry, outerGlass), outerBack = new THREE.Mesh(outerGeometry, section);
  const inner = new THREE.Mesh(innerGeometry, innerSolid), innerBack = new THREE.Mesh(innerGeometry, section);
  // See-through: the cavity first, the glass over it.
  outer.renderOrder = 1;
  scene.add(inner, innerBack, outer, outerBack);
  const centre = new THREE.Vector3(), forward = new THREE.Vector3();
  function applyView() {
    const cutting = cut.checked;
    outer.material = cutting ? outerFront : outerGlass;
    inner.material = cutting ? innerFront : innerSolid;
    outerBack.visible = innerBack.visible = cutting;
    host.clipping(cutting);
    host.invalidate();
  }

  const hollower = createHollower(host.module);
  // One session per opening; a closed one's late answers are dropped.
  type Wanted = { thickness: number; radius: number; coarse: boolean };
  type Session = {
    label: string; info?: HollowInfo; range?: ThicknessRange; shown?: HollowInner;
    /** The wall asked for, as typed or slid: the slider's notches only come near a typed value. */
    thickness: number;
    closed: boolean; collecting: boolean; finishing: boolean;
    /** Its form is in the Hollower's scene (not while the selection is meshed, nor if that failed). */
    formed?: boolean;
    /** The worker's module stopped (worker-stop.ts): what it held is gone, and the opening ends with what was said. */
    stopped?: boolean;
  };
  let session: Session | null = null;
  let wanted: Wanted | null = null, fetching = false;
  const same = (a: Wanted | undefined | null, b: Wanted | null) =>
    !!a && !!b && a.thickness === b.thickness && a.radius === b.radius && a.coarse === b.coarse;

  function setReport(state: 'busy' | 'pass' | 'fail', text: string, detail = '') {
    report.dataset.state = state;
    report.textContent = text;
    if (detail) { const small = document.createElement('small'); small.textContent = detail; report.append(small); }
  }
  // (Esper is millimetres.)
  const units = () => 'mm';
  const length = (value: number) => formatLength(value);
  // Bake and export take the settled (full detail) surface for the values shown.
  function syncButtons() {
    const s = session, shown = s?.shown;
    const settled = !!shown && !shown.coarse && shown.cavities > 0 && same(shown, wanted);
    // After a stop of the worker's module, Bake SDF still can: it asks nothing of the worker (the form itself becomes
    // an SDF, on the page), and needs the least memory of the three. Bake mesh and Export STL need its hollow form.
    bakeSDF.disabled = !settled || !!s?.finishing;
    bake.disabled = exportButton.disabled = bakeSDF.disabled || !!s?.stopped;
  }
  // A request the worker, or the page, could not answer; out of memory, the page's own sentence (it says what to do),
  // alone but for `helps`. After a stop of its module the worker holds nothing: the wall and simplicity go, and the
  // panel says why until it is closed (the next opening starts afresh); not for want of memory, in plain words, the
  // cause kept.
  // `helps`: a small line for beneath the sentence, said only where memory ran out and the module is whole (it did
  // not stop, and its worker is not gone for want of room in the browser), so that the wall it speaks of is still
  // there to move.
  function failed(failure: unknown, helps = '') {
    const s = session;
    if (!s || s.stopped || (failure as Error)?.name === 'AbortError') return;
    const stopped = moduleStopped(failure), memory = outOfMemory(failure);
    setReport('fail', memory ? OUT_OF_MEMORY
      : stopped ? stoppedUnexpectedly('The Hollower stopped', failure) : `The Hollower stopped: ${(failure as Error).message}`,
      memory && !stopped && !noRoomInWorker(failure) ? helps : '');
    if (stopped) { s.stopped = true; controls.hidden = true; syncButtons(); }
  }
  function paint(surface: HollowInner) {
    const colour = new Float32Array(surface.walls.length * 3), rgb = [0, 0, 0];
    for (let v = 0; v < surface.walls.length; v++) {
      if (colours.checked) wallColour(surface.walls[v], surface.thickness, rgb); else wallColour(0, 1, rgb);
      colour.set(rgb, v * 3);
    }
    return colour;
  }
  function show(surface: HollowInner) {
    const next = new THREE.BufferGeometry();
    next.setAttribute('position', new THREE.BufferAttribute(surface.positions, 3));
    next.setAttribute('normal', new THREE.BufferAttribute(surface.normals, 3));
    next.setAttribute('color', new THREE.BufferAttribute(paint(surface), 3));
    next.setIndex(new THREE.BufferAttribute(surface.index, 1));
    next.computeBoundingSphere();
    inner.geometry = innerBack.geometry = next;
    innerGeometry.dispose(); innerGeometry = next;
    host.invalidate();
  }
  function describe(surface: HollowInner) {
    if (!surface.cavities) {
      setReport('fail', 'No cavity: at this thickness and simplicity the wall fills the whole form.', 'A thinner wall or less simplicity leaves one.');
      return;
    }
    let thickest = 0;
    for (const wall of surface.walls) thickest = Math.max(thickest, wall);
    const cavities = surface.cavities === 1 ? 'one cavity' : `${number(surface.cavities)} cavities`;
    const pockets = surface.pockets ? ` · ${number(surface.pockets)} pocket${surface.pockets === 1 ? '' : 's'} too small to keep left solid` : '';
    const text = `Wall at least ${length(surface.thickness)}, up to about ${length(thickest)} · ${cavities}${pockets}`;
    if (surface.coarse) setReport('busy', text, 'A quick preview while the slider moves; let go for full detail.');
    else setReport('pass', text, `${number(surface.index.length / 3)} triangles inside · Bake or export to check it for printing.`);
  }
  // While nothing is asked, distances for nearby walls are made exact a
  // little at a time (each chunk tens of milliseconds, so a slider moved
  // meanwhile waits no longer than that), and letting go there is quicker.
  let warming = false;
  async function warmAhead() {
    if (warming) return;
    warming = true;
    try {
      while (session && !session.closed && !fetching && !session.finishing && !session.stopped) {
        const s = session, shown = s.shown;
        if (!shown || shown.coarse || !same(shown, wanted)) break;
        if (!await hollower.warm(shown.thickness, shown.radius, 10_000)) break;
        if (s !== session) break;
      }
    } catch (failure) {
      // (Nobody asked for the work ahead, but a stop of the module while doing it is still said: what it held is gone.)
      if (moduleStopped(failure)) failed(failure);
      else if ((failure as Error)?.name !== 'AbortError') console.warn('The Hollower could not work ahead:', failure);
    } finally { warming = false; }
  }
  // The latest values asked for are made; values passed over meanwhile are not.
  async function fetchInner(next: Wanted) {
    wanted = next;
    syncButtons();
    if (fetching) return;
    fetching = true;
    try {
      while (session && !session.closed && session.info && !session.stopped && !same(session.shown, wanted)) {
        const s = session, asked = wanted!;
        const surface = await hollower.inner(asked.thickness, asked.radius, asked.coarse);
        if (s.closed || s !== session) return;
        s.shown = surface; show(surface);
        dialog.dataset.inner = JSON.stringify({ ms: surface.ms, coarse: surface.coarse, triangles: surface.index.length / 3 });
        if (same(surface, wanted)) describe(surface);
        syncButtons();
      }
    } catch (failure) {
      // (A wall that did not fit. The sentence says to lower the output detail, which helps here less often than a
      // thicker wall does: what did not fit is mostly the cavity's mesh, made on the panel's own grid whatever the
      // form's triangles, and a thicker wall leaves a smaller cavity. The figures are with its tests, in
      // scripts/worker-clients.test.mjs.)
      failed(failure, 'A thicker wall needs less memory.');
    } finally { fetching = false; }
    void warmAhead();
  }
  const radius = () => session?.info ? simplicityRadius(simplicity.valueAsNumber, session.info) : 0;
  function syncReadouts(t: number) {
    const s = session;
    if (!s?.info) return;
    thickness.value = String(Number(t.toPrecision(3)));
    const percent = simplicity.valueAsNumber, r = radius();
    simplicityValue.textContent = `${percent}%`;
    const fine = t < s.info.step * 2.5 ? ` Walls this thin are near the grid's spacing (${length(s.info.step)}); they may come out rough.` : '';
    hint.textContent = (percent === 0 ? 'The inner surface follows the outer one, the wall\'s thickness in.'
      : `The inner surface averages away details smaller than about ${length(r)}; the wall stays at least ${length(t)}.`) + fine;
  }
  function go(coarse: boolean) {
    const s = session;
    if (!s?.info || s.stopped) return;
    const t = s.thickness;
    syncReadouts(t);
    // The coarse grid only helps a large one; a small grid is quick anyway.
    const next = { thickness: t, radius: radius(), coarse: coarse && s.info.coarse };
    // The surface shown is no longer the one asked for: its line greys until the new one comes.
    if (!same(s.shown, next)) report.dataset.state = 'busy';
    void fetchInner(next);
  }
  const slid = () => { const s = session; if (s?.range) s.thickness = thicknessAt(thicknessSlider.valueAsNumber, s.range); };
  thicknessSlider.addEventListener('input', () => { slid(); go(true); });
  thicknessSlider.addEventListener('change', () => { slid(); go(false); });
  simplicity.addEventListener('input', () => go(true));
  simplicity.addEventListener('change', () => go(false));
  thickness.addEventListener('change', () => {
    const s = session;
    if (!s?.range || !Number.isFinite(thickness.valueAsNumber)) return;
    s.thickness = Math.min(s.range.max, Math.max(s.range.min, thickness.valueAsNumber));
    thicknessSlider.value = String(positionOfThickness(s.thickness, s.range));
    go(false);
  });
  cut.addEventListener('change', applyView);
  colours.addEventListener('change', () => {
    const shown = session?.shown;
    if (shown && innerGeometry.getAttribute('color')) {
      innerGeometry.setAttribute('color', new THREE.BufferAttribute(paint(shown), 3));
      host.invalidate();
    }
  });

  // `give` may say what it did, in place of the print check's line.
  type Said = [string, string] | void;
  async function handOut(give: (positions: Float32Array, index: Uint32Array, triangles: number) => Said | Promise<Said>, busy?: string) {
    const s = session, shown = s?.shown;
    if (!s || !shown || bake.disabled) return;
    s.finishing = true; syncButtons();
    setReport('busy', 'Making the hollow form at full detail and checking it for printing…');
    try {
      const done = await hollower.finish(shown.thickness, shown.radius);
      if (s.closed || s !== session) return;
      dialog.dataset.finished = JSON.stringify({ ms: done.ms, cleaned: done.mesh.cleaned, triangles: done.mesh.index.length / 3, thinnest: done.mesh.thinnest });
      const { mesh, report: check } = done;
      const triangles = mesh.index.length / 3;
      const detail = `Thinnest wall measured ${length(mesh.thinnest)} · ${check.shells} shell${check.shells === 1 ? '' : 's'} · volume ${check.volume.toPrecision(5)} ${units()}³`
        + (mesh.cleaned ? ' · cleaned as Mesh Master cleans' : '');
      if (!check.passes) {
        setReport('fail', describePrintReport(check), `${detail}. Try another thickness or simplicity.`);
        return;
      }
      if (busy) setReport('busy', busy);
      const said = await give(mesh.positions, mesh.index, triangles);
      if (s.closed || s !== session) return;
      if (said) setReport('pass', ...said); else setReport('pass', describePrintReport(check), detail);
    } catch (failure) {
      // (The file, and the scene's copy for a bake, are made here, on the page: a browser with no room for one is told
      // in the page's own sentence.)
      failed(failure);
    } finally {
      s.finishing = false; syncButtons();
    }
  }
  bake.onclick = () => void handOut((positions, index, triangles) => {
    host.bake(positions, index, `${session!.label} · hollow, ${thickness.value} ${units()} wall`);
    return [`Baked: a new mesh object, ${number(triangles)} triangles, print ready; what it was made of is grouped and hidden.`,
      'The Hollower stays open for another wall; close it to see the scene. Mesh Master can take the baked form to fewer triangles.'];
  });
  // Bake SDF needs no hollow mesh: the form itself becomes an SDF, and the
  // wall is its own, measured from its whole surface. The wall asked is
  // passed as the field shows it (the slider's own values run to sixteen
  // digits, which the Inspector would then show).
  bakeSDF.onclick = async () => {
    const s = session;
    if (!s?.shown || !s.info || bakeSDF.disabled) return;
    s.finishing = true; syncButtons();
    setReport('busy', 'Converting the form to an SDF, as To SDF does…');
    try {
      const positions = (outerGeometry.getAttribute('position').array as Float32Array).slice();
      const done = await host.bakeSDF(positions, Number(s.thickness.toPrecision(3)), s.info.deepest);
      const simpler = simplicity.valueAsNumber > 0 ? ' · Simplicity shapes Bake mesh and Export STL only: this wall follows the outer surface exactly' : '';
      if (!s.closed) close();
      host.report?.(done.said + simpler);
    } catch (failure) {
      // (Cancelled by closing: close, below.)
      if ((failure as Error)?.name === 'AbortError') host.report?.('Bake SDF cancelled · nothing changed');
      else if (!s.closed) setReport('fail', `No SDF: ${(failure as Error).message}`);
    } finally {
      s.finishing = false; syncButtons();
    }
  };
  exportButton.onclick = () => void handOut((positions, index) => host.download(trianglesSTL(positions, index)));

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
    const s: Session = { label: '', thickness: 0, closed: false, collecting: true, finishing: false };
    session = s;
    wanted = null;
    controls.hidden = true; source.textContent = ''; size.textContent = '';
    bake.disabled = bakeSDF.disabled = exportButton.disabled = true;
    for (const material of [outerFront, innerSolid, innerFront]) { material.matcap = host.matcap(); material.needsUpdate = true; }
    scene.background = host.background();
    applyView();
    setReport('busy', 'Meshing the selection as Export STL would…');
    place();
    dialog.show();
    try {
      let collected: Awaited<ReturnType<HollowerHost['collect']>>;
      try { collected = await host.collect(); } finally {
        s.collecting = false;
        // Closed meanwhile: the scene was held for this meshing; let it go now.
        if (s.closed) host.release();
      }
      if (s.closed) return;
      const { positions, label, note } = collected;
      s.label = label;
      // The outer surface for the preview: the Hollower's worker takes the buffer.
      const shown = new THREE.BufferGeometry();
      shown.setAttribute('position', new THREE.BufferAttribute(positions.slice(), 3));
      shown.computeVertexNormals(); shown.computeBoundingBox(); shown.computeBoundingSphere();
      outer.geometry = outerBack.geometry = shown;
      outerGeometry.dispose(); outerGeometry = shown;
      s.formed = true;
      shown.boundingBox!.getCenter(centre);
      host.invalidate();
      source.textContent = `${label} · ${plural(positions.length / 9, 'triangle', 'triangles')} as exported`;
      setReport('busy', `Measuring the form on a grid of ${(HOLLOW_SAMPLES / 1e6).toLocaleString()} million points…`);
      const result = await hollower.prepare(positions, HOLLOW_SAMPLES);
      if (s.closed) return;
      if (result.type === 'refused') {
        // A mesh made elsewhere: Repair Mesh closes simple holes; Convert
        // to SDF turns any mesh into a solid, which exports closed.
        setReport('fail', `The Hollower cannot take this: ${result.reason}`, 'Repair Mesh closes simple holes; Convert to SDF makes any mesh a closed solid.');
        return;
      }
      const info = result.info;
      s.info = info; s.range = thicknessRange(info);
      if (info.cleaned) source.textContent += ` · cleaned for printing (as Mesh Master cleans) to ${number(info.triangles)}`;
      if (note) source.textContent += `. ${note}`;
      // A hollow can pass the print check only if the form's own surface does.
      if (info.outerPasses === false) source.textContent += info.buried
        ? '. Its shapes overlap as separate shells, so its hollow will not print as it is: Convert to SDF (or join them in one group) first.'
        : '. Its surface itself is not print ready, so neither will its hollow be: Repair Mesh or Convert to SDF first.';
      const extent = info.max.map((v, k) => v - info.min[k]);
      const sized = `${extent.map(v => Number(v.toPrecision(4)).toLocaleString()).join(' × ')} ${units()}`;
      size.textContent = `Size ${sized} · measured every ${length(info.step)}`;
      unit.textContent = units();
      thickness.min = String(Number(s.range.min.toPrecision(3))); thickness.max = String(Number(s.range.max.toPrecision(3)));
      thicknessSlider.value = String(positionOfThickness(s.range.initial, s.range));
      simplicity.value = '0';
      controls.hidden = false;
      s.thickness = s.range.initial;
      go(false);
    } catch (failure) {
      // (A refusal worded for the panel, as sliced pieces handed over together are, is shown as it is.)
      const refused = panelRefused(failure);
      if (!s.closed && refused) setReport('fail', refused.message, refused.detail);
      else if (!s.closed) failed(failure);
    }
  }
  function close() {
    const s = session;
    if (!s) return;
    s.closed = true; session = null; wanted = null;
    // A Bake SDF still converting stops, before the scene is let go: it
    // must not add its object to a scene handed back.
    host.cancelBake();
    // The worker stops: what it was doing, and its memory (WebAssembly's
    // never shrinks), go with it; the next opening starts a fresh one.
    hollower.cancel();
    const empty = new THREE.BufferGeometry(), none = new THREE.BufferGeometry();
    outer.geometry = outerBack.geometry = empty; inner.geometry = innerBack.geometry = none;
    outerGeometry.dispose(); innerGeometry.dispose();
    outerGeometry = empty; innerGeometry = none;
    host.clipping(false);
    dialog.close();
    if (!s.collecting) host.release();
    host.invalidate();
  }
  field<HTMLButtonElement>('hw-close').onclick = close;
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
    /** Whether the viewport shows the Hollower's form instead of the scene (the scene stays while there is no
     * form to show: the selection still being meshed, or nothing in it to mesh). */
    get showing() { return !!session?.formed; },
    /** Before drawing: the cut faces the camera through the form's middle,
     * upright (as a wire cuts a pot) unless the view looks steeply down or up. */
    frame(camera: THREE.Camera) {
      if (!cut.checked) return;
      camera.getWorldDirection(forward);
      const level = Math.hypot(forward.x, forward.z);
      if (level > .5) forward.set(forward.x / level, 0, forward.z / level);
      plane.setFromNormalAndCoplanarPoint(forward, centre);
    },
    scene,
  };
}
