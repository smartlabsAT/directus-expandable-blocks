import { describe, it, expect, beforeEach } from 'vitest';
import { ref, computed, reactive } from 'vue';
import { useExpandableBlocks } from '@/composables/useExpandableBlocks';
import { notifyItemSaved } from '@/services/item-saves';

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
      reloadGeneration: ref(0),
      loadFailed: ref(false),
      baseline: ref(new Map()),
      linkBaselines: ref(new Map()),
      getItemId: vi.fn((item: { id: unknown }) => item.id),
      isNewItem: vi.fn((item: { id: unknown }) => typeof item.id === 'string' && item.id.startsWith('new_')),
      isBlockDirty: vi.fn(() => false),
      changesTarget: vi.fn(() => false),
      showsDeletedItem: vi.fn(() => false),
      hasClearTarget: vi.fn(() => true),
      // No staged value: a block points to the item it shows (its key as a string, like useBlockState)
      effectiveTargetOf: vi.fn((row: { collection?: string | null; item?: unknown }) => {
        const related = row.item;
        const key = related !== null && typeof related === 'object' ? (related as { id?: unknown }).id : related;
        return { collection: row.collection ?? null, key: key === null || key === undefined ? null : String(key) };
      }),
      hasUnsavedChanges: vi.fn(() => false),
      discardBlock: vi.fn(),
      getBaselineRow: vi.fn(),
      itemBeforeEdits: vi.fn(),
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

