/**
 * Post-build verification for the browser bundle (runs as part of `pnpm build`).
 *
 * Fails the build when
 *   - any stylesheet rule could affect DOM outside the extension (unscoped selector,
 *     global @keyframes, literal `:deep()` ...), or
 *   - an SFC style block was silently dropped by rollup-plugin-styler (issue #85), or
 *   - uncompiled SCSS leaked into the bundle.
 *
 * The checks themselves live in ./css-guard.mjs (unit-tested with fixture bundles in
 * test/unit/scripts/css-guard.spec.ts).
 */

import fs from 'node:fs';
import path from 'node:path';
import { collectStyledSfcs, verifyBundle } from './css-guard.mjs';

const ROOT_DIR = path.resolve('.');

/**
 * Bundles to verify. The main bundle must contain every styled SFC; the /shared entry is
 * only checked for leaks (it may be a re-export or a partial bundle).
 */
const BUNDLES = [
  { file: 'dist/index.js', requireAllSfcs: true, optional: false },
  { file: 'dist/shared/index.js', requireAllSfcs: false, optional: true },
];

function fail(messages) {
  console.error('\n❌ Build verification failed - the bundle CSS is not isolated or incomplete:\n');
  for (const message of messages) console.error(`   - ${message}`);
  console.error(
    '\n   Every rule must live in a <style scoped> block of the SFC that renders the markup\n' +
      '   (see the comment in src/interface.vue), and every style block must contain at\n' +
      '   least one literal CSS rule (issue #85).\n',
  );
  process.exit(1);
}

const sfcs = collectStyledSfcs(ROOT_DIR);
const errors = [];

for (const bundle of BUNDLES) {
  const bundlePath = path.join(ROOT_DIR, bundle.file);
  if (!fs.existsSync(bundlePath)) {
    if (!bundle.optional) errors.push(`${bundle.file} does not exist - did the build run?`);
    continue;
  }
  verifyBundle({ bundleSource: fs.readFileSync(bundlePath, 'utf8'), sfcs, requireAllSfcs: bundle.requireAllSfcs })
    .forEach((error) => errors.push(`${bundle.file}: ${error}`));
}

if (errors.length > 0) {
  fail(errors);
}

console.log(`✅ Build verification passed (${sfcs.length} scoped style sources, no global CSS).`);
