// Builds every bundle: CLI/host (node), website runtime, headless render runtime and the editor.
import { build } from 'esbuild';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';

const watch = process.argv.includes('--watch');
const dev = process.argv.includes('--dev');
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });

const common = { bundle: true, logLevel: 'info', legalComments: 'none', sourcemap: dev ? 'inline' : false };

const jobs = [
  build({
    ...common,
    entryPoints: ['src/host/cli.ts'],
    outfile: 'dist/cli.mjs',
    platform: 'node',
    format: 'esm',
    target: 'node20',
    packages: 'external',
    banner: { js: '#!/usr/bin/env node' },
  }),
  build({
    ...common,
    entryPoints: ['src/site/runtime.ts'],
    outfile: 'dist/runtime/site.js',
    platform: 'browser',
    format: 'iife',
    target: ['es2020', 'chrome90', 'firefox90', 'safari15'],
    minify: !dev,
  }),
  build({
    ...common,
    entryPoints: ['src/runtime/render-entry.ts'],
    outfile: 'dist/runtime/render.js',
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    minify: !dev,
  }),
];
jobs.push(
  build({
    ...common,
    entryPoints: ['src/desktop/main.ts'],
    outfile: 'dist/desktop/main.mjs',
    platform: 'node',
    format: 'esm',
    target: 'node20',
    packages: 'external',
    external: ['electron'],
  }),
  build({
    ...common,
    entryPoints: ['src/desktop/preload.ts'],
    outfile: 'dist/desktop/preload.cjs',
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['electron'],
  }),
);
if (existsSync('src/editor/main.tsx')) {
  jobs.push(
    build({
      ...common,
      entryPoints: { editor: 'src/editor/main.tsx' },
      outdir: 'dist/editor',
      platform: 'browser',
      format: 'iife',
      target: 'es2022',
      minify: !dev,
      jsx: 'automatic',
      loader: { '.css': 'css' },
      define: { 'process.env.NODE_ENV': dev ? '"development"' : '"production"' },
    }),
  );
}
await Promise.all(jobs);
writeFileSync('dist/package.json', JSON.stringify({ type: 'module' }));
if (watch) console.log('watch mode not implemented; re-run npm run build');
