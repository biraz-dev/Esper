export type RowPlacement = 'before' | 'after' | '';

// Generous insertion bands leave a large central parenting target. Retain the
// current action through a 3px boundary buffer to avoid flickering while aiming.
export function rowPlacement(y: number, height: number, previous?: RowPlacement): RowPlacement {
  const edge = Math.min(12, height / 4);
  if (previous === 'before' && y < edge + 3) return 'before';
  if (previous === 'after' && y > height - edge - 3) return 'after';
  if (previous === '' && y >= edge - 3 && y <= height - edge + 3) return '';
  return y < edge ? 'before' : y > height - edge ? 'after' : '';
}
