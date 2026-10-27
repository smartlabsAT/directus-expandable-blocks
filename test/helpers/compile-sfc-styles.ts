import { expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as sass from 'sass';
import { compileStyle, parse } from 'vue/compiler-sfc';

/** Repository root (test/helpers -> ../..). */
export const ROOT_DIR = path.resolve(__dirname, '../..');

/**
 * Compiles one SFC style block the way the Directus extensions SDK does: @vitejs/plugin-vue
 * applies the scoped transform to the raw SCSS source first, rollup-plugin-styler runs
 * Sass afterwards. That order is why rules pulled in via `@use` end up unscoped.
 *
 * @param file - SFC path relative to the repository root
 * @param scopeId - Scope id without the `data-v-` prefix
 * @returns Compiled CSS of every style block of the SFC
 */
export function compileLikeTheSdk(file: string, scopeId: string): string[] {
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
