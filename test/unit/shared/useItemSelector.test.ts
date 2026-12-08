/**
 * Tests for shared useItemSelector composable
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useItemSelector } from '../../../src/shared/composables/useItemSelector';
import type { ItemSelectorConfig } from '../../../src/shared/types/ItemSelectorConfig';
import { createScopedLogger } from '../../../src/utils/logger-wrapper';
import { createNativeUsageApi, m2aRelations } from '../../helpers/fake-usage-api';
import type { RelationLike } from '../../../src/utils/m2a-relation';

/** The relations store of the app: absent (null) in hosts without one - then no usage is shown */
const appStores = vi.hoisted(() => ({ relations: null as RelationLike[] | null }));

// Mock dependencies
vi.mock('@directus/extensions-sdk', () => ({
  useStores: () => ({
    useFieldsStore: () => ({
      getPrimaryKeyFieldForCollection: (collection: string) => ({ field: collection === 'hero_blocks' ? 'slug' : 'id' })
    }),
    useCollectionsStore: () => ({
      getCollection: vi.fn((name: string) => ({
        name: name,
        meta: {
          icon: 'box'
        }
      }))
    }),
    useUserStore: () => ({ isAdmin: true }),
    ...(appStores.relations ? { useRelationsStore: () => ({ relations: appStores.relations }) } : {})
  })
}));

vi.mock('../../../src/services/api-client', () => ({
  createApiClient: vi.fn(() => ({
    getCollectionMetadata: vi.fn().mockResolvedValue({
      fields: [],
      translations: null
    }),
    searchItems: vi.fn().mockResolvedValue({
      data: [],
      meta: { filter_count: 0 }
    }),
    loadItemsWithRelations: vi.fn().mockResolvedValue([])
  }))
}));

vi.mock('../../../src/utils/error-helpers', () => ({
  handleApiError: vi.fn((error) => error.message || 'API Error')
}));

vi.mock('../../../src/utils/logger-wrapper', () => ({
  createScopedLogger: vi.fn(() => ({
    debug: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    log: vi.fn()
  }))
}));

