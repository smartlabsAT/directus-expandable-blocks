/**
 * Minimal stand-ins for the browser bundle produced by `directus-extension build`.
 *
 * They reproduce the two shapes the CSS guard relies on: the module-level
 * rollup-plugin-styler injector (a function that creates a <style> element and is called
 * with the compiled CSS as a string literal) and the `__scopeId` attached to every
 * component with a scoped style block.
 */

export const SCOPE_A = 'aaaaaaaa';
export const SCOPE_B = 'bbbbbbbb';

/** Minified injector as emitted by rollup-plugin-styler (outer function + nested helper). */
const INJECTOR =
  'function Ra(e,t){if(e&&"undefined"!=typeof document){var n,a=document.getElementsByTagName("head")[0];' +
  'function r(){var e=document.createElement("style");return a.insertAdjacentElement("beforeend",e),e}' +
  'n=r(),n.appendChild(document.createTextNode(e))}}' +
  // An unrelated nested function that reuses the helper name `r` must not be mistaken for the injector.
  'function Sym(){function r(x){return x}return r("iterator")}';

function component(name: string, scopeId: string): string {
  return `const ${name}=Object.assign({},[["__scopeId","data-v-${scopeId}"]]);`;
}

/** Builds a bundle that injects the given stylesheets (single- and double-quoted like real output). */
export function makeBundle(stylesheets: string[], scopeIds: string[] = [SCOPE_A, SCOPE_B]): string {
  const injections = stylesheets
    .map((css, index) => (index % 2 === 0 ? `Ra(${JSON.stringify(css)},{});` : `Ra('${css.replace(/'/g, "\\'")}');`))
    .join('');
  return INJECTOR + scopeIds.map((id, index) => component(`C${index}`, id)).join('') + injections;
}

/** Fully scoped output of two SFCs - must pass. */
export const CLEAN_BUNDLE = makeBundle([
  `.block-item[data-v-${SCOPE_A}]{color:red}` +
    `.block-item.expanded[data-v-${SCOPE_A}] .v-form.grid{gap:10px}` +
    `.header-bar ~ .drawer-collection-body[data-v-${SCOPE_A}]{--x:1px}` +
    `@media (prefers-color-scheme: dark){.block-item[data-v-${SCOPE_A}]{color:blue}}` +
    `@keyframes pulse-${SCOPE_A}{0%,100%{opacity:1}50%{opacity:.8}}`,
  `:where(.v-divider[data-v-${SCOPE_B}]){margin:4px 0}` + `.eb-status-menu .status-dot{width:8px}`,
]);

/** Former global rules: every selector here leaked into the whole admin app. */
export const GLOBAL_LEAK_BUNDLE = makeBundle([
  `.block-item[data-v-${SCOPE_A}]{color:red}`,
  `.v-menu-content{max-height:none!important}.close-outline{background:red!important}` +
    `.expandable-blocks .ok{color:red}.status-dot[data-v-${SCOPE_B}] ~ .core-sibling{color:red}`,
]);

/** A Vue pseudo selector that reached the bundle verbatim. */
export const LITERAL_DEEP_BUNDLE = makeBundle([
  `.block-item[data-v-${SCOPE_A}]{color:red}`,
  `.block-content :deep(.v-form){opacity:.8}.status-dot[data-v-${SCOPE_B}]{color:red}`,
]);

/** Unscoped keyframes and a global at-rule. */
export const GLOBAL_AT_RULE_BUNDLE = makeBundle([
  `.a[data-v-${SCOPE_A}]{animation:pulse 2s}@keyframes pulse{0%{opacity:1}}`,
  `@font-face{font-family:x;src:url(x.woff2)}.b[data-v-${SCOPE_B}]{color:red}`,
]);

/** The stylesheet of SCOPE_B was dropped by the bundler (issue #85). */
export const DROPPED_BLOCK_BUNDLE = makeBundle([`.block-item[data-v-${SCOPE_A}]{color:red}`]);

/** SCSS that was never compiled. */
export const UNCOMPILED_SCSS_BUNDLE = makeBundle([
  `.a[data-v-${SCOPE_A}]{padding:$spacing-sm}`,
  `@use '../styles/tokens' as *;.b[data-v-${SCOPE_B}]{color:red}`,
]);

/** Styled SFCs that produced the bundles above. */
export const SFCS = [
  { file: 'src/components/A.vue', scopeId: SCOPE_A, unscopedBlocks: 0 },
  { file: 'src/components/B.vue', scopeId: SCOPE_B, unscopedBlocks: 0 },
];
