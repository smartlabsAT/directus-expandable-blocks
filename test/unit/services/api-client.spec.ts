import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/utils/logger-wrapper', () => ({
  logDebug: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn()
}));

import { createApiClient } from '@/services/api-client';
import { USAGE_RETRY_DEFAULT_DELAY_MS } from '@/services/usage-service';
import { logError } from '@/utils/logger-wrapper';

const COLLECTION = 'content_block';
const TRANSLATIONS = `${COLLECTION}_translations`;

type Handler = (url: string, payload?: any) => any;

function httpError(status: number) {
  return Object.assign(new Error(`Request failed with status code ${status}`), { response: { status } });
}

/**
 * Minimal axios-like Directus API: GET routes by exact URL, unknown routes reject with 404.
 */
function createApi(routes: Record<string, Handler>, postRoutes: Record<string, Handler> = {}) {
  const resolve = (table: Record<string, Handler>, url: string, payload?: any) => {
    const handler = table[url];
    if (!handler) return Promise.reject(httpError(404));
    try {
      return Promise.resolve(handler(url, payload));
    } catch (error) {
      return Promise.reject(error);
    }
  };
  return {
    get: vi.fn((url: string) => resolve(routes, url)),
    post: vi.fn((url: string, payload?: any) => resolve(postRoutes, url, payload)),
    patch: vi.fn(),
    delete: vi.fn(),
    request: vi.fn()
  };
}

const ok = (data: any) => () => ({ status: 200, data: { data } });

function baseRoutes(overrides: Record<string, Handler> = {}): Record<string, Handler> {
  return {
    '/expandable-blocks-api/health': () => ({ status: 200, data: { status: 'ok' } }),
    '/server/info': () => ({ status: 200, data: { data: {} } }),
    [`/fields/${COLLECTION}`]: ok([{ field: 'id', type: 'integer' }, { field: 'title', type: 'string' }]),
    '/relations': ok([]),
    [`/collections/${COLLECTION}`]: ok({ collection: COLLECTION, meta: { display_template: null } }),
    [`/fields/${TRANSLATIONS}`]: () => { throw httpError(403); },
    [`/items/${COLLECTION}`]: ok([{ id: 1, title: 'Native' }]),
    ...overrides
  };
}

const translationsRelation = { collection: TRANSLATIONS, field: `${COLLECTION}_id`, related_collection: COLLECTION };
const translationFields = [
  { field: 'id', type: 'integer' },
  { field: `${COLLECTION}_id`, type: 'integer' },
  { field: 'languages_code', type: 'string' },
  { field: 'title', type: 'string' }
];

describe('DirectusApiClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('getCollectionMetadata (noise probes)', () => {
    it('does not call endpoints that do not exist or that the user cannot read', async () => {
      const api = createApi(baseRoutes());
      const client = createApiClient(api as any);

      const metadata = await client.getCollectionMetadata(COLLECTION);

      const requested = api.get.mock.calls.map(([url]) => url);
      expect(requested).not.toContain(`/expandable-blocks-api/${COLLECTION}/metadata`);
      expect(requested).not.toContain(`/fields/${TRANSLATIONS}`);
      expect(metadata.translations).toBeUndefined();
      expect(logError).not.toHaveBeenCalled();
    });

    it('detects translations through the readable translations relation', async () => {
      const api = createApi(baseRoutes({
        '/relations': ok([translationsRelation]),
        [`/fields/${TRANSLATIONS}`]: ok(translationFields)
      }));
      const client = createApiClient(api as any);

      const metadata = await client.getCollectionMetadata(COLLECTION);

      expect(metadata.translations).toEqual({
        translationsCollection: TRANSLATIONS,
        languageField: 'languages_code',
        translatableFields: ['title'],
        languageCodeField: 'languages_code'
      });
    });

    it('stays quiet when the optional translations probe fails', async () => {
      const api = createApi(baseRoutes({ '/relations': ok([translationsRelation]) }));
      const client = createApiClient(api as any);

      const metadata = await client.getCollectionMetadata(COLLECTION);

      expect(api.get).toHaveBeenCalledWith(`/fields/${TRANSLATIONS}`);
      expect(metadata.collection).toBe(COLLECTION);
      expect(logError).not.toHaveBeenCalled();
    });
  });

  describe('searchItems', () => {
    it('searches through the native items endpoint (the API has no search route)', async () => {
      const api = createApi(baseRoutes());
      const client = createApiClient(api as any);

      const result = await client.searchItems(COLLECTION, { search: 'hello', limit: 10 });

      expect(api.post).not.toHaveBeenCalled();
      expect(api.get).toHaveBeenCalledWith(`/items/${COLLECTION}`, expect.objectContaining({
        params: expect.objectContaining({ search: 'hello' })
      }));
      expect(result.data).toEqual([{ id: 1, title: 'Native' }]);
    });
  });

  describe('getItemUsage', () => {
    it('returns the usage reported by the expandable-blocks-api detail endpoint', async () => {
      const usageLocations = [{ collection: 'pages', id: 5, field: 'content' }];
      const api = createApi(baseRoutes(), {
        [`/expandable-blocks-api/${COLLECTION}/detail`]: ok([
          { id: 1, usage_locations: usageLocations, usage_summary: { total_count: 1 } }
        ])
      });
      const client = createApiClient(api as any);

      const usage = await client.getItemUsage(COLLECTION, 1);

      expect(usage).toMatchObject({ total_count: 1, locations: usageLocations });
    });

    // A rate-limited /detail call is retried once and then reported as "unknown" (null) -
    // never as "used nowhere", and without a native fallback request.
    it('returns null instead of zero usage when the detail endpoint stays rate-limited', async () => {
      vi.useFakeTimers();
      try {
        const api = createApi(baseRoutes(), {
          [`/expandable-blocks-api/${COLLECTION}/detail`]: () => { throw httpError(429); }
        });
        const client = createApiClient(api as any);

        const pending = client.getItemUsage(COLLECTION, 1);
        await vi.advanceTimersByTimeAsync(USAGE_RETRY_DEFAULT_DELAY_MS);

        expect(await pending).toBeNull();
        expect(api.post).toHaveBeenCalledTimes(2);
        expect(api.get).not.toHaveBeenCalledWith(`/items/${COLLECTION}`, expect.anything());
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
