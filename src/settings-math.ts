export type SceneUnits = 'units' | 'mm' | 'cm' | 'm' | 'in';
export type EnvironmentSettings = {
  gridExtent: number;
  gridSpacing: number;
  units: SceneUnits;
  cameraNear: number;
  cameraFar: number;
  undoLimit: number;
};
export const DEFAULT_SETTINGS: Readonly<EnvironmentSettings> = {
  gridExtent: 20, gridSpacing: .5, units: 'units', cameraNear: .01, cameraFar: 2000, undoLimit: 100,
};
export const SCENE_UNITS: SceneUnits[] = ['units', 'mm', 'cm', 'm', 'in'];

// Settings describe this modeling environment. Units label coordinates; they do
// not silently convert existing meshes or reinterpret a unitless STL on import.
export function normalizeSettings(input: Partial<EnvironmentSettings> = {}): EnvironmentSettings {
  const number = (value: unknown, fallback: number, min: number, max: number) =>
    typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
  const gridExtent = number(input.gridExtent, 20, .001, 1e6);
  const gridSpacing = Math.max(number(input.gridSpacing, .5, .000001, 1e6), gridExtent / 2000);
  const cameraNear = number(input.cameraNear, .01, .000001, 1e9);
  const cameraFar = number(input.cameraFar, 2000, .00001, 1e12);
  return {
    gridExtent, gridSpacing,
    units: SCENE_UNITS.includes(input.units as SceneUnits) ? input.units as SceneUnits : 'units',
    cameraNear: cameraNear < cameraFar ? cameraNear : .01,
    cameraFar: cameraNear < cameraFar ? cameraFar : Math.max(2000, cameraFar),
    undoLimit: Math.round(number(input.undoLimit, 100, 0, 1000)),
  };
}

// Return an actionable validation message instead of silently adjusting a
// freshly entered value. Stored settings are normalized separately on load.
export function settingsError(value: EnvironmentSettings): string | null {
  if (!Number.isFinite(value.gridExtent) || value.gridExtent < .001 || value.gridExtent > 1e6) return 'Grid size must be between 0.001 and 1,000,000.';
  if (!Number.isFinite(value.gridSpacing) || value.gridSpacing < .000001 || value.gridSpacing > 1e6) return 'Grid spacing must be between 0.000001 and 1,000,000.';
  if (value.gridExtent / value.gridSpacing > 2000) return 'Use at most 2,000 grid cells across; increase spacing or reduce size.';
  if (!Number.isFinite(value.cameraNear) || value.cameraNear < .000001 || value.cameraNear > 1e9) return 'Near clipping must be between 0.000001 and 1,000,000,000.';
  if (!Number.isFinite(value.cameraFar) || value.cameraFar > 1e12 || value.cameraFar <= value.cameraNear) return 'Far clipping must be greater than near clipping, up to 1,000,000,000,000.';
  if (!Number.isInteger(value.undoLimit) || value.undoLimit < 0 || value.undoLimit > 1000) return 'Undo steps must be a whole number from 0 to 1,000.';
  if (!SCENE_UNITS.includes(value.units)) return 'Choose one of the listed scene units.';
  return null;
}
