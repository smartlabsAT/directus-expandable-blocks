import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const SRC_DIR = path.resolve(__dirname, '../../../src');

/** Stylesheet sources of the extension (SFC style blocks and SCSS partials). */
function styleSources(): Array<{ file: string; css: string }> {
  const walk = (directory: string): string[] =>
    fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) return walk(fullPath);
      return /\.(vue|scss)$/.test(entry.name) ? [fullPath] : [];
    });

  return walk(SRC_DIR).map((fullPath) => {
    const source = fs.readFileSync(fullPath, 'utf8');
    const css = fullPath.endsWith('.vue')
      ? [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((match) => match[1]).join('\n')
      : source;
    return { file: path.relative(SRC_DIR, fullPath), css };
  });
}

function usagesOf(variable: string): string[] {
  const pattern = new RegExp(`var\\(\\s*${variable.replace(/[-]/g, '\\-')}\\s*[,)]`);
  return styleSources()
    .filter(({ css }) => pattern.test(css))
    .map(({ file }) => file);
}

describe('theme variables', () => {
  // Verified against the theme + app CSS of Directus 11.11.0 and 12.5.1 (light and dark):
  // these never existed, so every declaration using them was dropped by the browser.
  it.each(['--theme--info', '--theme--info-background', '--theme--border-subdued', '--theme--primary-alt'])(
    'does not use the non-existent %s',
    (variable) => {
      expect(usagesOf(variable)).toEqual([]);
    },
  );

  // These resolve, but render wrong: the legacy --primary palette is static (#6644ff) and
  // ignores the project color; the sidebar toggle background equals the page background on
  // 12.x, which made the expanded-block marker invisible.
  it.each(['--primary', '--primary-10', '--primary-25', '--primary-75', '--theme--sidebar--section--toggle--background'])(
    'does not use %s',
    (variable) => {
      expect(usagesOf(variable)).toEqual([]);
    },
  );
});
