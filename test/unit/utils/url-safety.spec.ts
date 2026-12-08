import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  encodePathSegment,
  encodedPath,
  getAdminItemUrl,
  isSameOriginUrl,
  NAVIGATION_PROTOCOLS,
  openUrlInNewTab,
  resolveAllowedUrl,
  RICH_TEXT_LINK_PROTOCOLS,
  UnsafePathSegmentError,
} from '@/utils/url-safety';

vi.mock('@/utils/logger-wrapper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/logger-wrapper')>()),
  logWarn: vi.fn(),
}));

describe('url-safety', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('encodePathSegment', () => {
    it.each([
      ['pages', 'pages'],
      [42, '42'],
      ['a/b', 'a%2Fb'],
      ['../x', '..%2Fx'],
      ['1?x=y', '1%3Fx%3Dy'],
      ['#frag', '%23frag'],
      ['%2e%2e', '%252e%252e'],
      ['ä b', '%C3%A4%20b'],
    ])('encodes %j as %j', (segment, expected) => {
      expect(encodePathSegment(segment)).toBe(expected);
    });

    it.each(['', '.', '..', null, undefined])('rejects %j', (segment) => {
      expect(() => encodePathSegment(segment)).toThrow(UnsafePathSegmentError);
    });
  });

  describe('encodedPath', () => {
    it('encodes every interpolated value and keeps the static text', () => {
      expect(encodedPath`/items/${'a/b'}/${'1?x=y'}`).toBe('/items/a%2Fb/1%3Fx%3Dy');
      expect(encodedPath`/expandable-blocks-api/${'../users'}/search`).toBe(
        '/expandable-blocks-api/..%2Fusers/search',
      );
    });

    it('cannot produce a path the URL parser would normalise to another endpoint', () => {
      const path = encodedPath`/items/${'../users'}/${'5'}`;
      expect(new URL(path, 'https://cms.example').pathname).toBe('/items/..%2Fusers/5');
    });

    it('throws for dot segments', () => {
      expect(() => encodedPath`/items/${'..'}/${'users'}`).toThrow(UnsafePathSegmentError);
    });
  });

  describe('getAdminItemUrl', () => {
    it('builds an encoded admin item route', () => {
      expect(getAdminItemUrl('pages', 'a/b?c#d')).toBe('/admin/content/pages/a%2Fb%3Fc%23d');
    });

    it('returns null when a segment is unsafe', () => {
      expect(getAdminItemUrl('..', 1)).toBeNull();
      expect(getAdminItemUrl('pages', undefined)).toBeNull();
    });
  });

  describe('resolveAllowedUrl', () => {
    it.each([
      'https://example.com/page',
      'http://example.com/',
      '/admin/content/pages/1',
      'relative/path',
      '//cdn.example.com/file.pdf',
    ])('accepts the http(s) URL %j', (value) => {
      expect(resolveAllowedUrl(value, NAVIGATION_PROTOCOLS)).not.toBeNull();
    });

    it.each([
      'javascript:alert(1)',
      'JavaScript:alert(1)',
      ' javascript:alert(1)',
      'java\tscript:alert(1)',
      'vbscript:msgbox(1)',
      'data:text/html,<script>alert(1)</script>',
      'DATA:text/html,x',
      'mailto:team@example.com',
      '',
      '   ',
      undefined,
      42,
    ])('refuses %j for navigation', (value) => {
      expect(resolveAllowedUrl(value, NAVIGATION_PROTOCOLS)).toBeNull();
    });

    it('accepts mailto only for rich-text links', () => {
      expect(resolveAllowedUrl('mailto:team@example.com', RICH_TEXT_LINK_PROTOCOLS)).not.toBeNull();
    });

    it('refuses other origins when sameOriginOnly is set', () => {
      expect(resolveAllowedUrl('https://evil.example/login', NAVIGATION_PROTOCOLS, { sameOriginOnly: true })).toBeNull();
      expect(resolveAllowedUrl('//evil.example/login', NAVIGATION_PROTOCOLS, { sameOriginOnly: true })).toBeNull();
      expect(resolveAllowedUrl('/admin/content/pages/1', NAVIGATION_PROTOCOLS, { sameOriginOnly: true })?.origin).toBe(
        window.location.origin,
      );
    });
  });

  describe('isSameOriginUrl', () => {
    it('is true for relative and same-origin URLs only', () => {
      expect(isSameOriginUrl('/assets/abc')).toBe(true);
      expect(isSameOriginUrl(`${window.location.origin}/assets/abc`)).toBe(true);
      expect(isSameOriginUrl('https://evil.example/file.pdf')).toBe(false);
      expect(isSameOriginUrl('javascript:alert(1)')).toBe(false);
    });
  });

  describe('openUrlInNewTab', () => {
    it('opens allowed URLs without opener and referrer', () => {
      const open = vi.spyOn(window, 'open').mockImplementation(() => null);

      expect(openUrlInNewTab('/admin/content/pages/1')).toBe(true);
      expect(open).toHaveBeenCalledWith(
        `${window.location.origin}/admin/content/pages/1`,
        '_blank',
        'noopener,noreferrer',
      );
    });

    it('refuses non-http(s) URLs', () => {
      const open = vi.spyOn(window, 'open').mockImplementation(() => null);

      expect(openUrlInNewTab('javascript:alert(1)')).toBe(false);
      expect(open).not.toHaveBeenCalled();
    });

    it('refuses other origins when sameOriginOnly is set', () => {
      const open = vi.spyOn(window, 'open').mockImplementation(() => null);

      expect(openUrlInNewTab('https://evil.example/login', { sameOriginOnly: true })).toBe(false);
      expect(open).not.toHaveBeenCalled();
    });
  });
});
