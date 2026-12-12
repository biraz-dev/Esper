// The slider represents a positive size, independently of reflection signs.
// Ignore collapsed axes when finding a reference size: multiplying by a finite
// factor keeps them collapsed until the user restores them in Channels.
export function scaleMagnitude(scale: { x: number; y: number; z: number }): number {
  const axes = [scale.x, scale.y, scale.z].map(Math.abs).filter(value => value > 0 && Number.isFinite(value));
  if (!axes.length) return 1;
  return Math.exp(axes.reduce((sum, value) => sum + Math.log(value), 0) / axes.length);
}
