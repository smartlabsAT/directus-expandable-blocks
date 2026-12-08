import { vi } from 'vitest';

/**
 * Fake Directus API for request-budget tests.
 *
 * Records every request and simulates the in-memory rate limiter of the
 * expandable-blocks-api extension (src/middleware/rate-limit.ts: 100 requests
 * per 60 s per IP, applied to every route of that extension incl. /health).
 */

export const PARENT_COLLECTION = 'pages';
export const PARENT_FIELD = 'content_blocks';
export const PARENT_ID = 1;
export const JUNCTION_COLLECTION = `${PARENT_COLLECTION}_${PARENT_FIELD}`;
export const EXTENSION_PREFIX = '/expandable-blocks-api/';
/** Limit of the expandable-blocks-api limiter (requests per window per IP). */
export const EXTENSION_LIMITER_LIMIT = 100;
export const HTTP_OK = 200;
export const HTTP_NOT_FOUND = 404;
export const HTTP_TOO_MANY_REQUESTS = 429;

export interface RecordedRequest {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  url: string;
  body?: any;
  config?: any;
  status: number;
}

export interface UsageLocationFixture {
  id: number | string;
  collection: string;
  field?: string;
  /** Key of the junction row that links the item there (expandable-blocks-api sends it) */
  junction_id?: number | string;
}

export interface FakeJunctionRow {
  id: number;
  collection: string;
  item: { id: number; title: string } | null;
  pages_id: number;
  sort: number;
}

export interface FakeUsageApiOptions {
  junctionRows?: FakeJunctionRow[];
  /** Usage per `${collection}:${id}`; default = used once on the current page only. */
  usageByKey?: Record<string, UsageLocationFixture[]>;
  /** Simulated extension limiter; Infinity disables it. */
  limiterLimit?: number;
  /** Answer the next N /detail requests with HTTP 429 regardless of the limiter. */
  forced429Count?: number;
  /** Retry-After header (seconds) sent with forced 429 responses. */
  retryAfterSeconds?: number;
  /** Status of GET /expandable-blocks-api/health. */
  healthStatus?: typeof HTTP_OK | typeof HTTP_NOT_FOUND;
}

/** Builds `count` junction rows spread round-robin over `collections`. */
export function buildJunctionRows(count: number, collections: string[]): FakeJunctionRow[] {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    collection: collections[index % collections.length],
    item: { id: index + 1, title: `Block ${index + 1}` },
    pages_id: PARENT_ID,
    sort: index + 1
  }));
}

function httpError(status: number, headers: Record<string, string> = {}): Error {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, headers, data: { error: 'fake' } }
  });
}

export function createFakeUsageApi(options: FakeUsageApiOptions = {}) {
  const requests: RecordedRequest[] = [];
  const limit = options.limiterLimit ?? EXTENSION_LIMITER_LIMIT;
  let limiterCount = 0;
  let forced429 = options.forced429Count ?? 0;

  /** Mirrors rate-limit.ts: only admitted requests are counted. */
  function admit(url: string): boolean {
    if (!url.startsWith(EXTENSION_PREFIX)) return true;
    if (limiterCount >= limit) return false;
    limiterCount++;
    return true;
  }

  function usageFor(collection: string, id: string | number): UsageLocationFixture[] {
    return options.usageByKey?.[`${collection}:${id}`]
      ?? [{ id: PARENT_ID, collection: PARENT_COLLECTION, field: 'content' }];
  }

  const get = vi.fn(async (url: string, config?: any) => {
    if (!admit(url)) {
      requests.push({ method: 'GET', url, config, status: HTTP_TOO_MANY_REQUESTS });
      throw httpError(HTTP_TOO_MANY_REQUESTS);
    }
    if (url === `${EXTENSION_PREFIX}health`) {
      const status = options.healthStatus ?? HTTP_OK;
      requests.push({ method: 'GET', url, config, status });
      if (status === HTTP_NOT_FOUND && !config?.validateStatus?.(HTTP_NOT_FOUND)) {
        throw httpError(HTTP_NOT_FOUND);
      }
      return { status, statusText: '', data: { status: 'ok' } };
    }
    requests.push({ method: 'GET', url, config, status: HTTP_OK });
    if (url === `/items/${JUNCTION_COLLECTION}`) {
      return { status: HTTP_OK, statusText: '', data: { data: options.junctionRows ?? [] } };
    }
    if (url === '/users/me') {
      return { status: HTTP_OK, statusText: '', data: { data: { id: 'u1', role: { id: 'r1', name: 'Administrator' } } } };
    }
    if (url.startsWith('/items/')) {
      // Native fallback: rows WITHOUT usage_locations / usage_summary.
      const ids: Array<string | number> = config?.params?.filter?.id?._in ?? [];
      return { status: HTTP_OK, statusText: '', data: { data: ids.map((id) => ({ id })) } };
    }
    return { status: HTTP_OK, statusText: '', data: { data: [] } };
  });

  const post = vi.fn(async (url: string, body?: any, config?: any) => {
    if (!admit(url)) {
      requests.push({ method: 'POST', url, body, config, status: HTTP_TOO_MANY_REQUESTS });
      throw httpError(HTTP_TOO_MANY_REQUESTS);
    }
    const match = /^\/expandable-blocks-api\/([^/]+)\/detail$/.exec(url);
    if (match && forced429 > 0) {
      forced429--;
      requests.push({ method: 'POST', url, body, config, status: HTTP_TOO_MANY_REQUESTS });
      const headers: Record<string, string> = options.retryAfterSeconds !== undefined
        ? { 'retry-after': String(options.retryAfterSeconds) }
        : {};
      throw httpError(HTTP_TOO_MANY_REQUESTS, headers);
    }
    requests.push({ method: 'POST', url, body, config, status: HTTP_OK });
    if (match) {
      const collection = decodeURIComponent(match[1]);
      const ids: Array<string | number> = body?.ids ?? [];
      return {
        status: HTTP_OK,
        statusText: '',
        data: {
          data: ids.map((id) => {
            const locations = usageFor(collection, id);
            return {
              id,
              usage_locations: locations,
              usage_summary: { total_count: locations.length, by_collection: {}, by_status: {} }
            };
          })
        }
      };
    }
    return { status: HTTP_OK, statusText: '', data: { data: {} } };
  });

  const patch = vi.fn(async (url: string, body?: any) => {
    requests.push({ method: 'PATCH', url, body, status: HTTP_OK });
    return { status: HTTP_OK, statusText: '', data: { data: {} } };
  });
  const del = vi.fn(async (url: string) => {
    requests.push({ method: 'DELETE', url, status: HTTP_OK });
    return { status: HTTP_OK, statusText: '', data: {} };
  });
  const request = vi.fn(async () => ({ status: HTTP_OK, statusText: '', data: {} }));

  const isDetail = (r: RecordedRequest) => r.method === 'POST' && /\/detail$/.test(r.url);

  return {
    api: { get, post, patch, delete: del, request },
    requests,
    detailPosts: () => requests.filter(isDetail),
    healthGets: () => requests.filter((r) => r.method === 'GET' && r.url === `${EXTENSION_PREFIX}health`),
    extensionRequests: () => requests.filter((r) => r.url.startsWith(EXTENSION_PREFIX)),
    tooManyRequests: () => requests.filter((r) => r.status === HTTP_TOO_MANY_REQUESTS),
    nativeContentGets: () => requests.filter((r) => r.method === 'GET' && r.url.startsWith('/items/') && r.url !== `/items/${JUNCTION_COLLECTION}`),
    resetLimiter: () => { limiterCount = 0; }
  };
}
