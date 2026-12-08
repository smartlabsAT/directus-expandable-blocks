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
  HTTP_NOT_FOUND,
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
  return { fake, checker: new RelationChecker(fake.api, pageId, pageCollection, pageField) };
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

      it('lets the first row on the page stand for the block when the usage API sends no junction keys', async () => {
        const { checker } = checkerFor({ usageByKey: { 'content_text:1': [onOtherPage, onPage, onPage] } });

        const result = await checker.checkItemUsage('content_text', 1, 10);

        expect(result).toMatchObject({ canDelete: false, deletedRowIndex: 1 });
      });

      it('takes the row of the field being edited for the block - never another field\'s row with the same junction key (G3 fix 2 #5)', async () => {
        const footer: UsageLocationFixture = { ...onPage, field: 'footer', junction_id: 10 };
        const { checker } = checkerFor({ usageByKey: { 'content_text:1': [footer, onPageRow(10)] } });

        const result = await checker.checkItemUsage('content_text', 1, 10);

        expect(result).toMatchObject({ canDelete: false, deletedRowIndex: 1 });
      });

      it('names no row when the usage API does not name the field, or the field being edited is unknown (G3 fix 2 #5)', async () => {
        const withoutField: UsageLocationFixture = { id: PAGE_ID, collection: PAGE_COLLECTION, junction_id: 10 };
        const named = checkerFor({ usageByKey: { 'content_text:1': [withoutField] } }).checker;
        const unnamed = checkerFor({ usageByKey: { 'content_text:1': [onPageRow(10)] } }, PAGE_ID, PAGE_COLLECTION, null).checker;

        expect(await named.checkItemUsage('content_text', 1, 10)).toMatchObject({ canDelete: false, deletedRowIndex: null });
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

      expect(fake.detailPosts()).toHaveLength(2);
      expect(fake.healthGets()).toHaveLength(1);
    });

    it('flags check-failed - never "unused" - when the API stays rate-limited', async () => {
      const { fake, checker } = checkerFor({ forced429Count: 2 });

      const pending = checker.checkItemUsage('content_text', 1);
      await vi.advanceTimersByTimeAsync(USAGE_RETRY_DEFAULT_DELAY_MS);

      expect(await pending).toEqual(createUncheckedUsageInfo('check-failed'));
      expect(fake.detailPosts()).toHaveLength(2);
      expect(fake.nativeContentGets()).toHaveLength(0);
    });

    it('flags check-failed when the usage request fails', async () => {
      const { fake, checker } = checkerFor();
      fake.api.post.mockRejectedValueOnce(new Error('Network Error'));

      expect(await checker.checkItemUsage('content_text', 1)).toEqual(createUncheckedUsageInfo('check-failed'));
    });

    it('flags check-failed when the API returned no usage data', async () => {
      const { fake, checker } = checkerFor();
      fake.api.post.mockResolvedValueOnce({ status: 200, statusText: '', data: { data: [{ id: 1 }] } });

      expect(await checker.checkItemUsage('content_text', 1)).toEqual(createUncheckedUsageInfo('check-failed'));
    });

    it('flags no-permission when the API does not return the item', async () => {
      const { fake, checker } = checkerFor();
      fake.api.post.mockResolvedValueOnce({ status: 200, statusText: '', data: { data: [] } });

      expect(await checker.checkItemUsage('content_text', 1)).toEqual(createUncheckedUsageInfo('no-permission'));
    });

    it('flags usage-api-unavailable without a usage request when the API is not installed', async () => {
      const { fake, checker } = checkerFor({ healthStatus: HTTP_NOT_FOUND });

      expect(await checker.checkItemUsage('content_text', 1)).toEqual(createUncheckedUsageInfo('usage-api-unavailable'));
      expect(fake.detailPosts()).toHaveLength(0);
    });

    it('flags check-failed (not "not installed") when the health probe itself is rate-limited', async () => {
      const { fake, checker } = checkerFor({ limiterLimit: 0 });

      expect(await checker.checkItemUsage('content_text', 1)).toEqual(createUncheckedUsageInfo('check-failed'));
      expect(fake.detailPosts()).toHaveLength(0);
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

  describe('collections whose primary key is not id (G4 #8)', () => {
    it('says why the usage cannot be checked, without asking the usage API (it finds items by id only)', async () => {
      const fake = createFakeUsageApi({ usageByKey: { 'hero_blocks:hero': [onOtherPage] } });
      const checker = new RelationChecker(
        fake.api, PAGE_ID, PAGE_COLLECTION, 'content', (collection) => (collection === 'hero_blocks' ? 'slug' : 'id')
      );

      expect(await checker.checkItemUsage('hero_blocks', 'hero')).toEqual(createUncheckedUsageInfo('unsupported-key'));
      expect(fake.detailPosts()).toHaveLength(0);
    });
  });

  describe('checkMultipleItemsUsage', () => {
    it('checks several items with one request per collection and the same matching rule', async () => {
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

      expect(fake.detailPosts()).toHaveLength(2);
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

    it('returns null for unverified usage', () => {
      expect(toBlockUsageInfo({ status: 'unverified', reason: 'rate-limited' }, current)).toBeNull();
    });
  });
});