describe('useItemSelector (Shared)', () => {
  let mockApi: any;
  
  beforeEach(() => {
    mockApi = {
      get: vi.fn(),
      post: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn()
    };
    
    vi.clearAllMocks();
  });

  it('should initialize with default configuration', () => {
    const itemSelector = useItemSelector(mockApi);
    
    expect(itemSelector.config.loggerPrefix).toBe('[ItemSelector]');
    expect(itemSelector.config.allowLink).toBe(true);
    expect(itemSelector.config.allowDuplicate).toBe(true);
    expect(itemSelector.config.defaultItemsPerPage).toBe(100);
    expect(itemSelector.config.defaultLanguage).toBe('en-US');
  });

  it('should accept custom configuration', () => {
    const config: ItemSelectorConfig = {
      loggerPrefix: '[TestExtension]',
      allowLink: false,
      allowDuplicate: true,
      defaultItemsPerPage: 50,
      defaultLanguage: 'de-DE',
      debug: true,
      collectionIcons: {
        'test_collection': 'test_icon'
      },
      fieldMappings: {
        'api_field': 'Display Field'
      }
    };

    const itemSelector = useItemSelector(mockApi, ['test_collection'], config);
    
    expect(itemSelector.config.loggerPrefix).toBe('[TestExtension]');
    expect(itemSelector.config.allowLink).toBe(false);
    expect(itemSelector.config.allowDuplicate).toBe(true);
    expect(itemSelector.config.defaultItemsPerPage).toBe(50);
    expect(itemSelector.config.defaultLanguage).toBe('de-DE');
    expect(itemSelector.config.debug).toBe(true);
    expect(itemSelector.config.collectionIcons).toEqual({ 'test_collection': 'test_icon' });
    expect(itemSelector.config.fieldMappings).toEqual({ 'api_field': 'Display Field' });
  });

  it('should return reactive state properties', () => {
    const itemSelector = useItemSelector(mockApi);
    
    // Check that all expected reactive properties exist
    expect(itemSelector.isOpen).toBeDefined();
    expect(itemSelector.selectedCollection).toBeDefined();
    expect(itemSelector.selectedCollectionName).toBeDefined();
    expect(itemSelector.selectedCollectionIcon).toBeDefined();
    expect(itemSelector.searchQuery).toBeDefined();
    expect(itemSelector.availableItems).toBeDefined();
    expect(itemSelector.loading).toBeDefined();
    expect(itemSelector.loadingDetails).toBeDefined();
    expect(itemSelector.availableFields).toBeDefined();
    expect(itemSelector.itemRelations).toBeDefined();
    expect(itemSelector.apiError).toBeDefined();
    
    // Translation state
    expect(itemSelector.translationInfo).toBeDefined();
    expect(itemSelector.selectedLanguage).toBeDefined();
    expect(itemSelector.availableLanguages).toBeDefined();
    
    // Pagination
    expect(itemSelector.currentPage).toBeDefined();
    expect(itemSelector.itemsPerPage).toBeDefined();
    expect(itemSelector.totalItems).toBeDefined();
    
    // Sorting
    expect(itemSelector.sortField).toBeDefined();
    expect(itemSelector.sortDirection).toBeDefined();
  });

  it('should return expected methods', () => {
    const itemSelector = useItemSelector(mockApi);
    
    expect(typeof itemSelector.open).toBe('function');
    expect(typeof itemSelector.close).toBe('function');
    expect(typeof itemSelector.loadItems).toBe('function');
    expect(typeof itemSelector.handleSearch).toBe('function');
    expect(typeof itemSelector.handlePageChange).toBe('function');
    expect(typeof itemSelector.getTranslatedFieldValue).toBe('function');
    expect(typeof itemSelector.isFieldTranslatable).toBe('function');
    expect(typeof itemSelector.updateSort).toBe('function');
    expect(typeof itemSelector.updateItemsPerPage).toBe('function');
  });

  it('should initialize with default language from config', () => {
    const config: ItemSelectorConfig = {
      defaultLanguage: 'fr-FR'
    };

    const itemSelector = useItemSelector(mockApi, [], config);
    
    expect(itemSelector.selectedLanguage.value).toBe('fr-FR');
  });

  it('should initialize items per page from config', () => {
    const config: ItemSelectorConfig = {
      defaultItemsPerPage: 25
    };

    const itemSelector = useItemSelector(mockApi, [], config);
    
    expect(itemSelector.itemsPerPage.value).toBe(25);
  });

  it('should handle close method correctly', () => {
    const itemSelector = useItemSelector(mockApi);
    
    // Set some state
    itemSelector.isOpen.value = true;
    itemSelector.selectedCollection.value = 'test';
    
    itemSelector.close();
    
    expect(itemSelector.isOpen.value).toBe(false);
  });

  it('should handle search method correctly', () => {
    const itemSelector = useItemSelector(mockApi);
    
    itemSelector.handleSearch('test query');
    
    expect(itemSelector.searchQuery.value).toBe('test query');
    expect(itemSelector.currentPage.value).toBe(1); // Should reset to first page
  });

  it('should handle page change correctly', () => {
    const itemSelector = useItemSelector(mockApi);
    
    itemSelector.handlePageChange(3);
    
    expect(itemSelector.currentPage.value).toBe(3);
  });

  it('should handle sort update correctly', () => {
    const itemSelector = useItemSelector(mockApi);
    
    itemSelector.updateSort('title', 'desc');
    
    expect(itemSelector.sortField.value).toBe('title');
    expect(itemSelector.sortDirection.value).toBe('desc');
    expect(itemSelector.currentPage.value).toBe(1); // Should reset to first page
  });

  it('should handle items per page update correctly', () => {
    const itemSelector = useItemSelector(mockApi);
    
    itemSelector.updateItemsPerPage(200);
    
    expect(itemSelector.itemsPerPage.value).toBe(200);
    expect(itemSelector.currentPage.value).toBe(1); // Should reset to first page
  });

  it('should use custom collection icon when provided', async () => {
    const config: ItemSelectorConfig = {
      collectionIcons: {
        'test_collection': 'custom_icon'
      }
    };

    const itemSelector = useItemSelector(mockApi, [], config);
    
    await itemSelector.open('test_collection');
    
    expect(itemSelector.selectedCollectionIcon.value).toBe('custom_icon');
  });

  it('should fall back to default collection icon when not provided', async () => {
    const itemSelector = useItemSelector(mockApi);
    
    await itemSelector.open('test_collection');
    
    expect(itemSelector.selectedCollectionIcon.value).toBe('box'); // From mocked collectionsStore
  });

  it('uses the icon of the collection for a collection named like an inherited property (G4 #6)', async () => {
    const itemSelector = useItemSelector(mockApi);

    await itemSelector.open('constructor');

    expect(itemSelector.selectedCollectionIcon.value).toBe('box'); // From mocked collectionsStore
  });

  it('should return non-translatable field value directly', () => {
    const itemSelector = useItemSelector(mockApi);
    
    const item = { title: 'Test Title', description: 'Test Description' };
    const result = itemSelector.getTranslatedFieldValue(item, 'title');
    
    expect(result).toBe('Test Title');
  });

  it('should return empty string for missing field', () => {
    const itemSelector = useItemSelector(mockApi);
    
    const item = { title: 'Test Title' };
    const result = itemSelector.getTranslatedFieldValue(item, 'missing_field');
    
    expect(result).toBe('');
  });

  it('should return false for non-translatable field', () => {
    const itemSelector = useItemSelector(mockApi);
    
    const result = itemSelector.isFieldTranslatable('title');
    
    expect(result).toBe(false);
  });

  it('should merge configuration with defaults correctly', () => {
    const partialConfig: ItemSelectorConfig = {
      loggerPrefix: '[CustomExtension]',
      allowLink: false
      // Other properties should use defaults
    };

    const itemSelector = useItemSelector(mockApi, [], partialConfig);
    
    expect(itemSelector.config.loggerPrefix).toBe('[CustomExtension]');
    expect(itemSelector.config.allowLink).toBe(false);
    expect(itemSelector.config.allowDuplicate).toBe(true); // Default
    expect(itemSelector.config.defaultItemsPerPage).toBe(100); // Default
    expect(itemSelector.config.defaultLanguage).toBe('en-US'); // Default
  });

  it('should pass the logger prefix to the scoped logger without its brackets', () => {
    useItemSelector(mockApi, [], { loggerPrefix: '[LayoutBlocks]' });

    expect(createScopedLogger).toHaveBeenCalledWith('LayoutBlocks');
  });

  it('should use the default logger scope when no prefix is configured', () => {
    useItemSelector(mockApi);

    expect(createScopedLogger).toHaveBeenCalledWith('ItemSelector');
  });

  // TS F5: a consumer forwarding an options object with `loggerPrefix: undefined`
  // must not crash the composable (spread used to override the default with undefined).
  it('falls back to the default logger scope when loggerPrefix is explicitly undefined', () => {
    expect(() => useItemSelector(mockApi, [], { loggerPrefix: undefined })).not.toThrow();
    expect(createScopedLogger).toHaveBeenCalledWith('ItemSelector');
  });

  it('ignores explicitly undefined config values instead of overriding the defaults', () => {
    const itemSelector = useItemSelector(mockApi, [], {
      loggerPrefix: undefined,
      defaultItemsPerPage: undefined,
      defaultLanguage: undefined,
      collectionIcons: undefined
    });

    expect(itemSelector.config.loggerPrefix).toBe('[ItemSelector]');
    expect(itemSelector.config.defaultItemsPerPage).toBe(100);
    expect(itemSelector.itemsPerPage.value).toBe(100);
    expect(itemSelector.selectedLanguage.value).toBe('en-US');
    expect(itemSelector.config.collectionIcons).toEqual({});
  });
  describe('responses of an older request or another collection (Codex-6 #6)', () => {
    /** An API client whose searches resolve when the test says so, one deferred result per call */
    function deferredClient() {
      const searches: { collection: string; options: any; resolve: (result: unknown) => void; reject: (error: unknown) => void }[] = [];
      const metadata: { collection: string; resolve: (result: unknown) => void }[] = [];
      const client = {
        getCollectionMetadata: vi.fn((collection: string) => new Promise((resolve) => { metadata.push({ collection, resolve }); })),
        searchItems: vi.fn((collection: string, options: any) => new Promise((resolve, reject) => {
          searches.push({ collection, options, resolve, reject });
        })),
        loadItemsWithRelations: vi.fn().mockResolvedValue([])
      };
      return { client, searches, metadata };
    }
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    it('shows only the items of the drawer that is open when an old search of another drawer answers last', async () => {
      vi.useFakeTimers();
      try {
        const { client, searches, metadata } = deferredClient();
        const selector = useItemSelector(mockApi, [], { apiClient: client as any });

        // The text drawer opens and loads its items
        const openedText = selector.open('text');
        metadata[0].resolve({ fields: [] });
        await vi.advanceTimersByTimeAsync(0);
        searches[0].resolve({ data: [{ id: 1 }], meta: { filter_count: 1 } });
        await openedText;
        // A search starts, the drawer is closed while it runs, and the image drawer opens
        selector.handleSearch('foo');
        await vi.advanceTimersByTimeAsync(300);
        expect(searches[1].collection).toBe('text');
        selector.close();
        const openedImage = selector.open('image');
        metadata[1].resolve({ fields: [] });
        await vi.advanceTimersByTimeAsync(0);
        // The image items arrive first, the old text search afterwards
        searches[2].resolve({ data: [{ id: 30 }], meta: { filter_count: 1 } });
        await openedImage;
        searches[1].resolve({ data: [{ id: 11 }], meta: { filter_count: 1 } });
        await vi.advanceTimersByTimeAsync(0);

        expect(selector.selectedCollection.value).toBe('image');
        expect(selector.availableItems.value).toEqual([{ id: 30 }]);
        expect(selector.totalItems.value).toBe(1);
        expect(selector.loading.value).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it('keeps the newer result of the same drawer when an older search answers last, also when it fails', async () => {
      const { client, searches, metadata } = deferredClient();
      const selector = useItemSelector(mockApi, [], { apiClient: client as any });
      const opened = selector.open('text');
      metadata[0].resolve({ fields: [] });
      await flush();
      const first = selector.loadItems();
      const second = selector.loadItems();

      searches[2].resolve({ data: [{ id: 2 }], meta: { filter_count: 1 } });
      await second;
      searches[1].reject(new Error('stale failure'));
      searches[0].resolve({ data: [{ id: 1 }], meta: { filter_count: 1 } });
      await Promise.all([first, opened]);

      expect(selector.availableItems.value).toEqual([{ id: 2 }]);
      expect(selector.apiError.value).toBeNull();
    });

    it('ignores the fields of another collection whose metadata answers last', async () => {
      const { client, metadata } = deferredClient();
      const selector = useItemSelector(mockApi, [], { apiClient: client as any });

      const openedText = selector.open('text');
      selector.close();
      const openedImage = selector.open('image');
      metadata[1].resolve({ fields: [{ field: 'caption', type: 'string', meta: {} }] });
      await flush();
      metadata[0].resolve({ fields: [{ field: 'body', type: 'text', meta: {} }], translations: { translationsCollection: 'text_translations', languageField: 'languages_code', translatableFields: ['body'] } });
      await flush();
      void openedText;
      void openedImage;

      expect(selector.availableFields.value.map((field) => field.field)).toEqual(['caption']);
      expect(selector.translationInfo.value).toBeNull();
    });

    it('never reopens a closed drawer when the metadata of an older open answers last (Codex-7 #10)', async () => {
      const { client, metadata, searches } = deferredClient();
      const selector = useItemSelector(mockApi, [], { apiClient: client as any });

      // The text drawer waits for its metadata; the image drawer opens, loads and is closed again
      const openedText = selector.open('text');
      const openedImage = selector.open('image');
      metadata[1].resolve({ fields: [] });
      await flush();
      searches.forEach((search) => search.resolve({ data: [{ id: 30 }], meta: { filter_count: 1 } }));
      await openedImage;
      selector.close();
      const searchesBefore = searches.length;

      metadata[0].resolve({ fields: [{ field: 'body', type: 'text', meta: {} }] });
      await flush();

      expect(selector.isOpen.value).toBe(false);
      expect(searches).toHaveLength(searchesBefore);
      expect(selector.availableItems.value).toEqual([{ id: 30 }]);
      searches.forEach((search) => search.resolve({ data: [], meta: { filter_count: 0 } }));
      await openedText;
    });

    it('stays closed when it was closed while its metadata loaded (Codex-7 #10)', async () => {
      const { client, metadata, searches } = deferredClient();
      const selector = useItemSelector(mockApi, [], { apiClient: client as any });

      const opened = selector.open('text');
      selector.close();
      metadata[0].resolve({ fields: [] });
      await flush();

      expect(selector.isOpen.value).toBe(false);
      expect(searches).toHaveLength(0);
      searches.forEach((search) => search.resolve({ data: [], meta: { filter_count: 0 } }));
      await opened;
    });

    it('drops the translations of the collection opened before also when the metadata of the next one fails', async () => {
      const { client, metadata, searches } = deferredClient();
      const selector = useItemSelector(mockApi, [], { apiClient: client as any });
      void selector.open('text');
      metadata[0].resolve({ fields: [], translations: { translationsCollection: 'text_translations', languageField: 'languages_code', translatableFields: ['body'] } });
      await flush();
      expect(selector.translationInfo.value).not.toBeNull();
      searches.forEach((search) => search.resolve({ data: [], meta: { filter_count: 0 } }));
      selector.close();

      client.getCollectionMetadata.mockRejectedValueOnce(new Error('forbidden'));
      void selector.open('image');
      await flush();

      expect(selector.translationInfo.value).toBeNull();
    });

    it('drops the translations of the collection opened before', async () => {
      const { client, metadata, searches } = deferredClient();
      const selector = useItemSelector(mockApi, [], { apiClient: client as any });
      const openedText = selector.open('text');
      metadata[0].resolve({ fields: [], translations: { translationsCollection: 'text_translations', languageField: 'languages_code', translatableFields: ['body'] } });
      await flush();
      searches.forEach((search) => search.resolve({ data: [], meta: { filter_count: 0 } }));
      await flush();
      searches.forEach((search) => search.resolve({ data: [], meta: { filter_count: 0 } }));
      await openedText;
      selector.close();

      const openedImage = selector.open('image');
      metadata[1].resolve({ fields: [] });
      await flush();
      const imageSearch = searches.find((search) => search.collection === 'image')!;
      imageSearch.resolve({ data: [], meta: { filter_count: 0 } });
      await openedImage;

      expect(selector.translationInfo.value).toBeNull();
      expect(imageSearch.options.fields).toEqual(['*']);
    });
  });

  describe('usage of the listed items (#7: native, never the companion)', () => {
    const heroRow = { id: 10, pages_id: 5, item: 'hero', collection: 'hero_blocks', sort: 1 };

    /** A selector listing the given hero blocks, on an API whose usage requests are answered from rows */
    async function openHeroBlocks(keys: string[], rows = [heroRow]) {
      const fake = createNativeUsageApi({ relations: m2aRelations('pages', 'content', ['hero_blocks']), tables: { pages_content: rows } });
      const client = {
        getCollectionMetadata: vi.fn().mockResolvedValue({ fields: [] }),
        searchItems: vi.fn().mockResolvedValue({ data: keys.map((slug) => ({ slug })), meta: { filter_count: keys.length } }),
        loadItemsWithRelations: vi.fn().mockResolvedValue([])
      };
      const selector = useItemSelector(fake.api, [], { apiClient: client as any });
      await selector.open('hero_blocks');
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { fake, client, selector };
    }

    afterEach(() => {
      appStores.relations = null;
    });

    it('reads the usage through the relations of the data model, keyed by the primary key', async () => {
      appStores.relations = m2aRelations('pages', 'content', ['hero_blocks']);

      const { fake, client, selector } = await openHeroBlocks(['hero', 'footer']);

      expect(client.loadItemsWithRelations).not.toHaveBeenCalled();
      expect(fake.usageGets()).toHaveLength(1);
      expect(Object.keys(selector.itemRelations.value)).toEqual(['hero']);
      expect(selector.itemRelations.value.hero).toEqual([
        expect.objectContaining({ collection: 'pages', count: 1, items: [expect.objectContaining({ id: 5, field: 'content' })] })
      ]);
    });

    it('shows no usage - and asks for none - without the relations of the data model (never a false "not used")', async () => {
      const { fake, client, selector } = await openHeroBlocks(['hero']);

      expect(client.loadItemsWithRelations).not.toHaveBeenCalled();
      expect(fake.usageGets()).toHaveLength(0);
      expect(selector.itemRelations.value).toEqual({});
    });

    it('keys the usage relations by keys that are names of object properties as own entries only (G4 #6)', async () => {
      appStores.relations = m2aRelations('pages', 'content', ['hero_blocks']);
      const keys = ['constructor', '__proto__', 'toString', 'unused'];

      const { selector } = await openHeroBlocks(keys, ['constructor', '__proto__'].map((key, index) => ({ ...heroRow, id: index + 1, item: key })));

      const relations = selector.itemRelations.value;
      expect(Object.keys(relations).sort()).toEqual(['__proto__', 'constructor']);
      expect(Object.prototype.hasOwnProperty.call(relations, '__proto__')).toBe(true);
      expect(relations['__proto__']).toEqual([expect.objectContaining({ collection: 'pages', count: 1 })]);
      expect(Object.prototype.hasOwnProperty.call(relations, 'toString')).toBe(false);
    });
  });
});
