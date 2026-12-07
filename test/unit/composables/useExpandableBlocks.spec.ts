import { describe, it, expect, beforeEach } from 'vitest';
import { ref, computed } from 'vue';
import { useExpandableBlocks } from '@/composables/useExpandableBlocks';

// Block state mock with the change-set state API
const { blockStateMock } = vi.hoisted(() => ({
  blockStateMock: (
    vue: { ref: typeof import('vue').ref; computed: typeof import('vue').computed },
    overrides: Record<string, unknown> = {}
  ) => {
    const { ref } = vue;
    return {
      items: ref([]),
      expandedItems: ref([]),
      loading: ref(false),
      isReloading: ref(false),
      baseline: ref(new Map()),
      linkBaselines: ref(new Map()),
      getItemId: vi.fn((item: { id: unknown }) => item.id),
      isNewItem: vi.fn((item: { id: unknown }) => typeof item.id === 'string' && item.id.startsWith('new_')),
      isBlockDirty: vi.fn(() => false),
      changesTarget: vi.fn(() => false),
      showsDeletedItem: vi.fn(() => false),
      hasClearTarget: vi.fn(() => true),
      discardBlock: vi.fn(),
      getBaselineRow: vi.fn(),
      setBaseline: vi.fn(),
      rememberLinkBaseline: vi.fn(),
      emitCurrentState: vi.fn(),
      isOwnValue: vi.fn(() => false),
      rememberValue: vi.fn(),
      ...overrides
    };
  }
}));

// Mock all sub-composables
vi.mock('@/composables/useBlockState', async () => {
  const vue = await import('vue');
  return { useBlockState: vi.fn(() => blockStateMock(vue)) };
});

vi.mock('@/composables/useBlockActions', () => ({
  useBlockActions: vi.fn(() => ({
    toggleExpand: vi.fn(),
    addNewItem: vi.fn(),
    updateItem: vi.fn(),
    duplicateItem: vi.fn(),
    discardChanges: vi.fn(),
    updateItemStatus: vi.fn(),
    onSort: vi.fn()
  }))
}));

vi.mock('@/composables/useM2AData', () => ({
  useM2AData: vi.fn(() => ({
    initialize: vi.fn().mockResolvedValue(undefined),
    reload: vi.fn().mockResolvedValue(undefined),
    allowedCollectionsMap: ref({})
  }))
}));

vi.mock('@/composables/useUIHelpers', () => ({
  useUIHelpers: vi.fn(() => ({
    // Add any UI helper methods that are spread into the return value
  }))
}));

vi.mock('@/composables/useBlockValidation', () => ({
  useBlockValidation: vi.fn(() => ({
    blockErrors: { value: new Map() },
    getBlockErrors: vi.fn(() => [])
  }))
}));

vi.mock('@/composables/useBlockWatchers', () => ({
  useBlockWatchers: vi.fn(() => ({
    setupWatchers: vi.fn()
  }))
}));

vi.mock('@/composables/usePermissionChecks', () => ({
  usePermissionChecks: vi.fn(() => ({
    canReadCollection: vi.fn().mockReturnValue(true),
    canCreateInCollection: vi.fn().mockReturnValue(true),
    canUpdateInCollection: vi.fn().mockReturnValue(true),
    canDeleteInCollection: vi.fn().mockReturnValue(true),
    canReadItem: vi.fn().mockReturnValue(true),
    canUpdateItem: vi.fn().mockReturnValue(true),
    canDeleteItem: vi.fn().mockReturnValue(true)
  }))
}));

// Mock utilities
vi.mock('@/utils/m2a-helper', () => ({
  M2AHelper: vi.fn()
}));


vi.mock('@/utils/logger-wrapper', () => ({
  logger: {
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    log: vi.fn(),
    info: vi.fn()
  },
  logDebug: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn(),
  logAction: vi.fn(),
  logStateChange: vi.fn(),
  logEvent: vi.fn(),
  logInit: vi.fn(),
  logLifecycle: vi.fn(),
  logData: vi.fn(),
  logPerformance: vi.fn(),
  createScopedLogger: vi.fn(() => ({
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    log: vi.fn(),
    info: vi.fn(),
    stateChange: vi.fn(),
    event: vi.fn(),
    action: vi.fn(),
    init: vi.fn(),
    lifecycle: vi.fn(),
    data: vi.fn(),
    performance: vi.fn()
  }))
}))

