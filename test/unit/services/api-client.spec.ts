import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/utils/logger-wrapper', () => ({
  logDebug: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn()
}));

import { createApiClient } from '@/services/api-client';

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

describe('DirectusApiClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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

    // A failed /detail call silently falls back to the native endpoint, whose items carry
    // no usage fields. That must be "unknown", never "used nowhere".
    it('returns null instead of zero usage when the detail call fell back to the native API', async () => {
      const api = createApi(baseRoutes(), {
        [`/expandable-blocks-api/${COLLECTION}/detail`]: () => { throw httpError(429); }
      });
      const client = createApiClient(api as any);

      const usage = await client.getItemUsage(COLLECTION, 1);

      expect(usage).toBeNull();
    });
  });
});
