import * as THREE from 'three';

// Keep grid intersections on exact spacing multiples, even when the requested
// extent is not a multiple of the spacing. Small grids can show just the axes.
// One that is a multiple keeps its outer lines, though the decimals (0.3 over
// 0.1 is 2.9999999999999996 in binary) fall a hair short.
export function gridGeometry(size: number, spacing: number, center: number, lines: number) {
  const half = size / 2, count = Math.min(1000, Math.floor(half / spacing + 1e-9));
  const vertices: number[] = [], colors: number[] = [];
  const axisColor = new THREE.Color(center), lineColor = new THREE.Color(lines);
  for (let i = -count; i <= count; i++) {
    const p = i * spacing, color = i === 0 ? axisColor : lineColor;
    vertices.push(p, 0, -half, p, 0, half, -half, 0, p, half, 0, p);
    for (let v = 0; v < 4; v++) colors.push(color.r, color.g, color.b);
  }
  return new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
    .setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
}
