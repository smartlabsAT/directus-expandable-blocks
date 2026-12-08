/**
 * CSS isolation guard for the browser bundle.
 *
 * Directus loads every app extension at startup, so any stylesheet rule shipped by this
 * extension applies to the whole admin app. This module verifies that the built bundle
 * only contains CSS that is anchored to the extension's own DOM:
 *
 *   1. every selector is anchored - it carries the `[data-v-<id>]` attribute of one of
 *      our SFCs, or (for future unscoped rules) starts with `.expandable-blocks` or an
 *      `eb-*` namespace class - and only descends from that anchor;
 *   2. no Vue-only pseudo selector (`:deep(`, `:global(`, `:slotted(`, `::v-deep`) was
 *      emitted literally (it would be invalid CSS and silently dropped);
 *   3. every SFC with a non-empty <style> block is `scoped` and contributed CSS (guards
 *      against rollup-plugin-styler silently dropping a block, see issue #85);
 *   4. no uncompiled SCSS reached the bundle.
 *
 * Pure functions only - the CLI wrapper is config/scripts/verify-build-output.mjs.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import ts from 'typescript';
import { parse as parseSfc } from 'vue/compiler-sfc';

/** Exact class names that may root an unscoped selector. */
export const NAMESPACE_ROOT_CLASSES = new Set(['expandable-blocks']);

/** Class prefix reserved for the extension's teleported surfaces (menus, drawers, dialogs). */
export const NAMESPACE_CLASS_PREFIX = 'eb-';

/**
 * Unscoped @keyframes names that are allowed. Keyframes declared in scoped blocks are
 * renamed by Vue to `<name>-<scope id>` and need no entry here. Intentionally empty.
 */
export const ALLOWED_GLOBAL_KEYFRAMES = new Set();

/** At-rules that only group regular style rules. */
const GROUPING_AT_RULES = new Set(['media', 'supports', 'container']);

/** Keyframes at-rule names (including the legacy prefixed form). */
const KEYFRAMES_AT_RULE = /^(-webkit-)?keyframes$/;

/** Length of the hex scope id that @vitejs/plugin-vue derives per SFC. */
const SCOPE_ID_LENGTH = 8;

/** `[data-v-<id>]` or the slotted variant `[data-v-<id>-s]`. */
const SCOPE_ATTRIBUTE = new RegExp(`\\[data-v-([0-9a-f]{${SCOPE_ID_LENGTH}})(?:-s)?\\]`, 'g');

/** Scope ids attached to compiled components (`["__scopeId","data-v-<id>"]`). */
const COMPONENT_SCOPE_ID = new RegExp(`__scopeId["']?\\s*[,:]\\s*["']data-v-([0-9a-f]{${SCOPE_ID_LENGTH}})["']`, 'g');

