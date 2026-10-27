/**
 * URL safety helpers.
 *
 * Collection names, primary keys and URLs handled by this extension partly come from
 * item data that any editor can write (an M2A junction row's `collection` value is not
 * validated by Directus unless the related item is nested in the same payload, pasted
 * blocks come from the clipboard, usage data comes from the companion API). These
 * helpers make sure such values can never change the structure of a request path or
 * open a non-http(s) URL.
 */

import { logWarn } from './logger-wrapper';

/** Protocols that may be opened in a new browser tab. */
export const NAVIGATION_PROTOCOLS: readonly string[] = ['http:', 'https:'];

/** Protocols a link inside sanitized rich text may use. */
export const RICH_TEXT_LINK_PROTOCOLS: readonly string[] = ['http:', 'https:', 'mailto:'];

/** Base route of the Directus content module (the app is served below /admin). */
const ADMIN_CONTENT_ROUTE = '/admin/content';

/** Window features for every tab this extension opens: no window.opener, no referrer. */
const NEW_TAB_TARGET = '_blank';
const NEW_TAB_FEATURES = 'noopener,noreferrer';

/**
 * Path segments that must never be sent: the WHATWG URL parser removes "." and ".."
 * segments (even percent-encoded as "%2e"), and an empty segment collapses the path.
 */
const FORBIDDEN_PATH_SEGMENTS: ReadonlySet<string> = new Set(['', '.', '..']);

export type PathSegment = string | number;

/**
 * Thrown when a value cannot be used as a URL path segment.
 */
export class UnsafePathSegmentError extends Error {
  constructor(segment: unknown) {
    super(`Refusing to use ${JSON.stringify(String(segment))} as a URL path segment`);
    this.name = 'UnsafePathSegmentError';
  }
}

/**
 * Percent-encode a single URL path segment.
 * Mirrors the Directus app, which encodes primary keys with encodeURIComponent
 * (app/src/utils/get-route.ts, app/src/composables/use-item.ts), and additionally
 * rejects dot segments, empty values and null/undefined.
 *
 * @throws UnsafePathSegmentError for '', '.', '..', null and undefined
 */
export function encodePathSegment(segment: PathSegment | null | undefined): string {
  if (segment === null || segment === undefined) {
    throw new UnsafePathSegmentError(segment);
  }

  const value = String(segment);

  if (FORBIDDEN_PATH_SEGMENTS.has(value)) {
    throw new UnsafePathSegmentError(value);
  }

  return encodeURIComponent(value);
}

/**
 * Tagged template that percent-encodes every interpolated value as one path segment:
 * encodedPath`/items/${collection}/${id}`. Static template text is kept as written.
 *
 * @throws UnsafePathSegmentError when an interpolated value is not a safe segment
 */
export function encodedPath(
  literals: TemplateStringsArray,
  ...segments: Array<PathSegment | null | undefined>
): string {
  return literals.reduce(
    (path, literal, index) =>
      index < segments.length ? path + literal + encodePathSegment(segments[index]) : path + literal,
    '',
  );
}

/**
 * Admin app URL of an item, or null when collection or key cannot form a safe path.
 */
export function getAdminItemUrl(
  collection: string | null | undefined,
  primaryKey: PathSegment | null | undefined,
): string | null {
  try {
    return `${ADMIN_CONTENT_ROUTE}/${encodePathSegment(collection)}/${encodePathSegment(primaryKey)}`;
  } catch (error) {
    if (error instanceof UnsafePathSegmentError) return null;
    throw error;
  }
}

export interface UrlPolicyOptions {
  /** Only accept URLs on the origin the admin app is served from. */
  sameOriginOnly?: boolean;
}

/**
 * Resolve a (possibly relative) URL against the current page and check it against a
 * protocol allow-list. The WHATWG URL parser lower-cases the scheme and drops leading
 * spaces/control characters and inner tabs/newlines exactly like the browser does when it
 * follows the URL, so obfuscations such as "JavaScript:", " javascript:" or
 * "java\tscript:" are caught (HTML entities are already decoded by the HTML parser).
 *
 * @returns the resolved URL, or null when the value is not an allowed URL
 */
export function resolveAllowedUrl(
  value: unknown,
  allowedProtocols: readonly string[],
  options: UrlPolicyOptions = {},
): URL | null {
  if (typeof value !== 'string' || value.trim() === '') return null;

  let url: URL;
  try {
    url = new URL(value, window.location.href);
  } catch {
    return null;
  }

  if (!allowedProtocols.includes(url.protocol)) return null;
  if (options.sameOriginOnly && url.origin !== window.location.origin) return null;

  return url;
}

/**
 * Whether a value is an http(s) URL on the current origin (relative URLs included).
 */
export function isSameOriginUrl(value: unknown): value is string {
  return resolveAllowedUrl(value, NAVIGATION_PROTOCOLS, { sameOriginOnly: true }) !== null;
}

/**
 * Open an http(s) URL in a new tab without giving it access to window.opener.
 *
 * @returns false when the URL was refused
 */
export function openUrlInNewTab(value: unknown, options: UrlPolicyOptions = {}): boolean {
  const url = resolveAllowedUrl(value, NAVIGATION_PROTOCOLS, options);

  if (!url) {
    logWarn('Refused to open a URL that is not an allowed http(s) URL', { url: String(value) });
    return false;
  }

  window.open(url.href, NEW_TAB_TARGET, NEW_TAB_FEATURES);
  return true;
}
