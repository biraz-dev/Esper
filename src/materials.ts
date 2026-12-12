import * as THREE from 'three';

type MatcapStyle = 'white' | 'chrome' | 'gold' | 'redClay' | 'greenClay' | 'normals' | 'silhouette';

// Bake small matcaps locally, so previews need no image downloads.
// Each texture is a picture of a shaded sphere, indexed by its surface normal.
function matcap(style: MatcapStyle): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d')!;
  const image = context.createImageData(size, size);
  const normalColor = new THREE.Color();
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = 2 * (x + 0.5) / size - 1;
      const ny = 1 - 2 * (y + 0.5) / size;
      const nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny));
      let shade: number;
      let tint = [1, 1, 1];
      let highlight = 0;
      if (style === 'silhouette') {
        shade = 0.9; // Constant color: no highlights, shadows, or normal variation.
      } else if (style === 'normals') {
        // A normal-colored matcap, rather than a separate normal shader.
        shade = 1;
        normalColor.setRGB((nx + 1) / 2, (ny + 1) / 2, (nz + 1) / 2).convertLinearToSRGB();
        tint = normalColor.toArray();
      } else if (style === 'white') {
        // A soft Lambert-style light from above and to the left.
        shade = 0.28 + 0.68 * Math.max(0, -0.4 * nx + 0.6 * ny + 0.69 * nz);
      } else if (style === 'chrome') {
        // Continuous studio reflection bands reveal curvature without hard rings.
        const rx = 2 * nx * nz;
        const ry = 2 * ny * nz;
        const sky = 0.5 + 0.5 * Math.tanh(ry * 3);
        const darkBand = Math.exp(-Math.pow((ry + 0.15) / 0.2, 2));
        const key = Math.exp(-Math.pow((rx + 0.4) / 0.5, 2) - Math.pow((ry - 0.45) / 0.55, 2));
        const rim = Math.exp(-Math.pow((rx - 0.75) / 0.24, 2));
        shade = Math.min(1, Math.max(0.08, 0.25 + 0.35 * sky - 0.2 * darkBand + 0.45 * key + 0.2 * rim));
      } else {
        const diffuse = Math.max(0, -0.4 * nx + 0.6 * ny + 0.69 * nz);
        const specular = Math.max(0, -0.25 * nx + 0.35 * ny + 0.9028 * nz);
        if (style === 'gold') {
          // Broad studio reflections and warm highlights suggest satin metal.
          const sky = 0.5 + 0.5 * Math.tanh(2 * ny * nz * 4);
          shade = 0.2 + 0.3 * sky + 0.25 * diffuse + 0.45 * Math.pow(specular, 8);
          tint = [1, 0.73, 0.28];
          highlight = 0.12 * Math.pow(specular, 12);
        } else {
          // Soft, slightly waxy clay: terracotta red or muted olive green.
          shade = 0.3 + 0.7 * diffuse;
          tint = style === 'redClay' ? [0.72, 0.27, 0.19] : [0.43, 0.47, 0.32];
          highlight = 0.1 * Math.pow(specular, 18);
        }
      }
      const offset = (y * size + x) * 4;
      for (let channel = 0; channel < 3; channel++) {
        image.data[offset + channel] = Math.round(Math.min(1, shade * tint[channel] + highlight) * 255);
      }
      image.data[offset + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function createMaterials() {
  return {
    white: new THREE.MeshMatcapMaterial({ matcap: matcap('white') }),
    chrome: new THREE.MeshMatcapMaterial({ matcap: matcap('chrome') }),
    gold: new THREE.MeshMatcapMaterial({ matcap: matcap('gold') }),
    redClay: new THREE.MeshMatcapMaterial({ matcap: matcap('redClay') }),
    greenClay: new THREE.MeshMatcapMaterial({ matcap: matcap('greenClay') }),
    normals: new THREE.MeshMatcapMaterial({ matcap: matcap('normals') }),
    silhouette: new THREE.MeshMatcapMaterial({ matcap: matcap('silhouette') }),
  };
}
