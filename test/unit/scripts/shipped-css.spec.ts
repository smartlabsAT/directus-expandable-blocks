import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as sass from 'sass';
import { compileStyle, parse } from 'vue/compiler-sfc';
import { collectStyledSfcs, findCssLeaks } from '../../../config/scripts/css-guard.mjs';

const ROOT_DIR = path.resolve(__dirname, '../../..');

/**
 * Compiles one SFC style block the way the Directus extensions SDK does: @vitejs/plugin-vue
 * applies the scoped transform to the raw SCSS source first, rollup-plugin-styler runs
 * Sass afterwards. That order is why rules pulled in via `@use` end up unscoped.
 */
function compileLikeTheSdk(file: string, scopeId: string): string[] {
  const absolutePath = path.join(ROOT_DIR, file);
  const { descriptor } = parse(fs.readFileSync(absolutePath, 'utf8'), { filename: absolutePath });

  return descriptor.styles.map((block) => {
    const scoped = compileStyle({
      source: block.content,
      filename: absolutePath,
      id: `data-v-${scopeId}`,
      scoped: block.scoped,
      isProd: true,
    });
    expect(scoped.errors, `${file}: scoped transform failed`).toEqual([]);
    return block.lang === 'scss'
      ? sass.compileString(scoped.code, { url: pathToFileURL(absolutePath), style: 'expanded' }).css
      : scoped.code;
  });
}

describe('shipped CSS', () => {
  const sfcs = collectStyledSfcs(ROOT_DIR);
  const knownScopeIds = new Set(sfcs.map((sfc) => sfc.scopeId));

  it('every styled SFC uses a scoped style block', () => {
    expect(sfcs.filter((sfc) => sfc.unscopedBlocks > 0).map((sfc) => sfc.file)).toEqual([]);
  });

  it.each(sfcs.map((sfc) => [sfc.file, sfc.scopeId]))('%s emits only anchored CSS', (file, scopeId) => {
    const problems = compileLikeTheSdk(file, scopeId).flatMap((css) => findCssLeaks(css, knownScopeIds));

    expect(problems).toEqual([]);
  });
});
