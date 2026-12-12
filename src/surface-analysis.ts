import * as THREE from 'three';
import { angleThresholdDot, DEFAULT_DRAFT_ANGLE, ANALYSIS_DOT_EPSILON } from './surface-analysis-math';

export const ANALYSIS_COLORS = {
  positive: '#78afa3', negative: '#cd7e77', near: '#d1b776',
  neutral: '#8998a8', severe: '#a94742',
};

/** The analysis as another drawing applies it (the pure SDF display,
 * sdf-raymarch.ts, from each pixel's exact normal): draft (1) or overhang
 * (2), the world pull or build direction (unit), the threshold's sine. */
export type AnalysisShading = { mode: 1 | 2 | 3; direction: THREE.Vector3; threshold: number; pieces?: PiecesShading };

/** Matrix's pieces (mode 3, matrix-preview.ts): a grid of labels near the
 * surface, (state << 4) | piece, 255 for none; each piece's pull (up to
 * twelve; their colours are MATRIX_PALETTE's); the comfortable draft's
 * sine; whether the labels are stale; the piece singled out. */
export type PiecesShading = {
  grid: THREE.Data3DTexture; origin: THREE.Vector3; cell: number; dims: THREE.Vector3;
  pulls: THREE.Vector3[]; comfortable: number; stale: boolean;
  /** The pulls the labels were worked out for, where a pull has been turned since (matrix-preview.ts): the display
   * then moves each border at every pixel as the pulls now stand (sdf-raymarch.ts, pieces()). */
  answered?: THREE.Vector3[];
  /** The piece singled out (the others are drawn faded), or -1. */
  solo: number;
  /** The overlap the check lets pass (tolerated, dots), in scene units: how deep in the form a pixel's own ray
   * along its pull must be to say held (sdf-raymarch.ts matrixHeld), so the two agree. Not given by an answer
   * from before it was carried: the display then takes 0.15% of the labels' grid, as it did. */
  allowance?: number;
  /** Paint the check has not answered for yet, drawn at once: the strokes' points (x, y, z and the brush's radius,
   * negative where a new stroke begins; at most MATRIX_LIVE_POINTS of them) and the piece painted for (-1: a pull
   * just begun, which no answer knows yet). */
  live?: { points: number[]; piece: number };
};
/** The most points of unanswered paint the display draws at once. */
export const MATRIX_LIVE_POINTS = 24;

// A temporary viewport layer: neither geometry nor saved object materials change.
export function createSurfaceAnalysis(renderer: THREE.WebGLRenderer, objects: THREE.Mesh[]) {
  let enabled = false;
  const uniforms = {
    direction: { value: new THREE.Vector3(0, 0, 1) },
    viewDirection: { value: new THREE.Vector3(0, 0, 1) },
    threshold: { value: angleThresholdDot(DEFAULT_DRAFT_ANGLE) },
    mode: { value: 0 },
    positive: { value: new THREE.Color(ANALYSIS_COLORS.positive) },
    negative: { value: new THREE.Color(ANALYSIS_COLORS.negative) },
    near: { value: new THREE.Color(ANALYSIS_COLORS.near) },
    neutral: { value: new THREE.Color(ANALYSIS_COLORS.neutral) },
    severe: { value: new THREE.Color(ANALYSIS_COLORS.severe) },
  };
  const material = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.DoubleSide,
    toneMapped: false,
    vertexShader: `
      varying vec3 surfacePosition;
      void main() {
        // CPU-computed modelViewMatrix cancels a large world translation before
        // float32 shader arithmetic, preserving small forms far from the origin.
        vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);
        surfacePosition = viewPosition.xyz;
        gl_Position = projectionMatrix * viewPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 viewDirection;
      uniform float threshold;
      uniform int mode;
      uniform vec3 positive, negative, near, neutral, severe;
      varying vec3 surfacePosition;
      void main() {
        // Derivatives measure the actual triangle, ignoring smooth normals/maps.
        // Three.js reverses front-face winding for mirrored world transforms.
        vec3 face = cross(dFdx(surfacePosition), dFdy(surfacePosition));
        float area = dot(face, face);
        vec3 color = neutral;
        if (area > 0.0 && area < 1.0e30) {
          vec3 normal = face * inversesqrt(area) * (gl_FrontFacing ? 1.0 : -1.0);
          float alignment = clamp(dot(normal, viewDirection), -1.0, 1.0);
          if (mode == 0) {
            // Signed draft = asin(n dot pull); compare its sine without trig.
            color = alignment > threshold + ${ANALYSIS_DOT_EPSILON} ? positive
              : alignment < -threshold - ${ANALYSIS_DOT_EPSILON} ? negative : near;
          } else if (alignment < -${ANALYSIS_DOT_EPSILON}) {
            // Downward surface tilt from vertical = asin(-n dot up).
            float down = -alignment;
            color = near;
            if (down > threshold + ${ANALYSIS_DOT_EPSILON}) {
              float severity = clamp((down - threshold) / max(1.0 - threshold, 0.000001), 0.0, 1.0);
              color = mix(negative, severe, severity);
            }
          }
        }
        gl_FragColor = vec4(color, 1.0);
        #include <colorspace_fragment>
      }
    `,
  });
  const saved = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
  return {
    get enabled() { return enabled; },
    /** The current mode, direction and threshold (AnalysisShading). */
    get shading(): AnalysisShading {
      return { mode: uniforms.mode.value === 0 ? 1 : 2, direction: uniforms.direction.value, threshold: uniforms.threshold.value };
    },
    setEnabled(value: boolean) { enabled = value; },
    setMode(mode: 'draft' | 'overhang') { uniforms.mode.value = mode === 'draft' ? 0 : 1; },
    setThreshold(degrees: number) {
      if (Number.isFinite(degrees)) uniforms.threshold.value = angleThresholdDot(degrees);
    },
    setDirection(direction: THREE.Vector3) {
      const length = Math.hypot(direction.x, direction.y, direction.z);
      if (Number.isFinite(length) && length > 0) {
        uniforms.direction.value.set(direction.x / length, direction.y / length, direction.z / length);
      }
    },
    /** Draws the scene with the models in Analysis's colours. `draw`: how the frame is drawn meanwhile (the
     * display's own chain, at the frame's resolution: ambient-occlusion.ts renderFlat); without it, straight
     * to whatever the renderer is drawing into. */
    render(scene: THREE.Scene, camera: THREE.Camera, draw?: () => void) {
      camera.updateMatrixWorld();
      uniforms.viewDirection.value.copy(uniforms.direction.value).transformDirection(camera.matrixWorldInverse);
      // Swap models only. Scene.overrideMaterial would also recolor helpers and
      // selection decorations. Events/history cannot interleave this sync call.
      try {
        for (const object of objects) {
          if (object.userData.kind === 'null') continue;
          saved.set(object, object.material);
          object.material = material;
        }
        if (draw) draw(); else renderer.render(scene, camera);
      } finally {
        for (const [object, original] of saved) object.material = original;
        saved.clear();
      }
    },
  };
}

export type SurfaceAnalysis = ReturnType<typeof createSurfaceAnalysis>;
