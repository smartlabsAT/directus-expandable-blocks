import { describe, it, expect } from 'vitest';
import postcss, { type Rule } from 'postcss';
import { compileLikeTheSdk } from '../../helpers/compile-sfc-styles';

/** Placeholder scope id - the selectors below are matched without it. */
const SCOPE_ID = 'sticky';

/** Declarations of every rule whose selector contains `selectorPart`, in source order. */
function declarationsFor(file: string, selectorPart: string): Record<string, string>[] {
  const result: Record<string, string>[] = [];
  for (const css of compileLikeTheSdk(file, SCOPE_ID)) {
    postcss.parse(css).walkRules((rule: Rule) => {
      if (!rule.selector.includes(selectorPart)) return;
      const declarations: Record<string, string> = {};
      rule.walkDecls((declaration) => {
        declarations[declaration.prop] = declaration.value;
      });
      result.push(declarations);
    });
  }
  return result;
}

describe('sticky offsets of the Add-Existing drawer', () => {
  const DRAWER = 'src/components/ItemSelectorDrawer.vue';
  const TABLE = 'src/components/ItemSelectorTable.vue';

  it('starts at 0 below the drawer top (Directus 12 has no header bar inside drawers)', () => {
    const base = declarationsFor(DRAWER, '.drawer-collection-body').find((d) => '--eb-drawer-sticky-top' in d);
    expect(base?.['--eb-drawer-sticky-top']).toBe('0px');
  });

  it('offsets by Directus 11 header-bar geometry when the header bar precedes the body', () => {
    const offsets = declarationsFor(DRAWER, '.header-bar ~ .drawer-collection-body');
    expect(offsets.map((d) => d['--eb-drawer-sticky-top'])).toContain(
      'calc(var(--header-bar-height) + var(--theme--header--border-width, 0px) - 1px)',
    );
  });

  it('sticks the info bar to the drawer offset instead of a magic pixel value', () => {
    const tops = declarationsFor(DRAWER, '.search-info-bar').map((d) => d.top).filter(Boolean);
    expect(tops).toContain('var(--eb-drawer-sticky-top)');
    expect(tops.some((top) => /^\d+px$/.test(top))).toBe(false);
  });

  it('places the table header directly below the measured info bar', () => {
    const tops = declarationsFor(TABLE, '.table-header-container').map((d) => d.top).filter(Boolean);
    expect(tops).toContain('calc(var(--eb-drawer-sticky-top, 0px) + var(--eb-search-info-bar-block-size, 0px))');
    expect(tops.some((top) => /^\d+px$/.test(top))).toBe(false);
  });
});
