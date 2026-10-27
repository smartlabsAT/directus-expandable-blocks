import { describe, it, expect, vi } from 'vitest';
import { ref, computed } from 'vue';
import { useM2AData } from '@/composables/useM2AData';
import { useBlockState } from '@/composables/useBlockState';
import type { ExpandableBlocksContext } from '@/types/composable-context';

/** Directus relations of pages.content_blocks: o2m (junction -> parent) followed by a2o (junction -> blocks) */
const O2M = {
  collection: 'pages_content_blocks',
  field: 'pages_id',
  related_collection: 'pages',
  meta: { one_field: 'content_blocks', junction_field: 'item', sort_field: 'sort' }
};
const A2O = {
  collection: 'pages_content_blocks',
  field: 'item',
  related_collection: null,
  meta: {
    junction_field: 'pages_id',
    one_collection_field: 'collection',
    one_allowed_collections: ['content_text', 'content_image', 'content_hero']
  }
};
const JUNCTION_PATH = '/items/pages_content_blocks';

interface FixtureOptions {
  /** Junction rows the API returns, in API shape ({ id, collection, item, sort }) */
  baselineRows?: Record<string, unknown>[];
  /** Items returned for GET /items/<collection>, keyed by collection */
  linkedItems?: Record<string, Record<string, unknown>[]>;
  /** The first junction request stays pending until resolveFirst() is called */
  deferFirstRequest?: boolean;
  primaryKey?: string | number;
  options?: Record<string, unknown>;
  /** Collection status per collection (Directus 12 license entitlement) */
  collectionStatus?: Record<string, string>;
  /** Key of the content version being edited (null on main) */
  versionKey?: string | null;
  /** Delta stored in that version, as GET /versions returns it */
  versionDelta?: Record<string, unknown>;
}

