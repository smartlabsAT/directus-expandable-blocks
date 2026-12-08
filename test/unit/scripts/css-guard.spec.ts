import { describe, it, expect } from 'vitest';
import path from 'node:path';
import fs from 'node:fs';
import {
  collectStyledSfcs,
  computeScopeId,
  extractInjectedCss,
  isAnchoredSelector,
  verifyBundle,
} from '../../../config/scripts/css-guard.mjs';
import {
  CLEAN_BUNDLE,
  DROPPED_BLOCK_BUNDLE,
  GLOBAL_AT_RULE_BUNDLE,
  GLOBAL_LEAK_BUNDLE,
  LITERAL_DEEP_BUNDLE,
  SCOPE_A,
  SCOPE_B,
  SFCS,
  UNCOMPILED_SCSS_BUNDLE,
} from '../../fixtures/build-guard/bundles';

const FIXTURE_PROJECT = path.resolve(__dirname, '../../fixtures/build-guard/project');
const KNOWN_SCOPES = new Set([SCOPE_A, SCOPE_B]);

describe('css-guard: stylesheet extraction', () => {
  it('extracts every injected stylesheet (both quote styles) and ignores unrelated calls', () => {
    const stylesheets = extractInjectedCss(CLEAN_BUNDLE);

    expect(stylesheets).toHaveLength(2);
    expect(stylesheets[0]).toContain(`.block-item[data-v-${SCOPE_A}]`);
    expect(stylesheets[1]).toContain(`.v-divider[data-v-${SCOPE_B}]`);
  });
});

describe('css-guard: selector anchoring', () => {
  it.each([
    `.block-item[data-v-${SCOPE_A}]`,
    `.block-item.expanded[data-v-${SCOPE_A}] .v-form.grid`,
    `.header-bar ~ .drawer-collection-body[data-v-${SCOPE_A}]`,
    `:where(.v-divider[data-v-${SCOPE_B}])`,
    `.v-divider[data-v-${SCOPE_B}-s]`,
    '.expandable-blocks .block-item',
    '.eb-status-menu > .v-list-item',
  ])('accepts %s', (selector) => {
    expect(isAnchoredSelector(selector, KNOWN_SCOPES)).toBe(true);
  });

  it.each([
    '.v-menu-content',
    '.close-outline',
    '.v-list .v-list-item-icon .status-dot.status-published',
    `.status-dot[data-v-${SCOPE_A}] ~ .core-sibling`,
    `.status-dot[data-v-${SCOPE_A}] + .core-sibling`,
    '.status-dot[data-v-cccccccc]',
    `.v-list-item:not([data-v-${SCOPE_A}])`,
    '.block-item .eb-status-menu',
  ])('rejects %s', (selector) => {
    expect(isAnchoredSelector(selector, KNOWN_SCOPES)).toBe(false);
  });
});

describe('css-guard: verifyBundle', () => {
  it('passes a fully scoped bundle', () => {
    expect(verifyBundle({ bundleSource: CLEAN_BUNDLE, sfcs: SFCS })).toEqual([]);
  });

  it('fails on global selectors', () => {
    const errors = verifyBundle({ bundleSource: GLOBAL_LEAK_BUNDLE, sfcs: SFCS });

    expect(errors).toContain('stylesheet #1: unanchored selector ".v-menu-content"');
    expect(errors).toContain('stylesheet #1: unanchored selector ".close-outline"');
    expect(errors).toContain(`stylesheet #1: unanchored selector ".status-dot[data-v-${SCOPE_B}] ~ .core-sibling"`);
    expect(errors.join('\n')).not.toContain('.expandable-blocks .ok');
  });

  it('fails on literal :deep()', () => {
    const errors = verifyBundle({ bundleSource: LITERAL_DEEP_BUNDLE, sfcs: SFCS });

    expect(errors).toContain(
      'stylesheet #1: literal Vue pseudo selector ".block-content :deep(.v-form)" (only valid inside a scoped block)',
    );
  });

  it('fails on unscoped @keyframes and global at-rules', () => {
    const errors = verifyBundle({ bundleSource: GLOBAL_AT_RULE_BUNDLE, sfcs: SFCS });

    expect(errors).toContain('stylesheet #0: global @keyframes "pulse" (declare it in a scoped block)');
    expect(errors.some((error) => error.startsWith('stylesheet #1: global at-rule "@font-face'))).toBe(true);
  });

  it('fails when a styled SFC contributed no CSS', () => {
    const errors = verifyBundle({ bundleSource: DROPPED_BLOCK_BUNDLE, sfcs: SFCS });

    expect(errors).toContain(
      'src/components/B.vue: its <style> block contributed no CSS (dropped by rollup-plugin-styler? see issue #85)',
    );
  });

  it('fails when an SFC is missing from the bundle (scope id formula drift)', () => {
    const errors = verifyBundle({ bundleSource: makeBundleWithout(SCOPE_B), sfcs: SFCS });

    expect(errors.some((error) => error.startsWith('src/components/B.vue: scope id data-v-bbbbbbbb not found'))).toBe(true);
  });

  it('checks partial bundles (requireAllSfcs: false) for leaks only', () => {
    expect(verifyBundle({ bundleSource: DROPPED_BLOCK_BUNDLE, sfcs: SFCS, requireAllSfcs: false })).toEqual([]);
    expect(verifyBundle({ bundleSource: GLOBAL_LEAK_BUNDLE, sfcs: SFCS, requireAllSfcs: false })).toContain(
      'stylesheet #1: unanchored selector ".close-outline"',
    );
  });

  it('fails on unscoped style blocks', () => {
    const errors = verifyBundle({
      bundleSource: CLEAN_BUNDLE,
      sfcs: [SFCS[0], { ...SFCS[1], unscopedBlocks: 1 }],
    });

    expect(errors).toContain('src/components/B.vue: <style> without "scoped" - every style block must be scoped');
  });

  it('keeps the forbidden-SCSS checks', () => {
    const errors = verifyBundle({ bundleSource: UNCOMPILED_SCSS_BUNDLE, sfcs: SFCS });

    expect(errors).toContain('uncompiled SCSS variable reference found in the bundled CSS');
    expect(errors).toContain('unresolved @use found in the bundled CSS');
  });
});

describe('css-guard: collectStyledSfcs', () => {
  it('lists SFCs with non-empty style blocks, flags unscoped ones and mirrors the plugin-vue scope id', () => {
    const sfcs = collectStyledSfcs(FIXTURE_PROJECT);
    const scopedFile = path.join('src', 'components', 'Scoped.vue');
    const scopedSource = fs.readFileSync(path.join(FIXTURE_PROJECT, scopedFile), 'utf8');

    expect(sfcs.map((sfc) => sfc.file)).toEqual([
      path.join('src', 'components', 'Global.vue'),
      scopedFile,
    ]);
    expect(sfcs[0].unscopedBlocks).toBe(1);
    expect(sfcs[1]).toEqual({ file: scopedFile, scopeId: computeScopeId(scopedFile, scopedSource), unscopedBlocks: 0 });
  });

  it('computes ids with the @vitejs/plugin-vue production formula (sha256 of path + source, 8 hex chars)', () => {
    expect(computeScopeId('src/components/X.vue', '<template><div /></template>\n')).toBe('0acd03d2');
    expect(computeScopeId(path.join('src', 'components', 'X.vue'), '<template><div /></template>\n')).toBe('0acd03d2');
  });
});

function makeBundleWithout(scopeId: string): string {
  return CLEAN_BUNDLE.replace(`[["__scopeId","data-v-${scopeId}"]]`, '[]');
}
