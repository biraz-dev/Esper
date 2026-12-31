import * as THREE from 'three';

// What each of the display's pictures is drawn into, in one place: the
// passes that draw them (ambient-occlusion.ts, occlusion-pass.ts) make their
// targets here, and so does what builds the programs ahead of them
// (sdf-raymarch.ts), since a graphics driver can build a program anew for
// each kind of target it is drawn into.

const texels = { minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, stencilBuffer: false, generateMipmaps: false } as const;

/** The scene in its colours, as light; the selection's outlines use the
 * stencil. `samples`: 4 in a still view, 2 in one drawn at a lower
 * resolution while it moves. */
export const sceneTarget = (samples: number) => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, stencilBuffer: true, samples });
/** The samples a scene is drawn with: in a still view, and while it moves. */
export const SCENE_SAMPLES = [4, 2] as const;

/** Like the canvas (main.ts: smoothed, with a stencil), for what builds the
 * programs ahead: anything drawn to the canvas itself between frames would
 * be shown. three.js draws with the screen's programs into a target marked
 * as a headset's. */
export const canvasTarget = (renderer: Pick<THREE.WebGLRenderer, 'outputColorSpace'>) => Object.assign(
  new THREE.WebGLRenderTarget(1, 1, { samples: 4, stencilBuffer: true, colorSpace: renderer.outputColorSpace as THREE.ColorSpace, internalFormat: 'RGBA8' }), { isXRRenderTarget: true });

/** The surfaces' depth in the view: 32-bit float (the depth buffer itself is
 * too coarse with the view's near and far planes for small creases), with a
 * depth buffer. */
export const depthTarget = () => new THREE.WebGLRenderTarget(1, 1, { ...texels, type: THREE.FloatType, format: THREE.RedFormat, depthBuffer: true });

/** A half-float buffer of the occlusion's, read texel by texel: its rays
 * (RGBA), their hits (red), and what it makes of them. */
export const occlusionBuffer = (width: number, height: number, format: THREE.PixelFormat) =>
  new THREE.WebGLRenderTarget(width, height, { ...texels, type: THREE.HalfFloatType, format, depthBuffer: false });

/** How much of each disc of light a pixel sees, a value a disc, in two
 * textures. `smooth`: read between texels. */
export const shadowTarget = (smooth: boolean) => new THREE.WebGLRenderTarget(1, 1, {
  ...texels, ...(smooth ? { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter } : {}),
  type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, count: 2,
});

/** What a pick reads: a point or a normal, and whose. */
export const pickTarget = () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.FloatType, depthBuffer: true });