function createM2AFixture(fixture: FixtureOptions = {}) {
  let resolveFirst: (rows: Record<string, unknown>[]) => void = () => {};
  let firstJunctionRequest = true;

  const api = {
    get: vi.fn(async (url: string) => {
      if (url === JUNCTION_PATH) {
        if (fixture.deferFirstRequest && firstJunctionRequest) {
          firstJunctionRequest = false;
          return new Promise((resolve) => {
            resolveFirst = (rows) => resolve({ data: { data: rows } });
          });
        }
        return { data: { data: fixture.baselineRows ?? [] } };
      }
      if (url === '/versions') {
        return { data: { data: fixture.versionDelta ? [{ delta: fixture.versionDelta }] : [] } };
      }
      const collection = decodeURIComponent(url.replace(/^\/items\//, ''));
      return { data: { data: fixture.linkedItems?.[collection] ?? [] } };
    }),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn()
  };

  const emit = vi.fn();
  const relation = ref(null);
  const isVersion = computed(() => false);
  const state = useBlockState({
    emit,
    relation,
    isVersion,
    canUpdateCollection: () => true,
    getItemPrimaryKeyField: () => 'id'
  });
  const options = ref(fixture.options ?? {});

  const ctx = {
    state: {
      items: state.items,
      expandedItems: state.expandedItems,
      loading: state.loading,
      isReloading: state.isReloading,
      loadFailed: state.loadFailed,
      baseline: state.baseline
    },
    stateFns: {
      getItemId: state.getItemId,
      isNewItem: state.isNewItem,
      isBlockDirty: state.isBlockDirty,
      discardBlock: state.discardBlock,
      getBaselineRow: state.getBaselineRow,
      setBaseline: state.setBaseline,
      rememberLinkBaseline: state.rememberLinkBaseline,
      emitCurrentState: state.emitCurrentState,
      isOwnValue: state.isOwnValue,
      rememberValue: state.rememberValue
    },
    deps: {
      api,
      emit,
      props: { collection: 'pages', field: 'content_blocks', primaryKey: fixture.primaryKey ?? 123, value: undefined },
      stores: {
        relationsStore: { getRelationsForField: vi.fn(() => [O2M, A2O]) },
        fieldsStore: {
          getFieldsForCollection: vi.fn(() => []),
          getField: vi.fn(() => null),
          getPrimaryKeyFieldForCollection: vi.fn(() => ({ field: 'id' }))
        },
        collectionsStore: {
          getCollection: vi.fn((collection: string) => ({
            collection,
            name: collection,
            meta: { icon: 'box', singleton: false, status: fixture.collectionStatus?.[collection] }
          }))
        },
        notificationsStore: { add: vi.fn() }
      },
      helpers: {
        m2aHelper: { analyzeM2AStructure: vi.fn().mockResolvedValue(null) },
        deepEqual: (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
      },
      getItemPrimaryKeyField: () => 'id'
    },
    ui: {
      deleteDialog: ref(false),
      itemToDelete: ref(null),
      mergedOptions: computed(() => options.value),
      canAddMoreBlocks: computed(() => true),
      availableStatuses: [],
      isVersion,
      versionKey: computed(() => fixture.versionKey ?? null)
    },
    data: {
      relationInfo: ref(null),
      relation,
      relationUnavailable: ref(false),
      allowedCollections: ref([]),
      allowedCollectionsForExisting: ref([]),
      m2aStructure: ref(null)
    },
    permissions: {
      canUpdateItem: () => true,
      canReadItem: () => true,
      canDeleteItem: () => true,
      canReadCollection: () => true,
      canUpdateCollection: () => true
    }
  } as unknown as ExpandableBlocksContext;

  const m2aData = useM2AData(ctx);
  m2aData.loadRelationInfo();

  return { m2aData, api, state, ctx, options, emit, resolveFirst: (rows: Record<string, unknown>[]) => resolveFirst(rows) };
}

const ROW_A = { id: 1, collection: 'content_text', item: { id: 11, title: 'A' }, sort: 1 };
const ROW_B = { id: 2, collection: 'content_image', item: { id: 12, url: '/b.jpg' }, sort: 2 };

describe('useM2AData', () => {
  describe('loadRelationInfo', () => {
    it('resolves every junction name from the relations store', () => {
      const { ctx } = createM2AFixture();

      expect(ctx.data.relation.value).toEqual({
        junctionCollection: 'pages_content_blocks',
        junctionPrimaryKeyField: 'id',
        foreignKeyField: 'pages_id',
        junctionField: 'item',
        collectionField: 'collection',
        sortField: 'sort',
        allowedCollections: ['content_text', 'content_image', 'content_hero'],
        deselectAction: 'nullify'
      });
      expect(ctx.data.relationUnavailable.value).toBe(false);
    });
  });

  describe('reload', () => {
    it('loads the junction rows of the current parent with the configured names', async () => {
      const { m2aData, api, state } = createM2AFixture({ baselineRows: [ROW_A, ROW_B] });

      await m2aData.reload(undefined);

      expect(api.get).toHaveBeenCalledWith(JUNCTION_PATH, {
        params: expect.objectContaining({
          filter: { pages_id: { _eq: 123 } },
          fields: 'id,collection,item,sort,item:content_text.*,item:content_image.*,item:content_hero.*',
          sort: 'sort,id',
          limit: -1
        })
      });
      expect(state.items.value.map((row) => row.id)).toEqual([1, 2]);
    });

    it('stages a pasted value with new blocks and performs no API write (M1)', async () => {
      const { m2aData, api, state } = createM2AFixture({ baselineRows: [ROW_A] });

      await m2aData.reload([{ collection: 'content_text', item: { title: 'Pasted' } }, 1]);

      expect(api.post).not.toHaveBeenCalled();
      expect(api.patch).not.toHaveBeenCalled();
      expect(api.delete).not.toHaveBeenCalled();
      expect(state.items.value.map((row) => (row.item as Record<string, unknown>).title)).toEqual(['A', 'Pasted']);
    });

    it('shows a version or draft delta on top of main (H5)', async () => {
      const { m2aData, state } = createM2AFixture({ baselineRows: [ROW_A, ROW_B] });

      await m2aData.reload({
        create: [],
        update: [{ id: 1, collection: 'content_text', item: { id: 11, title: 'Draft' } }],
        delete: [2]
      });

      expect(state.items.value).toHaveLength(1);
      expect(state.items.value[0].item).toEqual({ id: 11, title: 'Draft' });
    });

    it('reads a key list an older release stored in a version as the complete list (I5)', async () => {
      const ROW_C = { id: 3, collection: 'content_text', item: { id: 13, title: 'C' }, sort: 3 };
      const { m2aData, api, state, emit } = createM2AFixture({
        baselineRows: [ROW_A, ROW_B, ROW_C],
        versionKey: 'v1',
        // expandable-blocks before 1.4.0 removed the last block of the version: only bare keys were left
        versionDelta: { content_blocks: [1, 2] }
      });

      await m2aData.reload([1, 2]);
      state.emitCurrentState('test');

      expect(state.items.value.map((row) => row.id)).toEqual([1, 2]);
      expect(emit).toHaveBeenLastCalledWith('input', { create: [], update: [], delete: [3] });
      expect(api.get).toHaveBeenCalledWith('/versions', {
        params: expect.objectContaining({
          filter: { _and: [{ collection: { _eq: 'pages' } }, { item: { _eq: '123' } }, { key: { _eq: 'v1' } }] }
        })
      });
    });

    it("keeps main's key list when the version does not store this field", async () => {
      const ROW_C = { id: 3, collection: 'content_text', item: { id: 13, title: 'C' }, sort: 3 };
      const { m2aData, state } = createM2AFixture({
        baselineRows: [ROW_A, ROW_B, ROW_C],
        versionKey: 'v1',
        versionDelta: { title: 'Edited in the version' }
      });

      // Main's list of keys may be cut at the query limit: it never removes blocks
      await m2aData.reload([1, 2]);

      expect(state.items.value.map((row) => row.id)).toEqual([1, 2, 3]);
    });

    it('does not ask for a version delta on main', async () => {
      const { m2aData, api, state } = createM2AFixture({ baselineRows: [ROW_A, ROW_B] });

      await m2aData.reload([1]);

      expect(api.get).not.toHaveBeenCalledWith('/versions', expect.anything());
      expect(state.items.value.map((row) => row.id)).toEqual([1, 2]);
    });

    it('locks the list after a failed load so the stale state is never emitted', async () => {
      const { m2aData, api, state, emit } = createM2AFixture({ baselineRows: [ROW_A, ROW_B] });
      await m2aData.reload(undefined);
      // Not retried by the API client (a network error would be)
      api.get.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { response: { status: 403 } }));

      // A version delta arrives, but the blocks cannot be reloaded to show it
      await m2aData.reload({ create: [], update: [], delete: [1] });
      state.emitCurrentState('test');

      expect(state.loadFailed.value).toBe(true);
      expect(emit).not.toHaveBeenCalled();

      await m2aData.reload({ create: [], update: [], delete: [1] });
      expect(state.loadFailed.value).toBe(false);
    });

    it('loads display data for existing items a staged value links', async () => {
      const { m2aData, api, state } = createM2AFixture({
        baselineRows: [],
        linkedItems: { content_hero: [{ id: 77, headline: 'Shared hero' }] }
      });

      await m2aData.reload({ create: [{ collection: 'content_hero', item: 77 }], update: [], delete: [] });

      expect(api.get).toHaveBeenCalledWith('/items/content_hero', {
        params: expect.objectContaining({ filter: { id: { _in: [77] } } })
      });
      expect(state.items.value[0].item).toEqual({ id: 77, headline: 'Shared hero' });
    });

    it('drops the result of a superseded reload', async () => {
      const { m2aData, state, resolveFirst } = createM2AFixture({ deferFirstRequest: true, baselineRows: [] });

      const first = m2aData.reload(undefined);
      await m2aData.reload(undefined);
      resolveFirst([{ id: 9, collection: 'content_text', item: { id: 99 }, sort: 1 }]);
      await first;

      expect(state.items.value).toEqual([]);
    });

    it('does not name inactive collections in the query (Directus 12 license)', async () => {
      const { m2aData, api } = createM2AFixture({ collectionStatus: { content_hero: 'inactive' } });

      await m2aData.reload(undefined);

      const params = api.get.mock.calls.find(([url]) => url === JUNCTION_PATH)?.[1]?.params;
      expect(params.fields).not.toContain('item:content_hero');
    });

    it('does not request linked items of inactive collections (the whole load would fail)', async () => {
      const { m2aData, api, state } = createM2AFixture({ baselineRows: [ROW_A], collectionStatus: { content_hero: 'inactive' } });

      await m2aData.reload({ create: [{ collection: 'content_hero', item: 7 }], update: [], delete: [] });

      expect(api.get).not.toHaveBeenCalledWith(expect.stringContaining('/items/content_hero'), expect.anything());
      expect(state.loadFailed.value).toBe(false);
      expect(state.items.value).toHaveLength(2);
    });

    it('requests nothing for an unsaved parent', async () => {
      const { m2aData, api, state } = createM2AFixture({ primaryKey: '+' });

      await m2aData.reload(undefined);

      expect(api.get).not.toHaveBeenCalledWith(JUNCTION_PATH, expect.anything());
      expect(state.items.value).toEqual([]);
    });
  });

  describe('allowed collections', () => {
    it('uses includeCollections from the field options', async () => {
      const { m2aData, ctx } = createM2AFixture({ options: { includeCollections: ['content_text', 'content_image'] } });

      await m2aData.loadAllowedCollections();

      expect(ctx.data.allowedCollections.value.map((c) => c.collection)).toEqual(['content_text', 'content_image']);
    });

    it('offers the collections the M2A relation allows when the field options name none', async () => {
      const { m2aData, ctx } = createM2AFixture();

      await m2aData.loadAllowedCollections();

      expect(ctx.data.allowedCollections.value.map((c) => c.collection)).toEqual(['content_text', 'content_image', 'content_hero']);
    });

    it('falls back to the allowed collections for existing items', async () => {
      const { m2aData, ctx } = createM2AFixture({ options: { includeCollections: ['content_text'] } });

      await m2aData.loadAllowedCollections();
      await m2aData.loadAllowedCollectionsForExisting();

      expect(ctx.data.allowedCollectionsForExisting.value.map((c) => c.collection)).toEqual(['content_text']);
    });

    it('uses explicit allowedCollectionsForExisting when provided', async () => {
      const { m2aData, ctx } = createM2AFixture({ options: { allowedCollectionsForExisting: ['content_hero'] } });

      await m2aData.loadAllowedCollectionsForExisting();

      expect(ctx.data.allowedCollectionsForExisting.value.map((c) => c.collection)).toEqual(['content_hero']);
    });

    it('maps allowed collections by name', () => {
      const { m2aData, ctx } = createM2AFixture();
      ctx.data.allowedCollections.value = [{ collection: 'content_text', name: 'Text', icon: 'text' }];

      expect(m2aData.allowedCollectionsMap.value.content_text.collection).toBe('content_text');
    });
  });
});
