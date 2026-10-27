/**
 * Helpers for displaying untrusted rich-text (HTML) field values.
 *
 * Any editor can store arbitrary HTML in a WYSIWYG field (Directus stores the value as
 * is, and the REST API accepts any string), so field values are untrusted. Two rules:
 *
 * 1. Untrusted markup is only parsed into an inert document (DOMParser). Assigning it
 *    to innerHTML of an element created in the live document starts image loads and
 *    fires inline event handlers, even when the element is never attached.
 * 2. Markup that is rendered with v-html goes through DOMPurify with a strict
 *    allow-list (sanitizeRichTextHtml).
 *
 * Why DOMPurify (dompurify on npm) instead of a hand-written filter: it is the sanitizer
 * the Directus app itself uses (app/src/utils/md.ts and
 * app/src/interfaces/input-block-editor/sanitize.ts in Directus 11 and 12), it is
 * actively maintained, and it handles mutation XSS, namespace confusion and DOM
 * clobbering, which a block-list cannot keep up with. App extensions cannot import the
 * app's internal copy, so the extension bundles its own.
 */

import DOMPurify from 'dompurify';
import type { Config, DOMPurify as DOMPurifyInstance, UponSanitizeAttributeHookEvent } from 'dompurify';
import { resolveAllowedUrl, RICH_TEXT_LINK_PROTOCOLS } from './url-safety';

/** Elements a rich-text preview may contain; any other element is dropped (its text is kept). */
const RICH_TEXT_ALLOWED_TAGS: readonly string[] = [
  'a', 'abbr', 'b', 'blockquote', 'br', 'caption', 'code', 'col', 'colgroup', 'dd', 'del', 'div',
  'dl', 'dt', 'em', 'figcaption', 'figure', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'i', 'img',
  'ins', 'kbd', 'li', 'mark', 'ol', 'p', 'pre', 'q', 's', 'small', 'span', 'strike', 'strong',
  'sub', 'sup', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'u', 'ul',
];

/**
 * Attributes a rich-text preview may keep. Deliberately missing: style and class (no
 * visual escape from the popover such as position:fixed overlays or app classes),
 * id and name (DOM clobbering), srcset and sizes (unchecked URL lists), target and rel
 * (set by the sanitizer itself) and every event handler.
 */
const RICH_TEXT_ALLOWED_ATTRIBUTES: readonly string[] = [
  'alt', 'colspan', 'dir', 'height', 'href', 'lang', 'reversed', 'rowspan', 'scope', 'src', 'start',
  'title', 'width',
];

/** Attributes whose value is a URL and must pass the protocol allow-list. */
const URL_ATTRIBUTES: ReadonlySet<string> = new Set(['href', 'src']);

/** Sanitized links always open in a new tab without access to window.opener. */
const LINK_TARGET = '_blank';
const LINK_REL = 'noopener noreferrer';

/** Elements whose text content is code or markup, not visible text. */
const NON_TEXT_ELEMENTS_SELECTOR = 'script, style, template, noscript';

const SANITIZE_CONFIG: Config = {
  ALLOWED_TAGS: [...RICH_TEXT_ALLOWED_TAGS],
  ALLOWED_ATTR: [...RICH_TEXT_ALLOWED_ATTRIBUTES],
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
};

let purifier: DOMPurifyInstance | null = null;

/**
 * Dedicated DOMPurify instance, so the hooks below never leak into other users of the
 * library and are registered exactly once.
 */
function getPurifier(): DOMPurifyInstance {
  if (purifier) return purifier;

  const instance = DOMPurify(window);

  instance.addHook('uponSanitizeAttribute', (_node: Element, hookEvent: UponSanitizeAttributeHookEvent) => {
    if (
      URL_ATTRIBUTES.has(hookEvent.attrName) &&
      resolveAllowedUrl(hookEvent.attrValue, RICH_TEXT_LINK_PROTOCOLS) === null
    ) {
      hookEvent.keepAttr = false;
    }
  });

  instance.addHook('afterSanitizeAttributes', (node: Element) => {
    if (node.nodeName === 'A' && node.hasAttribute('href')) {
      node.setAttribute('target', LINK_TARGET);
      node.setAttribute('rel', LINK_REL);
    }
  });

  purifier = instance;
  return instance;
}

/**
 * Escape text so it can be rendered with v-html as plain text.
 */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Parse untrusted markup into an inert document: no script runs, no resource loads.
 */
function parseInert(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

/**
 * Visible text of an untrusted HTML string, parsed without side effects.
 */
export function htmlToPlainText(html: string): string {
  const body = parseInert(html).body;
  body.querySelectorAll(NON_TEXT_ELEMENTS_SELECTOR).forEach((element) => element.remove());
  return body.textContent ?? '';
}

/**
 * Sanitize untrusted rich text for rendering with v-html.
 */
export function sanitizeRichTextHtml(html: string): string {
  const instance = getPurifier();

  // DOMPurify returns its input unchanged when the browser cannot run it: show the markup as text.
  if (!instance.isSupported) {
    return escapeHtml(html);
  }

  return instance.sanitize(html, SANITIZE_CONFIG);
}
