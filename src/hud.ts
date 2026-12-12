import * as THREE from 'three';
import { measureTriangles } from './geometry-core';
import type { SceneUnits } from './settings-math';

// A heads-up display of what the visible scene would be as a physical piece:
// size, volume, surface area and its weight in fired clay. Geometry is
// measured in Rust (rust/src/post.rs `measure`) as displayed, modifiers and
// SDF results included, the same triangles STL export writes.

/** A clay body, as fired: bulk density and total linear shrinkage. */
export type ClayBody = { name: string; detail: string; firedDensity: number; shrinkage: number };
// Standard Ceramic #104 Red Clay w/ Grog lists 6% shrinkage and 12-13%
// absorption at cone 06, 11% and 2-3% at cone 4. Cone 04 lies between:
// about 7% shrinkage and 10% absorption. With a fired solid density near
// 2.6 g/cm³, 10% absorption gives a bulk density of about 2.0 g/cm³. Both
// are estimates from those listings, not published cone 04 values.
export const STANDARD_104: ClayBody = {
  name: 'Standard #104 Red w/ Grog', detail: 'cone 04 · estimated 2.0 g/cm³, 7% shrinkage',
  firedDensity: 2.0, shrinkage: .07,
};

/** What the model's size stands for: the finished piece, or the wet clay. */
export type SizeBasis = 'fired' | 'wet';
export type Measurement = { objects: number; volume: number; area: number; min: number[]; max: number[] };
const CENTIMETERS: Record<Exclude<SceneUnits, 'units'>, number> = { mm: .1, cm: 1, m: 100, in: 2.54 };

/** Fired weight in grams of a solid of `volumeCm3`, sized as `basis`. */
export function firedGrams(volumeCm3: number, clay: ClayBody, basis: SizeBasis): number {
  const fired = basis === 'wet' ? volumeCm3 * (1 - clay.shrinkage) ** 3 : volumeCm3;
  return fired * clay.firedDensity;
}

const number = (value: number, digits = 3) => {
  if (!Number.isFinite(value)) return '—';
  const magnitude = Math.abs(value);
  const fixed = magnitude >= 1000 ? 0 : magnitude >= 100 ? 1 : magnitude >= 10 ? 2 : digits;
  // (A hair under nothing, an open surface's sum, reads 0, not "-0".)
  if (magnitude * 10 ** fixed < .5) value = 0;
  return value.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: fixed });
};
// (Into the larger unit from where the smaller's figure reads a whole one: 999.96 g is 1 kg, not "1,000 g".)
const reaches = (value: number, limit: number) => value >= limit || number(value) === number(limit);
function weight(grams: number, units: SceneUnits) {
  if (units === 'in') {
    const ounces = grams / 28.349523125;
    return reaches(ounces, 16) ? `${number(ounces / 16)} lb` : `${number(ounces)} oz`;
  }
  return reaches(grams, 1000) ? `${number(grams / 1000)} kg` : `${number(grams)} g`;
}

/** The display's lines for a measurement, in the scene's units. */
export function describe(measure: Measurement, units: SceneUnits, clay: ClayBody, basis: SizeBasis): [string, string][] {
  if (!measure.objects) return [['Objects', 'none visible']];
  const unit = units === 'units' ? 'units' : units;
  const size = measure.max.map((v, i) => v - measure.min[i]);
  const lines: [string, string][] = [
    ['Objects', String(measure.objects)],
    ['Size', `${size.map(v => number(v)).join(' × ')} ${unit}`],
    ['Volume', `${number(measure.volume)} ${unit}³`],
    ['Surface', `${number(measure.area)} ${unit}²`],
  ];
  if (units === 'units') { lines.push(['Fired weight', 'choose real scene units in Settings']); return lines; }
  const cm = CENTIMETERS[units], volumeCm3 = measure.volume * cm ** 3;
  if (units !== 'cm') lines[2][1] += ` · ${number(volumeCm3)} cm³`;
  lines.push(['Fired weight', `${weight(firedGrams(volumeCm3, clay, basis), units)} if solid`]);
  return lines;
}

