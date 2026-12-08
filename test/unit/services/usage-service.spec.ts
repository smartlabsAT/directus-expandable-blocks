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
  USAGE_MAX_QUERY_LENGTH,
  USAGE_RETRY_DEFAULT_DELAY_MS,
  USAGE_RETRY_MAX_DELAY_MS,
  type ItemRef,
  type ItemUsageEntry,
  type UsageLocation
} from '@/services/usage-service';
import { createUsageSchema, usageQueryLength } from '@/services/usage-relations';
import { logWarn } from '@/utils/logger-wrapper';
import type { DirectusApiInstance } from '@/services/api-client.types';
import type { RelationLike } from '@/utils/m2a-relation';
import {
  createNativeUsageApi,
  filterOf,
  requestedItemKeys,
  HTTP_FORBIDDEN,
  HTTP_SERVER_ERROR,
  m2aRelations,
  m2mRelations,
  m2oRelation,
  type FakeRow,
  type NativeUsageApiOptions
} from '../../helpers/fake-usage-api';

vi.mock('@/utils/logger-wrapper', async () =>
  (await import('../../mocks/logger-wrapper-mock')).createLoggerWrapperMock()
);

const BLOCK_COUNT = 99;
const COLLECTIONS = ['content_text', 'content_image', 'content_video'];
/** M2A fields of the Smartlabs data model that allow the block collections (relevance evaluation, section 8) */
const M2A_FIELD_COUNT = 12;
const LARGE_COLLECTION_SIZE = 150;
const MANY_RELATIONS = 10;
const ONE_HOUR_SECONDS = 3600;
const RETRY_AFTER_SECONDS = 1;
const MS_PER_SECOND = 1000;

function refs(count: number, collections: string[] = COLLECTIONS): ItemRef[] {
  return Array.from({ length: count }, (_, index) => ({
    collection: collections[index % collections.length],
    id: index + 1
  }));
}

/** M2A fields `parent_<n>.blocks` allowing the block collections */
function m2aFields(count: number, allowed: string[] = COLLECTIONS): RelationLike[] {
  return Array.from({ length: count }, (_, index) => m2aRelations(`parent_${index}`, 'blocks', allowed)).flat();
}

/** One junction row of an M2A field `parent.field` (junction `${parent}_${field}`) */
function junctionRow(parent: string, parentKey: number | string, item: ItemRef, id: number | string, sort = 1): FakeRow {
  return { id, [`${parent}_id`]: parentKey, item: String(item.id), collection: item.collection, sort };
}

/** A shared service whose data model and rows are those of the fake */
function serviceFor(options: Partial<NativeUsageApiOptions> = {}) {
  const fake = createNativeUsageApi({ relations: m2aRelations('pages', 'content', COLLECTIONS), tables: {}, ...options });
  return { fake, service: getUsageService(fake.api as unknown as DirectusApiInstance, fake.schema) };
}

const verified = (locations: UsageLocation[]) => expect.objectContaining({ status: 'verified', locations });

