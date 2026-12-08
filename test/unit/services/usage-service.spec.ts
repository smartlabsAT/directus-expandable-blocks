import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  UsageService,
  getUsageService,
  usageKey,
  USAGE_BATCH_MAX_IDS,
  USAGE_CACHE_MAX_ENTRIES,
  USAGE_CACHE_TTL_MS,
  USAGE_FAILURE_TTL_MS,
  USAGE_MAX_CONCURRENT_REQUESTS,
  USAGE_RETRY_DEFAULT_DELAY_MS,
  USAGE_RETRY_MAX_DELAY_MS,
  type ItemRef,
  type ItemUsageEntry
} from '@/services/usage-service';
import { logWarn } from '@/utils/logger-wrapper';
import type { DirectusApiInstance } from '@/services/api-client.types';
import { createFakeUsageApi, HTTP_NOT_FOUND } from '../../helpers/fake-usage-api';

vi.mock('@/utils/logger-wrapper', async () =>
  (await import('../../mocks/logger-wrapper-mock')).createLoggerWrapperMock()
);

const BLOCK_COUNT = 99;
const COLLECTIONS = ['content_text', 'content_image', 'content_video'];
const LARGE_COLLECTION_SIZE = 250;
const MANY_COLLECTIONS = 10;
const ONE_HOUR_SECONDS = 3600;
const RETRY_AFTER_SECONDS = 1;
const MS_PER_SECOND = 1000;

function refs(count: number, collections: string[] = COLLECTIONS): ItemRef[] {
  return Array.from({ length: count }, (_, index) => ({
    collection: collections[index % collections.length],
    id: index + 1
  }));
}

function serviceFor(fake: ReturnType<typeof createFakeUsageApi>): UsageService {
  return getUsageService(fake.api as unknown as DirectusApiInstance);
}

