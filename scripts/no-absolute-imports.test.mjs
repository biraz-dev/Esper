import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

// A type copied out of an editor's hover can carry the import as the machine
// that wrote it saw it: import("/somewhere/on/that/disk/src/…"). It builds
// there and nowhere else, and it puts that machine's folders in the source.
// Imports in src are relative, or a package's name.
test('no file in src imports by an absolute path', () => {
  const found = [];
  const walk = folder => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|mjs|js)$/.test(entry.name)) {
        readFileSync(path, 'utf8').split('\n').forEach((line, index) => {
          if (/(?:import\(|from\s+)["'](?:\/|[A-Za-z]:[\\/])/.test(line)) found.push(`${path}:${index + 1}`);
        });
      }
    }
  };
  walk('src');
  assert.deepEqual(found, []);
});
