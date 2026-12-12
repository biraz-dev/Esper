type Searchable = { label: string; keywords?: string };

function normalized(text: string) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ');
}

// Every search word must match. Prefer command names to their optional aliases,
// and keep the catalog's order when two commands are equally good matches.
export function matchCommands<T extends Searchable>(commands: readonly T[], query: string): T[] {
  const text = normalized(query).trim(), words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return [...commands];
  return commands.flatMap((command, index) => {
    const label = normalized(command.label), aliases = normalized(command.keywords ?? '');
    let score = label === text ? -100 : label.startsWith(text) ? -50 : 0;
    for (const word of words) {
      const found = label.indexOf(word);
      if (found >= 0) score += (found === 0 || /\s/.test(label[found - 1]) ? 0 : 4) + found / 100;
      else if (aliases.includes(word)) score += 10;
      else return [];
    }
    return [{ command, score, index }];
  }).sort((a, b) => a.score - b.score || a.index - b.index).map(entry => entry.command);
}