vi.mock('@/utils/helpers', () => ({
  deepClone: vi.fn((obj) => JSON.parse(JSON.stringify(obj))),
  deepEqual: vi.fn((a, b) => JSON.stringify(a) === JSON.stringify(b))
}));

vi.mock('@/utils/validation', () => ({
  isItemObject: vi.fn((item) => typeof item === 'object' && item !== null),
  isExistingLink: vi.fn((id) => String(id).startsWith('existing_'))
}));

// Mock Directus SDK
vi.mock('@directus/extensions-sdk', () => ({
  useStores: vi.fn(() => ({
    useFieldsStore: vi.fn(() => ({
      getFieldsForCollection: vi.fn(() => [])
    })),
    useRelationsStore: vi.fn(() => ({
      getRelationsForField: vi.fn(() => [])
    })),
    useCollectionsStore: vi.fn(() => ({})),
    useNotificationsStore: vi.fn(() => ({
      add: vi.fn()
    }))
  })),
  useApi: vi.fn(() => ({}))
}));

describe('useExpandableBlocks', () => {
  let props;
  let emit;

  beforeEach(() => {
    vi.clearAllMocks();
    
    props = {
      value: [],
      collection: 'pages',
      field: 'content_blocks',
      primaryKey: 1,
      disabled: false,
      options: {}
    };
    
    emit = vi.fn();
  });

  describe('Initialization', () => {
    it('initializes all sub-composables', async () => {
      const { useBlockState } = vi.mocked(await import('@/composables/useBlockState'));
      const { useBlockActions } = vi.mocked(await import('@/composables/useBlockActions'));
      const { useM2AData } = vi.mocked(await import('@/composables/useM2AData'));
      const { useUIHelpers } = vi.mocked(await import('@/composables/useUIHelpers'));
      const { useBlockWatchers } = vi.mocked(await import('@/composables/useBlockWatchers'));
      
      useExpandableBlocks(props, emit);
      
      expect(useBlockState).toHaveBeenCalled();
      expect(useBlockActions).toHaveBeenCalled();
      expect(useM2AData).toHaveBeenCalled();
      expect(useUIHelpers).toHaveBeenCalled();
      expect(useBlockWatchers).toHaveBeenCalled();
    });

    it('creates M2AHelper instance', async () => {
      const { M2AHelper } = vi.mocked(await import('@/utils/m2a-helper'));
      
      useExpandableBlocks(props, emit);
      
      expect(M2AHelper).toHaveBeenCalled();
    });

    it('loads M2A data on initialize', async () => {
      const { useM2AData } = vi.mocked(await import('@/composables/useM2AData'));
      const mockInitialize = vi.fn().mockResolvedValue(undefined);
      
      useM2AData.mockReturnValueOnce({
        initialize: mockInitialize,
        reload: vi.fn().mockResolvedValue(undefined),
        allowedCollectionsMap: ref({})
      });
      
      const composable = useExpandableBlocks(props, emit);
      
      // Call the initialize method
      await composable.initialize();
      
      expect(mockInitialize).toHaveBeenCalled();
    });
  });

  describe('Exposed API', () => {
    it('exposes all necessary properties and methods', () => {
      const composable = useExpandableBlocks(props, emit);
      
      // State properties
      expect(composable).toHaveProperty('items');
      expect(composable).toHaveProperty('expandedItems');
      expect(composable).toHaveProperty('sortable');
      expect(composable).toHaveProperty('canAddMoreBlocks');
      expect(composable).toHaveProperty('loading');
      expect(composable).toHaveProperty('mergedOptions');
      expect(composable).toHaveProperty('deleteDialog');
      expect(composable).toHaveProperty('itemToDelete');
      expect(composable).toHaveProperty('allowedCollectionsMap');
      expect(composable).toHaveProperty('relationInfo');
      expect(composable).toHaveProperty('m2aStructure');
      expect(composable).toHaveProperty('allowedCollections');
      expect(composable).toHaveProperty('isReloading');
      expect(composable).toHaveProperty('isVersion');
      expect(composable).toHaveProperty('availableStatuses');
      expect(composable).toHaveProperty('shouldShowItemId');
      
      // Methods
      expect(composable).toHaveProperty('initialize');
      expect(composable).toHaveProperty('getItemId');
      expect(composable).toHaveProperty('isNewItem');
      expect(composable).toHaveProperty('isBlockDirty');
      expect(composable).toHaveProperty('toggleExpand');
      expect(composable).not.toHaveProperty('showDeleteDialog');
      expect(composable).toHaveProperty('addNewItem');
      expect(composable).toHaveProperty('updateItem');
      expect(composable).not.toHaveProperty('confirmDeleteItem');
      expect(composable).toHaveProperty('duplicateItem');
      expect(composable).toHaveProperty('discardChanges');
      expect(composable).toHaveProperty('updateItemStatus');
      expect(composable).toHaveProperty('onSort');
      expect(composable).toHaveProperty('reload');
    });

    it('exposes refs that are reactive', () => {
      const composable = useExpandableBlocks(props, emit);
      
      expect(composable.items.value).toEqual([]);
      expect(composable.expandedItems.value).toEqual([]);
      expect(composable.loading.value).toBe(false);
    });
  });

  describe('Context Creation', () => {
    it('creates proper context for sub-composables', async () => {
      const { useBlockState } = vi.mocked(await import('@/composables/useBlockState'));
      const { useBlockActions } = vi.mocked(await import('@/composables/useBlockActions'));
      
      useExpandableBlocks(props, emit);
      
      // useBlockState gets the emit, the resolved relation and the version flag
      expect(useBlockState).toHaveBeenCalledWith(expect.objectContaining({
        emit,
        relation: expect.anything(),
        isVersion: expect.anything()
      }));
      
      // useBlockActions is called with context
      const contextArg = useBlockActions.mock.calls[0][0];
      expect(contextArg).toHaveProperty('state');
      expect(contextArg).toHaveProperty('stateFns');
      expect(contextArg).toHaveProperty('deps');
      expect(contextArg.deps).toHaveProperty('props');
      expect(contextArg.deps).toHaveProperty('emit');
      expect(contextArg.deps).toHaveProperty('api');
      expect(contextArg.deps).toHaveProperty('stores');
      expect(contextArg).toHaveProperty('ui');
      expect(contextArg).toHaveProperty('data');
      // The interface never reads or writes Directus' form state directly
      expect(contextArg.data).not.toHaveProperty('values');
      expect(contextArg.data).not.toHaveProperty('initialValues');
      expect(contextArg.stateFns).toHaveProperty('emitCurrentState');
    });
  });

  describe('Watchers Setup', () => {
    it('sets up its watchers while the component is set up, so Vue stops them on unmount', async () => {
      const { useBlockWatchers } = vi.mocked(await import('@/composables/useBlockWatchers'));
      const mockSetupWatchers = vi.fn();

      useBlockWatchers.mockReturnValueOnce({
        setupWatchers: mockSetupWatchers
      });

      // interface.vue awaits the user presets before initialize(): watchers created there would
      // belong to no component and keep reloading after the interface is gone
      const composable = useExpandableBlocks(props, emit);
      expect(mockSetupWatchers).toHaveBeenCalledTimes(1);

      await composable.initialize();
      expect(mockSetupWatchers).toHaveBeenCalledTimes(1);
    });
  });

  describe('Integration', () => {
    it('coordinates between all composables', async () => {
      const { useBlockState } = vi.mocked(await import('@/composables/useBlockState'));
      const { useBlockActions } = vi.mocked(await import('@/composables/useBlockActions'));
      const { useM2AData } = vi.mocked(await import('@/composables/useM2AData'));
      
      const mockState = blockStateMock({ ref, computed }, {
        items: ref([{ id: 1, collection: 'content_text', item: { title: 'Test' } }])
      });
      
      const mockActions = {
        toggleExpand: vi.fn(),
        addNewItem: vi.fn(),
        updateItem: vi.fn(),
        duplicateItem: vi.fn(),
        discardChanges: vi.fn(),
        updateItemStatus: vi.fn(),
        onSort: vi.fn()
      };
      
      const mockM2AData = {
        initialize: vi.fn().mockResolvedValue(undefined),
        reload: vi.fn().mockResolvedValue(undefined),
        allowedCollectionsMap: ref({})
      };
      
      useBlockState.mockReturnValueOnce(mockState);
      useBlockActions.mockReturnValueOnce(mockActions);
      useM2AData.mockReturnValueOnce(mockM2AData);
      
      const composable = useExpandableBlocks(props, emit);
      
      // Test that state is shared
      expect(composable.items.value).toBe(mockState.items.value);
      
      // Test that actions work
      composable.toggleExpand('1');
      expect(mockActions.toggleExpand).toHaveBeenCalledWith('1');
    });
  });

  describe('Options Handling', () => {
    it('loads field options during initialization', async () => {
      const { useStores } = vi.mocked(await import('@directus/extensions-sdk'));
      const mockGetFieldsForCollection = vi.fn().mockReturnValue([
        {
          field: 'content_blocks',
          meta: {
            options: {
              startExpanded: true,
              maxBlocks: 10
            }
          }
        }
      ]);
      
      useStores.mockReturnValueOnce({
        useFieldsStore: vi.fn(() => ({
          getFieldsForCollection: mockGetFieldsForCollection
        })),
        useRelationsStore: vi.fn(() => ({
          getRelationsForField: vi.fn(() => [])
        })),
        useCollectionsStore: vi.fn(() => ({})),
        useNotificationsStore: vi.fn(() => ({
          add: vi.fn()
        }))
      });
      
      const composable = useExpandableBlocks(props, emit);
      await composable.initialize();
      
      expect(mockGetFieldsForCollection).toHaveBeenCalledWith('pages');
      expect(composable.mergedOptions.value).toEqual({
        startExpanded: true,
        maxBlocks: 10
      });
    });

    it('implements startExpanded option', async () => {
      const { useBlockState } = vi.mocked(await import('@/composables/useBlockState'));
      const { useM2AData } = vi.mocked(await import('@/composables/useM2AData'));
      
      const mockItems = ref([
        { id: 1, collection: 'content_text', item: { title: 'Block 1' } },
        { id: 2, collection: 'content_text', item: { title: 'Block 2' } }
      ]);
      
      const mockExpandedItems = ref([]);
      
      useBlockState.mockReturnValueOnce(blockStateMock({ ref, computed }, {
        items: mockItems,
        expandedItems: mockExpandedItems
      }));
      
      // Mock M2AData to simulate items being loaded
      useM2AData.mockReturnValueOnce({
        initialize: vi.fn().mockImplementation(async () => {
          // Simulate loading items during initialization
          // Items are already set in the mock above
        }),
        reload: vi.fn().mockResolvedValue(undefined),
        allowedCollectionsMap: ref({})
      });
      
      props.options = { startExpanded: true };
      
      const composable = useExpandableBlocks(props, emit);
      await composable.initialize();
      
      // The implementation sets expandedItems synchronously after m2aData.initialize()
      expect(mockExpandedItems.value).toEqual([1, 2]);
    });
  });

  describe('Draft echo', () => {
    it('tells the block state which fields Directus fills itself on save', async () => {
      const { useStores } = vi.mocked(await import('@directus/extensions-sdk'));
      const { useBlockState } = vi.mocked(await import('@/composables/useBlockState'));
      useStores.mockReturnValueOnce({
        useFieldsStore: () => ({
          getFieldsForCollection: () => [],
          fields: [
            { collection: 'headline', field: 'date_updated', meta: { special: ['date-updated'] } },
            { collection: 'headline', field: 'title', meta: {} },
          ],
        }),
        useRelationsStore: () => ({ getRelationsForField: () => [] }),
        useCollectionsStore: () => ({}),
        useNotificationsStore: () => ({ add: vi.fn() }),
      });

      useExpandableBlocks(props, emit);
      const options = useBlockState.mock.calls.at(-1)?.[0];

      expect(options?.getAutoFields?.('headline')).toEqual(new Set(['date_updated']));
      expect(options?.getAutoFields?.('other')).toEqual(new Set());
    });
  });

  describe('Version stamps of nested items (R25, R30 #8)', () => {
    it('hands the block state a resolver built from the relations store', async () => {
      const { useStores } = vi.mocked(await import('@directus/extensions-sdk'));
      const { useBlockState } = vi.mocked(await import('@/composables/useBlockState'));
      const relationsOf = (collection: string, field: string) =>
        collection === 'content_text' && field === 'translations'
          ? [{ collection: 'content_text_translations', field: 'content_text_id', related_collection: 'content_text', meta: { one_field: 'translations' } }]
          : [];
      useStores.mockReturnValueOnce({
        useFieldsStore: () => ({ getFieldsForCollection: () => [] }),
        useRelationsStore: () => ({ getRelationsForField: relationsOf }),
        useCollectionsStore: () => ({}),
        useNotificationsStore: () => ({ add: vi.fn() }),
      });

      useExpandableBlocks(props, emit);
      const options = useBlockState.mock.calls.at(-1)?.[0];

      expect(options?.getRelatedCollection?.('content_text', 'translations', {})).toBe('content_text_translations');
      expect(options?.getRelatedCollection?.('content_text', 'title', {})).toBeNull();
    });

    it('hands the block state the Directus version from the server store, read when asked (R29 narrowed, Codex-6 #7)', async () => {
      const { useStores } = vi.mocked(await import('@directus/extensions-sdk'));
      const { useBlockState } = vi.mocked(await import('@/composables/useBlockState'));
      const info: { version?: string } = {};
      useStores.mockReturnValueOnce({
        useFieldsStore: () => ({ getFieldsForCollection: () => [] }),
        useRelationsStore: () => ({ getRelationsForField: () => [] }),
        useCollectionsStore: () => ({}),
        useNotificationsStore: () => ({ add: vi.fn() }),
        useServerStore: () => ({ info }),
      });

      useExpandableBlocks(props, emit);
      const options = useBlockState.mock.calls.at(-1)?.[0];

      expect(options?.hostVersion?.()).toBeUndefined();
      info.version = '12.7.0';
      expect(options?.hostVersion?.()).toBe('12.7.0');
    });

    it('reports no Directus version without a server store', async () => {
      const { useStores } = vi.mocked(await import('@directus/extensions-sdk'));
      const { useBlockState } = vi.mocked(await import('@/composables/useBlockState'));
      useStores.mockReturnValueOnce({
        useFieldsStore: () => ({ getFieldsForCollection: () => [] }),
        useRelationsStore: () => ({ getRelationsForField: () => [] }),
        useCollectionsStore: () => ({}),
        useNotificationsStore: () => ({ add: vi.fn() }),
      });

      useExpandableBlocks(props, emit);

      expect(useBlockState.mock.calls.at(-1)?.[0]?.hostVersion?.()).toBeUndefined();
    });
  });

  describe('Deleted references', () => {
    it('counts only rows whose item was deleted, not rows hidden by read permissions', async () => {
      const vue = await import('vue');
      const { useStores } = vi.mocked(await import('@directus/extensions-sdk'));
      const { useBlockState } = vi.mocked(await import('@/composables/useBlockState'));
      useStores.mockReturnValueOnce({
        useFieldsStore: () => ({ getFieldsForCollection: () => [] }),
        useRelationsStore: () => ({ getRelationsForField: () => [] }),
        useCollectionsStore: () => ({ getCollection: () => ({ meta: { status: 'active' } }) }),
        useNotificationsStore: () => ({ add: vi.fn() }),
        usePermissionsStore: () => ({
          hasPermission: () => true,
          getPermission: (collection: string) => ({ access: collection === 'headline' ? 'partial' : 'full' })
        }),
        useUserStore: () => ({ isAdmin: false })
      });
      useBlockState.mockReturnValueOnce(blockStateMock(vue, {
        items: vue.ref([
          { id: 1, collection: 'headline', item: null },
          { id: 2, collection: 'text', item: null },
          { id: 3, collection: 'text', item: { id: 3 } }
        ])
      }));

      const composable = useExpandableBlocks(props, emit);
      // Both block collections are expanded by the block query
      composable.relation.value = { allowedCollections: ['headline', 'text'] } as never;

      expect(composable.deletedItemsCount.value).toBe(1);
    });
  });

  describe('Edit permissions', () => {
    it('lets a role that may create but not update fill in its new blocks', async () => {
      const { useStores } = vi.mocked(await import('@directus/extensions-sdk'));
      useStores.mockReturnValueOnce({
        useFieldsStore: () => ({ getFieldsForCollection: () => [] }),
        useRelationsStore: () => ({ getRelationsForField: () => [] }),
        useCollectionsStore: () => ({ getCollection: () => null }),
        useNotificationsStore: () => ({ add: vi.fn() }),
        usePermissionsStore: () => ({ hasPermission: (_collection: string, action: string) => action === 'create' })
      });
      const vue = await import('vue');
      const { useBlockState } = vi.mocked(await import('@/composables/useBlockState'));
      useBlockState.mockReturnValueOnce(blockStateMock(vue, {
        // Temporary row ids, as useBlockState marks them
        isNewItem: vi.fn((item: { id: unknown }) => /^(new_|dup_|existing_)/.test(String(item.id)))
      }));

      const composable = useExpandableBlocks(props, emit);

      expect(composable.canEditItem({ id: 'new_1', collection: 'headline', item: {} })).toBe(true);
      expect(composable.canEditItem({ id: 'dup_1', collection: 'headline', item: {} })).toBe(true);
      expect(composable.canEditItem({ id: 3, collection: 'headline', item: { id: 13 } })).toBe(false);
      // A linked existing item is updated, not created
      expect(composable.canEditItem({ id: 'existing_1', collection: 'headline', item: { id: 14 } })).toBe(false);
    });

    it('derives readable and writable fields like the app', async () => {
      const { useStores } = vi.mocked(await import('@directus/extensions-sdk'));
      const permissions: Record<string, { access: string; fields?: string[] }> = {
        read: { access: 'full', fields: ['id', 'title', 'body'] },
        create: { access: 'full', fields: ['*'] },
        update: { access: 'partial', fields: ['title'] }
      };
      useStores.mockReturnValueOnce({
        useFieldsStore: () => ({ getFieldsForCollection: () => [] }),
        useRelationsStore: () => ({ getRelationsForField: () => [] }),
        useCollectionsStore: () => ({ getCollection: () => null }),
        useNotificationsStore: () => ({ add: vi.fn() }),
        usePermissionsStore: () => ({ hasPermission: () => true, getPermission: (_c: string, action: string) => permissions[action] ?? null }),
        useUserStore: () => ({ isAdmin: false })
      });

      const composable = useExpandableBlocks(props, emit);

      expect(composable.getFieldPermissions('headline', false)).toEqual({ readable: ['id', 'title', 'body'], writable: ['title'] });
      expect(composable.getFieldPermissions('headline', true)).toEqual({ readable: ['id', 'title', 'body'], writable: null });
    });

    it('lets the header change the status only where the status field is writable', async () => {
      const { useStores } = vi.mocked(await import('@directus/extensions-sdk'));
      const statusMeta: Record<string, unknown> = {};
      const permissions: Record<string, { access: string; fields?: string[] }> = {
        read: { access: 'full', fields: ['*'] },
        create: { access: 'full', fields: ['*'] },
        update: { access: 'full', fields: ['title'] }
      };
      useStores.mockReturnValueOnce({
        useFieldsStore: () => ({
          getFieldsForCollection: () => [],
          getField: (_c: string, field: string) => (field === 'status' ? { field: 'status', meta: statusMeta } : null)
        }),
        useRelationsStore: () => ({ getRelationsForField: () => [] }),
        useCollectionsStore: () => ({ getCollection: () => null }),
        useNotificationsStore: () => ({ add: vi.fn() }),
        usePermissionsStore: () => ({ hasPermission: () => true, getPermission: (_c: string, action: string) => permissions[action] ?? null }),
        useUserStore: () => ({ isAdmin: false })
      });
      const vue = await import('vue');
      const { useBlockState } = vi.mocked(await import('@/composables/useBlockState'));
      useBlockState.mockReturnValueOnce(blockStateMock(vue, {
        isNewItem: vi.fn((item: { id: unknown }) => /^(new_|dup_|existing_)/.test(String(item.id)))
      }));

      const composable = useExpandableBlocks(props, emit);

      // update may write only "title"; create may write everything
      expect(composable.canEditStatus({ id: 3, collection: 'headline', item: { id: 13 } })).toBe(false);
      expect(composable.canEditStatus({ id: 'new_1', collection: 'headline', item: {} })).toBe(true);
      statusMeta.readonly = true;
      expect(composable.canEditStatus({ id: 'new_1', collection: 'headline', item: {} })).toBe(false);
    });

    it('keeps a block whose item after saving is unclear read-only, its status included (G1-3 #2)', async () => {
      const { useStores } = vi.mocked(await import('@directus/extensions-sdk'));
      useStores.mockReturnValueOnce({
        useFieldsStore: () => ({
          getFieldsForCollection: () => [],
          getField: (_c: string, field: string) => (field === 'status' ? { field: 'status', meta: {} } : null)
        }),
        useRelationsStore: () => ({ getRelationsForField: () => [] }),
        useCollectionsStore: () => ({ getCollection: () => null }),
        useNotificationsStore: () => ({ add: vi.fn() }),
        usePermissionsStore: () => ({ hasPermission: () => true, getPermission: () => ({ access: 'full', fields: ['*'] }) }),
        useUserStore: () => ({ isAdmin: false })
      });
      const vue = await import('vue');
      const { useBlockState } = vi.mocked(await import('@/composables/useBlockState'));
      // Block 7 is linked to an item that could not be loaded
      useBlockState.mockReturnValueOnce(blockStateMock(vue, { hasClearTarget: vi.fn((item: { id: unknown }) => item.id !== 7) }));

      const composable = useExpandableBlocks(props, emit);
      const unclear = { id: 7, collection: 'headline', item: { id: 99 } };
      const clear = { id: 8, collection: 'headline', item: { id: 12 } };

      expect(composable.canEditItem(unclear)).toBe(false);
      expect(composable.canEditStatus(unclear)).toBe(false);
      expect(composable.canEditItem(clear)).toBe(true);
      expect(composable.canEditStatus(clear)).toBe(true);
    });

    it('does not restrict fields for admins', async () => {
      const { useStores } = vi.mocked(await import('@directus/extensions-sdk'));
      useStores.mockReturnValueOnce({
        useFieldsStore: () => ({ getFieldsForCollection: () => [] }),
        useRelationsStore: () => ({ getRelationsForField: () => [] }),
        useCollectionsStore: () => ({ getCollection: () => null }),
        useNotificationsStore: () => ({ add: vi.fn() }),
        usePermissionsStore: () => ({ hasPermission: () => true, getPermission: () => null }),
        useUserStore: () => ({ isAdmin: true })
      });

      expect(useExpandableBlocks(props, emit).getFieldPermissions('headline', false)).toEqual({ readable: null, writable: null });
    });

    it('validates exactly the fields the block form shows (hidden, read-only and filtered fields stay out)', async () => {
      const { useUIHelpers } = vi.mocked(await import('@/composables/useUIHelpers'));
      const { useBlockValidation } = vi.mocked(await import('@/composables/useBlockValidation'));
      const formFields = [{ field: 'headline', meta: { required: true } }];
      const getFieldsForItem = vi.fn(() => formFields);
      useUIHelpers.mockReturnValueOnce({ getFieldsForItem, getItemTitle: vi.fn(() => 'Title') } as never);

      useExpandableBlocks(props, emit);
      const deps = useBlockValidation.mock.calls.at(-1)![0];
      const row = { id: 'new_1', collection: 'headline', item: {} };

      expect(deps.getFieldsForItem(row)).toBe(formFields);
      expect(getFieldsForItem).toHaveBeenCalledWith(row);
    });

    it('validates only blocks the user can edit', async () => {
      const { useBlockValidation } = vi.mocked(await import('@/composables/useBlockValidation'));

      const composable = useExpandableBlocks(props, emit);
      const deps = useBlockValidation.mock.calls.at(-1)![0];

      expect(deps.canEditRow).toEqual(expect.any(Function));
      expect(deps.canEditRow).toBe(composable.canEditItem);
    });
  });

  describe('Version detection', () => {
    it('follows a version switch on Directus 11, which passes no version to interfaces', async () => {
      const { createRouter, createMemoryHistory } = await import('vue-router');
      const { defineComponent, h } = await import('vue');
      const { mount } = await import('@vue/test-utils');
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }]
      });
      await router.push('/content/pages/1');
      await router.isReady();
      let composable: ReturnType<typeof useExpandableBlocks> | undefined;
      const Host = defineComponent({
        setup() {
          composable = useExpandableBlocks(props, emit);
          return () => h('div');
        }
      });

      mount(Host, { global: { plugins: [router] } });
      expect(composable!.isVersion.value).toBe(false);

      // Switching versions in the item header only changes the route query; the form is not remounted
      await router.push('/content/pages/1?version=draft');
      expect(composable!.isVersion.value).toBe(true);
      const { useBlockActions } = vi.mocked(await import('@/composables/useBlockActions'));
      expect(useBlockActions.mock.calls.at(-1)![0].ui.versionKey.value).toBe('draft');

      await router.push('/content/pages/1');
      expect(composable!.isVersion.value).toBe(false);
    });

    it('falls back to the route when a nested form passes no version (Directus 12 passes null there)', async () => {
      const { createRouter, createMemoryHistory } = await import('vue-router');
      const { defineComponent, h } = await import('vue');
      const { mount } = await import('@vue/test-utils');
      const router = createRouter({
        history: createMemoryHistory(),
        routes: [{ path: '/:pathMatch(.*)*', component: { render: () => null } }]
      });
      await router.push('/content/pages/1?version=draft');
      await router.isReady();
      let composable: ReturnType<typeof useExpandableBlocks> | undefined;
      const Host = defineComponent({
        setup() {
          // The v-form inside a block passes its default version: null
          composable = useExpandableBlocks({ ...props, version: null }, emit);
          return () => h('div');
        }
      });

      mount(Host, { global: { plugins: [router] } });

      expect(composable!.isVersion.value).toBe(true);
    });

    it('trusts the version Directus 12 passes to interfaces', async () => {
      const { useBlockActions } = vi.mocked(await import('@/composables/useBlockActions'));

      expect(useExpandableBlocks({ ...props, version: { key: 'draft' } }, emit).isVersion.value).toBe(true);
      expect(useBlockActions.mock.calls.at(-1)![0].ui.versionKey.value).toBe('draft');
      expect(useExpandableBlocks({ ...props, version: null }, emit).isVersion.value).toBe(false);
      expect(useBlockActions.mock.calls.at(-1)![0].ui.versionKey.value).toBeNull();
    });
  });

  describe('Required-field validation', () => {
    it('validates linked existing items as existing and diffs them against their link baseline', async () => {
      const vue = await import('vue');
      const { useBlockState } = vi.mocked(await import('@/composables/useBlockState'));
      const { useBlockValidation } = vi.mocked(await import('@/composables/useBlockValidation'));
      useBlockState.mockReturnValueOnce(blockStateMock(vue, {
        isNewItem: vi.fn(() => true),
        getBaselineRow: vi.fn(() => undefined),
        linkBaselines: vue.ref(new Map([['existing_1', { id: 5, headline: 'Linked' }]]))
      }));

      useExpandableBlocks(props, emit);

      const deps = useBlockValidation.mock.calls.at(-1)![0];
      expect(deps.field).toBe('content_blocks');
      expect(deps.isNewItem({ id: 'existing_1', collection: 'headline', item: {} })).toBe(false);
      expect(deps.isNewItem({ id: 'new_1', collection: 'headline', item: {} })).toBe(true);
      expect(deps.getOriginalItem('existing_1')).toEqual({ id: 5, headline: 'Linked' });
    });

    it('diffs a block a staged value pointed to another item against that item, not the loaded one (I7)', async () => {
      const vue = await import('vue');
      const { useBlockState } = vi.mocked(await import('@/composables/useBlockState'));
      const { useBlockValidation } = vi.mocked(await import('@/composables/useBlockValidation'));
      useBlockState.mockReturnValueOnce(blockStateMock(vue, {
        getBaselineRow: vi.fn(() => ({ id: 7, collection: 'text', item: { id: 11, title: 'Filled' }, sort: 1, itemKey: 11 })),
        linkBaselines: vue.ref(new Map([['7', { id: 11, title: null }]]))
      }));

      useExpandableBlocks(props, emit);

      const deps = useBlockValidation.mock.calls.at(-1)![0];
      expect(deps.getOriginalItem('7')).toEqual({ id: 11, title: null });
    });

    it('reports validation errors only while the field is editable', async () => {
      const { useBlockValidation } = vi.mocked(await import('@/composables/useBlockValidation'));

      useExpandableBlocks(props, emit);
      const deps = useBlockValidation.mock.calls.at(-1)![0];

      expect(deps.isEnabled()).toBe(true);
      props.disabled = true;
      expect(deps.isEnabled()).toBe(false);
    });
  });

  describe('Error Handling', () => {
    it('handles errors during initialization', async () => {
      const { logError } = vi.mocked(await import('@/utils/logger-wrapper'));
      const { useM2AData } = vi.mocked(await import('@/composables/useM2AData'));
      const { useStores } = vi.mocked(await import('@directus/extensions-sdk'));
      
      // Get the mocked notificationsStore
      const mockNotificationsStore = { add: vi.fn() };
      useStores.mockReturnValue({
        useFieldsStore: vi.fn(() => ({
          getFieldsForCollection: vi.fn(() => [])
        })),
        useRelationsStore: vi.fn(() => ({
          getRelationsForField: vi.fn(() => [])
        })),
        useCollectionsStore: vi.fn(() => ({})),
        useNotificationsStore: vi.fn(() => mockNotificationsStore)
      });
      
      const error = new Error('Initialization error');
      useM2AData.mockReturnValueOnce({
        initialize: vi.fn().mockRejectedValue(error),
        reload: vi.fn().mockResolvedValue(undefined),
        allowedCollectionsMap: ref({})
      });
      
      const composable = useExpandableBlocks(props, emit);
      await composable.initialize();
      
      expect(logError).toHaveBeenCalledWith('Error initializing expandable blocks', error);
      expect(mockNotificationsStore.add).toHaveBeenCalledWith({
        title: 'Initialization Error',
        text: 'Failed to initialize expandable blocks. Please refresh the page.',
        type: 'error'
      });
    });
  });
});