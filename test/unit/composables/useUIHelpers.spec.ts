import { describe, it, expect, beforeEach } from 'vitest';
import { ref } from 'vue';
import { useUIHelpers } from '@/composables/useUIHelpers';
import { createRowAccess } from '@/utils/collection-access';
import type { ExpandableBlocksContext } from '@/types/composable-context';

// Mock logger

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

// Mock helpers
// The constants stay real (G2 round 3 #6: the form's field filter is tested against the real metadata field names)
vi.mock('@/utils/helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/helpers')>()),
  extractItemTitle: vi.fn((item) => item.item?.title || item.title || 'Untitled'),
  getActualItemId: vi.fn((item) => item.item?.id || item.id),
  getActualItem: vi.fn((item) => item.item || item),
  getItemCollection: vi.fn((item) => item.collection)
}));

// Mock validation (the id helpers stay real)
vi.mock('@/utils/validation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/validation')>()),
  isValidCollection: vi.fn((collection) => !!collection && typeof collection === 'string')
}));

describe('useUIHelpers', () => {
  let ctx: ExpandableBlocksContext;

  beforeEach(() => {
    // Create a proper context structure matching ExpandableBlocksContext
    ctx = {
      state: {
        items: ref([]),
        expandedItems: ref([]),
        loading: ref(false),
        blockOriginalStates: ref(new Map()),
        blockDirtyStates: ref(new Set()),
        originalItemOrder: ref([]),
        isInternalUpdate: ref(false),
        isInitialLoad: ref(true),
        isFullyInitialized: ref(false)
      },
      stateFns: {
        getItemId: vi.fn(),
        isNewItem: vi.fn(),
        updateOriginalState: vi.fn(),
        markBlockDirty: vi.fn(),
        prepareItemsForEmit: vi.fn(),
        removeBlockState: vi.fn(),
        isBlockDirty: vi.fn(),
        resetBlockState: vi.fn()
      },
      deps: {
        api: {},
        emit: vi.fn(),
        props: {
          collection: 'pages',
          field: 'content_blocks',
          primaryKey: 1,
          disabled: false,
          options: {}
        },
        stores: {
          fieldsStore: {
            getFieldsForCollection: vi.fn((collection) => {
              if (collection === 'content_text') {
                return [
                  { field: 'id', meta: { hidden: true } },
                  { field: 'title', meta: { interface: 'input' } },
                  { field: 'content', meta: { interface: 'input-rich-text-html' } },
                  { field: 'status', meta: { interface: 'select-dropdown' } },
                  { field: 'user_created', meta: { hidden: true } },
                  { field: 'hidden_field', meta: { hidden: true } },
                  { field: 'readonly_field', meta: { readonly: true } },
                  { field: 'no_interface_field', meta: {} }
                ];
              }
              return [];
            })
          },
          collectionsStore: {
            getCollection: vi.fn((collection) => {
              if (collection === 'content_text') {
                return {
                  collection: 'content_text',
                  name: 'Text Content',
                  meta: { icon: 'text_fields' }
                };
              }
              return null;
            })
          },
          relationsStore: {},
          notificationsStore: {}
        },
        helpers: {
          deepEqual: vi.fn(),
          m2aHelper: {}
        }
      },
      ui: {
        mergedOptions: ref({}),
        availableStatuses: [
          { value: 'published', label: 'Published' },
          { value: 'draft', label: 'Draft' },
          { value: 'archived', label: 'Archived' }
        ],
        deleteDialog: ref({ active: false }),
        itemToDelete: ref(null),
        canAddMoreBlocks: ref(true)
      },
      data: {
        relationInfo: ref(null),
        allowedCollections: ref([]),
        m2aStructure: ref({
          nestedM2AFields: {
            content_text: ['related_items']
          }
        }),
        values: ref({}),
        initialValues: ref({})
      },
      // A role that may do everything; tests narrow single checks
      permissions: {
        canUpdateItem: vi.fn(() => true),
        canReadItem: vi.fn(() => true),
        canDeleteItem: vi.fn(() => true),
        canReadCollection: vi.fn(() => true),
        canUpdateCollection: vi.fn(() => true),
        canCreateCollection: vi.fn(() => true),
        hasUnrestrictedRead: vi.fn(() => true),
        isDeletedItem: vi.fn(() => false),
        isRestrictedItem: vi.fn(() => false),
        getFieldPermissions: vi.fn(() => ({ readable: null, writable: null }))
      }
    } as unknown as ExpandableBlocksContext;
  });

  describe('Item Helpers', () => {
    it('getActualItemId returns the actual item ID', () => {
      const helpers = useUIHelpers(ctx);
      const item = { id: 1, collection: 'content_text', item: { id: 101, title: 'Test' } };
      
      expect(helpers.getActualItemId(item)).toBe(101);
    });

    it('getActualItemId reads the primary key field of the block collection (G4 fix 2 #11)', async () => {
      const { getActualItemId } = vi.mocked(await import('@/utils/helpers'));
      ctx.deps.stores.fieldsStore.getPrimaryKeyFieldForCollection = vi.fn((collection: string) => ({ field: collection === 'hero_blocks' ? 'slug' : 'id' }));
      const helpers = useUIHelpers(ctx);
      const item = { id: 1, collection: 'hero_blocks', item: { slug: 'hero', id: 17 } };

      helpers.getActualItemId(item as never);

      expect(getActualItemId).toHaveBeenLastCalledWith(item, 'slug');
    });

    it('getItemTitle returns the item title', () => {
      const helpers = useUIHelpers(ctx);
      const item = { id: 1, collection: 'content_text', item: { id: 101, title: 'Test Title' } };
      
      expect(helpers.getItemTitle(item)).toBe('Test Title');
    });
  });

  describe('Collection Helpers', () => {
    it('getCollectionName returns the collection display name', () => {
      const helpers = useUIHelpers(ctx);
      const item = { id: 1, collection: 'content_text', item: { id: 101 } };
      
      expect(helpers.getCollectionName(item)).toBe('Text Content');
    });

    it('getCollectionName returns collection key when no collection info found', () => {
      const helpers = useUIHelpers(ctx);
      const item = { id: 1, collection: 'unknown_collection', item: { id: 101 } };
      
      expect(helpers.getCollectionName(item)).toBe('unknown_collection');
    });

    it('getCollectionName returns Unknown when no collection', () => {
      const helpers = useUIHelpers(ctx);
      const item = { id: 1, item: { id: 101 } };
      
      expect(helpers.getCollectionName(item)).toBe('Unknown');
    });

    it('getCollectionIcon returns the collection icon', () => {
      const helpers = useUIHelpers(ctx);
      const item = { id: 1, collection: 'content_text', item: { id: 101 } };
      
      expect(helpers.getCollectionIcon(item)).toBe('text_fields');
    });

    it('getCollectionIcon returns null when no collection info', () => {
      const helpers = useUIHelpers(ctx);
      const item = { id: 1, collection: 'unknown_collection', item: { id: 101 } };
      
      expect(helpers.getCollectionIcon(item)).toBe(null);
    });
  });

  describe('Field Helpers', () => {
    it('getFieldsForItem returns filtered fields for collection', () => {
      const helpers = useUIHelpers(ctx);
      const item = { id: 1, collection: 'content_text', item: { id: 101 } };
      
      const fields = helpers.getFieldsForItem(item);
      
      expect(fields).toHaveLength(2); // title, content (status is filtered out)
      expect(fields.map(f => f.field)).toEqual(['title', 'content']);
    });

    it('getFieldsForItem filters out hidden and readonly fields', () => {
      const helpers = useUIHelpers(ctx);
      const item = { id: 1, collection: 'content_text', item: { id: 101 } };
      
      const fields = helpers.getFieldsForItem(item);
      const fieldNames = fields.map(f => f.field);
      
      expect(fieldNames).not.toContain('hidden_field');
      expect(fieldNames).not.toContain('readonly_field');
      expect(fieldNames).not.toContain('no_interface_field');
    });

    it('getFieldsForItem filters out system fields', () => {
      const helpers = useUIHelpers(ctx);
      const item = { id: 1, collection: 'content_text', item: { id: 101 } };
      
      const fields = helpers.getFieldsForItem(item);
      const fieldNames = fields.map(f => f.field);
      
      expect(fieldNames).not.toContain('id');
      expect(fieldNames).not.toContain('user_created');
    });

    it('hides the primary key by the schema, not by its name (G2 round 3 #6)', () => {
      const manualId = { field: 'id', type: 'string', schema: { is_primary_key: true, has_auto_increment: false }, meta: { interface: 'input' } };
      const generatedId = { field: 'id', type: 'integer', schema: { is_primary_key: true, has_auto_increment: true }, meta: { interface: 'input' } };
      const slugKey = { field: 'slug', type: 'string', schema: { is_primary_key: true, has_auto_increment: false }, meta: { interface: 'input' } };
      const regularId = { field: 'id', type: 'string', schema: { is_primary_key: false }, meta: { interface: 'input' } };
      const title = { field: 'title', meta: { interface: 'input' } };
      const byCollection: Record<string, unknown[]> = { prints: [manualId, title], posts: [generatedId, title], codes: [slugKey, regularId, title] };
      ctx.deps.stores.fieldsStore.getFieldsForCollection = vi.fn((collection) => byCollection[collection] ?? []);
      ctx.deps.getItemPrimaryKeyField = vi.fn((collection) => (collection === 'codes' ? 'slug' : 'id'));
      ctx.stateFns.isNewItem.mockImplementation((row) => /^dup_/.test(String(row.id)));
      const helpers = useUIHelpers(ctx);
      const names = (collection: string, id: unknown) => helpers.getFieldsForItem({ id, collection, item: {} }).map((field) => field.field);

      // A manual key named id is shown: a staged copy needs a new key (BlockItem keeps it read-only for stored items)
      expect(names('prints', 'dup_1')).toEqual(['id', 'title']);
      expect(names('prints', 3)).toEqual(['id', 'title']);
      // A generated key is hidden; a regular field named id is no key and is shown
      expect(names('posts', 'dup_1')).toEqual(['title']);
      expect(names('codes', 'dup_1')).toEqual(['slug', 'id', 'title']);
    });

    it('getFieldsForItem respects showFieldsFilter option', () => {
      ctx.ui.mergedOptions.value = {
        showFieldsFilter: ['title', 'status']
      };
      
      const helpers = useUIHelpers(ctx);
      const item = { id: 1, collection: 'content_text', item: { id: 101 } };
      
      const fields = helpers.getFieldsForItem(item);
      
      expect(fields).toHaveLength(1);
      expect(fields.map(f => f.field)).toEqual(['title']);
    });

    it('getFieldsForItem returns empty array for invalid collection', () => {
      const helpers = useUIHelpers(ctx);
      const item = { id: 1, item: { id: 101 } };
      
      const fields = helpers.getFieldsForItem(item);
      
      expect(fields).toEqual([]);
    });
  });

  describe('Fields inside groups', () => {
    const heroFields = [
      { field: 'headline', meta: { interface: 'input' } },
      { field: 'settings', type: 'alias', meta: { interface: 'group-detail', special: ['group'], hidden: true } },
      { field: 'anchor', meta: { interface: 'input', group: 'settings', required: true } },
      { field: 'layout', type: 'alias', meta: { interface: 'group-detail', special: ['group'] } },
      { field: 'align', meta: { interface: 'input', group: 'layout' } },
      { field: 'spacing', meta: { interface: 'input', group: 'layout_inner' } },
    ];
    const helpersFor = (options: Record<string, unknown> = {}) => useUIHelpers({
      ...ctx,
      deps: { ...ctx.deps, stores: { ...ctx.deps.stores, fieldsStore: { getFieldsForCollection: vi.fn(() => heroFields) } } },
      ui: { ...ctx.ui, mergedOptions: ref(options) }
    } as unknown as ExpandableBlocksContext);

    it('leaves out fields of a group the form does not render (they could neither be seen nor filled in)', () => {
      const names = helpersFor().getFieldsForItem({ id: 1, collection: 'hero', item: { id: 1 } }).map((field) => field.field);

      // "settings" is hidden, "layout_inner" does not exist: their fields are never rendered
      expect(names).toEqual(['headline', 'layout', 'align']);
    });

    it('leaves out fields whose group showFieldsFilter does not name', () => {
      const names = helpersFor({ showFieldsFilter: ['headline', 'align'] })
        .getFieldsForItem({ id: 1, collection: 'hero', item: { id: 1 } })
        .map((field) => field.field);

      expect(names).toEqual(['headline']);
    });
  });

  describe('Status of new blocks', () => {
    it('shows the default of the status field until a status is set', () => {
      const helpers = useUIHelpers({
        ...ctx,
        deps: {
          ...ctx.deps,
          stores: {
            ...ctx.deps.stores,
            fieldsStore: {
              ...ctx.deps.stores.fieldsStore,
              getField: vi.fn((_c: string, field: string) => (field === 'status' ? { field: 'status', schema: { default_value: 'published' } } : null))
            }
          }
        }
      } as unknown as ExpandableBlocksContext);

      expect(helpers.getItemStatus({ id: 'new_1', collection: 'content_text', item: {} })).toBe('published');
    });
  });

  describe('Field permissions', () => {
    it('hides unreadable fields and shows fields the user may not write read-only (native rules)', () => {
      const getFieldPermissions = vi.fn(() => ({ readable: ['title', 'content'], writable: ['title'] }));
      ctx.stateFns.isNewItem.mockImplementation((row) => /^(new_|existing_)/.test(String(row.id)));
      const helpers = useUIHelpers({ ...ctx, permissions: { ...ctx.permissions, getFieldPermissions } } as unknown as ExpandableBlocksContext);

      const fields = helpers.getFieldsForItem({ id: 1, collection: 'content_text', item: { id: 101 } });

      expect(fields.map((field) => [field.field, field.meta?.readonly === true])).toEqual([['title', false], ['content', true]]);
      expect(getFieldPermissions).toHaveBeenCalledWith('content_text', false);
    });

    it('asks for the create permission for a block that will be created', () => {
      const getFieldPermissions = vi.fn(() => ({ readable: null, writable: null }));
      ctx.stateFns.isNewItem.mockImplementation((row) => /^(new_|existing_)/.test(String(row.id)));
      const helpers = useUIHelpers({ ...ctx, permissions: { ...ctx.permissions, getFieldPermissions } } as unknown as ExpandableBlocksContext);

      helpers.getFieldsForItem({ id: 'new_1', collection: 'content_text', item: {} });
      helpers.getFieldsForItem({ id: 'existing_1', collection: 'content_text', item: { id: 7 } });

      expect(getFieldPermissions.mock.calls).toEqual([['content_text', true], ['content_text', false]]);
    });
  });

  describe('Status Helpers', () => {
    it('hasStatusField returns true when status field exists', () => {
      const helpers = useUIHelpers(ctx);
      const item = { id: 1, collection: 'content_text', item: { id: 101 } };
      
      expect(helpers.hasStatusField(item)).toBe(true);
    });

    it('hasStatusField returns false when no status field', () => {
      ctx.deps.stores.fieldsStore.getFieldsForCollection = vi.fn().mockReturnValue([
        { field: 'title', meta: { interface: 'input' } }
      ]);
      
      const helpers = useUIHelpers(ctx);
      const item = { id: 1, collection: 'content_text', item: { id: 101 } };
      
      expect(helpers.hasStatusField(item)).toBe(false);
    });

    it('hasStatusField returns false for invalid collection', () => {
      const helpers = useUIHelpers(ctx);
      const item = { id: 1, item: { id: 101 } };
      
      expect(helpers.hasStatusField(item)).toBe(false);
    });

    it('getItemStatus returns the item status', () => {
      const helpers = useUIHelpers(ctx);
      const item = { 
        id: 1, 
        collection: 'content_text', 
        item: { id: 101, status: 'published' } 
      };
      
      expect(helpers.getItemStatus(item)).toBe('published');
    });

    it('getItemStatus returns draft as default', () => {
      const helpers = useUIHelpers(ctx);
      const item = { 
        id: 1, 
        collection: 'content_text', 
        item: { id: 101 } 
      };
      
      expect(helpers.getItemStatus(item)).toBe('draft');
    });

    it('getStatusLabel returns the status label', () => {
      const helpers = useUIHelpers(ctx);
      
      expect(helpers.getStatusLabel('published')).toBe('Published');
      expect(helpers.getStatusLabel('draft')).toBe('Draft');
      expect(helpers.getStatusLabel('archived')).toBe('Archived');
    });

    it('getStatusLabel returns status value when no config found', () => {
      const helpers = useUIHelpers(ctx);
      
      expect(helpers.getStatusLabel('custom_status')).toBe('custom_status');
    });
  });

  describe('Nested M2A Helpers', () => {
    it('hasNestedM2A returns true when collection has nested M2A fields', () => {
      const helpers = useUIHelpers(ctx);
      const item = { 
        id: 1, 
        collection: 'content_text', 
        item: { id: 101 } 
      };
      
      expect(helpers.hasNestedM2A(item)).toBe(true);
    });

    it('hasNestedM2A returns false when collection has no nested M2A fields', () => {
      const helpers = useUIHelpers(ctx);
      const item = { 
        id: 1, 
        collection: 'content_image', 
        item: { id: 101 } 
      };
      
      expect(helpers.hasNestedM2A(item)).toBe(false);
    });

    it('hasNestedM2A returns false when no m2aStructure', () => {
      ctx.data.m2aStructure.value = null;
      
      const helpers = useUIHelpers(ctx);
      const item = { 
        id: 1, 
        collection: 'content_text', 
        item: { id: 101 } 
      };
      
      expect(helpers.hasNestedM2A(item)).toBe(false);
    });

    it('hasNestedM2A returns false when item has no item property', () => {
      const helpers = useUIHelpers(ctx);
      const item = { id: 1, collection: 'content_text' };
      
      expect(helpers.hasNestedM2A(item)).toBe(false);
    });

    it('getM2AFields extracts M2A fields from item', () => {
      const helpers = useUIHelpers(ctx);
      const item = { 
        id: 1, 
        collection: 'content_text', 
        item: { 
          id: 101,
          title: 'Test',
          related_items: [
            { id: 1, collection: 'images', item: { url: '/test.jpg' } },
            { id: 2, collection: 'videos', item: { url: '/test.mp4' } }
          ],
          another_relation: [
            { id: 3, collection: 'documents', item: { name: 'doc.pdf' } }
          ]
        } 
      };
      
      const m2aFields = helpers.getM2AFields(item);
      
      expect(Object.keys(m2aFields)).toEqual(['related_items', 'another_relation']);
      expect(m2aFields.related_items).toHaveLength(2);
      expect(m2aFields.another_relation).toHaveLength(1);
    });

    it('getM2AFields shows the created rows of a staged copy, which holds change sets (R38)', () => {
      const helpers = useUIHelpers(ctx);
      const created = { create: [{ collection: 'images', item: { url: '/a.jpg' } }, { block_id: '+', collection: 'videos', item: { id: 9 } }], update: [], delete: [] };
      // A change set with updates or removals refers to rows that were not loaded: no preview, as before
      const edited = { create: [{ collection: 'images', item: { url: '/b.jpg' } }], update: [{ id: 1, sort: 2 }], delete: [] };
      const item = { id: 'dup_1', collection: 'content_text', item: { title: 'Copy', related_items: created, other: edited } };
      // Review fix 1: the staged copy will be created, so its change sets hold its full nested lists
      ctx.stateFns.isNewItem.mockImplementation((row) => /^dup_/.test(String(row.id)));

      const m2aFields = helpers.getM2AFields(item);

      expect(m2aFields).toEqual({ related_items: created.create });
    });

    it('getM2AFields never shows the change set of an existing block as its whole nested list (review fix 1)', () => {
      const helpers = useUIHelpers(ctx);
      ctx.stateFns.isNewItem.mockReturnValue(false);
      // Nested block C added inline to an existing block: native list-m2a emits only C, the loaded A and B stay
      const added = { create: [{ collection: 'images', item: { url: '/c.jpg' } }], update: [], delete: [] };
      const item = { id: 3, collection: 'content_text', item: { id: 33, title: 'Existing', related_items: added } };

      expect(helpers.getM2AFields(item)).toEqual({});
      // A linked existing item is no new item either
      ctx.stateFns.isNewItem.mockReturnValue(true);
      expect(helpers.getM2AFields({ ...item, id: 'existing_1' })).toEqual({});
    });

    it('getM2AFields recognises nested M2A fields with custom junction field names (G2 round 3 #10)', () => {
      // content_text.sections: junction content_text_sections with the a2o "target" named by "target_type";
      // images.parts: junction images_parts with the a2o "piece" named by "kind"
      const relations: Record<string, unknown[]> = {
        'content_text.sections': [
          { collection: 'content_text_sections', field: 'parent_id', related_collection: 'content_text', meta: { one_field: 'sections', junction_field: 'target' } },
          { collection: 'content_text_sections', field: 'target', related_collection: null, meta: { one_collection_field: 'target_type', one_allowed_collections: ['images'], junction_field: 'parent_id' } },
        ],
        'images.parts': [
          { collection: 'images_parts', field: 'image_id', related_collection: 'images', meta: { one_field: 'parts', junction_field: 'piece' } },
          { collection: 'images_parts', field: 'piece', related_collection: null, meta: { one_collection_field: 'kind', one_allowed_collections: ['texts'], junction_field: 'image_id' } },
        ],
      };
      ctx.deps.stores.relationsStore = { getRelationsForField: vi.fn((collection, field) => relations[`${collection}.${field}`] ?? []) };
      const helpers = useUIHelpers(ctx);
      const sections = [{ id: 1, target_type: 'images', target: { id: 5, url: '/a.jpg', parts: [{ id: 2, kind: 'texts', piece: { id: 8, body: 'B' } }] } }];
      const item = { id: 1, collection: 'content_text', item: { id: 101, title: 'T', sections } };

      const m2aFields = helpers.getM2AFields(item);

      // Shown with the names the nested-block preview reads, also one level deeper
      expect(m2aFields.sections).toHaveLength(1);
      expect(m2aFields.sections[0]).toMatchObject({ collection: 'images', item: { id: 5, url: '/a.jpg' } });
      expect(m2aFields.sections[0].item.parts[0]).toMatchObject({ collection: 'texts', item: { id: 8, body: 'B' } });
    });

    it('getM2AFields returns empty object when no M2A fields', () => {
      const helpers = useUIHelpers(ctx);
      const item = { 
        id: 1, 
        collection: 'content_text', 
        item: { 
          id: 101,
          title: 'Test',
          content: 'Some content'
        } 
      };
      
      const m2aFields = helpers.getM2AFields(item);
      
      expect(m2aFields).toEqual({});
    });

    it('getM2AFields returns empty object when item has no item property', () => {
      const helpers = useUIHelpers(ctx);
      const item = { id: 1, collection: 'content_text' };
      
      const m2aFields = helpers.getM2AFields(item);
      
      expect(m2aFields).toEqual({});
    });
  });

  describe('Formatting Helpers', () => {
    it('formatFieldName formats field names correctly', () => {
      const helpers = useUIHelpers(ctx);
      
      expect(helpers.formatFieldName('field_name')).toBe('Field Name');
      expect(helpers.formatFieldName('another_field_name')).toBe('Another Field Name');
      expect(helpers.formatFieldName('simple')).toBe('Simple');
      expect(helpers.formatFieldName('UPPERCASE')).toBe('UPPERCASE');
    });
  });

  describe('Deleted vs. restricted rows', () => {
    /** UI helpers for a user with the given read access per collection (Directus permissions store shape) */
    function createUIHelpers({ readAccess, isAdmin, inactive = [], loaded = ['headline'] }: {
      readAccess: Record<string, 'none' | 'partial' | 'full'>;
      isAdmin: boolean;
      inactive?: string[];
      /** Collections whose items the block query expands (the M2A's allowed collections) */
      loaded?: string[];
    }) {
      const collectionsStore = {
        getCollection: (collection: string) => ({ collection, meta: { status: inactive.includes(collection) ? 'inactive' : 'active' } })
      };
      const access = createRowAccess({
        permissionsStore: { getPermission: (collection: string) => ({ access: readAccess[collection] ?? 'none' }) },
        userStore: { isAdmin },
        collectionsStore,
        isLoadedCollection: (collection: string) => loaded.includes(collection)
      });
      return useUIHelpers({
        ...ctx,
        deps: { ...ctx.deps, stores: { ...ctx.deps.stores, collectionsStore } },
        permissions: { ...ctx.permissions, ...access }
      } as unknown as ExpandableBlocksContext);
    }

    it('treats a null item as restricted when the user has filtered read access', () => {
      const helpers = createUIHelpers({ readAccess: { headline: 'partial' }, isAdmin: false });
      const row = { id: 17, collection: 'headline', item: null };
      expect(helpers.isDeletedItem(row)).toBe(false);
      expect(helpers.isRestrictedItem(row)).toBe(true);
    });

    it('treats a null item as deleted for full read access', () => {
      const helpers = createUIHelpers({ readAccess: { headline: 'full' }, isAdmin: false });
      expect(helpers.isDeletedItem({ id: 17, collection: 'headline', item: null })).toBe(true);
    });

    it('treats a null item as deleted for admins, who have no permission rows', () => {
      const helpers = createUIHelpers({ readAccess: {}, isAdmin: true });
      expect(helpers.isDeletedItem({ id: 17, collection: 'headline', item: null })).toBe(true);
    });

    it('treats a null item as restricted without read permission', () => {
      const helpers = createUIHelpers({ readAccess: {}, isAdmin: false });
      const row = { id: 17, collection: 'headline', item: null };
      expect(helpers.isDeletedItem(row)).toBe(false);
      expect(helpers.isRestrictedItem(row)).toBe(true);
    });

    it('never treats rows of an inactive collection as deleted, even for admins (12.x license)', () => {
      const helpers = createUIHelpers({ readAccess: {}, isAdmin: true, inactive: ['headline'] });
      expect(helpers.isDeletedItem({ id: 17, collection: 'headline', item: null })).toBe(false);
      expect(helpers.isRestrictedItem({ id: 17, collection: 'headline', item: null })).toBe(true);
    });

    it('never treats rows of a collection that is no longer allowed as deleted, even for admins', () => {
      // The block query only expands the allowed collections; other rows come back without their item
      const helpers = createUIHelpers({ readAccess: {}, isAdmin: true, loaded: ['headline'] });
      const row = { id: 17, collection: 'legacy_block', item: null };
      expect(helpers.isDeletedItem(row)).toBe(false);
      expect(helpers.isRestrictedItem(row)).toBe(true);
    });

    it('never flags rows whose item was loaded', () => {
      const helpers = createUIHelpers({ readAccess: { headline: 'partial' }, isAdmin: false });
      const row = { id: 18, collection: 'headline', item: { id: 5, title: 'Visible' } };
      expect(helpers.isDeletedItem(row)).toBe(false);
      expect(helpers.isRestrictedItem(row)).toBe(false);
    });
  });
});
