// Bundles the popup and copies the static files into dist/, which is the
// folder to load in chrome://extensions ("Load unpacked") or to zip for the
// Chrome Web Store.
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const root = dirname(fileURLToPath(import.meta.url));
const out = resolve(root, 'dist');

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

await build({
  entryPoints: [resolve(root, 'src/popup.ts')],
  bundle: true,
  format: 'iife',
  target: 'chrome114',
  minify: process.env.NODE_ENV === 'production',
  sourcemap: process.env.NODE_ENV === 'production' ? false : 'inline',
  outfile: resolve(out, 'popup.js'),
  logLevel: 'info',
});

await cp(resolve(root, 'static'), out, { recursive: true });

// The manifest version follows package.json, so a release bumps one place.
const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
const manifest = JSON.parse(await readFile(resolve(root, 'manifest.json'), 'utf8'));
manifest.version = pkg.version;
await writeFile(resolve(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
