// Esper is millimetres (docs/millimetres.md): every length in a scene, a size
// box, a readout, an export and an import is in millimetres. Other units are
// typed only through maths in the boxes ("+10in", number-input.ts).
export type EnvironmentSettings = {
  gridExtent: number;
  gridSpacing: number;
  cameraNear: number;
  cameraFar: number;
  undoLimit: number;
};
/** A 300 mm grid in 10 mm squares; the cameras clip from 0.25 mm to 50 m. */
export const DEFAULT_SETTINGS: Readonly<EnvironmentSettings> = {
  gridExtent: 300, gridSpacing: 10, cameraNear: .25, cameraFar: 50000, undoLimit: 100,
};

// Settings describe this modelling environment.
export function normalizeSettings(input: Partial<EnvironmentSettings> = {}): EnvironmentSettings {
  const number = (value: unknown, fallback: number, min: number, max: number) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
  const gridExtent = number(input.gridExtent, DEFAULT_SETTINGS.gridExtent, .001, 1e6);
  const gridSpacing = Math.max(number(input.gridSpacing, DEFAULT_SETTINGS.gridSpacing, .000001, 1e6), gridExtent / 2000);
  const cameraNear = number(input.cameraNear, DEFAULT_SETTINGS.cameraNear, .000001, 1e9);
  const cameraFar = number(input.cameraFar, DEFAULT_SETTINGS.cameraFar, .00001, 1e12);
  return {
    gridExtent, gridSpacing,
    cameraNear: cameraNear < cameraFar ? cameraNear : DEFAULT_SETTINGS.cameraNear,
    cameraFar: cameraNear < cameraFar ? cameraFar : Math.max(DEFAULT_SETTINGS.cameraFar, cameraFar),
    undoLimit: Math.round(number(input.undoLimit, 100, 0, 1000)),
  };
}

// Return an actionable validation message instead of silently adjusting a
// freshly entered value. Stored settings are normalized separately on load.
export function settingsError(value: EnvironmentSettings): string | null {
  if (!Number.isFinite(value.gridExtent) || value.gridExtent < .001 || value.gridExtent > 1e6) return 'Grid size must be between 0.001 and 1,000,000 mm.';
  if (!Number.isFinite(value.gridSpacing) || value.gridSpacing < .000001 || value.gridSpacing > 1e6) return 'Grid spacing must be between 0.000001 and 1,000,000 mm.';
  if (value.gridExtent / value.gridSpacing > 2000) return 'Use at most 2,000 grid cells across; increase spacing or reduce size.';
  if (!Number.isFinite(value.cameraNear) || value.cameraNear < .000001 || value.cameraNear > 1e9) return 'Near clipping must be between 0.000001 and 1,000,000,000 mm.';
  if (!Number.isFinite(value.cameraFar) || value.cameraFar > 1e12 || value.cameraFar <= value.cameraNear) return 'Far clipping must be greater than near clipping, up to 1,000,000,000,000 mm.';
  if (!Number.isInteger(value.undoLimit) || value.undoLimit < 0 || value.undoLimit > 1000) return 'Undo steps must be a whole number from 0 to 1,000.';
  return null;
}
