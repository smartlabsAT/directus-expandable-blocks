import { describe, it, expect, vi, beforeEach } from 'vitest';
import { RelationChecker, isSameUsageLocation, partitionUsageLocations, toBlockUsageInfo } from '@/services/RelationChecker';
import type { ItemUsageEntry } from '@/services/usage-service';

// Mock the API client
const mockGetItemUsage = vi.fn();
const mockIsFeatureAvailable = vi.fn();
const mockLoadItemsWithRelations = vi.fn();

vi.mock('@/services/api-client', () => ({
  createApiClient: vi.fn(() => ({
    isFeatureAvailable: mockIsFeatureAvailable,
    getItemUsage: mockGetItemUsage,
    loadItemsWithRelations: mockLoadItemsWithRelations
  }))
}));

// Mock logger
vi.mock('@/utils/logger-wrapper', () => ({
  logDebug: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn()
}));

describe('RelationChecker', () => {
  let mockApi: any;
  let relationChecker: RelationChecker;

  beforeEach(() => {
    vi.clearAllMocks();
    
    mockApi = {
      post: vi.fn(),
      get: vi.fn(),
      delete: vi.fn()
    };
    
    // Setup default behavior
    mockIsFeatureAvailable.mockResolvedValue(true);
    mockGetItemUsage.mockResolvedValue(null);
    mockLoadItemsWithRelations.mockResolvedValue([]);
    
    relationChecker = new RelationChecker(mockApi, 'page-123');
  });

  describe('checkItemUsage', () => {
    it('should return no usage when item is not used', async () => {
      mockGetItemUsage.mockResolvedValue({
        total_count: 0,
        locations: []
      });

      const result = await relationChecker.checkItemUsage('content_text', 1);

      expect(result.totalCount).toBe(0);
      expect(result.currentPageUsage).toBe(false);
      expect(result.locations).toEqual([]);
      expect(result.canDelete).toBe(true);
    });

    it('should detect current page usage', async () => {
      mockGetItemUsage.mockResolvedValue({
        total_count: 1,
        locations: [
          { collection: 'pages', id: 'page-123', field: 'blocks' }
        ]
      });

      const result = await relationChecker.checkItemUsage('content_text', 1);

      // Check the basic structure
      expect(result.totalCount).toBe(1);
      expect(result.currentPageUsage).toBe(true);
      expect(result.locations).toBeDefined();
      expect(result.canDelete).toBe(true); // Can delete if only used on current page
    });

    it('should detect multiple usages', async () => {
      mockGetItemUsage.mockResolvedValue({
        total_count: 3,
        locations: [
          { collection: 'pages', id: 'page-123', field: 'blocks' },
          { collection: 'pages', id: 'page-456', field: 'blocks' },
          { collection: 'posts', id: 'post-789', field: 'content' }
        ]
      });

      const result = await relationChecker.checkItemUsage('content_text', 1);

      expect(result).toEqual({
        totalCount: 3,
        currentPageUsage: true,
        locations: expect.any(Array),
        canDelete: false
      });
      expect(result!.locations).toHaveLength(3);
    });

    it('should handle API errors gracefully', async () => {
      mockGetItemUsage.mockRejectedValue(new Error('API Error'));

      const result = await relationChecker.checkItemUsage('content_text', 1);

      expect(result.totalCount).toBe(0);
      expect(result.currentPageUsage).toBe(false);
      expect(result.locations).toEqual([]);
      expect(result.canDelete).toBe(true);
      expect(result.hasUncheckedUsage).toBe(true);
      expect(result.uncheckedReason).toBe('check-failed');
    });

    it('flags usage-api-unavailable only when the usage API is not installed', async () => {
      mockIsFeatureAvailable.mockResolvedValue(false);
      const checker = new RelationChecker(mockApi, 'page-123', 'pages');

      const result = await checker.checkItemUsage('content_text', 1);

      expect(result).toMatchObject({ hasUncheckedUsage: true, uncheckedReason: 'usage-api-unavailable' });
      expect(mockLoadItemsWithRelations).not.toHaveBeenCalled();
    });

    it('flags no-permission when the item cannot be read', async () => {
      mockGetItemUsage.mockResolvedValue(null);
      mockLoadItemsWithRelations.mockResolvedValue([]);

      const result = await relationChecker.checkItemUsage('content_text', 1);

      expect(result).toMatchObject({ hasUncheckedUsage: true, uncheckedReason: 'no-permission' });
    });

    it('flags check-failed when the usage API returned no usage data', async () => {
      mockGetItemUsage.mockResolvedValue(null);
      mockLoadItemsWithRelations.mockResolvedValue([{ id: 1, title: 'native fallback without usage fields' }]);

      const result = await relationChecker.checkItemUsage('content_text', 1);

      expect(result).toMatchObject({ hasUncheckedUsage: true, uncheckedReason: 'check-failed' });
    });

    it('should handle no permission response', async () => {
      mockGetItemUsage.mockResolvedValue(null);

      const result = await relationChecker.checkItemUsage('content_text', 1);

      expect(result.totalCount).toBe(0);
      expect(result.currentPageUsage).toBe(false);
      expect(result.locations).toEqual([]);
      expect(result.canDelete).toBe(true);
      // When API returns null but feature is available, hasUncheckedUsage is true
      expect(result.hasUncheckedUsage).toBe(true);
    });
  });

  describe('checkMultipleItemsUsage', () => {
    it('should check multiple items and return a map', async () => {
      // Mock response for batch loading
      mockLoadItemsWithRelations.mockResolvedValue([
        {
          id: 1,
          usage_summary: { total_count: 1 },
          usage_locations: [
            { collection: 'pages', id: 'page-123', field: 'blocks' }
          ]
        },
        {
          id: 2,
          usage_summary: { total_count: 2 },
          usage_locations: [
            { collection: 'pages', id: 'page-456', field: 'blocks' },
            { collection: 'posts', id: 'post-789', field: 'content' }
          ]
        }
      ]);

      const items = [
        { collection: 'content_text', id: 1 },
        { collection: 'content_text', id: 2 }
      ];

      const result = await relationChecker.checkMultipleItemsUsage(items);

      expect(result.size).toBe(2);
      expect(result.get('content_text:1')).toMatchObject({
        totalCount: 1,
        currentPageUsage: true
      });
      expect(result.get('content_text:2')).toMatchObject({
        totalCount: 2,
        currentPageUsage: false
      });
    });
  });

  // Usage locations of different parent collections can share an id
  // (pages #5 vs expandable #5); only the item being edited is the "current page".
  describe('current page matching across collections', () => {
    const flushFeatureCheck = () => new Promise((resolve) => setTimeout(resolve, 0));

    it('does not treat another collection with the same id as the current page', async () => {
      const checker = new RelationChecker(mockApi, 5, 'pages');
      mockGetItemUsage.mockResolvedValue({
        total_count: 1,
        locations: [{ collection: 'expandable', id: 5, field: 'blocks' }]
      });

      const result = await checker.checkItemUsage('content_text', 1);

      expect(result.currentPageUsage).toBe(false);
      expect(result.canDelete).toBe(false);
    });

    it('matches the current page by collection and id, tolerant to string/number ids', async () => {
      const checker = new RelationChecker(mockApi, '5', 'pages');
      mockGetItemUsage.mockResolvedValue({
        total_count: 2,
        locations: [
          { collection: 'pages', id: 5, field: 'blocks' },
          { collection: 'expandable', id: 5, field: 'blocks' }
        ]
      });

      const result = await checker.checkItemUsage('content_text', 1);

      expect(result.currentPageUsage).toBe(true);
      expect(result.canDelete).toBe(false);
    });

    it('applies the same rule in checkMultipleItemsUsage', async () => {
      const checker = new RelationChecker(mockApi, 5, 'pages');
      await flushFeatureCheck();
      mockLoadItemsWithRelations.mockResolvedValue([
        { id: 1, usage_summary: { total_count: 1 }, usage_locations: [{ collection: 'expandable', id: 5, field: 'blocks' }] },
        { id: 2, usage_summary: { total_count: 1 }, usage_locations: [{ collection: 'pages', id: '5', field: 'blocks' }] }
      ]);

      const result = await checker.checkMultipleItemsUsage([
        { collection: 'content_text', id: 1 },
        { collection: 'content_text', id: 2 }
      ]);

      expect(result.get('content_text:1')).toMatchObject({ currentPageUsage: false, canDelete: false });
      expect(result.get('content_text:2')).toMatchObject({ currentPageUsage: true, canDelete: true });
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