describe('UsageService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('loads 99 items of 3 collections with one request per collection', async () => {
    const fake = createFakeUsageApi();

    const entries = await serviceFor(fake).fetchUsage(refs(BLOCK_COUNT));

    expect(fake.detailPosts()).toHaveLength(COLLECTIONS.length);
    expect(fake.healthGets()).toHaveLength(1);
    expect(fake.tooManyRequests()).toHaveLength(0);
    expect(fake.detailPosts().map((request) => request.body.ids.length)).toEqual([33, 33, 33]);
    // Only the primary key is requested - usage is computed server-side
    expect(fake.detailPosts().every((request) => request.body.fields.join() === 'id')).toBe(true);
    expect(entries.size).toBe(BLOCK_COUNT);
    expect([...entries.values()].every((entry) => entry.status === 'verified')).toBe(true);
  });

  it('chunks a large collection into requests of at most USAGE_BATCH_MAX_IDS ids', async () => {
    const fake = createFakeUsageApi();

    await serviceFor(fake).fetchUsage(refs(LARGE_COLLECTION_SIZE, ['content_text']));

    const sizes = fake.detailPosts().map((request) => request.body.ids.length);
    expect(sizes).toEqual([USAGE_BATCH_MAX_IDS, USAGE_BATCH_MAX_IDS, LARGE_COLLECTION_SIZE - 2 * USAGE_BATCH_MAX_IDS]);
  });

  it(`never has more than USAGE_MAX_CONCURRENT_REQUESTS (${USAGE_MAX_CONCURRENT_REQUESTS}) requests in flight`, async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const api = {
      get: vi.fn(async () => ({ status: 200, data: {} })),
      post: vi.fn(async (_url: string, body: { ids: number[] }) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight--;
        return { status: 200, data: { data: body.ids.map((id) => ({ id, usage_locations: [], usage_summary: { total_count: 0 } })) } };
      }),
      patch: vi.fn(),
      delete: vi.fn(),
      request: vi.fn()
    } as unknown as DirectusApiInstance;
    const collections = Array.from({ length: MANY_COLLECTIONS }, (_, index) => `collection_${index}`);

    const pending = new UsageService(api).fetchUsage(refs(MANY_COLLECTIONS, collections));
    await vi.runAllTimersAsync();
    await pending;

    expect(api.post).toHaveBeenCalledTimes(MANY_COLLECTIONS);
    expect(maxInFlight).toBe(USAGE_MAX_CONCURRENT_REQUESTS);
  });

  it('reuses cached usage within USAGE_CACHE_TTL_MS and requests it again afterwards', async () => {
    const fake = createFakeUsageApi();
    const service = serviceFor(fake);

    await service.fetchUsage(refs(BLOCK_COUNT));
    await service.fetchUsage(refs(BLOCK_COUNT));
    expect(fake.detailPosts()).toHaveLength(COLLECTIONS.length);

    await vi.advanceTimersByTimeAsync(USAGE_CACHE_TTL_MS + 1);
    await service.fetchUsage(refs(BLOCK_COUNT));
    expect(fake.detailPosts()).toHaveLength(2 * COLLECTIONS.length);
  });

  it('shares in-flight requests between concurrent callers; a forced lookup sends its own (G3 #1)', async () => {
    const fake = createFakeUsageApi();
    const service = serviceFor(fake);

    await Promise.all([
      service.fetchUsage(refs(BLOCK_COUNT)),
      service.fetchUsage(refs(BLOCK_COUNT)),
      service.fetchUsage(refs(BLOCK_COUNT), { force: true })
    ]);

    expect(fake.detailPosts()).toHaveLength(2 * COLLECTIONS.length);
  });

  describe('a forced lookup while an older request for the item is in flight (G3 #1)', () => {
    const item = { collection: 'content_text', id: 7 };
    const onPage = (id: number) => ({ id, collection: 'pages', field: 'content_blocks' });

    /** Each /detail answer is computed when the request is sent and arrives when the test releases it */
    function heldApi() {
      let usage = [onPage(1)];
      const held: Array<() => void> = [];
      const api = {
        get: vi.fn(async () => ({ status: 200, data: {} })),
        post: vi.fn(async (_url: string, body: { ids: number[] }) => {
          const answer = {
            status: 200,
            data: { data: body.ids.map((id) => ({ id, usage_locations: [...usage], usage_summary: { total_count: usage.length } })) }
          };
          await new Promise<void>((resolve) => held.push(resolve));
          return answer;
        }),
        patch: vi.fn(),
        delete: vi.fn(),
        request: vi.fn()
      } as unknown as DirectusApiInstance;
      return {
        api,
        setUsage: (next: ReturnType<typeof onPage>[]) => { usage = next; },
        release: async (index: number) => {
          held[index]();
          await vi.advanceTimersByTimeAsync(0);
        },
        sent: () => held.length
      };
    }

    const pageIdsOf = (entry: ItemUsageEntry | undefined) =>
      entry?.status === 'verified' ? entry.locations.map((location) => location.id) : null;

    it('sends its own request and answers with what the server says now', async () => {
      const held = heldApi();
      const service = new UsageService(held.api);
      const older = service.fetchUsage([item]);
      await vi.advanceTimersByTimeAsync(0);
      // Meanwhile the item was linked on page 2
      held.setUsage([onPage(1), onPage(2)]);

      const forced = service.fetchUsage([item], { force: true });
      await vi.advanceTimersByTimeAsync(0);
      expect(held.sent()).toBe(2);
      await held.release(0);
      await held.release(1);

      expect(pageIdsOf((await older).get(usageKey(item)))).toEqual([1]);
      expect(pageIdsOf((await forced).get(usageKey(item)))).toEqual([1, 2]);
    });

    it('keeps the newer answer in the cache when the older request answers last', async () => {
      const held = heldApi();
      const service = new UsageService(held.api);
      const older = service.fetchUsage([item]);
      await vi.advanceTimersByTimeAsync(0);
      held.setUsage([onPage(1), onPage(2)]);
      const forced = service.fetchUsage([item], { force: true });
      await vi.advanceTimersByTimeAsync(0);

      await held.release(1);
      await held.release(0);
      await Promise.all([older, forced]);

      const cached = service.fetchUsage([item]);
      await vi.advanceTimersByTimeAsync(0);
      expect(held.sent()).toBe(2);
      expect(pageIdsOf((await cached).get(usageKey(item)))).toEqual([1, 2]);
    });
  });

  it('bypasses the cache with force', async () => {
    const fake = createFakeUsageApi();
    const service = serviceFor(fake);
    const single = [{ collection: 'content_text', id: 1 }];

    await service.fetchUsage(single);
    await service.fetchUsage(single, { force: true });

    expect(fake.detailPosts()).toHaveLength(2);
  });

  it('retries once after HTTP 429 using the default back-off', async () => {
    const fake = createFakeUsageApi({ forced429Count: 1 });
    const single = [{ collection: 'content_text', id: 1 }];

    const pending = serviceFor(fake).fetchUsage(single);
    await vi.advanceTimersByTimeAsync(USAGE_RETRY_DEFAULT_DELAY_MS - 1);
    expect(fake.detailPosts()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    const entries = await pending;

    expect(fake.detailPosts()).toHaveLength(2);
    expect(entries.get('content_text:1')?.status).toBe('verified');
  });

  it('honours Retry-After', async () => {
    const fake = createFakeUsageApi({ forced429Count: 1, retryAfterSeconds: RETRY_AFTER_SECONDS });

    const pending = serviceFor(fake).fetchUsage([{ collection: 'content_text', id: 1 }]);
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_SECONDS * MS_PER_SECOND);
    await pending;

    expect(fake.detailPosts()).toHaveLength(2);
  });

  it('caps Retry-After at USAGE_RETRY_MAX_DELAY_MS', async () => {
    const fake = createFakeUsageApi({ forced429Count: 1, retryAfterSeconds: ONE_HOUR_SECONDS });

    const pending = serviceFor(fake).fetchUsage([{ collection: 'content_text', id: 1 }]);
    await vi.advanceTimersByTimeAsync(USAGE_RETRY_MAX_DELAY_MS);
    await pending;

    expect(fake.detailPosts()).toHaveLength(2);
  });

  it('reports "unverified" (never "unused") when the retry is rate-limited too, logs once per batch and does not fall back', async () => {
    const fake = createFakeUsageApi({ forced429Count: 2 });
    const service = serviceFor(fake);
    const single = [{ collection: 'content_text', id: 1 }];

    const pending = service.fetchUsage(single);
    await vi.advanceTimersByTimeAsync(USAGE_RETRY_DEFAULT_DELAY_MS);
    const entries = await pending;

    expect(entries.get('content_text:1')).toEqual({ status: 'unverified', reason: 'rate-limited' });
    expect(fake.detailPosts()).toHaveLength(2);
    expect(fake.nativeContentGets()).toHaveLength(0);
    expect(logWarn).toHaveBeenCalledTimes(1);

    // The failure is remembered: no new request within USAGE_FAILURE_TTL_MS ...
    await service.fetchUsage(single);
    expect(fake.detailPosts()).toHaveLength(2);

    // ... but retried after it
    await vi.advanceTimersByTimeAsync(USAGE_FAILURE_TTL_MS + 1);
    await service.fetchUsage(single);
    expect(fake.detailPosts()).toHaveLength(3);
  });

  it('sends no usage requests when the API extension is not installed', async () => {
    const fake = createFakeUsageApi({ healthStatus: HTTP_NOT_FOUND });
    const service = serviceFor(fake);

    const entries = await service.fetchUsage(refs(BLOCK_COUNT));
    await service.fetchUsage(refs(BLOCK_COUNT), { force: true });

    expect(fake.detailPosts()).toHaveLength(0);
    expect(fake.healthGets()).toHaveLength(1);
    expect(entries.get('content_text:1')).toEqual({ status: 'unverified', reason: 'unavailable' });
  });

  it('reports "error" (not "unavailable") when the health probe itself is rate-limited', async () => {
    const fake = createFakeUsageApi({ limiterLimit: 0 });

    const entries = await serviceFor(fake).fetchUsage([{ collection: 'content_text', id: 1 }]);

    expect(entries.get('content_text:1')).toEqual({ status: 'unverified', reason: 'error' });
    expect(fake.detailPosts()).toHaveLength(0);
  });

  it('marks ids that the API does not return as unverified ("missing")', async () => {
    const fake = createFakeUsageApi();
    fake.api.post.mockResolvedValueOnce({ status: 200, statusText: '', data: { data: [] } });

    const entries = await serviceFor(fake).fetchUsage([{ collection: 'content_text', id: 404 }]);

    expect(entries.get('content_text:404')).toEqual({ status: 'unverified', reason: 'missing' });
  });

  it('evicts the oldest entries beyond USAGE_CACHE_MAX_ENTRIES', async () => {
    const fake = createFakeUsageApi();
    const service = serviceFor(fake);
    const all = refs(USAGE_CACHE_MAX_ENTRIES + 1, ['content_text']);

    await service.fetchUsage(all);
    const requestsAfterFill = fake.detailPosts().length;

    await service.fetchUsage([all[all.length - 1]]); // newest entry: still cached
    expect(fake.detailPosts()).toHaveLength(requestsAfterFill);

    await service.fetchUsage([all[0]]); // oldest entry: evicted
    expect(fake.detailPosts()).toHaveLength(requestsAfterFill + 1);
  });

  it('returns one shared service per API instance', () => {
    const fake = createFakeUsageApi();
    expect(serviceFor(fake)).toBe(serviceFor(fake));
    expect(serviceFor(fake)).not.toBe(serviceFor(createFakeUsageApi()));
  });

  it('builds the cache key from collection and id', () => {
    expect(usageKey({ collection: 'content_text', id: 5 })).toBe('content_text:5');
  });

  describe('collections whose primary key is not id (G4 #8)', () => {
    const slugKeyed = (collection: string) => (collection === 'hero_blocks' ? 'slug' : 'id');

    it('never asks the usage API for them - it finds items by id only - and reports their usage as not verified', async () => {
      const fake = createFakeUsageApi();

      const entries = await serviceFor(fake).fetchUsage(
        [{ collection: 'hero_blocks', id: 'hero' }, { collection: 'content_text', id: 1 }],
        { primaryKeyFieldOf: slugKeyed }
      );

      expect(fake.detailPosts().map((request) => request.url)).toEqual(['/expandable-blocks-api/content_text/detail']);
      expect(entries.get(usageKey({ collection: 'hero_blocks', id: 'hero' }))).toEqual({ status: 'unverified', reason: 'unsupported-key' });
      expect(entries.get(usageKey({ collection: 'content_text', id: 1 }))?.status).toBe('verified');
    });

    it('[control] asks the usage API as before without the primary key of the collections', async () => {
      const fake = createFakeUsageApi();

      await serviceFor(fake).fetchUsage([{ collection: 'hero_blocks', id: 'hero' }]);

      expect(fake.detailPosts()).toHaveLength(1);
    });
  });
});

