import { CAGE_FORM_RECORDS } from './generated/cage-forms';
import type { CageRecord } from './cage-record';

// The cage lab's four starting forms, which Add > Cage offers (docs/cage-in-esper.md,
// "What you get"), in the order the lab's page lists them (cage/template.html).
// Each is made as the lab makes it (cage/editor.js, preset), when Esper is built
// (scripts/build-wasm.mjs): the Curled tentacle and the Rounded box by the lab's
// scripts, the Open handle and the Twin horns from its example files.

export const CAGE_FORMS = [
  { name: 'curl', label: 'Curled tentacle' },
  { name: 'box', label: 'Rounded box' },
  { name: 'handle', label: 'Open handle' },
  { name: 'horns', label: 'Twin horns' },
] as const;
export type CageFormName = typeof CAGE_FORMS[number]['name'];

/** One of the starting forms, as a new Cage keeps it: a copy of its own. */
export const cageForm = (name: CageFormName): CageRecord => structuredClone(CAGE_FORM_RECORDS[name]);
