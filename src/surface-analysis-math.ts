// Angle references for visualization, not manufacturing limits.
export const DEFAULT_DRAFT_ANGLE = 3;
export const DEFAULT_OVERHANG_ANGLE = 45;
// Float precision at exact walls/boundaries must not create a warning band.
export const ANALYSIS_DOT_EPSILON = 1e-6;

type Vector = { x: number; y: number; z: number };

// The shader compares signed normal dots to this value, avoiding inverse trig
// per fragment. Both thresholds describe angles between a surface and vertical.
export function angleThresholdDot(degrees: number): number {
  return Math.sin(Math.max(0, Math.min(90, degrees)) * Math.PI / 180);
}

export function surfaceAngles(normal: Vector, direction: Vector): {
  dot: number; draftAngle: number; overhangAngle: number;
} | null {
  const normalLength = Math.hypot(normal.x, normal.y, normal.z);
  const directionLength = Math.hypot(direction.x, direction.y, direction.z);
  if (!Number.isFinite(normalLength) || !Number.isFinite(directionLength) ||
      normalLength === 0 || directionLength === 0) return null;
  const dot = Math.max(-1, Math.min(1,
    normal.x / normalLength * (direction.x / directionLength) +
    normal.y / normalLength * (direction.y / directionLength) +
    normal.z / normalLength * (direction.z / directionLength)));
  // Signed draft: -90 opposite pull, 0 vertical wall, +90 facing pull.
  const draftAngle = Math.asin(dot) * 180 / Math.PI;
  // Overhang is a downward surface's departure from a vertical wall:
  // 0 vertical wall, 90 horizontal underside. Upward surfaces have no overhang.
  return { dot, draftAngle, overhangAngle: Math.max(0, -draftAngle) };
}

export function classifyDraft(dot: number, thresholdDegrees: number): 'positive' | 'negative' | 'near-zero' {
  const threshold = angleThresholdDot(thresholdDegrees);
  return dot > threshold + ANALYSIS_DOT_EPSILON ? 'positive'
    : dot < -threshold - ANALYSIS_DOT_EPSILON ? 'negative' : 'near-zero';
}

export function isOverhang(dot: number, thresholdDegrees: number): boolean {
  return dot < -ANALYSIS_DOT_EPSILON && -dot > angleThresholdDot(thresholdDegrees) + ANALYSIS_DOT_EPSILON;
}
