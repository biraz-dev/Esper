// A thin SDF shape beside a converted form (a cube as a pad a few
// millimetres thin, a narrow vent cut): one lattice spans the form, and a
// thin shape wants it fine everywhere (volume.ts volumeJob). The mesher
// speaks of such shapes by id and in the scene's lengths; here that is put
// into words, with their names and the scene's units, for whoever shows it:
// Export STL, the Hollower, Mesh Master, Bake SDF and the mesh display.

/** A shape too thin to be meshed beside a converted form: `thin` across its
 * thinnest side, where beside `beside` a shape needs `from` or more.
 * `cuts`: it is a cutter (a slot, a vent hole), not part of the form. */
export type ThinShape = { id: string; beside: string; thin: number; from: number; cuts?: boolean };
/** Shapes meshed more coarsely than they asked for, thinnest first (`thin`
 * across its thinnest side), so that the form beside them (`beside`) could
 * be meshed at all. */
export type Softened = { ids: string[]; beside: string; thin: number };

const TAG = 'Thin shape: ';
/** The mesher's refusal of a thin shape, as it leaves its worker (an error there carries only its message). */
export const thinShapeError = (shape: ThinShape) => new Error(TAG + JSON.stringify(shape));
/** The thin shape a failure's `message` refuses, or null for any other failure. */
export function thinShapeRefusal(message: string): ThinShape | null {
  if (!message.startsWith(TAG)) return null;
  try {
    const { id, beside, thin, from, cuts } = JSON.parse(message.slice(TAG.length));
    return typeof id === 'string' && typeof beside === 'string' && Number.isFinite(thin) && Number.isFinite(from) && from > 0
      ? { id, beside, thin, from, ...(cuts ? { cuts: true } : {}) } : null;
  } catch { return null; }
}
/** `error` in plain words where it refuses a thin shape (`name`: an object's
 * name by its id, `length`: a length in the scene's units); any other
 * failure as it is. What a shape needs is rounded up to two figures: at the length said, it goes through. */
export function thinShapeSaid<T>(error: T, name: (id: string) => string | undefined, length: (value: number) => string): T | Error {
  const shape = error instanceof Error ? thinShapeRefusal(error.message) : null;
  if (!shape) return error;
  const unit = 10 ** (Math.floor(Math.log10(shape.from)) - 1), from = Math.ceil(shape.from / unit * (1 - 1e-9)) * unit;
  return new Error(`${name(shape.id) || 'A shape'} is only ${length(shape.thin)} across its thinnest side: beside ${name(shape.beside) || 'the converted form'} `
    + `a shape needs about ${length(from)} or more to be meshed. Make it ${shape.cuts ? 'wider' : 'thicker (it can sink into the form)'}, or hide it to go on without it.`);
}
/** Which shapes were meshed more coarsely than they asked for, in a sentence, or '': the same words wherever
 * it is said (an export's line, and the mesh display's, which shows the same softened mesh). */
export function softenedSaid(softened: Softened | undefined, name: (id: string) => string | undefined, length: (value: number) => string): string {
  if (!softened?.ids.length) return '';
  const names = softened.ids.map(id => name(id) || 'a shape'), many = names.length > 1, form = name(softened.beside);
  const listed = names.length > 2 ? `${names[0]} and ${names.length - 1} more` : names.join(' and ');
  return `${listed[0].toUpperCase()}${listed.slice(1)} ${many ? 'are' : 'is'} thin beside ${form || 'the converted form'} (${length(softened.thin)} across ${many ? 'the' : 'its'} thinnest side) and may come out softened: check it in Mesh Master before printing`;
}
/** What an export's line adds where shapes were meshed more coarsely than they asked for, or ''. */
export function softenedNote(softened: Softened | undefined, name: (id: string) => string | undefined, length: (value: number) => string): string {
  const said = softenedSaid(softened, name, length);
  return said && ` · ${said}`;
}
