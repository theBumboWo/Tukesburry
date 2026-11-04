import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Directory containing the built bundles (dist/). cli.mjs lives directly inside it. */
export const DIST_DIR = (() => {
  const here = dirname(fileURLToPath(import.meta.url));
  if (existsSync(join(here, 'runtime'))) return here;
  return resolve(here, '..', '..', 'dist');
})();

export const RUNTIME_SITE_JS = join(DIST_DIR, 'runtime', 'site.js');
export const RUNTIME_RENDER_JS = join(DIST_DIR, 'runtime', 'render.js');
export const EDITOR_DIR = join(DIST_DIR, 'editor');