vi.mock('@/utils/helpers', async (importOriginal) => ({
  deepClone: vi.fn((obj) => JSON.parse(JSON.stringify(obj))),
  deepEqual: vi.fn((a, b) => JSON.stringify(a) === JSON.stringify(b)),
  // The maxBlocks rule stays real
  remainingBlockCapacity: (await importOriginal<typeof import('@/utils/helpers')>()).remainingBlockCapacity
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

  describe('Sorting (no sort field, #14)', () => {
    it('offers dragging only when the relation has a sort field', () => {
      const composable = useExpandableBlocks(props, emit);

      composable.relation.value = { allowedCollections: ['headline'], sortField: null } as never;
      expect(composable.sortable.value).toBe(false);

      composable.relation.value = { allowedCollections: ['headline'], sortField: 'sort' } as never;
      expect(composable.sortable.value).toBe(true);

      composable.relation.value = { allowedCollections: ['headline'], sortField: 'sort' } as never;
      props.options = { enableSorting: false };
      expect(useExpandableBlocks(props, emit).sortable.value).toBe(false);
    });

    it('offers no dragging while the relation is unresolved', () => {
      expect(useExpandableBlocks(props, emit).sortable.value).toBe(false);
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

  describe('item-level update permissions: an update permission with an item filter (#8)', () => {
    type Access = 'full' | 'partial' | 'none';
    /** A block; `itemKey` is the key its junction row holds, also for an item the user cannot read */
    type Row = { id: number | string; collection: string; item: Record<string, unknown> | null; itemKey?: number };
    const OWN: Row = { id: 1, collection: 'headline', item: { id: 11, title: 'Own', user_created: 'me' } };
    const FOREIGN: Row = { id: 3, collection: 'headline', item: { id: 13, title: 'Foreign', user_created: 'other-user' } };
    const PERMISSIONS_ME = '/permissions/me/';
    /** GET /permissions/me/headline/:pk as Directus answers it: only item 11 passes the item filter */
    const ownItemsOnly = () => vi.fn(async (url: string) => ({ data: { data: { update: { access: url.endsWith('/headline/11') } } } }));
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    /** The composable for a role whose update permission on the block collection has the given access */
    async function setup(update: Access, options: { admin?: boolean; get?: ReturnType<typeof vi.fn>; api?: Record<string, unknown>; blockState?: Record<string, unknown>; scope?: import('vue').EffectScope } = {}) {
      const { useStores, useApi } = vi.mocked(await import('@directus/extensions-sdk'));
      const permissions: Record<string, { access: Access; fields?: string[] }> = {
        read: { access: 'full', fields: ['*'] },
        create: { access: 'full', fields: ['*'] },
        update: { access: update, fields: ['*'] },
      };
      const notificationsStore = { add: vi.fn() };
      useStores.mockReturnValueOnce({
        useFieldsStore: () => ({
          getFieldsForCollection: () => [],
          getField: (_c: string, field: string) => (field === 'status' ? { field: 'status', meta: {} } : null),
        }),
        useRelationsStore: () => ({ getRelationsForField: () => [] }),
        useCollectionsStore: () => ({ getCollection: () => null }),
        useNotificationsStore: () => notificationsStore,
        usePermissionsStore: () => ({
          hasPermission: (_c: string, action: string) => options.admin === true || (permissions[action]?.access ?? 'none') !== 'none',
          getPermission: (_c: string, action: string) => permissions[action] ?? null,
        }),
        useUserStore: () => ({ isAdmin: options.admin === true }),
      } as never);
      const get = options.get ?? ownItemsOnly();
      // Fields of one page share the API instance of the app session
      const api = options.api ?? { get };
      useApi.mockReturnValueOnce(api as never);
      const vue = await import('vue');
      const items = vue.ref<Row[]>([]);
      const reloadGeneration = vue.ref(0);
      const { useBlockState } = vi.mocked(await import('@/composables/useBlockState'));
      // The real option checks expose no item checks (the module mock above does)
      const { usePermissionChecks } = vi.mocked(await import('@/composables/usePermissionChecks'));
      usePermissionChecks.mockReturnValueOnce({} as never);
      useBlockState.mockReturnValueOnce(blockStateMock(vue, {
        items,
        reloadGeneration,
        isNewItem: vi.fn((item: { id: unknown }) => /^(new_|existing_)/.test(String(item.id))),
        // Like useBlockState: the item a block points to once saved, its key as a string
        effectiveTargetOf: vi.fn((row: Row) => {
          const key = row.item?.id ?? row.itemKey;
          return { collection: row.collection, key: key === undefined || key === null ? null : String(key) };
        }),
        ...options.blockState,
      }) as never);

      // Inside a scope like the component's setup: its end disposes what the field holds
      const composable = options.scope ? options.scope.run(() => useExpandableBlocks(props, emit))! : useExpandableBlocks(props, emit);
      const blockStateOptions = useBlockState.mock.calls.at(-1)![0];
      /** Shows the rows as a load of the blocks does it */
      const load = async (rows: Row[]) => {
        items.value = rows;
        reloadGeneration.value += 1;
        await settle();
      };
      const permissionRequests = () => get.mock.calls.map(([url]) => url as string).filter((url) => url.startsWith(PERMISSIONS_ME));
      const warnings = () => notificationsStore.add.mock.calls.map(([notification]) => notification).filter((notification) => notification.type === 'warning');
      return { composable, api, get, items, load, blockStateOptions, permissionRequests, warnings, notificationsStore };
    }

    it('keeps the block of another user read-only and its item edits out of the change set; an own block stays editable', async () => {
      const { composable, load, blockStateOptions, permissionRequests } = await setup('partial');

      await load([OWN, FOREIGN]);

      expect(permissionRequests().sort()).toEqual(['/permissions/me/headline/11', '/permissions/me/headline/13']);
      expect(composable.canEditItem(FOREIGN as never)).toBe(false);
      expect(composable.canEditStatus(FOREIGN as never)).toBe(false);
      expect(composable.canUpdateItem(FOREIGN as never)).toBe(false);
      expect(composable.canEditItem(OWN as never)).toBe(true);
      expect(composable.canEditStatus(OWN as never)).toBe(true);
      // The change set never writes the foreign item (see buildM2AChanges / patchStagedValue)
      expect(blockStateOptions.canUpdateItem!('headline', 13)).toBe(false);
      expect(blockStateOptions.canUpdateItem!('headline', 11)).toBe(true);
      // An item whose key is not known cannot be looked up (fail closed)
      expect(blockStateOptions.canUpdateItem!('headline', null)).toBe(false);
    });

    it('tells why a block is read-only: checking, denied by the item filter, not checked, or the collection (#8)', async () => {
      let answer: (value: unknown) => void = () => {};
      const get = vi.fn((url: string) => url.endsWith('/13')
        ? Promise.reject(new Error('Service unavailable'))
        : new Promise((resolve) => { answer = resolve; }));
      const { composable, items } = await setup('partial', { get });

      items.value = [OWN, FOREIGN];
      await settle();
      expect(composable.readOnlyReason(OWN as never)).toBe('pending');
      expect(composable.readOnlyReason(FOREIGN as never)).toBe('unchecked');

      answer({ data: { data: { update: { access: false } } } });
      await settle();
      expect(composable.readOnlyReason(OWN as never)).toBe('item');
      // Blocks without a readable item keep the notice of the collection
      expect(composable.readOnlyReason({ id: 5, collection: 'headline', item: null, itemKey: 15 } as never)).toBe('collection');
    });

    it('names the collection when its update access is "none"', async () => {
      const { composable, load } = await setup('none');
      await load([FOREIGN]);
      expect(composable.readOnlyReason(FOREIGN as never)).toBe('collection');
    });

    it('keeps such a block read-only until its permission is known', async () => {
      let answer: (value: unknown) => void = () => {};
      const get = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
      const { composable, items } = await setup('partial', { get });

      items.value = [OWN];
      await settle();
      expect(get).toHaveBeenCalledTimes(1);
      expect(composable.canEditItem(OWN as never)).toBe(false);

      answer({ data: { data: { update: { access: true } } } });
      await settle();
      expect(composable.canEditItem(OWN as never)).toBe(true);
    });

    it('counts a failed lookup as no permission (fail closed)', async () => {
      const get = vi.fn().mockRejectedValue(new Error('Service unavailable'));
      const { composable, load, blockStateOptions } = await setup('partial', { get });

      await load([OWN]);

      expect(get).toHaveBeenCalledWith('/permissions/me/headline/11');
      expect(composable.canEditItem(OWN as never)).toBe(false);
      expect(blockStateOptions.canUpdateItem!('headline', 11)).toBe(false);
    });

    it('says once per load - not per block - why blocks stay read-only when their permissions cannot be checked (R40)', async () => {
      const get = vi.fn().mockRejectedValue(new Error('Service unavailable'));
      const { load, warnings } = await setup('partial', { get });
      const OTHER: Row = { id: 4, collection: 'text', item: { id: 21, title: 'Other collection' } };

      await load([OWN, FOREIGN, OTHER]);

      expect(get).toHaveBeenCalledTimes(3);
      expect(warnings()).toEqual([{ type: 'warning', title: 'Some blocks are read-only', text: expect.stringContaining('could not be checked') }]);

      // The next load asks again - and says it again when the lookups fail again
      await load([OWN, FOREIGN, OTHER]);
      expect(get).toHaveBeenCalledTimes(6);
      expect(warnings()).toHaveLength(2);
    });

    it('says nothing when every permission could be checked', async () => {
      const { load, warnings } = await setup('partial');

      await load([OWN, FOREIGN]);

      expect(warnings()).toEqual([]);
    });

    it('reports the failures of a load once, when a newer load started before its answers arrived', async () => {
      const pending: Array<(error: Error) => void> = [];
      const get = vi.fn(() => new Promise((_resolve, reject) => { pending.push(reject); }));
      const { items, load, warnings } = await setup('partial', { get });

      items.value = [OWN];
      await new Promise((resolve) => setTimeout(resolve, 0));
      // A save loads the blocks again while the first lookup is still open
      await load([OWN]);
      pending.forEach((reject) => reject(new Error('Service unavailable')));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(get).toHaveBeenCalledTimes(2);
      expect(warnings()).toHaveLength(1);
    });

    it('asks a failed item once per load of the blocks and says so once, also when more items are linked meanwhile (G4 #5)', async () => {
      const get = vi.fn().mockRejectedValue(new Error('Service unavailable'));
      const { load, items, warnings, permissionRequests } = await setup('partial', { get });

      await load([OWN]);
      items.value = [...items.value, { id: 'existing_1', collection: 'headline', item: { id: 14, title: 'Linked' } }];
      await settle();
      items.value = [...items.value, { id: 'existing_2', collection: 'headline', item: { id: 15, title: 'Linked too' } }];
      await settle();

      expect(permissionRequests()).toEqual(['/permissions/me/headline/11', '/permissions/me/headline/14', '/permissions/me/headline/15']);
      expect(warnings()).toHaveLength(1);

      // The next load of the blocks asks every item again - and says it again (R40)
      await load([...items.value]);
      expect(permissionRequests()).toHaveLength(6);
      expect(warnings()).toHaveLength(2);
    });

    it('says why blocks stay read-only when a lookup failed before a newer load of the same blocks started (R40)', async () => {
      let answerForeign: (value: unknown) => void = () => {};
      const get = vi.fn((url: string) => {
        if (url.endsWith('/11')) return Promise.reject(new Error('Service unavailable'));
        if (url.endsWith('/13')) return new Promise((resolve) => { answerForeign = resolve; });
        return Promise.resolve({ data: { data: { update: { access: true } } } });
      });
      const { items, load, warnings } = await setup('partial', { get });

      // The lookup of 11 fails while 13 is still open
      await load([OWN, FOREIGN]);
      // Another item is linked: this newer run skips the known failure of 11 and joins 13
      items.value = [...items.value, { id: 'existing_1', collection: 'headline', item: { id: 14, title: 'Linked' } }];
      await settle();
      answerForeign({ data: { data: { update: { access: false } } } });
      await settle();

      expect(warnings()).toHaveLength(1);
    });

    it('checks an item saved in the selector again: the answer before stays in force while it is asked, then the new one (G4 #2, R51)', async () => {
      let answerAgain: (update: boolean) => void = () => {};
      const get = vi.fn()
        .mockResolvedValueOnce({ data: { data: { update: { access: true } } } })
        .mockImplementationOnce(() => new Promise((resolve) => {
          answerAgain = (update) => resolve({ data: { data: { update: { access: update } } } });
        }));
      const { composable, load, blockStateOptions, permissionRequests } = await setup('partial', { get });
      await load([OWN]);
      expect(composable.canEditItem(OWN as never)).toBe(true);

      // Saved as published in the selector's edit drawer: the item filter (drafts only) no longer passes
      composable.recheckItemPermission('headline', 11);
      await settle();
      expect(permissionRequests()).toEqual(['/permissions/me/headline/11', '/permissions/me/headline/11']);
      // R51: a pending re-check changes nothing - neither the form nor what is emitted
      expect(composable.canEditItem(OWN as never)).toBe(true);
      expect(blockStateOptions.canUpdateItem!('headline', 11)).toBe(true);

      answerAgain(false);
      await settle();
      expect(composable.canEditItem(OWN as never)).toBe(false);
      expect(composable.readOnlyReason(OWN as never)).toBe('item');
      expect(blockStateOptions.canUpdateItem!('headline', 11)).toBe(false);
    });

    it('removes the unsaved changes of an item it may no longer update, emits once more and names the block (R51)', async () => {
      const edited = { ...OWN, item: { ...OWN.item!, title: 'Own edited' } };
      const get = vi.fn()
        .mockResolvedValueOnce({ data: { data: { update: { access: true } } } })
        .mockResolvedValueOnce({ data: { data: { update: { access: false } } } });
      const emitCurrentState = vi.fn();
      const { useUIHelpers } = vi.mocked(await import('@/composables/useUIHelpers'));
      useUIHelpers.mockReturnValueOnce({ getItemTitle: (row: Row) => String(row.item?.title) } as never);
      const { composable, items, load, warnings } = await setup('partial', {
        get,
        blockState: { emitCurrentState, itemBeforeEdits: vi.fn((rowId: string) => (rowId === '1' ? OWN.item : null)), getItemId: vi.fn((row: Row) => String(row.id)) },
      });
      await load([edited]);

      composable.recheckItemPermission('headline', 11);
      await settle();

      expect(items.value[0].item).toEqual(OWN.item);
      expect(emitCurrentState).toHaveBeenCalledTimes(1);
      expect(warnings()).toEqual([{ type: 'warning', title: 'Unsaved changes removed', text: 'Own can no longer be edited by you; its unsaved changes were removed so the page can be saved.' }]);
    });

    it('keeps the unsaved edits of an item whose re-check failed in the change set, but not in the form (R51b)', async () => {
      const edited = { ...OWN, item: { ...OWN.item!, title: 'Own edited' } };
      const get = vi.fn()
        .mockResolvedValueOnce({ data: { data: { update: { access: true } } } })
        .mockRejectedValueOnce(new Error('Service unavailable'))
        // The next load fails again: only the reset of the kept edits stops writing them
        .mockRejectedValueOnce(new Error('Service unavailable'));
      const emitCurrentState = vi.fn();
      const { composable, items, load, blockStateOptions, warnings } = await setup('partial', {
        get,
        blockState: { emitCurrentState, itemBeforeEdits: vi.fn(() => OWN.item), getItemId: vi.fn((row: Row) => String(row.id)) },
      });
      await load([edited]);

      composable.recheckItemPermission('headline', 11);
      await settle();

      expect(items.value[0].item).toEqual(edited.item);
      expect(emitCurrentState).not.toHaveBeenCalled();
      expect(blockStateOptions.canUpdateItem!('headline', 11)).toBe(true);
      expect(composable.canEditItem(edited as never)).toBe(false);
      expect(composable.readOnlyReason(edited as never)).toBe('unchecked');
      expect(warnings()).toEqual([{ type: 'warning', title: 'Some blocks are read-only', text: expect.stringContaining('could not be checked') }]);

      // The next load of the blocks asks again: a failure there is no longer written (R40)
      await load([edited]);
      expect(blockStateOptions.canUpdateItem!('headline', 11)).toBe(false);
    });

    it('withdraws the kept edits when the item is then denied explicitly (R51, R51b)', async () => {
      const edited = { ...OWN, item: { ...OWN.item!, title: 'Own edited' } };
      const get = vi.fn()
        .mockResolvedValueOnce({ data: { data: { update: { access: true } } } })
        .mockRejectedValueOnce(new Error('Service unavailable'))
        .mockResolvedValueOnce({ data: { data: { update: { access: false } } } });
      const emitCurrentState = vi.fn();
      const { composable, items, load, blockStateOptions } = await setup('partial', {
        get,
        blockState: { emitCurrentState, itemBeforeEdits: vi.fn(() => OWN.item), getItemId: vi.fn((row: Row) => String(row.id)) },
      });
      await load([edited]);
      composable.recheckItemPermission('headline', 11);
      await settle();

      composable.recheckItemPermission('headline', 11);
      await settle();

      expect(items.value[0].item).toEqual(OWN.item);
      expect(emitCurrentState).toHaveBeenCalledTimes(1);
      expect(blockStateOptions.canUpdateItem!('headline', 11)).toBe(false);
    });

    it('warns once per item when several blocks of the item had unsaved changes (R51)', async () => {
      const first = { ...OWN, item: { ...OWN.item!, title: 'Own edited' } };
      const second = { id: 2, collection: 'headline', item: { ...OWN.item!, title: 'Own edited too' } };
      const get = vi.fn()
        .mockResolvedValueOnce({ data: { data: { update: { access: true } } } })
        .mockResolvedValueOnce({ data: { data: { update: { access: false } } } });
      const emitCurrentState = vi.fn();
      const { useUIHelpers } = vi.mocked(await import('@/composables/useUIHelpers'));
      useUIHelpers.mockReturnValueOnce({ getItemTitle: (row: Row) => String(row.item?.title) } as never);
      const { composable, items, load, warnings } = await setup('partial', {
        get,
        blockState: { emitCurrentState, itemBeforeEdits: vi.fn(() => OWN.item), getItemId: vi.fn((row: Row) => String(row.id)) },
      });
      await load([first, second]);

      composable.recheckItemPermission('headline', 11);
      await settle();

      expect(items.value.map((row) => row.item)).toEqual([OWN.item, OWN.item]);
      expect(emitCurrentState).toHaveBeenCalledTimes(1);
      expect(warnings()).toEqual([{ type: 'warning', title: 'Unsaved changes removed', text: 'Own can no longer be edited by you; its unsaved changes were removed so the page can be saved.' }]);
    });

    it('re-adds nothing and emits nothing when an item it may not update becomes allowed again (R51)', async () => {
      const get = vi.fn()
        .mockResolvedValueOnce({ data: { data: { update: { access: false } } } })
        .mockResolvedValueOnce({ data: { data: { update: { access: true } } } });
      const emitCurrentState = vi.fn();
      const { composable, load, warnings } = await setup('partial', { get, blockState: { emitCurrentState, itemBeforeEdits: vi.fn(() => OWN.item) } });
      await load([OWN]);

      composable.recheckItemPermission('headline', 11);
      await settle();

      expect(composable.canEditItem(OWN as never)).toBe(true);
      expect(emitCurrentState).not.toHaveBeenCalled();
      expect(warnings()).toEqual([]);
    });

    it('tells every field of the page that shows the item to check it again after a save in any selector (G4 fix 2 #4)', async () => {
      const get = vi.fn(async () => ({ data: { data: { update: { access: true } } } }));
      const api = { get };
      const { effectScope } = await import('vue');
      // Each field listens inside its component's scope
      const first = await setup('partial', { get, api, scope: effectScope() });
      const second = await setup('partial', { get, api, scope: effectScope() });
      await first.load([OWN]);
      await second.load([OWN]);
      expect(get).toHaveBeenCalledTimes(2);

      notifyItemSaved(api, 'headline', 11);
      await settle();

      expect(get).toHaveBeenCalledTimes(4);
    });

    it('does not listen to saves outside a scope that could stop it again', async () => {
      const get = vi.fn(async () => ({ data: { data: { update: { access: true } } } }));
      const api = { get };
      const { load } = await setup('partial', { get, api });
      await load([OWN]);

      notifyItemSaved(api, 'headline', 11);
      await settle();

      expect(get).toHaveBeenCalledTimes(1);
    });

    it('asks nothing more once the field is gone (G4 fix 2 #6)', async () => {
      const get = vi.fn(async () => ({ data: { data: { update: { access: true } } } }));
      const api = { get };
      const { effectScope } = await import('vue');
      const scope = effectScope();
      const mounted = await setup('partial', { get, api, scope });
      await mounted.load([OWN]);
      expect(get).toHaveBeenCalledTimes(1);

      scope.stop();
      notifyItemSaved(api, 'headline', 11);
      mounted.composable.recheckItemPermission('headline', 11);
      await settle();

      expect(get).toHaveBeenCalledTimes(1);
    });

    it('says why an item saved in the selector stays read-only when it cannot be checked again (G4 #2, R40)', async () => {
      const get = vi.fn()
        .mockResolvedValueOnce({ data: { data: { update: { access: true } } } })
        .mockRejectedValueOnce(new Error('Service unavailable'));
      const { composable, load, warnings } = await setup('partial', { get });
      await load([OWN]);

      composable.recheckItemPermission('headline', '11');
      await settle();

      expect(composable.canEditItem(OWN as never)).toBe(false);
      expect(composable.readOnlyReason(OWN as never)).toBe('unchecked');
      expect(warnings()).toEqual([{ type: 'warning', title: 'Some blocks are read-only', text: expect.stringContaining('could not be checked') }]);
    });

    it('asks nothing again for a saved item no block shows', async () => {
      const { composable, load, permissionRequests } = await setup('partial');
      await load([OWN]);

      composable.recheckItemPermission('headline', 99);
      await settle();

      expect(permissionRequests()).toEqual(['/permissions/me/headline/11']);
      expect(composable.canEditItem(OWN as never)).toBe(true);
    });

    it.each(['full', 'none'] as const)('[control] asks nothing again for a saved item with update access "%s"', async (access) => {
      const { composable, load, permissionRequests } = await setup(access);
      await load([OWN]);

      composable.recheckItemPermission('headline', 11);
      await settle();

      expect(permissionRequests()).toEqual([]);
    });

    it('asks for an existing item linked later, and again for every item after the blocks were loaded again', async () => {
      const { load, items, permissionRequests } = await setup('partial');
      await load([OWN]);
      expect(permissionRequests()).toEqual(['/permissions/me/headline/11']);

      // Add Existing: only the newly linked item is asked for
      items.value = [...items.value, { id: 'existing_1', collection: 'headline', item: { id: 14, title: 'Linked' } }];
      await settle();
      expect(permissionRequests()).toEqual(['/permissions/me/headline/11', '/permissions/me/headline/14']);

      // A save or a version switch loads the blocks again: what the user may update may have changed
      await load([...items.value]);
      expect(permissionRequests()).toHaveLength(4);
    });

    it('forgets the answers of blocks no longer shown when the blocks load again', async () => {
      const { load, items, permissionRequests } = await setup('partial');
      await load([OWN]);
      // Saved without the own block
      await load([FOREIGN]);
      expect(permissionRequests()).toEqual(['/permissions/me/headline/11', '/permissions/me/headline/13']);

      // Linked again: what the user may update may have changed with the save, so it is asked again
      items.value = [FOREIGN, OWN];
      await settle();
      expect(permissionRequests()).toHaveLength(3);
    });

    it('asks nothing for blocks without a readable item (restricted or deleted references)', async () => {
      const { load, permissionRequests } = await setup('partial');

      await load([{ id: 5, collection: 'headline', item: null, itemKey: 15 }]);

      expect(permissionRequests()).toEqual([]);
    });

    it('needs no lookup for a block whose item will be created', async () => {
      const { composable, load, permissionRequests } = await setup('partial');

      await load([{ id: 'new_1', collection: 'headline', item: { title: 'New' } }]);

      expect(permissionRequests()).toEqual([]);
      expect(composable.canEditItem({ id: 'new_1', collection: 'headline', item: { title: 'New' } } as never)).toBe(true);
    });

    it.each([
      ['full', true],
      ['none', false],
    ] as const)('[control] update access "%s" is decided by the collection, without any request', async (access, editable) => {
      const { composable, load, blockStateOptions, permissionRequests } = await setup(access);

      await load([OWN, FOREIGN]);

      expect(permissionRequests()).toEqual([]);
      expect(composable.canEditItem(FOREIGN as never)).toBe(editable);
      expect(composable.canEditItem(OWN as never)).toBe(editable);
      // The change set keeps the rule of the collection (emits for rows without a staged value unchanged)
      expect(blockStateOptions.canUpdateItem!('headline', 13)).toBe(blockStateOptions.canUpdateCollection('headline'));
      expect(blockStateOptions.canUpdateItem!('headline', 13)).toBe(editable);
      expect(blockStateOptions.canUpdateItem!('headline', null)).toBe(editable);
    });

    it('[control] an admin is never asked per item', async () => {
      const { composable, load, permissionRequests } = await setup('partial', { admin: true });

      await load([OWN, FOREIGN]);

      expect(permissionRequests()).toEqual([]);
      expect(composable.canEditItem(FOREIGN as never)).toBe(true);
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

    describe('the item a version context belongs to (R50)', () => {
      async function versionItemOn(path: string, version: Record<string, unknown> | null) {
        const { createRouter, createMemoryHistory } = await import('vue-router');
        const { defineComponent, h } = await import('vue');
        const { mount } = await import('@vue/test-utils');
        const router = createRouter({
          history: createMemoryHistory(),
          routes: [
            { path: '/content/:collection/:primaryKey', component: { render: () => null } },
            { path: '/content/:collection', component: { render: () => null } },
            { path: '/:pathMatch(.*)*', component: { render: () => null } }
          ]
        });
        await router.push(path);
        await router.isReady();
        const Host = defineComponent({
          setup() {
            useExpandableBlocks({ ...props, version }, emit);
            return () => h('div');
          }
        });
        mount(Host, { global: { plugins: [router] } });
        const { useBlockActions } = vi.mocked(await import('@/composables/useBlockActions'));
        return useBlockActions.mock.calls.at(-1)![0].ui.versionItem.value;
      }

      it('is the item of the version record Directus hands over', async () => {
        const record = { id: 'v-1', key: 'draft', collection: 'landing_pages', item: 7 };
        expect(await versionItemOn('/content/pages/1?version=draft', record)).toEqual({ collection: 'landing_pages', primaryKey: '7' });
      });

      it('is the item the route shows otherwise (a version not saved yet, Directus 11.11 - 11.14, nested forms)', async () => {
        expect(await versionItemOn('/content/pages/1?version=draft', { id: '+', key: 'draft' })).toEqual({ collection: 'pages', primaryKey: '1' });
        expect(await versionItemOn('/content/pages/1?version=draft', null)).toEqual({ collection: 'pages', primaryKey: '1' });
        expect(await versionItemOn('/content/settings?version=draft', null)).toEqual({ collection: 'settings', primaryKey: null });
      });

      it('is unknown outside an item route', async () => {
        expect(await versionItemOn('/settings/data-model?version=draft', null)).toBeNull();
      });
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

    it('keeps reporting while another editor locks the field, not in the comparison dialog', async () => {
      const { useBlockValidation } = vi.mocked(await import('@/composables/useBlockValidation'));
      // Vue props are reactive; the reporting decision is a computed over them
      props = reactive({ ...props, comparisonMode: false });

      useExpandableBlocks(props, emit);
      const deps = useBlockValidation.mock.calls.at(-1)![0];

      props.disabled = true; // collaboration lock
      expect(deps.isEnabled()).toBe(true);
      props.comparisonMode = true; // comparison dialog
      expect(deps.isEnabled()).toBe(false);
    });

    it('keeps the disabled rule on hosts that do not pass comparisonMode (Directus 11)', async () => {
      const { useBlockValidation } = vi.mocked(await import('@/composables/useBlockValidation'));
      props = reactive({ ...props, comparisonMode: undefined });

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