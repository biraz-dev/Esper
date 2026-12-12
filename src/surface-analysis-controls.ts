import * as THREE from 'three';
import { ANALYSIS_COLORS, type SurfaceAnalysis } from './surface-analysis';
import { DEFAULT_DRAFT_ANGLE, DEFAULT_OVERHANG_ANGLE } from './surface-analysis-math';

// View-only settings: changing these never edits an object's saved material.
export function createSurfaceAnalysisControls(analysis: SurfaceAnalysis) {
  const toggle = document.querySelector<HTMLButtonElement>('#analysis-toggle')!;
  const settings = document.querySelector<HTMLElement>('#analysis-settings')!;
  const mode = document.querySelector<HTMLSelectElement>('#analysis-mode')!;
  const direction = document.querySelector<HTMLSelectElement>('#analysis-direction')!;
  const reverse = document.querySelector<HTMLButtonElement>('#analysis-reverse')!;
  const custom = document.querySelector<HTMLElement>('#analysis-custom')!;
  const vectorInputs = ['x', 'y', 'z'].map(axis => document.querySelector<HTMLInputElement>(`#analysis-${axis}`)!);
  const angle = document.querySelector<HTMLInputElement>('#analysis-angle')!;
  const angleLabel = document.querySelector<HTMLElement>('#analysis-angle-label')!;
  const legend = document.querySelector<HTMLElement>('#analysis-legend')!;
  const hint = document.querySelector<HTMLElement>('#analysis-hint')!;
  const thresholds = { draft: DEFAULT_DRAFT_ANGLE, overhang: DEFAULT_OVERHANG_ANGLE };
  let activeMode: 'draft' | 'overhang' = 'draft';
  let reversed = false;
  let invalidDirection = false;
  let invalidAngle = false;
  // The GPU display colours the SDF shapes it draws per pixel (main.ts).
  let perPixel = false;
  const lastDirection = new THREE.Vector3(0, 0, 1);
  const effectiveDirection = new THREE.Vector3();

  function updateHint() {
    hint.textContent = invalidDirection
      ? 'Enter a nonzero world vector · Last valid direction remains active'
      : invalidAngle ? 'Enter an angle from 0° to 90° · Last valid reference remains active'
      : `Reference angles · Surface orientation only · AO paused${perPixel ? ' · SDF shapes per pixel' : ''}`;
    hint.dataset.invalid = String(invalidDirection || invalidAngle);
  }
  function updateLegend() {
    const threshold = `${thresholds[activeMode]}°`;
    const entries = activeMode === 'draft' ? [
      [ANALYSIS_COLORS.negative, `Negative < −${threshold}`],
      [ANALYSIS_COLORS.near, `Near zero ±${threshold}`],
      [ANALYSIS_COLORS.positive, `Positive > ${threshold}`],
    ] : [
      [ANALYSIS_COLORS.neutral, 'Upward / vertical'],
      [ANALYSIS_COLORS.near, `Downward ≤ ${threshold}`],
      [ANALYSIS_COLORS.negative, `Overhang > ${threshold}`],
    ];
    const convention = document.createElement('span');
    convention.className = 'analysis-convention';
    convention.textContent = activeMode === 'draft' ? '0° = parallel to pull' : 'Surface angle from vertical';
    legend.replaceChildren(convention, ...entries.map(([color, label]) => {
      const key = document.createElement('span');
      key.className = 'analysis-key';
      const swatch = document.createElement('span');
      swatch.className = 'analysis-swatch';
      swatch.style.background = color;
      swatch.setAttribute('aria-hidden', 'true');
      key.append(swatch, document.createTextNode(label));
      return key;
    }));
  }
  function applyDirection() {
    custom.hidden = direction.value !== 'custom';
    invalidDirection = false;
    if (direction.value === 'custom') {
      const values = vectorInputs.map(input => input.valueAsNumber);
      const length = Math.hypot(...values);
      invalidDirection = !values.every(Number.isFinite) || !Number.isFinite(length) || length === 0;
      if (!invalidDirection) lastDirection.set(values[0] / length, values[1] / length, values[2] / length);
    } else {
      lastDirection.set(Number(direction.value === 'x'), Number(direction.value === 'y'), Number(direction.value === 'z'));
    }
    for (const input of vectorInputs) input.setAttribute('aria-invalid', String(invalidDirection));
    effectiveDirection.copy(lastDirection).multiplyScalar(reversed ? -1 : 1);
    analysis.setDirection(effectiveDirection);
    updateHint();
  }
  toggle.disabled = false;
  toggle.onclick = () => {
    analysis.setEnabled(!analysis.enabled);
    toggle.setAttribute('aria-pressed', String(analysis.enabled));
    toggle.textContent = `Draft Analysis: ${analysis.enabled ? 'on' : 'off'}`;
    settings.hidden = !analysis.enabled;
    toggle.closest('.analysis-controls')!.classList.toggle('enabled', analysis.enabled);
  };
  mode.onchange = () => {
    activeMode = mode.value === 'overhang' ? 'overhang' : 'draft';
    analysis.setMode(activeMode);
    angle.value = String(thresholds[activeMode]);
    angleLabel.textContent = activeMode === 'draft' ? 'Min draft' : 'Critical angle';
    angle.title = activeMode === 'draft'
      ? 'Signed draft from a wall parallel to pull. 3° is an adjustable starting reference, not a release guarantee.'
      : 'Downward surface angle from vertical: 0° at a wall, 90° at a horizontal underside. 45° is an adjustable reference, not a printing limit.';
    invalidAngle = false;
    angle.setAttribute('aria-invalid', 'false');
    analysis.setThreshold(thresholds[activeMode]);
    updateLegend();
    updateHint();
  };
  direction.onchange = applyDirection;
  // (Read again on change too: a sum or a unit typed reads as no number until
  // the field puts its result in place as it is left, number-input.ts.)
  for (const input of vectorInputs) input.oninput = input.onchange = applyDirection;
  reverse.onclick = () => {
    reversed = !reversed;
    reverse.setAttribute('aria-pressed', String(reversed));
    applyDirection();
  };
  function readAngle() {
    const degrees = angle.valueAsNumber;
    invalidAngle = !Number.isFinite(degrees) || degrees < 0 || degrees > 90;
    angle.setAttribute('aria-invalid', String(invalidAngle));
    if (!invalidAngle) {
      thresholds[activeMode] = degrees;
      analysis.setThreshold(degrees);
      updateLegend();
    }
    updateHint();
  }
  angle.oninput = readAngle;
  angle.onchange = () => {
    // (A sum or a unit typed, "90 / 4" or "1 rad", is its result by now: number-input.ts.)
    readAngle();
    if (invalidAngle) {
      angle.value = String(thresholds[activeMode]);
      invalidAngle = false;
      angle.setAttribute('aria-invalid', 'false');
      updateHint();
    }
  };
  // Initialize defaults without generating scene edits or touching history.
  mode.dispatchEvent(new Event('change'));
  applyDirection();
  return {
    /** Whether the shapes the pure SDF display draws are coloured per pixel. */
    setPerPixel(on: boolean) { perPixel = on; updateHint(); },
  };
}