type Cached = { key: string; result: ReturnType<typeof measureTriangles> };
const cache = new WeakMap<THREE.BufferGeometry, Cached>();
// One object's measurement in world space, kept until its geometry or placement changes.
function measureObject(mesh: THREE.Mesh) {
  const geometry = mesh.geometry, position = geometry.getAttribute('position');
  if (!position?.count) return null;
  mesh.updateWorldMatrix(true, false);
  const version = position instanceof THREE.InterleavedBufferAttribute ? position.data.version : position.version;
  const key = `${version}:${geometry.index?.version ?? -1}:${mesh.matrixWorld.elements.join(',')}`;
  const cached = cache.get(geometry);
  if (cached?.key === key) return cached.result;
  let values: Float32Array, stride: number;
  if (position instanceof THREE.InterleavedBufferAttribute && position.offset === 0 && position.data.array instanceof Float32Array) {
    values = position.data.array; stride = position.data.stride;
  } else if (!(position instanceof THREE.InterleavedBufferAttribute) && position.array instanceof Float32Array && position.itemSize === 3) {
    values = position.array; stride = 3;
  } else {
    values = new Float32Array(position.count * 3); stride = 3;
    for (let i = 0; i < position.count; i++) values.set([position.getX(i), position.getY(i), position.getZ(i)], i * 3);
  }
  const index = geometry.index ? Uint32Array.from(geometry.index.array) : null;
  const result = measureTriangles(values.subarray(0, position.count * stride), stride, index, mesh.matrixWorld.elements);
  cache.set(geometry, { key, result });
  return result;
}

