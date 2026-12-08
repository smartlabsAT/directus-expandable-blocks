import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  RelationChecker,
  createUncheckedUsageInfo,
  isSameUsage,
  isSameUsageLocation,
  partitionUsageLocations,
  toBlockUsageInfo
} from '@/services/RelationChecker';
import { USAGE_RETRY_DEFAULT_DELAY_MS, type ItemUsageEntry } from '@/services/usage-service';
import {
  createFakeUsageApi,
  createNativeUsageApi,
  m2aRelations,
  m2oRelation,
  requestedItemKeys,
  HTTP_FORBIDDEN,
  HTTP_SERVER_ERROR,
  type FakeUsageApiOptions,
  type UsageLocationFixture
} from '../../helpers/fake-usage-api';

vi.mock('@/utils/logger-wrapper', async () =>
  (await import('../../mocks/logger-wrapper-mock')).createLoggerWrapperMock()
);

const PAGE_ID = 5;
const PAGE_COLLECTION = 'pages';
const OTHER_PAGE_ID = 456;
const POST_ID = 789;

const onPage: UsageLocationFixture = { id: PAGE_ID, collection: PAGE_COLLECTION, field: 'content' };
const onOtherPage: UsageLocationFixture = { id: OTHER_PAGE_ID, collection: PAGE_COLLECTION, field: 'content' };
const inExpandableWithSameId: UsageLocationFixture = { id: PAGE_ID, collection: 'expandable', field: 'main' };

function checkerFor(
  options: FakeUsageApiOptions = {},
  pageId: string | number = PAGE_ID,
  pageCollection: string | null = PAGE_COLLECTION,
  pageField: string | null = 'content'
) {
  const fake = createFakeUsageApi(options);
  return { fake, checker: new RelationChecker(fake.api, pageId, pageCollection, pageField, fake.schema) };
}

