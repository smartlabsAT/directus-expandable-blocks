/**
 * Verifies that the npm tarball contains exactly the intended files.
 *
 * 1.3.6 shipped 34 stale files (40 in total) because the build never cleaned dist/ and
 * `files` listed the whole directory. This packs into a temporary directory (`pnpm pack --json`) and
 * compares the file list with PACKAGE_FILES. Run after `pnpm build`.
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

/** Everything the published package may contain. */
const PACKAGE_FILES = [
  'LICENSE',
  'README.md',
  'dist/index.js',
  'dist/shared/index.d.ts',
  'dist/shared/index.js',
  'package.json',
];

const destination = fs.mkdtempSync(path.join(os.tmpdir(), 'expandable-blocks-pack-'));

try {
  const output = execFileSync('pnpm', ['pack', '--json', '--pack-destination', destination], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  // pnpm may print lifecycle or install notices before the JSON document
  const { files } = JSON.parse(output.slice(output.indexOf('{')));
  const packed = files.map(({ path: file }) => file).sort();
  const expected = [...PACKAGE_FILES].sort();

  const unexpected = packed.filter((file) => !expected.includes(file));
  const missing = expected.filter((file) => !packed.includes(file));

  if (unexpected.length > 0 || missing.length > 0) {
    console.error('\n❌ Package contents differ from PACKAGE_FILES in config/scripts/verify-pack.mjs:\n');
    for (const file of unexpected) console.error(`   + ${file} (unexpected)`);
    for (const file of missing) console.error(`   - ${file} (missing)`);
    console.error('\n   Run `pnpm build` (it cleans dist/) and check "files" in package.json.\n');
    process.exitCode = 1;
  } else {
    console.log(`✅ Package contents verified (${packed.length} files).`);
  }
} finally {
  fs.rmSync(destination, { recursive: true, force: true });
}
