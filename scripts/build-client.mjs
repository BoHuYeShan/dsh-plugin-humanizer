#!/usr/bin/env node
/**
 * Build the browser client bundle for dsh's client module system.
 *
 * Output: lib/client.js in the `window.__ModuleLoader__.load({ id, factory })`
 * format used by packaged client plugins. React, react/jsx-runtime and the
 * shared primitives package stay external and resolve through the page's
 * frozen module table; everything else (engine, lexicon, pinyin-pro, inlined
 * runtime config) is bundled in.
 *
 * Usage: node scripts/build-client.mjs [--config <path>]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const configIdx = args.indexOf('--config');
const configArg = configIdx >= 0 && args[configIdx + 1] ? ['--config', args[configIdx + 1]] : [];

// 1) Regenerate src/generated/data.ts from data/*.json + runtime config.
execFileSync(process.execPath, [resolve(root, 'scripts/gen-data.mjs'), ...configArg], { stdio: 'inherit' });

const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
const id = pkg.name;

// 2) Bundle the client entry as CJS, keeping platform modules external.
const result = await build({
  entryPoints: [resolve(root, 'src/client/index.tsx')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: ['es2020'],
  jsx: 'automatic',
  external: ['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives'],
  legalComments: 'none',
  charset: 'utf8',
  logLevel: 'warning',
  define: { 'process.env.NODE_ENV': '"production"' },
});

const body = result.outputFiles[0].text;
const wrapped = `window.__ModuleLoader__.load({
  id: ${JSON.stringify(id)},
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
${body.split('\n').map((line) => (line ? `    ${line}` : line)).join('\n')}
    return module.exports;
  }
});
`;

const outFile = resolve(root, 'lib/client.js');
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, wrapped, 'utf8');
console.log(`[build-client] wrote ${outFile} (${Buffer.byteLength(wrapped)} bytes, id=${id})`);
