/** Replace src/menu-icons.ts with this file; add graphite-icons.ts beside it.
 * Keeps existing 36-unit SVG wrappers, saved aliases and custom initials intact.
 */
import { COMMAND_ICONS, CONTEXT_ICONS, LEGACY_ALIASES, iconBody, escapeAttribute } from './graphite-icons';
export { COMMAND_ICONS, missingCommandIcons } from './graphite-icons';
const legacyBody = (name: string) => `<g transform="scale(1.5)">${iconBody(name,24)}</g>`;
export const ICONS: Record<string, string> = Object.create(null);
// Only current glyphs and existing aliases enter the application's category picker.
for (const name of new Set([...Object.values(COMMAND_ICONS), ...Object.values(CONTEXT_ICONS)])) ICONS[name] = legacyBody(name);
for (const [alias,name] of Object.entries(LEGACY_ALIASES)) ICONS[alias] = legacyBody(name);
export function iconNameFor(commandId: string): string | undefined {
  return Object.hasOwn(COMMAND_ICONS,commandId) ? COMMAND_ICONS[commandId] : undefined;
}
/** Preserve intentional custom category initials from saved interface configs. */
export function initialsIcon(label: string): string {
  const words = label.replace(/^(Add|Toggle|SDF)\s+/i, '').split(/[\s/:·-]+/).filter(Boolean);
  const letters = (words.length > 1 ? words[0][0]+words[1][0] : (words[0] ?? '?').slice(0,2)).toUpperCase();
  return `<g fill="currentColor"><rect x="5" y="5" width="26" height="26" rx="3" opacity=".12"/><text x="18" y="23" text-anchor="middle" font-family="system-ui,sans-serif" font-size="13" font-weight="600">${escapeAttribute(letters)}</text></g>`;
}
export function iconMarkup(name: string | undefined, label: string): string {
  return (name && ICONS[name]) || initialsIcon(label);
}
