import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parse } from 'vue/compiler-sfc';
import { ROOT_DIR } from '../../helpers/compile-sfc-styles';

/** Node types of the Vue template AST used here (ELEMENT = 1, ATTRIBUTE = 6). */
const ELEMENT_NODE = 1;
const ATTRIBUTE_PROP = 6;

interface TemplateNode {
  type: number;
  tag?: string;
  props?: Array<{ type: number; name: string }>;
  children?: TemplateNode[];
  loc: { start: { line: number } };
}

function collectMenus(node: TemplateNode, found: TemplateNode[] = []): TemplateNode[] {
  if (node.type === ELEMENT_NODE && node.tag === 'v-menu') found.push(node);
  for (const child of node.children ?? []) collectMenus(child, found);
  return found;
}

describe('extension menus', () => {
  const componentDir = path.join(ROOT_DIR, 'src/components');
  const menus = fs
    .readdirSync(componentDir)
    .filter((file) => file.endsWith('.vue'))
    .flatMap((file) => {
      const { descriptor } = parse(fs.readFileSync(path.join(componentDir, file), 'utf8'));
      const ast = descriptor.template?.ast as unknown as TemplateNode | undefined;
      return ast ? collectMenus(ast).map((menu) => ({ file, menu })) : [];
    });

  it('finds the extension menus', () => {
    expect(menus.length).toBeGreaterThanOrEqual(8);
  });

  // Without full-height the core v-menu caps the content at 30vh; the extension used to lift that
  // cap with a global .v-menu-content override that broke every core dropdown.
  it.each(menus.map(({ file, menu }) => [`${file}:${menu.loc.start.line}`, menu]))(
    '%s sizes to its content with the native full-height prop',
    (_location, menu) => {
      const names = (menu as TemplateNode).props?.filter((prop) => prop.type === ATTRIBUTE_PROP).map((prop) => prop.name);
      expect(names).toContain('full-height');
    },
  );
});
