import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';

const result = spawnSync('cargo', [
  'build', '--manifest-path', 'rust/Cargo.toml',
  '--target', 'wasm32-unknown-unknown', '--release', '--locked',
], {
  stdio: 'inherit',
  // The distance kernel's budgets assume a two GiB linear-memory ceiling.
  env: { ...process.env, CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS: '-C link-arg=--max-memory=2147483648' },
});
if (result.error) console.error('Rust is required. See README.md for setup.', result.error.message);
if (result.status !== 0) process.exit(result.status ?? 1);
mkdirSync('src/generated', { recursive: true });
const source = 'rust/target/wasm32-unknown-unknown/release/esper_geometry.wasm';
const destination = 'src/generated/sphere.wasm';
// Re-running tests/builds should not reload Vite and erase an in-progress scene
// when the compiled Wasm has not changed.
if (!existsSync(destination) || !readFileSync(source).equals(readFileSync(destination))) copyFileSync(source, destination);