describe('RelationChecker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('checkItemUsage', () => {
    it('returns no usage when the item is not used', async () => {
      const { checker } = checkerFor({ usageByKey: { 'content_text:1': [] } });

      const result = await checker.checkItemUsage('content_text', 1);

      expect(result).toEqual({ totalCount: 0, currentPageUsage: false, locations: [], canDelete: true });
    });

    it('allows deletion when the item is only used on the page being edited', async () => {
      const { checker } = checkerFor({ usageByKey: { 'content_text:1': [onPage] } });

      const result = await checker.checkItemUsage('content_text', 1);

      expect(result).toMatchObject({ totalCount: 1, currentPageUsage: true, canDelete: true });
      expect(result.hasUncheckedUsage).toBeUndefined();
    });

    it('requires acknowledgement when the item is used elsewhere', async () => {
      const { checker } = checkerFor({
        usageByKey: { 'content_text:1': [onPage, onOtherPage, { id: POST_ID, collection: 'posts', field: 'content' }] }
      });

      const result = await checker.checkItemUsage('content_text', 1);

      expect(result).toEqual({ totalCount: 3, currentPageUsage: true, locations: expect.any(Array), canDelete: false });
      expect(result.locations).toHaveLength(3);
    });

    it('does not treat another collection with the same id as the current page', async () => {
      const { checker } = checkerFor({ usageByKey: { 'content_text:1': [inExpandableWithSameId] } });

      const result = await checker.checkItemUsage('content_text', 1);

      expect(result).toMatchObject({ currentPageUsage: false, canDelete: false });
    });

    it('matches the current page by collection and id, tolerant to string/number ids', async () => {
      const { checker } = checkerFor({ usageByKey: { 'content_text:1': [onPage, inExpandableWithSameId] } }, String(PAGE_ID));

      const result = await checker.checkItemUsage('content_text', 1);

      expect(result).toMatchObject({ currentPageUsage: true, canDelete: false });
    });

    it('falls back to id-only matching without a page collection', async () => {
      const { checker } = checkerFor({ usageByKey: { 'content_text:1': [inExpandableWithSameId] } }, PAGE_ID, null);

      const result = await checker.checkItemUsage('content_text', 1);

      expect(result).toMatchObject({ currentPageUsage: true, canDelete: true });
    });

    describe('the junction row being deleted (R46)', () => {
      const onPageRow = (junctionId: number): UsageLocationFixture => ({ ...onPage, junction_id: junctionId });

      it('requires acknowledging another block of the same item on the page being edited', async () => {
        const { checker } = checkerFor({ usageByKey: { 'content_text:1': [onPageRow(10), onPageRow(11)] } });

        const result = await checker.checkItemUsage('content_text', 1, 10);

        expect(result).toMatchObject({ totalCount: 2, currentPageUsage: true, canDelete: false, deletedRowIndex: 0 });
      });

      it('finds the row being deleted by its junction key, wherever it is listed', async () => {
        const { checker } = checkerFor({ usageByKey: { 'content_text:1': [onPageRow(10), onPageRow(11)] } });

        const result = await checker.checkItemUsage('content_text', 1, '11');

        expect(result).toMatchObject({ canDelete: false, deletedRowIndex: 1 });
      });

      it('allows deletion when the row being deleted is the only usage', async () => {
        const { checker } = checkerFor({ usageByKey: { 'content_text:1': [onPageRow(10)] } });

        const result = await checker.checkItemUsage('content_text', 1, 10);

        expect(result).toMatchObject({ totalCount: 1, canDelete: true, deletedRowIndex: 0 });
      });

      it('requires acknowledging every usage for a block that is not saved yet', async () => {
        const { checker } = checkerFor({ usageByKey: { 'content_text:1': [onPageRow(10)] } });

        const result = await checker.checkItemUsage('content_text', 1, null);

        expect(result).toMatchObject({ canDelete: false, deletedRowIndex: null });
      });

      it('takes the row of the field being edited for the block - never another field\'s row with the same junction key (G3 fix 2 #5)', async () => {
        const footer: UsageLocationFixture = { ...onPage, field: 'footer', junction_id: 10 };
        const { checker } = checkerFor({ usageByKey: { 'content_text:1': [footer, onPageRow(10)] } });

        const result = await checker.checkItemUsage('content_text', 1, 10);

        expect(result).toMatchObject({ canDelete: false, deletedRowIndex: 1 });
      });

      it('names no row when the field being edited is unknown (G3 fix 2 #5)', async () => {
        const unnamed = checkerFor({ usageByKey: { 'content_text:1': [onPageRow(10)] } }, PAGE_ID, PAGE_COLLECTION, null).checker;

        expect(await unnamed.checkItemUsage('content_text', 1, 10)).toMatchObject({ canDelete: false, deletedRowIndex: null });
      });

      it('keeps the previous rule for callers that name no row', async () => {
        const { checker } = checkerFor({ usageByKey: { 'content_text:1': [onPageRow(10), onPageRow(11)] } });

        const result = await checker.checkItemUsage('content_text', 1);

        expect(result).toMatchObject({ canDelete: true });
        expect(result.deletedRowIndex).toBeUndefined();
      });
    });

    it('always asks the API: deletion must not rely on cached usage', async () => {
      const { fake, checker } = checkerFor();

      await checker.checkItemUsage('content_text', 1);
      await checker.checkItemUsage('content_text', 1);

      expect(fake.usageGets()).toHaveLength(2);
      expect(fake.extensionRequests()).toHaveLength(0);
    });

    it('flags check-failed - never "unused" - when the API stays rate-limited', async () => {
      const { fake, checker } = checkerFor({ forced429Count: 2 });

      const pending = checker.checkItemUsage('content_text', 1);
      await vi.advanceTimersByTimeAsync(USAGE_RETRY_DEFAULT_DELAY_MS);

      expect(await pending).toEqual(createUncheckedUsageInfo('check-failed'));
      expect(fake.usageGets()).toHaveLength(2);
    });

    it('flags check-failed when a usage request fails', async () => {
      const network = checkerFor();
      network.fake.api.get.mockRejectedValueOnce(new Error('Network Error'));
      const server = checkerFor({ usageByKey: { 'content_text:1': [onOtherPage] }, failures: { pages_content: HTTP_SERVER_ERROR } });

      expect(await network.checker.checkItemUsage('content_text', 1)).toEqual(createUncheckedUsageInfo('check-failed'));
      expect(await server.checker.checkItemUsage('content_text', 1)).toEqual(createUncheckedUsageInfo('check-failed'));
    });

    it('flags check-failed when the API answered without rows', async () => {
      const { fake, checker } = checkerFor();
      fake.api.get.mockResolvedValueOnce({ status: 200, statusText: '', data: {} });

      expect(await checker.checkItemUsage('content_text', 1)).toEqual(createUncheckedUsageInfo('check-failed'));
    });

    it('flags no-permission when the role may not read a relation that can hold the item (own-risk path)', async () => {
      const { checker } = checkerFor({
        usageByKey: { 'content_text:1': [onPage, { id: POST_ID, collection: 'posts', field: 'content' }] },
        failures: { posts_content: HTTP_FORBIDDEN }
      });

      // The usage found is kept: shown with the reason, never only the own-risk text (#5)
      expect(await checker.checkItemUsage('content_text', 1, 10)).toMatchObject({
        hasUncheckedUsage: true,
        uncheckedReason: 'no-permission',
        totalCount: 1,
        locations: [expect.objectContaining({ collection: PAGE_COLLECTION, id: PAGE_ID, field: 'content' })]
      });
    });

    it('lists the places a cut-off answer found, each to acknowledge, with check-failed (final review #6)', async () => {
      const elsewhere: UsageLocationFixture[] = [60, 61, 62].map((id) => ({ id, collection: PAGE_COLLECTION, field: 'content' }));
      const { fake, checker } = checkerFor({ usageByKey: { 'content_text:1': elsewhere } });
      const get = fake.api.get;
      // The server's QUERY_LIMIT_MAX cut the answer: two of the three matching rows came back
      fake.api.get = vi.fn(async (url: string, config?: any) => {
        const answer: any = await get(url, config);
        return requestedItemKeys(config).length > 0
          ? { ...answer, data: { ...answer.data, data: answer.data.data.slice(0, 2) } }
          : answer;
      }) as typeof get;

      const result = await checker.checkItemUsage('content_text', 1, null);

      expect(result).toMatchObject({ hasUncheckedUsage: true, uncheckedReason: 'check-failed', totalCount: 2, canDelete: false });
      expect(result.locations.map((location) => location.id)).toEqual([60, 61]);
    });

    it('flags check-failed without a request when the relations of the data model are not known', async () => {
      const fake = createFakeUsageApi();
      const checker = new RelationChecker(fake.api, PAGE_ID, PAGE_COLLECTION, 'content');

      expect(await checker.checkItemUsage('content_text', 1)).toEqual(createUncheckedUsageInfo('check-failed'));
      expect(fake.requests).toHaveLength(0);
    });
  });

  describe('the native usage check (Task 14)', () => {
    const inArticle: UsageLocationFixture = { id: POST_ID, collection: 'articles', field: 'blocks', junction_id: 10 };
    const ownRow: UsageLocationFixture = { ...onPage, junction_id: 10 };

    it('finds the block in pages.content and articles.blocks; "Delete permanently" requires acknowledging the article (Codex counterexample)', async () => {
      const { fake, checker } = checkerFor({ usageByKey: { 'content_text:1': [ownRow, inArticle] } });

      const result = await checker.checkItemUsage('content_text', 1, 10);

      expect(fake.usageGets().map((request) => request.url).sort()).toEqual(['/items/articles_blocks', '/items/pages_content', '/items/pages_content_blocks']);
      expect(result.locations).toEqual([
        { collection: PAGE_COLLECTION, id: PAGE_ID, field: 'content', title: `${PAGE_COLLECTION} #${PAGE_ID}`, status: undefined, junction_id: 10 },
        { collection: 'articles', id: POST_ID, field: 'blocks', title: `articles #${POST_ID}`, status: undefined, junction_id: 10 }
      ]);
      // The own row is recognised by parent, field and junction key - the article's row has the same junction key
      expect(result).toMatchObject({ totalCount: 2, currentPageUsage: true, canDelete: false, deletedRowIndex: 0 });
    });

    it('needs no acknowledgement for the block\'s own row when nothing else uses the item', async () => {
      const { checker } = checkerFor({ usageByKey: { 'content_text:1': [ownRow] } });

      expect(await checker.checkItemUsage('content_text', 1, 10)).toMatchObject({ totalCount: 1, canDelete: true, deletedRowIndex: 0 });
    });

    it('shows a role without admin access what it can read, as not verified: the own row, and every other usage to acknowledge (R52)', async () => {
      const { checker } = checkerFor({ usageByKey: { 'content_text:1': [ownRow, inArticle] }, admin: false });

      const result = await checker.checkItemUsage('content_text', 1, 10);

      expect(result).toMatchObject({
        hasUncheckedUsage: true,
        uncheckedReason: 'partial-access',
        totalCount: 2,
        currentPageUsage: true,
        canDelete: false,
        deletedRowIndex: 0
      });
      expect(result.locations.map((location) => location.collection)).toEqual([PAGE_COLLECTION, 'articles']);
    });

    it('is not verified when a saved content version of a collection that can use the item exists; the usages stay listed (#4)', async () => {
      const { fake, checker } = checkerFor({
        usageByKey: { 'content_text:1': [ownRow, inArticle] },
        versions: [{ id: 'v1', collection: 'articles', item: '1' }]
      });

      const result = await checker.checkItemUsage('content_text', 1, 10);

      expect(fake.versionGets()).toHaveLength(1);
      expect(result).toMatchObject({ hasUncheckedUsage: true, uncheckedReason: 'versions', totalCount: 2, deletedRowIndex: 0 });
    });

    it('names the places by their titles; a place without one keeps "collection #key"', async () => {
      const { checker } = checkerFor({
        usageByKey: { 'content_text:1': [ownRow, inArticle] },
        displayTemplates: { [PAGE_COLLECTION]: '{{title}}', articles: '{{title}}' },
        parentRows: { [PAGE_COLLECTION]: [{ id: PAGE_ID, title: 'Home' }], articles: [{ id: POST_ID, title: '' }] }
      });

      const result = await checker.checkItemUsage('content_text', 1, 10);

      expect(result.locations.map((location) => location.title)).toEqual(['Home', `articles #${POST_ID}`]);
      expect(result.canDelete).toBe(false);
      expect(result.hasUncheckedUsage).toBeUndefined();
    });

    it('checks without titles when asked to (the re-check before the delete), and loads them later for an answer shown', async () => {
      const { fake, checker } = checkerFor({
        usageByKey: { 'content_text:1': [ownRow, inArticle] },
        displayTemplates: { [PAGE_COLLECTION]: '{{title}}' },
        parentRows: { [PAGE_COLLECTION]: [{ id: PAGE_ID, title: 'Home' }] }
      });

      const untitled = await checker.checkItemUsage('content_text', 1, 10, { titles: false });
      expect(fake.titleGets()).toHaveLength(0);
      expect(untitled.locations.map((location) => location.title)).toEqual([`${PAGE_COLLECTION} #${PAGE_ID}`, `articles #${POST_ID}`]);

      const titled = await checker.withLocationTitles(untitled);
      expect(fake.titleGets()).toHaveLength(1);
      expect(titled.locations.map((location) => location.title)).toEqual(['Home', `articles #${POST_ID}`]);
      expect(isSameUsage(untitled, titled)).toBe(true);
    });

    it('checks items of a collection keyed by a slug like any other (no "unsupported key" anymore)', async () => {
      const { checker } = checkerFor({ usageByKey: { 'hero_blocks:hero': [{ ...ownRow }, onOtherPage] } });

      const result = await checker.checkItemUsage('hero_blocks', 'hero', 10);

      expect(result).toMatchObject({ totalCount: 2, canDelete: false, deletedRowIndex: 0 });
      expect(result.hasUncheckedUsage).toBeUndefined();
    });
  });

  describe('M2O fields with a reverse alias on the block collection (R53b)', () => {
    const aliased = (collection: string, field: string, oneField: string) =>
      ({ ...m2oRelation(collection, field, 'content_text'), meta: { one_field: oneField, junction_field: null } });
    const ownJunctionRow = { id: 10, pages_id: PAGE_ID, item: '1', collection: 'content_text', sort: 1 };
    const GALLERY_SIZE = 20;

    function nativeChecker(tables: Record<string, Array<Record<string, unknown>>>, options: { displayTemplates?: Record<string, string>; queryLimitMax?: number } = {}) {
      const fake = createNativeUsageApi({
        relations: [...m2aRelations(PAGE_COLLECTION, 'content', ['content_text']), aliased('articles', 'hero', 'articles'), aliased('gallery_items', 'gallery', 'items')],
        tables: { pages_content: [ownJunctionRow], ...tables },
        ...options
      });
      return { fake, checker: new RelationChecker(fake.api, PAGE_ID, PAGE_COLLECTION, 'content', fake.schema) };
    }

    it('shows articles.hero - an M2O whose reverse alias is on the block collection - as a group to acknowledge', async () => {
      const { checker } = nativeChecker({ articles: [{ id: 9, hero: 1, title: 'Launch' }] }, { displayTemplates: { articles: '{{title}}' } });

      const result = await checker.checkItemUsage('content_text', 1, 10);

      expect(result.groups).toEqual([{ collection: 'articles', field: 'hero', locations: [{ collection: 'articles', id: 9, field: 'hero', title: 'Launch' }] }]);
      expect(result.locations).toHaveLength(1);
      expect(result).toMatchObject({ totalCount: 2, currentPageUsage: true, canDelete: false, deletedRowIndex: 0 });
    });

    it('puts the 20 child items of a gallery block into one group', async () => {
      const children = Array.from({ length: GALLERY_SIZE }, (_, index) => ({ id: index + 1, gallery: 1 }));
      const { checker } = nativeChecker({ gallery_items: children });

      const result = await checker.checkItemUsage('content_text', 1, 10);

      expect(result.groups).toHaveLength(1);
      expect(result.groups![0]).toMatchObject({ collection: 'gallery_items', field: 'gallery' });
      expect(result.groups![0].locations).toHaveLength(GALLERY_SIZE);
      expect(result).toMatchObject({ totalCount: GALLERY_SIZE + 1, canDelete: false });
    });

    it('passes on that the server cut a group off (unverified, not complete)', async () => {
      const LIMIT = 5;
      const children = Array.from({ length: GALLERY_SIZE }, (_, index) => ({ id: index + 1, gallery: 1 }));
      const { checker } = nativeChecker({ gallery_items: children }, { queryLimitMax: LIMIT });

      const result = await checker.checkItemUsage('content_text', 1, 10);

      expect(result).toMatchObject({ hasUncheckedUsage: true, uncheckedReason: 'check-failed', canDelete: false });
      expect(result.groups).toEqual([expect.objectContaining({ collection: 'gallery_items', field: 'gallery', complete: false })]);
      expect(result.groups![0].locations).toHaveLength(LIMIT);
    });

    it('lists no group when no row references the item', async () => {
      const { checker } = nativeChecker({});

      const result = await checker.checkItemUsage('content_text', 1, 10);

      expect(result).not.toHaveProperty('groups');
      expect(result).toMatchObject({ totalCount: 1, canDelete: true });
    });
  });

  describe('a current page whose primary key is 0 (G4 fix 2 #10)', () => {
    it('counts its own use on that page as the current page, not as another place', async () => {
      const { checker } = checkerFor({ usageByKey: { 'content_text:1': [{ id: 0, collection: PAGE_COLLECTION, field: 'content' }] } }, 0);

      const result = await checker.checkItemUsage('content_text', 1);

      expect(result.currentPageUsage).toBe(true);
      expect(result.canDelete).toBe(true);
    });
  });

  describe('checkMultipleItemsUsage', () => {
    it('checks several items with one request per referencing relation and the same matching rule', async () => {
      const { fake, checker } = checkerFor({
        usageByKey: {
          'content_text:1': [inExpandableWithSameId],
          'content_text:2': [{ ...onPage, id: String(PAGE_ID) }],
          'content_image:3': []
        }
      });

      const result = await checker.checkMultipleItemsUsage([
        { collection: 'content_text', id: 1 },
        { collection: 'content_text', id: 2 },
        { collection: 'content_image', id: 3 }
      ]);

      // pages.content_blocks, expandable.main and pages.content: each asked once for all three items
      expect(fake.usageGets()).toHaveLength(3);
      expect(result.get('content_text:1')).toMatchObject({ currentPageUsage: false, canDelete: false });
      expect(result.get('content_text:2')).toMatchObject({ currentPageUsage: true, canDelete: true });
      expect(result.get('content_image:3')).toMatchObject({ totalCount: 0, canDelete: true });
    });
  });

  describe('isSameUsage (R42)', () => {
    const here = { collection: 'pages', id: 5, field: 'content', title: 'Home', junction_id: 10 };
    const there = { collection: 'pages', id: 6, field: 'content', title: 'About', junction_id: 20 };
    const usage = (locations: Array<typeof here>, extra: Record<string, unknown> = {}) => ({
      totalCount: locations.length,
      currentPageUsage: true,
      locations,
      canDelete: locations.length === 1,
      deletedRowIndex: 0,
      ...extra
    });

    it('is the same answer for the same usages in another order, with other titles', () => {
      expect(isSameUsage(usage([here, there]), usage([{ ...here, title: 'Renamed' }, there]))).toBe(true);
      expect(isSameUsage(
        usage([here, there]),
        { ...usage([there, here]), deletedRowIndex: 1 }
      )).toBe(true);
    });

    it('compares the grouped references too: their relation and items, in any order (R53b)', () => {
      const group = (ids: number[]) => ({
        collection: 'gallery_items',
        field: 'gallery',
        locations: ids.map((id) => ({ collection: 'gallery_items', id, field: 'gallery' }))
      });

      expect(isSameUsage(usage([here], { groups: [group([1, 2])] }), usage([here], { groups: [group([2, 1])] }))).toBe(true);
      expect(isSameUsage(usage([here], { groups: [group([1, 2])] }), usage([here], { groups: [group([1, 3])] }))).toBe(false);
      expect(isSameUsage(usage([here]), usage([here], { groups: [group([1])] }))).toBe(false);
      expect(isSameUsage(usage([here], { groups: [group([1])] }), usage([here], { groups: [{ ...group([1]), field: 'cover' }] }))).toBe(false);
    });

    it('is another answer when a usage was added or removed', () => {
      expect(isSameUsage(usage([here]), usage([here, there]))).toBe(false);
      expect(isSameUsage(usage([here, there]), usage([here]))).toBe(false);
    });

    it('is another answer when the same place uses the item through another junction row', () => {
      expect(isSameUsage(usage([here, there]), usage([here, { ...there, junction_id: 21 }]))).toBe(false);
    });

    it('is another answer when the row being deleted, the count or the verification differs', () => {
      expect(isSameUsage(usage([here, there]), { ...usage([here, there]), deletedRowIndex: 1 })).toBe(false);
      expect(isSameUsage(usage([here]), { ...usage([here]), totalCount: 2 })).toBe(false);
      expect(isSameUsage(createUncheckedUsageInfo('check-failed'), createUncheckedUsageInfo('no-permission'))).toBe(false);
      expect(isSameUsage(createUncheckedUsageInfo('check-failed'), createUncheckedUsageInfo('check-failed'))).toBe(true);
    });
  });

  describe('isSameUsageLocation / partitionUsageLocations', () => {
    it('requires collection and id to match', () => {
      expect(isSameUsageLocation({ collection: 'pages', id: 5 }, { collection: 'pages', id: '5' })).toBe(true);
      expect(isSameUsageLocation({ collection: 'expandable', id: 5 }, { collection: 'pages', id: 5 })).toBe(false);
      expect(isSameUsageLocation({ collection: 'pages', id: 6 }, { collection: 'pages', id: 5 })).toBe(false);
    });

    it('falls back to id-only matching when the current collection is unknown', () => {
      expect(isSameUsageLocation({ collection: 'expandable', id: 5 }, { id: 5 })).toBe(true);
    });

    it('never matches without a current item id', () => {
      expect(isSameUsageLocation({ collection: 'pages', id: 5 }, null)).toBe(false);
      expect(isSameUsageLocation({ collection: 'pages', id: 5 }, { collection: 'pages', id: '' })).toBe(false);
      expect(isSameUsageLocation({ collection: 'pages', id: 5 }, { collection: 'pages', id: null })).toBe(false);
    });

    it('partitions locations into current and external', () => {
      const locations = [
        { collection: 'pages', id: 5 },
        { collection: 'expandable', id: 5 },
        { collection: 'pages', id: 7 }
      ];

      const { current, external } = partitionUsageLocations(locations, { collection: 'pages', id: 5 });

      expect(current).toEqual([{ collection: 'pages', id: 5 }]);
      expect(external).toEqual([{ collection: 'expandable', id: 5 }, { collection: 'pages', id: 7 }]);
    });
  });

  describe('toBlockUsageInfo', () => {
    const current = { collection: 'pages', id: 5 };
    const verified = (locations: Array<{ collection: string; id: number | string }>): ItemUsageEntry => ({
      status: 'verified',
      locations,
      summary: { total_count: locations.length }
    });

    it('returns null when the block is only used on the item being edited', () => {
      expect(toBlockUsageInfo(verified([{ collection: 'pages', id: 5 }]), current)).toBeNull();
    });

    it('counts other places and additional uses on the item being edited', () => {
      const usage = toBlockUsageInfo(verified([
        { collection: 'pages', id: 5 },
        { collection: 'pages', id: '5' },
        { collection: 'pages', id: 7 }
      ]), current);

      expect(usage).toMatchObject({ usageCount: 2, externalCount: 1, internalCount: 1 });
      expect(usage?.externalLocations).toEqual([{ collection: 'pages', id: 7 }]);
    });

    it('treats another collection with the same id as another place', () => {
      const usage = toBlockUsageInfo(verified([
        { collection: 'pages', id: 5 },
        { collection: 'expandable', id: 5 }
      ]), current);

      expect(usage).toMatchObject({ externalCount: 1, internalCount: 0 });
    });

    it('returns null for unverified usage without places found', () => {
      expect(toBlockUsageInfo({ status: 'unverified', reason: 'rate-limited' }, current)).toBeNull();
      expect(toBlockUsageInfo({ status: 'unverified', reason: 'error', locations: [] }, current)).toBeNull();
    });

    it('shows the places found of usage that is not verified, as not complete (R52)', () => {
      const usage = toBlockUsageInfo({
        status: 'unverified',
        reason: 'partial-access',
        locations: [{ collection: 'pages', id: 5 }, { collection: 'pages', id: 7 }]
      }, current);

      expect(usage).toMatchObject({ usageCount: 1, externalCount: 1, internalCount: 0, complete: false });
      expect(usage?.usageSummary).toEqual({ total_count: 2, by_collection: {}, by_status: {} });
    });

    it('marks verified usage as complete', () => {
      expect(toBlockUsageInfo(verified([{ collection: 'pages', id: 5 }, { collection: 'pages', id: 7 }]), current)?.complete).toBe(true);
    });
  });
});