describe('UsageService', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('requests (relevance evaluation, section 8: batch per referencing relation)', () => {
    it(`checks 99 blocks of 3 collections with one request per M2A field (${M2A_FIELD_COUNT}) - not per collection or block`, async () => {
      const { fake, service } = serviceFor({ relations: m2aFields(M2A_FIELD_COUNT) });

      const entries = await service.fetchUsage(refs(BLOCK_COUNT));

      expect(fake.usageGets()).toHaveLength(M2A_FIELD_COUNT);
      const [first] = fake.usageGets();
      expect(first.url).toBe('/items/parent_0_blocks');
      expect(first.config.params).toEqual({
        filter: JSON.stringify({
          _and: [
            { collection: { _in: COLLECTIONS } },
            { item: { _in: refs(BLOCK_COUNT).map((ref) => String(ref.id)) } }
          ]
        }),
        fields: 'id,item,collection,parent_0_id,sort',
        limit: -1,
        meta: 'filter_count'
      });
      expect(fake.extensionRequests()).toHaveLength(0);
      expect(entries.size).toBe(BLOCK_COUNT);
      expect([...entries.values()].every((entry) => entry.status === 'verified')).toBe(true);
    });

    it(`splits the keys of a relation into requests of at most USAGE_BATCH_MAX_IDS (${USAGE_BATCH_MAX_IDS}) items`, async () => {
      const { fake, service } = serviceFor({
        relations: [...m2aRelations('pages', 'content', COLLECTIONS), m2oRelation('articles', 'featured_block', 'content_text')]
      });

      await service.fetchUsage(refs(LARGE_COLLECTION_SIZE, ['content_text']));

      const sizes = fake.usageGets().map((request) => ({
        url: request.url,
        keys: requestedItemKeys(request.config, request.url === '/items/articles' ? 'featured_block' : 'item').length
      }));
      expect(sizes).toEqual([
        { url: '/items/pages_content', keys: USAGE_BATCH_MAX_IDS },
        { url: '/items/pages_content', keys: LARGE_COLLECTION_SIZE - USAGE_BATCH_MAX_IDS },
        { url: '/items/articles', keys: USAGE_BATCH_MAX_IDS },
        { url: '/items/articles', keys: LARGE_COLLECTION_SIZE - USAGE_BATCH_MAX_IDS }
      ]);
    });

    it('asks every M2A junction, whatever it allows today, but no M2O to another collection (#3)', async () => {
      const { fake, service } = serviceFor({
        relations: [
          ...m2aRelations('pages', 'content', ['content_text']),
          ...m2aRelations('articles', 'blocks', ['content_image']),
          m2oRelation('articles', 'hero', 'content_image')
        ],
        tables: { articles_blocks: [junctionRow('articles', 3, { collection: 'content_text', id: 1 }, 7)] }
      });

      const entries = await service.fetchUsage([{ collection: 'content_text', id: 1 }]);

      expect(fake.usageGets().map((request) => request.url)).toEqual(['/items/pages_content', '/items/articles_blocks']);
      expect(entries.get('content_text:1')).toEqual(verified([{ collection: 'articles', id: 3, field: 'blocks', junction_id: 7, sort: 1 }]));
    });

    it('keeps every request of 99 UUID keys below USAGE_MAX_QUERY_LENGTH (#8: no 414)', async () => {
      const { fake, service } = serviceFor();
      const uuids = Array.from({ length: BLOCK_COUNT }, (_, index) => ({
        collection: COLLECTIONS[index % COLLECTIONS.length],
        id: `${String(index).padStart(8, '0')}-4b1c-4a8e-9f6d-0123456789ab`
      }));

      const entries = await service.fetchUsage(uuids);

      expect(fake.usageGets().length).toBeGreaterThan(1);
      expect(fake.usageGets().flatMap((request) => requestedItemKeys(request.config))).toHaveLength(BLOCK_COUNT);
      fake.usageGets().forEach((request) => expect(usageQueryLength(request.config)).toBeLessThanOrEqual(USAGE_MAX_QUERY_LENGTH));
      expect([...entries.values()].every((entry) => entry.status === 'verified')).toBe(true);
    });

    it('sends no request and reports no usage for a collection that no relation references', async () => {
      const { fake, service } = serviceFor({ relations: [m2oRelation('articles', 'author', 'users')] });

      const entries = await service.fetchUsage([{ collection: 'content_text', id: 1 }]);

      expect(fake.requests).toHaveLength(0);
      expect(entries.get('content_text:1')).toEqual({ status: 'verified', locations: [], summary: expect.objectContaining({ total_count: 0 }) });
    });

    it(`never has more than USAGE_MAX_CONCURRENT_REQUESTS (${USAGE_MAX_CONCURRENT_REQUESTS}) requests in flight`, async () => {
      let inFlight = 0;
      let maxInFlight = 0;
      const api = {
        get: vi.fn(async () => {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 10));
          inFlight--;
          return { status: 200, data: { data: [] } };
        }),
        post: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
        request: vi.fn()
      } as unknown as DirectusApiInstance;
      const schema = createUsageSchema({ relationsStore: { relations: m2aFields(MANY_RELATIONS) }, userStore: { isAdmin: true } });

      const pending = new UsageService(api, schema).fetchUsage(refs(3));
      await vi.runAllTimersAsync();
      await pending;

      expect(api.get).toHaveBeenCalledTimes(MANY_RELATIONS);
      expect(maxInFlight).toBe(USAGE_MAX_CONCURRENT_REQUESTS);
    });
  });

  describe('where an item is used', () => {
    it('finds a block used in two M2A fields of different collections, with the parent field (Codex counterexample)', async () => {
      const block = { collection: 'content_text', id: 1 };
      const { service } = serviceFor({
        relations: [...m2aRelations('pages', 'content', COLLECTIONS), ...m2aRelations('articles', 'blocks', ['content_text'])],
        tables: {
          pages_content: [junctionRow('pages', 5, block, 10, 3)],
          articles_blocks: [junctionRow('articles', 'news', block, 'j-1', 1)]
        }
      });

      const entries = await service.fetchUsage([block]);

      expect(entries.get('content_text:1')).toEqual(verified([
        { collection: 'pages', id: 5, field: 'content', junction_id: 10, sort: 3 },
        { collection: 'articles', id: 'news', field: 'blocks', junction_id: 'j-1', sort: 1 }
      ]));
      expect((entries.get('content_text:1') as Extract<ItemUsageEntry, { status: 'verified' }>).summary).toEqual({
        total_count: 2,
        by_collection: { pages: 1, articles: 1 },
        by_field: { content: 1, blocks: 1 }
      });
    });

    it('finds an M2M junction usage and a plain M2O reference', async () => {
      const block = { collection: 'content_text', id: 7 };
      const { service } = serviceFor({
        relations: [
          ...m2mRelations('pages', 'related_blocks', 'content_text', 'pages_related_blocks'),
          m2oRelation('articles', 'featured_block', 'content_text')
        ],
        tables: {
          pages_related_blocks: [{ id: 3, pages_id: 8, content_text_id: 7 }],
          articles: [{ id: 4, featured_block: 7 }, { id: 5, featured_block: 6 }]
        }
      });

      const entries = await service.fetchUsage([block]);

      expect(entries.get('content_text:7')).toEqual(verified([
        { collection: 'pages', id: 8, field: 'related_blocks', junction_id: 3 },
        { collection: 'articles', id: 4, field: 'featured_block' }
      ]));
    });

    it('attributes a row only to the item it holds - not to another collection with the same key', async () => {
      const { service } = serviceFor({
        tables: { pages_content: [junctionRow('pages', 5, { collection: 'content_image', id: 1 }, 10)] }
      });

      const entries = await service.fetchUsage([{ collection: 'content_text', id: 1 }, { collection: 'content_image', id: 2 }]);

      expect(entries.get('content_text:1')).toEqual(verified([]));
      expect(entries.get('content_image:2')).toEqual(verified([]));
    });

    it('checks items with string (slug) keys and with key 0', async () => {
      const hero = { collection: 'hero_blocks', id: 'hero' };
      const zero = { collection: 'content_text', id: 0 };
      const { fake, service } = serviceFor({
        relations: [...m2aRelations('pages', 'content', ['hero_blocks', 'content_text']), m2oRelation('articles', 'teaser', 'content_text')],
        tables: {
          pages_content: [junctionRow('pages', 0, hero, 1), junctionRow('pages', 2, zero, 2)],
          articles: [{ id: 0, teaser: 0 }]
        },
        primaryKeys: { hero_blocks: 'slug' }
      });

      const entries = await service.fetchUsage([hero, zero]);

      expect(requestedItemKeys(fake.usageGets()[0].config)).toEqual(['hero', '0']);
      expect(entries.get('hero_blocks:hero')).toEqual(verified([{ collection: 'pages', id: 0, field: 'content', junction_id: 1, sort: 1 }]));
      expect(entries.get('content_text:0')).toEqual(verified([
        { collection: 'pages', id: 2, field: 'content', junction_id: 2, sort: 1 },
        { collection: 'articles', id: 0, field: 'teaser' }
      ]));
    });

    it('reads the junction and referencing rows by their own primary key field', async () => {
      const block = { collection: 'content_text', id: 1 };
      const { fake, service } = serviceFor({
        tables: { pages_content: [{ uuid: 'row-1', pages_id: 5, item: '1', collection: 'content_text', sort: 1 }] },
        primaryKeys: { pages_content: 'uuid' }
      });

      const entries = await service.fetchUsage([block]);

      expect(fake.usageGets()[0].config.params.fields.split(',')[0]).toBe('uuid');
      expect(entries.get('content_text:1')).toEqual(verified([{ collection: 'pages', id: 5, field: 'content', junction_id: 'row-1', sort: 1 }]));
    });
  });

  describe('a usage that cannot be checked is never "not used"', () => {
    const text = textBlock();
    const image = { collection: 'content_image', id: 2 };
    /** An M2O that can hold text blocks only, and an M2A junction that can hold every block */
    const twoFields = [m2oRelation('pages', 'featured_block', 'content_text'), ...m2aRelations('articles', 'blocks', ['content_text', 'content_image'])];

    it.each([
      [HTTP_SERVER_ERROR, 'error'],
      [HTTP_FORBIDDEN, 'forbidden']
    ] as const)('reports HTTP %s of one relation as unverified (%s) for every item it was asked for', async (status, reason) => {
      const { fake, service } = serviceFor({ relations: twoFields, failures: { pages: status } });

      const entries = await service.fetchUsage([text, image]);

      expect(fake.usageGets()).toHaveLength(2);
      expect(entries.get('content_text:1')).toEqual({ status: 'unverified', reason, locations: [] });
      // pages.featured_block cannot hold an image: the image's usage is complete
      expect(entries.get('content_image:2')?.status).toBe('verified');
      expect(logWarn).toHaveBeenCalledTimes(1);
    });

    it('reports a network error as unverified', async () => {
      const { fake, service } = serviceFor();
      fake.api.get.mockRejectedValueOnce(new Error('Network Error'));

      expect((await service.fetchUsage([text])).get('content_text:1')).toEqual({ status: 'unverified', reason: 'error', locations: [] });
    });

    it('reports rows whose fields the role cannot read as unverified (forbidden)', async () => {
      const { fake, service } = serviceFor();
      fake.api.get.mockResolvedValueOnce({ status: 200, data: { data: [{ id: 10, item: '1', collection: 'content_text' }], meta: { filter_count: 1 } } });

      expect((await service.fetchUsage([text])).get('content_text:1')).toEqual({ status: 'unverified', reason: 'forbidden', locations: [] });
    });

    it('reports rows cut off by the server\'s QUERY_LIMIT_MAX (limit -1 is capped) as unverified, keeping the rows found as places (final review #6)', async () => {
      const rows = [1, 2, 3].map((page) => junctionRow('pages', page, text, page));
      const { service } = serviceFor({ tables: { pages_content: rows }, queryLimitMax: 2 });

      expect((await service.fetchUsage([text])).get('content_text:1')).toEqual({
        status: 'unverified',
        reason: 'error',
        locations: [
          { collection: 'pages', id: 1, field: 'content', junction_id: 1, sort: 1 },
          { collection: 'pages', id: 2, field: 'content', junction_id: 2, sort: 1 }
        ]
      });
    });

    it('does not trust rows without the count of all matching rows (no filter_count) - they stay listed (internal review #3, final review #6)', async () => {
      const { fake, service } = serviceFor();
      fake.api.get.mockResolvedValueOnce({ status: 200, data: { data: [junctionRow('pages', 5, text, 10)] } });
      const empty = serviceFor();
      empty.fake.api.get.mockResolvedValueOnce({ status: 200, data: { data: [] } });

      expect((await service.fetchUsage([text])).get('content_text:1')).toEqual({
        status: 'unverified',
        reason: 'error',
        locations: [{ collection: 'pages', id: 5, field: 'content', junction_id: 10, sort: 1 }]
      });
      expect((await empty.service.fetchUsage([text])).get('content_text:1')).toEqual(verified([]));
    });

    it('keeps the usages it found when another relation fails: shown with the reason (#5)', async () => {
      const { service } = serviceFor({
        relations: twoFields,
        tables: { articles_blocks: [junctionRow('articles', 3, text, 7)] },
        failures: { pages: HTTP_SERVER_ERROR }
      });

      expect((await service.fetchUsage([text])).get('content_text:1')).toEqual({
        status: 'unverified',
        reason: 'error',
        locations: [{ collection: 'articles', id: 3, field: 'blocks', junction_id: 7, sort: 1 }]
      });
    });

    it('reports an answer without rows as unverified', async () => {
      const { fake, service } = serviceFor();
      fake.api.get.mockResolvedValueOnce({ status: 200, data: {} });

      expect((await service.fetchUsage([text])).get('content_text:1')).toEqual({ status: 'unverified', reason: 'error', locations: [] });
    });

    it('reports a usage in a field whose parent the role cannot see as unverified (forbidden); without one the item is unused', async () => {
      const [, hiddenItemRelation] = m2aRelations('secret', 'blocks', ['content_text']);
      const { service } = serviceFor({
        relations: [hiddenItemRelation],
        tables: { secret_blocks: [{ id: 1, item: '1', collection: 'content_text' }] }
      });

      const entries = await service.fetchUsage([text, { collection: 'content_text', id: 2 }]);

      expect(entries.get('content_text:1')).toEqual({ status: 'unverified', reason: 'forbidden', locations: [] });
      expect(entries.get('content_text:2')).toEqual(verified([]));
    });

    it('reports every item as unverified - without a request - when the relations cannot be listed', async () => {
      const fake = createNativeUsageApi({ relations: [], tables: {} });
      const service = new UsageService(fake.api as unknown as DirectusApiInstance, createUsageSchema({ relationsStore: { relations: [] } }));
      const withoutSchema = new UsageService(fake.api as unknown as DirectusApiInstance);

      expect((await service.fetchUsage([text])).get('content_text:1')).toEqual({ status: 'unverified', reason: 'error', locations: [] });
      expect((await withoutSchema.fetchUsage([text])).get('content_text:1')).toEqual({ status: 'unverified', reason: 'error', locations: [] });
      expect(fake.requests).toHaveLength(0);
    });

    it('never asks the expandable-blocks-api extension', async () => {
      const { fake, service } = serviceFor();

      await service.fetchUsage(refs(BLOCK_COUNT));

      expect(fake.extensionRequests()).toHaveLength(0);
      expect(fake.api.post).not.toHaveBeenCalled();
    });
  });

  describe('what a client cannot see (R52)', () => {
    const block = textBlock();
    const onPage = junctionRow('pages', 5, block, 10);

    it('verifies the usage only for an admin; other roles get what they can read, as not verified (partial-access)', async () => {
      const admin = serviceFor({ tables: { pages_content: [onPage] } });
      const editor = serviceFor({ tables: { pages_content: [onPage] }, admin: false });

      expect((await admin.service.fetchUsage([block])).get('content_text:1')?.status).toBe('verified');
      expect((await editor.service.fetchUsage([block])).get('content_text:1')).toEqual({
        status: 'unverified',
        reason: 'partial-access',
        locations: [{ collection: 'pages', id: 5, field: 'content', junction_id: 10, sort: 1 }]
      });
    });

    it('caches a partial-access answer like a verified one: it is the complete answer for the role', async () => {
      const { fake, service } = serviceFor({ admin: false });

      await service.fetchUsage([block]);
      await vi.advanceTimersByTimeAsync(USAGE_FAILURE_TTL_MS + 1);
      await service.fetchUsage([block]);

      expect(fake.usageGets()).toHaveLength(1);
    });

    it('names a failure rather than partial access when a request of an editor failed', async () => {
      const { service } = serviceFor({ admin: false, failures: { pages_content: HTTP_FORBIDDEN } });

      expect((await service.fetchUsage([block])).get('content_text:1')).toEqual({ status: 'unverified', reason: 'forbidden', locations: [] });
    });
  });

  describe('saved content versions (#4, delete dialog only)', () => {
    const block = textBlock();
    const relations = [...m2aRelations('pages', 'content', COLLECTIONS), m2oRelation('articles', 'teaser', 'content_text')];
    const onPage = junctionRow('pages', 5, block, 10);

    it('asks once whether a saved version of a collection that can use the item exists; one does -> not verified (versions)', async () => {
      const { fake, service } = serviceFor({ relations, tables: { pages_content: [onPage] }, versions: [{ id: 'v1', collection: 'articles', item: '9' }] });

      const entries = await service.fetchUsage([block], { force: true, versions: true });

      expect(fake.versionGets()).toHaveLength(1);
      // Every collection that reaches the item: the parents and the junction itself (final review #1)
      const { collection } = filterOf(fake.versionGets()[0].config) as { collection: { _in: string[] } };
      expect([...collection._in].sort()).toEqual(['articles', 'pages', 'pages_content']);
      expect(fake.versionGets()[0].config.params).toMatchObject({ fields: 'id', limit: 1 });
      expect(entries.get('content_text:1')).toEqual({
        status: 'unverified',
        reason: 'versions',
        locations: [{ collection: 'pages', id: 5, field: 'content', junction_id: 10, sort: 1 }]
      });
    });

    it('asks for every collection that reaches the item through relations: a campaign version holding a section\'s blocks (final review #1)', async () => {
      const campaignVersion = { id: 'v1', collection: 'campaigns', item: '9' };
      const nested = [...m2aRelations('sections', 'blocks', COLLECTIONS), m2oRelation('campaigns', 'section', 'sections')];
      // The same with the reverse alias sections.campaigns, which R53 leaves out of the usage
      const aliased = [...m2aRelations('sections', 'blocks', COLLECTIONS), { ...m2oRelation('campaigns', 'section', 'sections'), meta: { one_field: 'campaigns', junction_field: null } }];

      for (const relationsOfModel of [nested, aliased]) {
        const { fake, service } = serviceFor({ relations: relationsOfModel, versions: [campaignVersion] });

        const entries = await service.fetchUsage([block], { force: true, versions: true });

        expect(fake.versionGets()).toHaveLength(1);
        const { collection } = filterOf(fake.versionGets()[0].config) as { collection: { _in: string[] } };
        expect([...collection._in].sort()).toEqual(['campaigns', 'sections', 'sections_blocks']);
        expect(entries.get('content_text:1')).toEqual({ status: 'unverified', reason: 'versions', locations: [] });
      }
    });

    it('never asks for versions of directus_* collections and never goes up through them (controller ruling)', async () => {
      const relations = [
        ...m2aRelations('sections', 'blocks', COLLECTIONS),
        // directus_users shows the sections a user owns, directus_files the blocks a file is used in
        { ...m2oRelation('sections', 'owner', 'directus_users'), meta: { one_field: 'sections', junction_field: null } },
        { ...m2oRelation('content_text', 'image', 'directus_files'), meta: { one_field: 'text_blocks', junction_field: null } },
        // Every other collection names its author or a file: they do not reach the block
        m2oRelation('articles', 'author', 'directus_users'),
        m2oRelation('products', 'photo', 'directus_files')
      ];
      const { fake, service } = serviceFor({ relations });

      await service.fetchUsage([block], { force: true, versions: true });

      const { collection } = filterOf(fake.versionGets()[0].config) as { collection: { _in: string[] } };
      expect([...collection._in].sort()).toEqual(['sections', 'sections_blocks']);
    });

    it('stays verified without saved versions, and never asks for them without the option (badges)', async () => {
      const { fake, service } = serviceFor({ relations, versions: [{ id: 'v1', collection: 'events', item: '1' }] });

      expect((await service.fetchUsage([block], { force: true, versions: true })).get('content_text:1')?.status).toBe('verified');
      expect((await service.fetchUsage([block], { force: true })).get('content_text:1')?.status).toBe('verified');
      expect(fake.versionGets()).toHaveLength(1);
    });

    it('never puts the version answer into the cache the badges read', async () => {
      const { service } = serviceFor({ relations, versions: [{ id: 'v1', collection: 'pages', item: '1' }] });

      await service.fetchUsage([block], { force: true, versions: true });

      expect((await service.fetchUsage([block])).get('content_text:1')?.status).toBe('verified');
    });

    it('reports a failed version request as not verified', async () => {
      const { service } = serviceFor({ relations, versionsFailure: HTTP_SERVER_ERROR });

      expect((await service.fetchUsage([block], { force: true, versions: true })).get('content_text:1')).toEqual({
        status: 'unverified', reason: 'error', locations: []
      });
    });

    it('asks nothing about versions for a collection that no relation references', async () => {
      const { fake, service } = serviceFor({ relations: [m2oRelation('articles', 'author', 'users')] });

      await service.fetchUsage([block], { force: true, versions: true });

      expect(fake.requests).toHaveLength(0);
    });
  });

  describe('M2O fields with a reverse alias on the item\'s collection (R53b, delete dialog only)', () => {
    const block = textBlock();
    const aliased = (collection: string, field: string, oneField: string): RelationLike =>
      ({ ...m2oRelation(collection, field, 'content_text'), meta: { one_field: oneField, junction_field: null } });
    const relations = [...m2aRelations('pages', 'content', COLLECTIONS), aliased('articles', 'hero', 'articles'), aliased('gallery_items', 'gallery', 'items')];
    const GALLERY_SIZE = 20;
    const children = Array.from({ length: GALLERY_SIZE }, (_, index) => ({ id: index + 1, gallery: 1 }));
    const childGroup = {
      collection: 'gallery_items',
      field: 'gallery',
      locations: children.map(({ id }) => ({ collection: 'gallery_items', id, field: 'gallery' }))
    };

    it('lists their rows grouped per relation when asked to; the badges never see them', async () => {
      const { fake, service } = serviceFor({ relations, tables: { articles: [{ id: 9, hero: 1 }], gallery_items: children } });

      const badges = (await service.fetchUsage([block])).get('content_text:1');
      expect(badges).toEqual(verified([]));
      expect(fake.usageGets().map((request) => request.url)).toEqual(['/items/pages_content']);

      const dialog = (await service.fetchUsage([block], { force: true, o2mReferences: true })).get('content_text:1');
      expect(dialog).toEqual(expect.objectContaining({
        status: 'verified',
        locations: [],
        groups: [{ collection: 'articles', field: 'hero', locations: [{ collection: 'articles', id: 9, field: 'hero' }] }, childGroup]
      }));
      // The cache the badges read keeps the usage without them
      expect((await service.fetchUsage([block])).get('content_text:1')).not.toHaveProperty('groups');
    });

    it('marks a group the server cut off (filter_count above the rows) as not complete', async () => {
      const LIMIT = 5;
      const { service } = serviceFor({ relations, tables: { gallery_items: children }, queryLimitMax: LIMIT });

      expect((await service.fetchUsage([block], { force: true, o2mReferences: true })).get('content_text:1')).toEqual({
        status: 'unverified',
        reason: 'error',
        locations: [],
        groups: [{ ...childGroup, locations: childGroup.locations.slice(0, LIMIT), complete: false }]
      });
    });

    it('is not verified when such a relation cannot be read; the groups found stay', async () => {
      const { service } = serviceFor({ relations, tables: { gallery_items: children }, failures: { articles: HTTP_FORBIDDEN } });

      expect((await service.fetchUsage([block], { force: true, o2mReferences: true })).get('content_text:1')).toEqual({
        status: 'unverified',
        reason: 'forbidden',
        locations: [],
        groups: [childGroup]
      });
    });
  });

  describe('singleton collections (#6)', () => {
    const block = textBlock();
    const relations = [m2oRelation('settings', 'featured_block', 'content_text')];

    it('reads the single object a singleton answers with as its one row', async () => {
      const { service } = serviceFor({ relations, singletons: ['settings'], tables: { settings: [{ id: 1, featured_block: 1 }] } });

      expect((await service.fetchUsage([block])).get('content_text:1')).toEqual(verified([{ collection: 'settings', id: 1, field: 'featured_block' }]));
    });

    it('reads the defaults a singleton answers with when nothing matches (no key) as no row', async () => {
      const { service } = serviceFor({ relations, singletons: ['settings'], tables: { settings: [{ id: 1, featured_block: 2 }] } });

      expect((await service.fetchUsage([block])).get('content_text:1')).toEqual(verified([]));
    });
  });

  describe('titles of the places that use an item', () => {
    const locations = [
      { collection: 'pages', id: 5, field: 'content', junction_id: 10 },
      { collection: 'pages', id: 6, field: 'content', junction_id: 11 },
      { collection: 'articles', id: 'news', field: 'blocks' }
    ];
    const tables = { pages: [{ id: 5, title: 'Home' }, { id: 6, title: '' }], articles: [{ id: 'news', title: 'News' }] };

    it('loads them with one request per parent collection and keeps the others as they are', async () => {
      const { fake, service } = serviceFor({ tables, displayTemplates: { pages: '{{title}}', articles: '{{title}}' } });

      const titled = await service.loadTitles(locations);

      expect(fake.titleGets().map((request) => request.url)).toEqual(['/items/pages', '/items/articles']);
      expect(filterOf(fake.titleGets()[0].config)).toEqual({ id: { _in: [5, 6] } });
      expect(titled.map((location) => location.title)).toEqual(['Home', undefined, 'News']);
      expect(locations[0]).not.toHaveProperty('title');
    });

    it('keeps the locations without titles when a title request fails or no titles are known', async () => {
      const failing = serviceFor({ tables, displayTemplates: { pages: '{{title}}' }, failures: { pages: HTTP_FORBIDDEN } });
      const untitled = serviceFor({ tables });

      expect(await failing.service.loadTitles(locations)).toEqual(locations);
      expect(await untitled.service.loadTitles(locations)).toEqual(locations);
      expect(untitled.fake.requests).toHaveLength(0);
    });
  });

  describe('cache and in-flight requests', () => {
    it('reuses cached usage within USAGE_CACHE_TTL_MS and requests it again afterwards', async () => {
      const { fake, service } = serviceFor();

      await service.fetchUsage(refs(BLOCK_COUNT));
      await service.fetchUsage(refs(BLOCK_COUNT));
      expect(fake.usageGets()).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(USAGE_CACHE_TTL_MS + 1);
      await service.fetchUsage(refs(BLOCK_COUNT));
      expect(fake.usageGets()).toHaveLength(2);
    });

    it('shares in-flight requests between concurrent callers; a forced lookup sends its own (G3 #1)', async () => {
      const { fake, service } = serviceFor();

      await Promise.all([
        service.fetchUsage(refs(BLOCK_COUNT)),
        service.fetchUsage(refs(BLOCK_COUNT)),
        service.fetchUsage(refs(BLOCK_COUNT), { force: true })
      ]);

      expect(fake.usageGets()).toHaveLength(2);
    });

    it('bypasses the cache with force', async () => {
      const { fake, service } = serviceFor();
      const single = [textBlock()];

      await service.fetchUsage(single);
      await service.fetchUsage(single, { force: true });

      expect(fake.usageGets()).toHaveLength(2);
    });

    describe('a forced lookup while an older request for the item is in flight (G3 #1)', () => {
      const item = { collection: 'content_text', id: 7 };
      const onPage = (pageKey: number, junctionKey: number) => junctionRow('pages', pageKey, item, junctionKey);

      /** Each answer is computed when the request is sent and arrives when the test releases it */
      function heldApi() {
        let rows = [onPage(1, 1)];
        const held: Array<() => void> = [];
        const api = {
          get: vi.fn(async () => {
            const answer = { status: 200, data: { data: [...rows], meta: { filter_count: rows.length } } };
            await new Promise<void>((resolve) => held.push(resolve));
            return answer;
          }),
          post: vi.fn(),
          patch: vi.fn(),
          delete: vi.fn(),
          request: vi.fn()
        } as unknown as DirectusApiInstance;
        return {
          service: new UsageService(api, createUsageSchema({ relationsStore: { relations: m2aRelations('pages', 'content', COLLECTIONS) }, userStore: { isAdmin: true } })),
          setRows: (next: FakeRow[]) => { rows = next; },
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
        const older = held.service.fetchUsage([item]);
        await vi.advanceTimersByTimeAsync(0);
        // Meanwhile the item was linked on page 2
        held.setRows([onPage(1, 1), onPage(2, 2)]);

        const forced = held.service.fetchUsage([item], { force: true });
        await vi.advanceTimersByTimeAsync(0);
        expect(held.sent()).toBe(2);
        await held.release(0);
        await held.release(1);

        expect(pageIdsOf((await older).get(usageKey(item)))).toEqual([1]);
        expect(pageIdsOf((await forced).get(usageKey(item)))).toEqual([1, 2]);
      });

      it('keeps the newer answer in the cache when the older request answers last', async () => {
        const held = heldApi();
        const older = held.service.fetchUsage([item]);
        await vi.advanceTimersByTimeAsync(0);
        held.setRows([onPage(1, 1), onPage(2, 2)]);
        const forced = held.service.fetchUsage([item], { force: true });
        await vi.advanceTimersByTimeAsync(0);

        await held.release(1);
        await held.release(0);
        await Promise.all([older, forced]);

        const cached = held.service.fetchUsage([item]);
        await vi.advanceTimersByTimeAsync(0);
        expect(held.sent()).toBe(2);
        expect(pageIdsOf((await cached).get(usageKey(item)))).toEqual([1, 2]);
      });
    });

    it('evicts the oldest entries beyond USAGE_CACHE_MAX_ENTRIES', async () => {
      const { fake, service } = serviceFor({ relations: m2aRelations('pages', 'content', ['content_text']) });
      const all = refs(USAGE_CACHE_MAX_ENTRIES + 1, ['content_text']);

      await service.fetchUsage(all);
      const requestsAfterFill = fake.usageGets().length;

      await service.fetchUsage([all[all.length - 1]]); // newest entry: still cached
      expect(fake.usageGets()).toHaveLength(requestsAfterFill);

      await service.fetchUsage([all[0]]); // oldest entry: evicted
      expect(fake.usageGets()).toHaveLength(requestsAfterFill + 1);
    });
  });

  describe('HTTP 429', () => {
    it('retries once after HTTP 429 using the default back-off', async () => {
      const { fake, service } = serviceFor({ forced429Count: 1 });

      const pending = service.fetchUsage([textBlock()]);
      await vi.advanceTimersByTimeAsync(USAGE_RETRY_DEFAULT_DELAY_MS - 1);
      expect(fake.usageGets()).toHaveLength(1);

      await vi.advanceTimersByTimeAsync(1);
      const entries = await pending;

      expect(fake.usageGets()).toHaveLength(2);
      expect(entries.get('content_text:1')?.status).toBe('verified');
    });

    it('honours Retry-After', async () => {
      const { fake, service } = serviceFor({ forced429Count: 1, retryAfterSeconds: RETRY_AFTER_SECONDS });

      const pending = service.fetchUsage([textBlock()]);
      await vi.advanceTimersByTimeAsync(RETRY_AFTER_SECONDS * MS_PER_SECOND);
      await pending;

      expect(fake.usageGets()).toHaveLength(2);
    });

    it('caps Retry-After at USAGE_RETRY_MAX_DELAY_MS', async () => {
      const { fake, service } = serviceFor({ forced429Count: 1, retryAfterSeconds: ONE_HOUR_SECONDS });

      const pending = service.fetchUsage([textBlock()]);
      await vi.advanceTimersByTimeAsync(USAGE_RETRY_MAX_DELAY_MS);
      await pending;

      expect(fake.usageGets()).toHaveLength(2);
    });

    it('reports "unverified" (never "unused") when the retry is rate-limited too, logs once per request and remembers the failure', async () => {
      const { fake, service } = serviceFor({ forced429Count: 2 });
      const single = [textBlock()];

      const pending = service.fetchUsage(single);
      await vi.advanceTimersByTimeAsync(USAGE_RETRY_DEFAULT_DELAY_MS);
      const entries = await pending;

      expect(entries.get('content_text:1')).toEqual({ status: 'unverified', reason: 'rate-limited', locations: [] });
      expect(fake.usageGets()).toHaveLength(2);
      expect(logWarn).toHaveBeenCalledTimes(1);

      // The failure is remembered: no new request within USAGE_FAILURE_TTL_MS ...
      await service.fetchUsage(single);
      expect(fake.usageGets()).toHaveLength(2);

      // ... but retried after it
      await vi.advanceTimersByTimeAsync(USAGE_FAILURE_TTL_MS + 1);
      await service.fetchUsage(single);
      expect(fake.usageGets()).toHaveLength(3);
    });
  });

  describe('the shared service', () => {
    it('returns one shared service per API instance', () => {
      const api = createNativeUsageApi({ relations: [], tables: {} }).api as unknown as DirectusApiInstance;
      expect(getUsageService(api)).toBe(getUsageService(api));
      expect(getUsageService(api)).not.toBe(getUsageService(createNativeUsageApi({ relations: [], tables: {} }).api as unknown as DirectusApiInstance));
    });

    it('checks with the data model it was last given; callers without one use it too', async () => {
      const fake = createNativeUsageApi({ relations: m2aRelations('pages', 'content', ['content_text']), tables: {} });
      const api = fake.api as unknown as DirectusApiInstance;
      getUsageService(api, fake.schema);

      const entries = await getUsageService(api).fetchUsage([textBlock()]);

      expect(entries.get('content_text:1')?.status).toBe('verified');
      expect(fake.usageGets()).toHaveLength(1);
    });

    it('builds the cache key from collection and id', () => {
      expect(usageKey({ collection: 'content_text', id: 5 })).toBe('content_text:5');
    });
  });
});

function textBlock(): ItemRef {
  return { collection: 'content_text', id: 1 };
}