/** Measure `meshes` together: their volumes and areas add up. */
export function measureMeshes(meshes: THREE.Mesh[]): Measurement {
  const total: Measurement = { objects: 0, volume: 0, area: 0, min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  for (const mesh of meshes) {
    const result = measureObject(mesh);
    if (!result) continue;
    total.objects++; total.volume += result.volume; total.area += result.area;
    for (let i = 0; i < 3; i++) { total.min[i] = Math.min(total.min[i], result.min[i]); total.max[i] = Math.max(total.max[i], result.max[i]); }
  }
  return total;
}

const STORAGE_KEY = 'esper-hud-v1';
type Stored = { visible: boolean; basis: SizeBasis };

/** The display in `viewport`, toggled by `button`. `update` is cheap to call
 * every frame: it measures again only shortly after something changed. */
export function createHUD(options: { viewport: HTMLElement; button: HTMLButtonElement; models: () => THREE.Mesh[]; units: () => SceneUnits;
  /** Performance lines (GPU, frame and mesh times), refreshed twice a second while shown. */
  timings?: () => [string, string][];
  /** Called after what the model's size stands for is changed (fired or wet), for whatever else says sizes from it. */
  basisChanged?: () => void }) {
  let stored: Stored = { visible: false, basis: 'fired' };
  try { stored = { ...stored, ...JSON.parse(globalThis.localStorage?.getItem(STORAGE_KEY) ?? '{}') }; } catch { /* Preferences are optional. */ }
  const panel = document.createElement('aside');
  panel.id = 'hud'; panel.className = 'hud'; panel.setAttribute('aria-label', 'Scene statistics'); panel.setAttribute('aria-live', 'polite');
  const title = document.createElement('div'); title.className = 'hud-title'; title.textContent = 'Visible scene';
  const list = document.createElement('dl');
  const clay = document.createElement('div'); clay.className = 'hud-clay';
  const basis = document.createElement('select');
  basis.setAttribute('aria-label', 'What the model size stands for');
  basis.append(new Option('Model is the fired size', 'fired'), new Option('Model is the wet clay size', 'wet'));
  basis.value = stored.basis;
  clay.append(Object.assign(document.createElement('div'), { textContent: `${STANDARD_104.name}, ${STANDARD_104.detail}` }), basis);
  panel.append(title, list, clay);
  const timingTitle = Object.assign(document.createElement('div'), { className: 'hud-title', textContent: 'Performance' });
  const timingList = Object.assign(document.createElement('dl'), { id: 'hud-performance' });
  if (options.timings) panel.append(timingTitle, timingList);
  options.viewport.append(panel);
  let signature = '', timer: ReturnType<typeof setTimeout> | undefined, timingsAt = -Infinity;
  // The timings are read at most every half second, and after the frame that
  // asked (`update` comes first in a frame, before what it changes): one held
  // back is read when its half second is up, so the readout never stays
  // behind the last frame (a setting changed, then nothing more drawn).
  let timingsDue: ReturnType<typeof setTimeout> | undefined;
  function renderTimings() {
    if (!options.timings) return;
    clearTimeout(timingsDue); timingsDue = undefined;
    timingsAt = performance.now();
    let lines: [string, string][];
    try { lines = options.timings(); } catch (error) { lines = [['Performance', error instanceof Error ? error.message : String(error)]]; }
    timingList.replaceChildren(...lines.flatMap(([label, value]) => [
      Object.assign(document.createElement('dt'), { textContent: label }), Object.assign(document.createElement('dd'), { textContent: value })]));
  }

  function save() { try { globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(stored)); } catch { /* Optional. */ } }
  function render() {
    timer = undefined;
    let lines: [string, string][];
    try { lines = describe(measureMeshes(options.models()), options.units(), STANDARD_104, stored.basis); }
    catch (error) { lines = [['Statistics', error instanceof Error ? error.message : String(error)]]; }
    list.replaceChildren(...lines.flatMap(([label, value]) => [
      Object.assign(document.createElement('dt'), { textContent: label }), Object.assign(document.createElement('dd'), { textContent: value })]));
  }
  function show(visible: boolean) {
    stored.visible = visible; save();
    panel.hidden = !visible;
    options.button.setAttribute('aria-pressed', String(visible));
    options.button.textContent = `Stats: ${visible ? 'on' : 'off'}`;
    signature = ''; if (visible) { render(); renderTimings(); }
  }
  options.button.disabled = false;
  options.button.onclick = () => show(panel.hidden);
  basis.onchange = () => { stored.basis = basis.value === 'wet' ? 'wet' : 'fired'; save(); render(); options.basisChanged?.(); };
  show(stored.visible);
  return {
    /** Whether it is shown (it measures the visible models' surfaces). */
    get visible() { return !panel.hidden; },
    /** What the model's size stands for, as chosen here: the fired size (unless chosen otherwise), or the wet clay size. Make blocks and the mother mould size the mould by it. */
    get basis(): SizeBasis { return stored.basis; },
    update() {
      if (panel.hidden) return;
      const since = performance.now() - timingsAt;
      timingsDue ??= setTimeout(() => { timingsDue = undefined; if (!panel.hidden) renderTimings(); }, Math.max(0, 500 - since));
      // Geometry and placement of what would be measured; unchanged means nothing to do.
      const models = options.models();
      const next = `${options.units()}|${models.map(mesh => {
        const p = mesh.geometry.getAttribute('position');
        return `${mesh.geometry.uuid}:${p ? (p instanceof THREE.InterleavedBufferAttribute ? p.data.version : p.version) : 0}:${mesh.matrixWorld.elements.join(',')}`;
      }).join(';')}`;
      if (next === signature) return;
      signature = next;
      // Measure once things settle, not on every frame of a drag.
      if (timer) clearTimeout(timer);
      timer = setTimeout(render, 150);
    },
    dispose() { if (timer) clearTimeout(timer); clearTimeout(timingsDue); panel.remove(); },
  };
}
