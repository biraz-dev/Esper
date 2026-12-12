import type * as THREE from 'three';

/** What three.js notes of a material it has drawn: the shader programs it holds, each with its count of holders. */
type Drawn = { programs?: unknown };

/**
 * Lets go of a material that may have been drawn, without losing a shader program that will be wanted again.
 *
 * three.js compiles a program for the first material drawn that needs it, counts the materials holding it, and
 * deletes it when the last of them is let go. Each model has a material of its own, and an undo, a redo, an opened
 * project or Restore makes them all anew: let go all at once, before any new one had been drawn, they took with
 * them the program every mesh shares, and the next frame compiled it again. On integrated graphics that is a hitch
 * at each Ctrl+Z, the moment the form snaps back. The same happened where every mesh was given a new material at
 * once (or one mesh and its Instances: modifiers.ts), where the last mesh was deleted and the delete undone, to the
 * cutters' frames (sdf-guide.ts), to the looks made for edges alone (wire-display.ts), and to Matrix's arrows, made
 * anew with every answer (matrix-preview.ts).
 *
 * So the last material to hold a program is not let go. It is left as it is, drawn by nothing, and stays that
 * program's holder for the session: the materials made after it share the program as they are drawn, and are let
 * go as before. At most one material is left for each program (a program that has one never comes down to its
 * last holder again), and a material holds nothing on the graphics card but its programs: the pictures it shows
 * are let go by whoever made them.
 *
 * Waiting for the new materials to be drawn before letting the old ones go would not do: a mesh still being made,
 * one out of view or hidden, or one that Analysis colours, is drawn with its own material frames later, or never.
 *
 * A material with shaders of its own (a ShaderMaterial) is always let go: three.js keeps hold of those until they
 * are, with everything their uniforms hold.
 *
 * The function returned says whether the material was let go.
 */
export function createProgramKeeper(renderer: Pick<THREE.WebGLRenderer, 'properties'>) {
  return (material: THREE.Material): boolean => {
    // (The renderer's notes as they are now: a restored graphics context has new ones, with no program of the lost
    // one's. Were three.js to keep them some other way one day, the material is let go, as it always was.)
    const noted = renderer.properties;
    const programs = (material as Partial<THREE.ShaderMaterial>).isShaderMaterial || !noted.has(material) ? undefined : (noted.get(material) as Drawn).programs;
    if (programs instanceof Map) for (const program of programs.values()) if ((program as { usedTimes?: unknown } | null)?.usedTimes === 1) return false;
    material.dispose();
    return true;
  };
}
