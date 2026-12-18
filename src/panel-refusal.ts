// A refusal worded for a panel (Mesh Master, the Hollower): thrown by what
// collects the panel's form, and shown by the panel as it is worded, in
// place of "… stopped: …", which is for what went wrong.

const PANEL_REFUSAL = 'PanelRefusal';

/** A refusal for a panel to show: `message` the sentence, `detail` what to do about it. */
export function panelRefusal(message: string, detail = ''): Error & { detail: string } {
  const error = Object.assign(new Error(message), { detail });
  error.name = PANEL_REFUSAL;
  return error;
}

/** The sentence and detail of a refusal worded for a panel, or null for anything else thrown. */
export function panelRefused(failure: unknown): { message: string; detail: string } | null {
  const error = failure as (Error & { detail?: string }) | null;
  return error?.name === PANEL_REFUSAL ? { message: error.message, detail: error.detail ?? '' } : null;
}
