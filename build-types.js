/**
 * Ships the hand-written declarations of the shared entry.
 *
 * Runs after `build:shared` has written dist/shared/index.js. The declarations live in
 * src/shared/public-api.d.ts (kept in sync with the code by test/types/shared-api.check.ts)
 * and must be self-contained, because only this one file is published next to the bundle.
 */

import fs from 'fs';

const SOURCE = 'src/shared/public-api.d.ts';
const TARGET = 'dist/shared/index.d.ts';

/** Relative module specifiers would point into src/, which is not published. */
const RELATIVE_IMPORT = /\bfrom\s+['"]\.{1,2}\/|\bimport\(\s*['"]\.{1,2}\//;

const declarations = fs.readFileSync(SOURCE, 'utf8');

if (RELATIVE_IMPORT.test(declarations)) {
  console.error(`❌ ${SOURCE} must not import relative modules - inline the types instead.`);
  process.exit(1);
}

if (!fs.existsSync('dist/shared/index.js')) {
  console.error('❌ dist/shared/index.js is missing - run `pnpm build:shared` first.');
  process.exit(1);
}

fs.copyFileSync(SOURCE, TARGET);
console.log(`✅ Copied ${SOURCE} to ${TARGET}`);
