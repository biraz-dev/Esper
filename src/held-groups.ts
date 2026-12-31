import type * as THREE from 'three';
import type { Larger } from './grid-slots';
import type { PreviewGroup, PreviewSource } from './sdf-raymarch';

// A form that the display can draw no longer goes over to its mesh (main.ts
// meshlessModels): it has come to hold a Cage more than are drawn together, or
// a soft pull bends one of six. That mesh is asked for only then, and a form
// of many Cages takes a few seconds to mesh. Until its mesh has come, the form
// is drawn as it was drawn last. (Before this it was gone at once, from under
// the hand that pulled it, and came back seconds later.) Where the mesher
// fails there is none to wait for: the form is then shown by the meshes its
// shapes have, an import or an older one, as it would be without this, and one
// with a shape that has none stays as it was, not to be gone from the screen.
//
// What is held is a picture of a moment ago. So nothing that the page reckons
// from the scene's own groups counts it, and it is drawn without a soft
// selection's gradient, which goes by where things are now. But it is what is
// seen: a click finds it, and a selection shows on it.

/** A frame's groups as they were made (main.ts regroup): each in the place of what it was made from, null where that is not
 * drawn; and their shortcuts, which drawing them changes (sdf-raymarch.ts show). */
type Grouped = { readonly sources: readonly (PreviewSource | null)[]; readonly groups: readonly (PreviewGroup | null)[]; readonly shortcuts: readonly (Uint8Array | null)[] };
type Scene = {
  objects: readonly THREE.Mesh[];
  /** The models that are left to their meshes in this frame. */
  cannot: ReadonlySet<THREE.Mesh>;
  /** How each is selected (sdf-raymarch.ts PreviewSelection). */
  selection: (mesh: THREE.Mesh) => number;
  /** What the page has of the larger programs. */
  larger: Larger;
  /** The scene's number for the mesher (progressive-sdf.ts), and whether a model waits no longer for its mesh since one: it has
   * come, or none is coming and it has another to show (main.ts). */
  asked: number; meshed: (mesh: THREE.Mesh, since: number) => boolean;
};
/** A form as it was drawn last: its group, its shortcuts as they were made; and, once it is held (its group is then a copy,
 * whose marks are its own), the scene it waits to be meshed as, that or a later one. */
type Picture = { group: PreviewGroup; shortcuts: Uint8Array; since?: number };

export function createHeldGroups() {
  // The groups that the last frame drew, and the forms it held; those held now; how many groups the frame under way is to draw.
  let last: Grouped | null = null, before: Picture[] = [], held: Picture[] = [], ids = new Set<string>(), wanted = 0;
  const pictures = ({ groups, shortcuts }: Grouped): Picture[] => groups.flatMap((group, i) => group ? { group, shortcuts: shortcuts[i]! } : []);
  return {
    /** The groups to draw: `now`'s own, and those held, each in the place of what is not drawn there now (so that every form
     * keeps the box it is drawn in, and the textures that box holds). */
    frame(now: Grouped, { objects, cannot, selection, larger, asked, meshed }: Scene): PreviewGroup[] {
      const own = now.groups.flatMap(group => group ?? []);
      held = []; ids = new Set(); wanted = own.length;
      // (Nearly every frame: nothing is left to its mesh, or all is grouped as it was in the last one.)
      if (!last || !cannot.size || last === now && !before.length) return own;
      // (All by their ids: Undo and Redo make every object anew.)
      const refused = new Set([...cannot].map(mesh => mesh.uuid)), shown = new Set(own.flatMap(group => group.solids.map(mesh => mesh.uuid)));
      const live = new Map(objects.map(mesh => [mesh.uuid, mesh])), current = (meshes: readonly THREE.Mesh[]) => meshes.flatMap(mesh => live.get(mesh.uuid) ?? []);
      for (const { group, shortcuts, since = asked } of [...before, ...pictures(last)]) {
        // (What is drawn elsewhere now, or held already, would show twice; a cutter may cut several.)
        if (!group.solids.some(mesh => refused.has(mesh.uuid)) || group.solids.some(mesh => shown.has(mesh.uuid))) continue;
        // (Read from the texture that the card had no memory for, it was no picture.)
        if (group.large && group.volumes.length && !larger.atlas) continue;
        const shapes = current(group.shapes), solids = current(group.solids);
        if (shapes.length < group.shapes.length || shapes.some(mesh => !mesh.visible)) continue;
        if (solids.every(mesh => !refused.has(mesh.uuid) || meshed(mesh, since))) continue;
        const extras = group.extras.slice();
        shapes.forEach((mesh, i) => { extras[i * 4 + 3] = solids.includes(mesh) ? selection(mesh) : 0; });
        held.push({ group: { ...group, shapes, solids, extras, shortcuts: shortcuts.slice(), held: true }, shortcuts, since });
        for (const { uuid } of solids) shown.add(uuid);
      }
      if (!held.length) return own;
      wanted += held.length; ids = new Set(held.flatMap(({ group }) => group.shapes.map(mesh => mesh.uuid)));
      const left = new Set(held.map(({ group }) => group));
      const placed = now.groups.flatMap((group, i) => group ?? [...left].filter(each => now.sources[i]?.shapes.some(({ mesh }) => each.solids.includes(mesh)) && left.delete(each)));
      return [...placed, ...left];
    },
    /** What the frame drew of those. Where a form was left out, whose program turned out not to be had, what was seen there
     * before is kept: it is held from the next frame on, in which the form goes over to its mesh. */
    drew(now: Grouped, drawn: readonly PreviewGroup[]) {
      if (drawn.length === wanted) { last = now; before = held; return; }
      const there = new Set(drawn), missed = new Set(now.groups.flatMap(group => group && !there.has(group) ? group.solids.map(mesh => mesh.uuid) : []));
      const seen = [...before, ...last ? pictures(last) : []].filter(({ group }) => group.solids.some(mesh => missed.has(mesh.uuid)));
      held = held.filter(({ group }) => there.has(group)); before = [...held, ...seen];
      last = { ...now, groups: now.groups.map(group => group && there.has(group) ? group : null) };
    },
    /** Whether a model is shown by a form that is held. */
    has: (mesh: THREE.Mesh) => ids.has(mesh.uuid),
    get count() { return held.length; },
    /** Forgets all of it: another project is opened, or nothing is drawn so. */
    clear() { last = null; before = []; held = []; ids = new Set(); },
  };
}
