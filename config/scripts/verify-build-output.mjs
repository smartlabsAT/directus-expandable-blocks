/**
 * Post-build verification for the browser bundles.
 *
 * The Directus SDK build can silently drop stylesheets: rollup-plugin-styler skips any
 * SFC style block whose content happens to parse as JavaScript (e.g. a block containing
 * only `@use './file.scss';`), and rollup only emits a warning. That is how the whole
 * interface stylesheet disappeared between 1.3.3 and 1.3.4 without anyone noticing.
 * See https://github.com/smartlabsAT/directus-expandable-blocks/issues/85
 *
 * The shared bundle (dist/shared/index.js) is bundled by other extensions, so it must
 * carry the styles of the item selector but nothing that belongs to the interface entry,
 * and it may only import modules the Directus app provides.
 *
 * This script fails the build when a bundle is missing CSS it must contain, contains CSS
 * or imports it must not, ships CSS that is not anchored to the extension's own DOM
 * (checked by ./css-guard.mjs, unit-tested in test/unit/scripts/css-guard.spec.ts), or
 * when uncompiled SCSS leaked into it.
 */

import fs from 'fs';
import path from 'path';
import { collectStyledSfcs, verifyBundle as verifyIsolatedCss } from './css-guard.mjs';

/** Styled SFCs of src/ with their expected scope ids, for the isolation guard. */
const STYLED_SFCS = collectStyledSfcs(path.resolve('.'));

/** Selectors styled only by interface components (block list, block header, nesting). */
const INTERFACE_ONLY_SELECTORS = ['.expandable-blocks', '.block-item', '.block-header', '.nested-block-item'];

/** Modules the Directus app provides to extensions at runtime (APP_SHARED_DEPS of @directus/extensions). */
const APP_PROVIDED_MODULES = ['@directus/extensions-sdk', 'vue', 'vue-router', 'vue-i18n', 'pinia'];

const BUNDLES = [
  {
    file: 'dist/index.js',
    /**
     * One structural sentinel per stylesheet source, so that losing any single source fails
     * the build: `.expandable-blocks` / `.block-item` cover the global interface.scss, the
     * remaining entries cover scoped styles of the main component groups.
     */
    requiredSelectors: [
      '.expandable-blocks',
      '.block-item',
      '.block-header',
      '.nested-block-item',
      '.settings-menu-content',
      '.item-selector-table-wrapper',
    ],
    forbiddenSelectors: [],
    /** The bundle carried ~450 scoped-style markers before the #85 regression. */
    minScopeMarkers: 300,
    /** Every styled SFC must have contributed its CSS to the interface bundle. */
    cssRequireAllSfcs: true,
  },
  {
    file: 'dist/shared/index.js',
    /** Item selector drawer, its table, column settings and search help. */
    requiredSelectors: [
      '.item-selector-table-wrapper',
      '.settings-menu-content',
      '.drawer-collection-body',
      '.search-help-panel',
    ],
    forbiddenSelectors: INTERFACE_ONLY_SELECTORS,
    /** The shared bundle carried 365 scoped-style markers in 1.4.0. */
    minScopeMarkers: 240,
    /** Partial bundle: only the item selector's components are reachable. */
    cssRequireAllSfcs: false,
    allowedImports: APP_PROVIDED_MODULES,
    exports: ['DEFAULT_ITEM_SELECTOR_CONFIG', 'ItemSelectorDrawer', 'SHARED_VERSION', 'useItemSelector'],
  },
];

/**
 * Module specifiers of `import ... from "x"`, `export ... from "x"`, bare `import "x"` and
 * dynamic `import("x")`. `\b` on both sides keeps CSS like `!important` from matching.
 */
const IMPORT_SPECIFIER = /\b(?:import|export)\b\s*(?:[^'"()]*?\bfrom\s*)?["']([^"']+)["']|\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;

/** The final `export { local as name, ... }` statement of a rollup ESM bundle. */
const EXPORT_LIST = /\bexport\s*\{([^}]*)\}/g;

function selectorRule(selector) {
  return new RegExp(`\\${selector}[^{}]*\\{`);
}

function collectImports(bundle) {
  return [...bundle.matchAll(IMPORT_SPECIFIER)].map((match) => match[1] ?? match[2]);
}

function collectExports(bundle) {
  return [...bundle.matchAll(EXPORT_LIST)]
    .flatMap((match) => match[1].split(','))
    .map((entry) => entry.trim().split(/\s+as\s+/).pop())
    .filter(Boolean)
    .sort();
}

function verifyBundle({ file, requiredSelectors, forbiddenSelectors, minScopeMarkers, cssRequireAllSfcs, allowedImports, exports }) {
  const bundlePath = path.resolve(file);
  if (!fs.existsSync(bundlePath)) {
    return [`${file} does not exist - did the build run?`];
  }

  const bundle = fs.readFileSync(bundlePath, 'utf8');
  const errors = [];

  for (const selector of requiredSelectors) {
    if (!selectorRule(selector).test(bundle)) {
      errors.push(`${file}: missing CSS rule for "${selector}"`);
    }
  }

  for (const selector of forbiddenSelectors) {
    if (selectorRule(selector).test(bundle)) {
      errors.push(`${file}: contains interface CSS "${selector}"`);
    }
  }

  errors.push(
    ...verifyIsolatedCss({ bundleSource: bundle, sfcs: STYLED_SFCS, requireAllSfcs: cssRequireAllSfcs }).map(
      (message) => `${file}: ${message}`,
    ),
  );

  const scopeMarkers = bundle.split('data-v-').length - 1;
  if (scopeMarkers < minScopeMarkers) {
    errors.push(`${file}: only ${scopeMarkers} scoped-style markers found, expected at least ${minScopeMarkers}`);
  }

  if (allowedImports) {
    for (const specifier of collectImports(bundle)) {
      if (!allowedImports.includes(specifier)) {
        errors.push(`${file}: imports "${specifier}", only ${allowedImports.join(', ')} are provided by Directus`);
      }
    }
  }

  if (exports) {
    const actual = collectExports(bundle);
    const expected = [...exports].sort();
    if (actual.join(',') !== expected.join(',')) {
      errors.push(`${file}: exports [${actual.join(', ')}], expected [${expected.join(', ')}]`);
    }
  }

  return errors;
}

const errors = BUNDLES.flatMap(verifyBundle);

if (errors.length > 0) {
  console.error('\n❌ Build verification failed:\n');
  for (const message of errors) console.error(`   - ${message}`);
  console.error(
    '\n   Missing styles: a style block was most likely dropped by rollup-plugin-styler. Check\n' +
      '   the build output for "Skipping processed file" warnings and make sure every SFC style\n' +
      '   block contains at least one literal CSS rule (see issue #85).\n' +
      '   Interface CSS or foreign imports in the shared bundle: src/shared/index.ts must not\n' +
      '   reach src/index.ts, src/interface.vue or interface.scss.\n',
  );
  process.exit(1);
}

console.log(
  `✅ Build verification passed (${BUNDLES.map(({ file }) => file).join(', ')}; ${STYLED_SFCS.length} scoped style sources, no global CSS).`,
);