/** Vue SFC pseudo selectors that are only meaningful inside a scoped block. */
const LITERAL_VUE_PSEUDOS = /:deep\(|:global\(|:slotted\(|::v-deep|::v-global|::v-slotted|>>>|\/deep\//;

/** Uncompiled SCSS that must never reach the bundle. */
export const FORBIDDEN_SCSS_PATTERNS = [
  { pattern: /@use\s+['"]/, label: 'unresolved @use' },
  { pattern: /@import\s+['"][^'"]+\.scss['"]/, label: 'unresolved @import of a .scss file' },
  { pattern: /@include\s+[a-zA-Z-]+\s*[;(]/, label: 'uncompiled @include (SCSS mixin)' },
  { pattern: /(^|[\s;{])\$[a-z][\w-]*\s*:/im, label: 'uncompiled SCSS variable declaration' },
  { pattern: /:[^;{}]*\$[a-z][\w-]*/i, label: 'uncompiled SCSS variable reference' },
  { pattern: /#\{/, label: 'uncompiled SCSS interpolation' },
];

/**
 * Scope id of an SFC as computed by @vitejs/plugin-vue for production builds
 * (`createDescriptor`: sha256 of the root-relative path plus the full SFC source).
 */
export function computeScopeId(relativePath, source) {
  const normalizedPath = relativePath.split(path.sep).join('/');
  return crypto.createHash('sha256').update(normalizedPath + source).digest('hex').slice(0, SCOPE_ID_LENGTH);
}

/** True when a style block contains anything besides whitespace and comments. */
function hasStyleContent(content) {
  return content.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').trim().length > 0;
}

function listVueFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return listVueFiles(fullPath);
    return entry.name.endsWith('.vue') ? [fullPath] : [];
  });
}

/**
 * Lists every SFC under `<rootDir>/<sourceDir>` that has at least one non-empty <style>
 * block, with its expected scope id.
 *
 * @returns {{ file: string, scopeId: string, unscopedBlocks: number }[]}
 */
export function collectStyledSfcs(rootDir, sourceDir = 'src') {
  return listVueFiles(path.join(rootDir, sourceDir))
    .sort()
    .flatMap((absolutePath) => {
      const source = fs.readFileSync(absolutePath, 'utf8');
      const styles = parseSfc(source, { filename: absolutePath }).descriptor.styles.filter((block) =>
        hasStyleContent(block.content),
      );
      if (styles.length === 0) return [];
      const file = path.relative(rootDir, absolutePath);
      return [
        {
          file,
          scopeId: computeScopeId(file, source),
          unscopedBlocks: styles.filter((block) => !block.scoped).length,
        },
      ];
    });
}

function isCreateStyleElementCall(node) {
  return (
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === 'createElement' &&
    node.arguments.length === 1 &&
    ts.isStringLiteralLike(node.arguments[0]) &&
    node.arguments[0].text === 'style'
  );
}

/**
 * Name of the module-level function that (directly or through a nested helper) creates
 * the <style> element. Only top-level declarations are considered: minifiers reuse short
 * names for unrelated functions in nested scopes.
 */
function topLevelFunctionName(node) {
  let topLevel = null;
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isFunctionDeclaration(current) && current.name && ts.isSourceFile(current.parent)) {
      topLevel = current.name.text;
    }
    if (
      ts.isVariableDeclaration(current) &&
      ts.isIdentifier(current.name) &&
      ts.isVariableStatement(current.parent.parent) &&
      ts.isSourceFile(current.parent.parent.parent)
    ) {
      topLevel = current.name.text;
    }
  }
  return topLevel;
}

/**
 * Returns the CSS text of every stylesheet the bundle injects at runtime. The injector
 * is the bundled rollup-plugin-styler helper: the function that creates a <style>
 * element and is called with the compiled CSS as a string literal.
 *
 * @returns {string[]}
 */
export function extractInjectedCss(bundleSource) {
  const sourceFile = ts.createSourceFile('bundle.js', bundleSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const injectorNames = new Set();
  const calls = [];

  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      calls.push(node);
      if (isCreateStyleElementCall(node)) {
        const name = topLevelFunctionName(node);
        if (name) injectorNames.add(name);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return calls
    .filter(
      (call) =>
        ts.isIdentifier(call.expression) &&
        injectorNames.has(call.expression.text) &&
        call.arguments.length > 0 &&
        ts.isStringLiteralLike(call.arguments[0]),
    )
    .map((call) => call.arguments[0].text);
}

/** Splits a complex selector into compound selectors and the combinators before them. */
export function splitCompounds(selector) {
  const parts = [];
  let compound = '';
  let combinator = null;
  let depth = 0;
  let quote = null;

  const flush = () => {
    if (compound.trim()) parts.push({ combinator, compound: compound.trim() });
    compound = '';
  };

  for (const char of selector.trim()) {
    if (quote) {
      compound += char;
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
      compound += char;
    } else if (char === '(' || char === '[') {
      depth += 1;
      compound += char;
    } else if (char === ')' || char === ']') {
      depth -= 1;
      compound += char;
    } else if (depth === 0 && /[\s>+~]/.test(char)) {
      if (compound.trim()) {
        flush();
        combinator = ' ';
      }
      if (char !== ' ' && !/\s/.test(char)) combinator = char;
    } else {
      compound += char;
    }
  }
  flush();
  return parts;
}

/** Removes the arguments of :not()/:has(), which never anchor the subject. */
function withoutNegations(compound) {
  return compound.replace(/:(not|has)\((?:[^()]|\([^()]*\))*\)/g, '');
}

function scopeIdsOf(compound) {
  return [...withoutNegations(compound).matchAll(SCOPE_ATTRIBUTE)].map((match) => match[1]);
}

function isNamespaceRoot(compound) {
  const classes = [...withoutNegations(compound).replace(/\((?:[^()]|\([^()]*\))*\)/g, '').matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map(
    (match) => match[1],
  );
  return classes.some((name) => NAMESPACE_ROOT_CLASSES.has(name) || name.startsWith(NAMESPACE_CLASS_PREFIX));
}

/**
 * A selector is anchored when its subject is an element owned by the extension or a
 * descendant of one: the last compound carrying one of our scope ids (or a namespace
 * root class in the first compound) may only be followed by descendant/child combinators.
 */
export function isAnchoredSelector(selector, knownScopeIds) {
  const parts = splitCompounds(selector);
  let anchorIndex = -1;

  parts.forEach((part, index) => {
    if (scopeIdsOf(part.compound).some((id) => knownScopeIds.has(id))) anchorIndex = index;
  });

  if (anchorIndex === -1 && parts.length > 0 && isNamespaceRoot(parts[0].compound)) anchorIndex = 0;
  if (anchorIndex === -1) return false;

  return parts.slice(anchorIndex + 1).every((part) => part.combinator === ' ' || part.combinator === '>');
}

/**
 * Finds every CSS construct that could affect DOM outside the extension.
 *
 * @returns {string[]} human readable problems
 */
export function findCssLeaks(css, knownScopeIds) {
  const problems = [];
  const root = postcss.parse(css);

  root.walk((node) => {
    if (node.type === 'atrule') {
      const name = node.name.toLowerCase();
      if (KEYFRAMES_AT_RULE.test(name)) {
        const scoped = [...knownScopeIds].some((id) => node.params.endsWith(`-${id}`));
        if (!scoped && !ALLOWED_GLOBAL_KEYFRAMES.has(node.params)) {
          problems.push(`global @keyframes "${node.params}" (declare it in a scoped block)`);
        }
      } else if (!GROUPING_AT_RULES.has(name)) {
        problems.push(`global at-rule "@${node.name} ${node.params}"`);
      }
      return;
    }

    if (node.type !== 'rule') return;
    if (node.parent?.type === 'atrule' && KEYFRAMES_AT_RULE.test(node.parent.name.toLowerCase())) return;

    for (const selector of node.selectors) {
      if (LITERAL_VUE_PSEUDOS.test(selector)) {
        problems.push(`literal Vue pseudo selector "${selector}" (only valid inside a scoped block)`);
      } else if (!isAnchoredSelector(selector, knownScopeIds)) {
        problems.push(`unanchored selector "${selector}"`);
      }
    }
  });

  return problems;
}

/**
 * Verifies a built bundle against the SFCs it was built from.
 *
 * @param {{
 *   bundleSource: string,
 *   sfcs: { file: string, scopeId: string, unscopedBlocks: number }[],
 *   requireAllSfcs?: boolean,
 * }} input - `requireAllSfcs: false` for partial bundles (e.g. a split /shared entry) that
 *   only contain some components: they are checked for leaks, not for completeness.
 * @returns {string[]} errors; empty when the bundle is clean
 */
export function verifyBundle({ bundleSource, sfcs, requireAllSfcs = true }) {
  const errors = [];
  const cssBlocks = extractInjectedCss(bundleSource);
  const css = cssBlocks.join('\n');
  const knownScopeIds = new Set(sfcs.map((sfc) => sfc.scopeId));
  const componentScopeIds = new Set([...bundleSource.matchAll(COMPONENT_SCOPE_ID)].map((match) => match[1]));

  if (requireAllSfcs && cssBlocks.length === 0) errors.push('the bundle injects no CSS at all');

  for (const sfc of requireAllSfcs ? sfcs : []) {
    if (sfc.unscopedBlocks > 0) {
      errors.push(`${sfc.file}: <style> without "scoped" - every style block must be scoped`);
    }
    if (!componentScopeIds.has(sfc.scopeId)) {
      errors.push(
        `${sfc.file}: scope id data-v-${sfc.scopeId} not found in the bundle - the plugin-vue id formula changed, update computeScopeId()`,
      );
    } else if (!css.includes(`data-v-${sfc.scopeId}`)) {
      errors.push(`${sfc.file}: its <style> block contributed no CSS (dropped by rollup-plugin-styler? see issue #85)`);
    }
  }

  cssBlocks.forEach((block, index) => {
    try {
      findCssLeaks(block, knownScopeIds).forEach((problem) => errors.push(`stylesheet #${index}: ${problem}`));
    } catch (error) {
      errors.push(`stylesheet #${index}: not parseable as CSS (${error.message})`);
    }
  });

  for (const { pattern, label } of FORBIDDEN_SCSS_PATTERNS) {
    if (pattern.test(css)) errors.push(`${label} found in the bundled CSS`);
  }

  return errors;
}
