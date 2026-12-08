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
  /** The number of junction rows matching the filter the API reports (meta.filter_count); none when unset */
  baselineFilterCount?: number;
  /** Items returned for GET /items/<collection>, keyed by collection */
  linkedItems?: Record<string, Record<string, unknown>[]>;
  /** The first junction request stays pending until resolveFirst() is called */
  deferFirstRequest?: boolean;
  primaryKey?: string | number;
  options?: Record<string, unknown>;
  /** Collection status per collection (Directus 12 license entitlement) */
  collectionStatus?: Record<string, string>;
  /** Collections that are singletons in the collections store */
  singletons?: string[];
  /** Key of the content version being edited (null on main) */
  versionKey?: string | null;
  /** Delta stored in that version, as GET /versions returns it */
  versionDelta?: Record<string, unknown>;
  /** GET /versions rejects (network error) */
  versionFails?: boolean;
  /** GET /versions answers 403: the role may not read content versions */
  versionForbidden?: boolean;
  /** Records GET /versions answers with, instead of one built from versionDelta */
  versionRecords?: Record<string, unknown>[];
  /** The version Directus 11.15+ / 12 hands to the interface (props.version) */
  version?: Record<string, unknown> | null;
  /** The item the version context belongs to (R50); default: the item of this field */
  versionItem?: { collection: string; primaryKey: string | null } | null;
}

function createM2AFixture(fixture: FixtureOptions = {}) {
  let resolveFirst: (rows: Record<string, unknown>[]) => void = () => {};
  let rejectFirst: (error: unknown) => void = () => {};
  let firstJunctionRequest = true;

  const api = {
    get: vi.fn(async (url: string) => {
      if (url === JUNCTION_PATH) {
        if (fixture.deferFirstRequest && firstJunctionRequest) {
          firstJunctionRequest = false;
          return new Promise((resolve, reject) => {
            resolveFirst = (rows) => resolve({ data: { data: rows } });
            rejectFirst = reject;
          });
        }
        const meta = fixture.baselineFilterCount === undefined ? {} : { meta: { filter_count: fixture.baselineFilterCount } };
        return { data: { data: fixture.baselineRows ?? [], ...meta } };
      }
      if (url === '/versions') {
        if (fixture.versionFails) throw Object.assign(new Error('Network Error'), { code: 'ERR_NETWORK' });
        if (fixture.versionForbidden) throw Object.assign(new Error('Forbidden'), { response: { status: 403 } });
        return { data: { data: fixture.versionRecords ?? (fixture.versionDelta ? [{ delta: fixture.versionDelta }] : []) } };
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
      versionLocked: state.versionLocked,
      listTruncated: state.listTruncated,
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
      props: { collection: 'pages', field: 'content_blocks', primaryKey: fixture.primaryKey ?? 123, value: undefined, version: fixture.version ?? null },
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
            meta: { icon: 'box', singleton: fixture.singletons?.includes(collection) ?? false, status: fixture.collectionStatus?.[collection] }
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
      versionKey: computed(() => fixture.versionKey ?? null),
      versionItem: computed(() =>
        fixture.versionItem !== undefined ? fixture.versionItem : { collection: 'pages', primaryKey: String(fixture.primaryKey ?? 123) })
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

  return {
    m2aData,
    api,
    state,
    ctx,
    options,
    emit,
    resolveFirst: (rows: Record<string, unknown>[]) => resolveFirst(rows),
    rejectFirst: (error: unknown) => rejectFirst(error)
  };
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

  describe('singleton collections (Codex-8 #2)', () => {
    it('never counts a singleton collection among the collections the relation allows (native list-m2a)', async () => {
      const { m2aData, ctx } = createM2AFixture({ singletons: ['content_image'] });

      expect(ctx.data.relation.value?.allowedCollections).toEqual(['content_text', 'content_hero']);
      await m2aData.loadAllowedCollections();
      expect(ctx.data.allowedCollections.value.map((c) => c.collection)).toEqual(['content_text', 'content_hero']);
    });

    it('does not offer a singleton collection named by the field options either', async () => {
      const { m2aData, ctx } = createM2AFixture({ singletons: ['content_image'], options: { includeCollections: ['content_text', 'content_image'] } });

      await m2aData.loadAllowedCollections();

      expect(ctx.data.allowedCollections.value.map((c) => c.collection)).toEqual(['content_text']);
    });
  });

  describe('reload', () => {
    it('loads the junction rows of the current parent with the configured names', async () => {
      const { m2aData, api, state } = createM2AFixture({ baselineRows: [ROW_A, ROW_B] });

      await m2aData.reload(undefined);

      expect(api.get).toHaveBeenCalledWith(JUNCTION_PATH, {
        params: expect.objectContaining({
          filter: { pages_id: { _eq: 123 } },
          fields: 'id,collection,item,sort,item:content_text.*,item:content_image.*,item:content_hero.*,*',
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

    it('strips the version stamps of nested items through the relations store it was given (R25, R30 #8)', async () => {
      const { m2aData, state, ctx } = createM2AFixture({ baselineRows: [ROW_A] });
      const TRANSLATIONS = {
        collection: 'content_text_translations', field: 'content_text_id', related_collection: 'content_text',
        meta: { one_field: 'translations' },
      };
      const store = ctx.deps.stores.relationsStore as unknown as { getRelationsForField: ReturnType<typeof vi.fn> };
      store.getRelationsForField.mockImplementation((collection: string, field: string) => {
        if (collection === 'pages' && field === 'content_blocks') return [O2M, A2O];
        if (collection === 'content_text' && field === 'translations') return [TRANSLATIONS];
        return [];
      });
      const stamp = { _user: 'u1', _date: '2026-10-27T10:20:12.738Z' };

      await m2aData.reload({
        create: [], delete: [],
        update: [{
          id: 1, collection: 'content_text', ...stamp,
          item: { id: 11, title: 'A', ...stamp, translations: { create: [{ title: 'x', ...stamp }], update: [], delete: [] } },
        }],
      });

      const item = state.items.value[0].item as unknown as { translations: { create: Array<Record<string, unknown>> } };
      expect(item.translations.create).toEqual([{ title: 'x' }]);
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

    it('locks the list when the version cannot be read for a legacy key list (#12)', async () => {
      const { m2aData, state, emit } = createM2AFixture({
        baselineRows: [ROW_A, ROW_B],
        versionKey: 'v1',
        versionFails: true
      });

      // [1] may hide a removal of block 2 stored in the version: showing main's blocks would overwrite it
      await m2aData.reload([1]);
      state.emitCurrentState('test');

      expect(state.loadFailed.value).toBe(true);
      expect(emit).not.toHaveBeenCalled();
    });

    it('does not read the version for a key list equal to the baseline, even if reading would fail (#12)', async () => {
      const { m2aData, api, state } = createM2AFixture({
        baselineRows: [ROW_A, ROW_B],
        versionKey: 'v1',
        versionFails: true
      });

      await m2aData.reload([1, 2]);

      expect(api.get).not.toHaveBeenCalledWith('/versions', expect.anything());
      expect(state.loadFailed.value).toBe(false);
    });

    it('reads the version for a key list naming one block twice and none the other (G3 #7)', async () => {
      const { m2aData, api, state, emit } = createM2AFixture({
        baselineRows: [ROW_A, ROW_B],
        versionKey: 'v1',
        versionDelta: { content_blocks: [1, 1] }
      });

      // Same length, every key loaded - but block 2 is missing: not the loaded list
      await m2aData.reload([1, 1]);
      state.emitCurrentState('test');

      expect(api.get).toHaveBeenCalledWith('/versions', expect.anything());
      expect(state.items.value.map((row) => row.id)).toEqual([1]);
      expect(emit).toHaveBeenLastCalledWith('input', { create: [], update: [], delete: [2] });
    });

    it('does not read the version for the loaded keys in another order (G3 #7)', async () => {
      const { m2aData, api, state } = createM2AFixture({ baselineRows: [ROW_A, ROW_B], versionKey: 'v1', versionFails: true });

      await m2aData.reload([2, 1]);

      expect(api.get).not.toHaveBeenCalledWith('/versions', expect.anything());
      expect(state.loadFailed.value).toBe(false);
    });

    it('keeps the stored removal when the version answers for a legacy key list (#12 control)', async () => {
      const { m2aData, state, emit } = createM2AFixture({
        baselineRows: [ROW_A, ROW_B],
        versionKey: 'v1',
        versionDelta: { content_blocks: [1] }
      });

      await m2aData.reload([1]);
      state.emitCurrentState('test');

      expect(state.loadFailed.value).toBe(false);
      expect(emit).toHaveBeenLastCalledWith('input', { create: [], update: [], delete: [2] });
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

    describe('a key list that differs from the loaded rows in a version (R44)', () => {
      it('locks the list when no version record of this item exists - a nested field: the removal sits in the page\'s version', async () => {
        const { m2aData, api, state, emit, ctx } = createM2AFixture({
          baselineRows: [ROW_A, ROW_B],
          versionKey: 'v1',
          versionRecords: []
        });

        await m2aData.reload([1]);
        state.emitCurrentState('test');

        expect(api.get).toHaveBeenCalledWith('/versions', expect.anything());
        expect(state.loadFailed.value).toBe(true);
        expect(emit).not.toHaveBeenCalled();
        expect(ctx.deps.stores.notificationsStore.add).toHaveBeenCalledTimes(1);
      });

      it('locks the list when the delta of the version record cannot be read', async () => {
        const { m2aData, state } = createM2AFixture({ baselineRows: [ROW_A, ROW_B], versionKey: 'v1', versionRecords: [{ id: 'v-1' }] });

        await m2aData.reload([1]);

        expect(state.loadFailed.value).toBe(true);
      });

      it('locks the list when the version stores another value for this field', async () => {
        const { m2aData, state } = createM2AFixture({
          baselineRows: [ROW_A, ROW_B],
          versionKey: 'v1',
          versionDelta: { content_blocks: { create: [], update: [], delete: [1] } }
        });

        await m2aData.reload([1]);

        expect(state.loadFailed.value).toBe(true);
      });

      it("shows main's blocks when the version record changes nothing", async () => {
        const { m2aData, state } = createM2AFixture({ baselineRows: [ROW_A, ROW_B], versionKey: 'v1', versionRecords: [{ delta: null }] });

        await m2aData.reload([1]);

        expect(state.loadFailed.value).toBe(false);
        expect(state.items.value.map((row) => row.id)).toEqual([1, 2]);
      });
    });

    describe('a nested field in a content version of another item (R50)', () => {
      // The version belongs to landing page 1; this field belongs to item pages/123 shown inside it
      const PAGE = { collection: 'landing_pages', primaryKey: '1' };

      it.each([
        ['its item has a version record of the same key storing that list', { versionDelta: { content_blocks: [1] } }],
        ['its item has no version record', { versionRecords: [] }]
      ])('locks a key list that differs from its rows without reading a version - %s', async (_case, versionFixture) => {
        const { m2aData, api, state, emit } = createM2AFixture({
          baselineRows: [ROW_A, ROW_B],
          versionKey: 'draft',
          versionItem: PAGE,
          ...versionFixture
        });

        await m2aData.reload([1]);
        state.emitCurrentState('test');

        expect(api.get).not.toHaveBeenCalledWith('/versions', expect.anything());
        expect(state.loadFailed.value).toBe(true);
        expect(state.versionLocked.value).toBe(true);
        expect(emit).not.toHaveBeenCalled();
      });

      it('shows a key list equal to its rows', async () => {
        const { m2aData, state } = createM2AFixture({ baselineRows: [ROW_A, ROW_B], versionKey: 'draft', versionItem: PAGE });

        await m2aData.reload([1, 2]);

        expect(state.loadFailed.value).toBe(false);
        expect(state.items.value.map((row) => row.id)).toEqual([1, 2]);
      });

      it('locks when the item the version belongs to is unknown (fail closed)', async () => {
        const { m2aData, api, state } = createM2AFixture({
          baselineRows: [ROW_A, ROW_B],
          versionKey: 'draft',
          versionItem: null,
          versionDelta: { content_blocks: [1] }
        });

        await m2aData.reload([1]);

        expect(api.get).not.toHaveBeenCalledWith('/versions', expect.anything());
        expect(state.loadFailed.value).toBe(true);
      });
    });

    describe('a list the server cuts at QUERY_LIMIT_MAX (final review #2)', () => {
      const TRUNCATED_TEXT = 'This field holds more blocks than the server returns at once (QUERY_LIMIT_MAX) - it cannot be edited safely here.';
      const notices = (ctx: ExpandableBlocksContext) =>
        (ctx.deps.stores.notificationsStore.add as ReturnType<typeof vi.fn>).mock.calls.map(([notice]) => notice);

      it('asks for the number of matching rows with the junction load', async () => {
        const { m2aData, api } = createM2AFixture({ baselineRows: [ROW_A, ROW_B], baselineFilterCount: 2 });

        await m2aData.reload(undefined);

        const [, config] = api.get.mock.calls.find(([url]) => url === JUNCTION_PATH)!;
        expect(String((config as { params: { meta: string } }).params.meta).split(',')).toContain('filter_count');
      });

      it('locks the list when fewer rows came back than match: a cut list would be taken for the whole one', async () => {
        // A 1.3.x version removed the third block; the server returns two of three rows
        const { m2aData, state, ctx, emit } = createM2AFixture({ baselineRows: [ROW_A, ROW_B], baselineFilterCount: 3 });

        await m2aData.reload([1, 2]);

        expect(state.loadFailed.value).toBe(true);
        expect(state.listTruncated.value).toBe(true);
        expect(state.versionLocked.value).toBe(false);
        expect(notices(ctx)).toEqual([expect.objectContaining({ type: 'warning', text: TRUNCATED_TEXT })]);
        state.emitCurrentState('test');
        expect(emit).not.toHaveBeenCalled();
      });

      it('loads the list when every matching row came back, and unlocks it again', async () => {
        const { m2aData, state, ctx } = createM2AFixture({ baselineRows: [ROW_A, ROW_B], baselineFilterCount: 3 });
        await m2aData.reload(undefined);

        (ctx.deps.api.get as ReturnType<typeof vi.fn>).mockImplementationOnce(async () => ({ data: { data: [ROW_A, ROW_B], meta: { filter_count: 2 } } }));
        await m2aData.reload(undefined);

        expect(state.loadFailed.value).toBe(false);
        expect(state.listTruncated.value).toBe(false);
        expect(state.items.value).toHaveLength(2);
      });
    });

    describe('the notice of a list locked in a content version (Fix round 1 #2)', () => {
      const VERSION_LOCK_TITLE = 'Blocks cannot be edited in this content version';
      const notices = (ctx: ExpandableBlocksContext) =>
        (ctx.deps.stores.notificationsStore.add as ReturnType<typeof vi.fn>).mock.calls.map(([notice]) => notice);

      it.each([
        ['no version record explains the key list', { versionRecords: [] }],
        ['the version stores another value for the field', { versionDelta: { content_blocks: [2] } }],
        ['the role may not read content versions', { versionForbidden: true }]
      ])('names the version, not a reload, when %s', async (_case, versionFixture) => {
        const { m2aData, state, ctx } = createM2AFixture({ baselineRows: [ROW_A, ROW_B], versionKey: 'v1', ...versionFixture });

        await m2aData.reload([1]);

        expect(state.loadFailed.value).toBe(true);
        expect(state.versionLocked.value).toBe(true);
        expect(notices(ctx)).toEqual([expect.objectContaining({ title: VERSION_LOCK_TITLE, type: 'warning' })]);
        expect(JSON.stringify(notices(ctx))).not.toContain('Reload the page');
      });

      it('keeps the reload advice for a request that failed', async () => {
        const { m2aData, state, ctx } = createM2AFixture({ baselineRows: [ROW_A, ROW_B], versionKey: 'v1', versionFails: true });

        await m2aData.reload([1]);

        expect(state.loadFailed.value).toBe(true);
        expect(state.versionLocked.value).toBe(false);
        expect(notices(ctx)).toEqual([expect.objectContaining({ title: 'Blocks could not be loaded', text: 'Reload the page. Nothing was changed.' })]);
      });

      it('is gone once a load succeeds', async () => {
        const { m2aData, state } = createM2AFixture({ baselineRows: [ROW_A, ROW_B], versionKey: 'v1', versionRecords: [] });
        await m2aData.reload([1]);

        await m2aData.reload([1, 2]);

        expect(state.loadFailed.value).toBe(false);
        expect(state.versionLocked.value).toBe(false);
      });
    });

    describe('the version Directus hands to the interface (R45)', () => {
      const VERSION = { id: 'v-1', key: 'v1', collection: 'pages', item: '123' };

      it('reads the stored delta from it - a failing request for the version changes nothing', async () => {
        const { m2aData, api, state, emit } = createM2AFixture({
          baselineRows: [ROW_A, ROW_B],
          versionKey: 'v1',
          version: { ...VERSION, delta: { content_blocks: [1] } },
          versionFails: true
        });

        await m2aData.reload([1]);
        state.emitCurrentState('test');

        expect(api.get).not.toHaveBeenCalledWith('/versions', expect.anything());
        expect(state.loadFailed.value).toBe(false);
        expect(emit).toHaveBeenLastCalledWith('input', { create: [], update: [], delete: [2] });
      });

      it("shows main's blocks when its delta does not store this field", async () => {
        const { m2aData, api, state } = createM2AFixture({
          baselineRows: [ROW_A, ROW_B],
          versionKey: 'v1',
          version: { ...VERSION, delta: { title: 'Edited in the version' } },
          versionFails: true
        });

        await m2aData.reload([1]);

        expect(api.get).not.toHaveBeenCalledWith('/versions', expect.anything());
        expect(state.loadFailed.value).toBe(false);
        expect(state.items.value.map((row) => row.id)).toEqual([1, 2]);
      });

      it("shows main's blocks for a version not saved yet: Directus shows main's item", async () => {
        const { m2aData, api, state } = createM2AFixture({
          baselineRows: [ROW_A, ROW_B],
          versionKey: 'draft',
          version: { id: '+', key: 'draft', name: null, type: 'global' },
          versionFails: true
        });

        await m2aData.reload([1]);

        expect(api.get).not.toHaveBeenCalledWith('/versions', expect.anything());
        expect(state.loadFailed.value).toBe(false);
        expect(state.items.value.map((row) => row.id)).toEqual([1, 2]);
      });

      it('asks the API when the version handed over belongs to another item', async () => {
        const { m2aData, api, state, emit } = createM2AFixture({
          baselineRows: [ROW_A, ROW_B],
          versionKey: 'v1',
          version: { ...VERSION, collection: 'articles', delta: { title: 'x' } },
          versionDelta: { content_blocks: [1] }
        });

        await m2aData.reload([1]);
        state.emitCurrentState('test');

        expect(api.get).toHaveBeenCalledWith('/versions', expect.anything());
        expect(emit).toHaveBeenLastCalledWith('input', { create: [], update: [], delete: [2] });
      });

      it('asks the API when the version handed over carries no delta', async () => {
        const { m2aData, api, state, emit } = createM2AFixture({
          baselineRows: [ROW_A, ROW_B],
          versionKey: 'v1',
          version: VERSION,
          versionDelta: { content_blocks: [1] }
        });

        await m2aData.reload([1]);
        state.emitCurrentState('test');

        expect(api.get).toHaveBeenCalledWith('/versions', expect.anything());
        expect(emit).toHaveBeenLastCalledWith('input', { create: [], update: [], delete: [2] });
      });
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

    it('loads display data for the new item a staged value points a saved block to (#1)', async () => {
      const { m2aData, api, state, emit } = createM2AFixture({
        baselineRows: [ROW_A, ROW_B],
        linkedItems: { content_text: [{ id: 22, title: 'Text 22', body: 'Body 22' }] }
      });

      await m2aData.reload({ create: [], update: [{ id: 1, collection: 'content_text', item: { id: 22, title: 'Staged' } }], delete: [] });

      expect(api.get).toHaveBeenCalledWith('/items/content_text', {
        params: expect.objectContaining({ filter: { id: { _in: [22] } } })
      });
      // Staged fields win over the loaded ones; the loaded item is the base for later edits
      expect(state.items.value[0]).toMatchObject({ id: 1, item: { id: 22, title: 'Staged', body: 'Body 22' } });
      expect(state.linkBaselines.value.get('1')).toEqual({ id: 22, title: 'Text 22', body: 'Body 22' });

      state.emitCurrentState('test');
      expect(emit).toHaveBeenLastCalledWith('input', {
        create: [], delete: [], update: [{ id: 1, collection: 'content_text', item: { id: 22, title: 'Staged' } }]
      });
    });

    describe('a staged link whose item cannot be loaded (I8, R10)', () => {
      const staged = { create: [{ collection: 'content_text', item: { id: 'newSlug', title: 'Draft' } }], update: [], delete: [] };

      /**
       * The block shown for the staged entry is a new block: no state to discard to, emitted as staged.
       * It is read-only and offers no action on its item (G1-2 #6).
       */
      async function expectStagedCreate(fixture: ReturnType<typeof createM2AFixture>) {
        await fixture.m2aData.reload(staged);
        const row = fixture.state.items.value[1];

        expect(row.item).toEqual({ id: 'newSlug', title: 'Draft' });
        expect(fixture.state.isNewItem(row)).toBe(true);
        expect(String(row.id)).not.toMatch(/^existing_/);
        expect(fixture.state.getLinkBaseline(String(row.id))).toBeUndefined();
        expect(fixture.state.hasClearTarget(row)).toBe(false);

        // An edit arriving for the block is never written: the staged object stays as it is
        fixture.state.items.value = fixture.state.items.value.map((shown) =>
          shown === row ? { ...shown, item: { ...(row.item as Record<string, unknown>), id: 'other', title: 'typed' } as never } : shown);
        fixture.state.discardBlock(String(row.id));
        fixture.state.emitCurrentState('test');
        expect(fixture.emit).toHaveBeenLastCalledWith('input', staged);
      }

      it('is staged as a new item when no item has its key', async () => {
        await expectStagedCreate(createM2AFixture({ baselineRows: [ROW_A], linkedItems: { content_text: [] } }));
      });

      it('is staged as a new item when the user cannot read its collection', async () => {
        const fixture = createM2AFixture({ baselineRows: [ROW_A] });
        fixture.ctx.permissions!.canReadCollection = (collection: string) => collection !== 'content_text';
        await expectStagedCreate(fixture);
      });

      it('is staged as a new item also for an editor who may not update its collection', async () => {
        const fixture = createM2AFixture({ baselineRows: [ROW_A], linkedItems: { content_text: [] } });
        fixture.ctx.permissions!.canUpdateCollection = () => false;
        await expectStagedCreate(fixture);
      });

      it('never takes the item with the string key "null" for a link staged with a missing key (G1-2 #9)', async () => {
        const { m2aData, state } = createM2AFixture({
          baselineRows: [ROW_A],
          linkedItems: { content_text: [{ id: 'null', title: 'Stored under "null"' }] }
        });

        await m2aData.reload({ create: [{ collection: 'content_text', item: { id: null, title: 'Draft' } }], update: [], delete: [] });

        const row = state.items.value[1];
        expect(row.item).toEqual({ id: null, title: 'Draft' });
        expect(state.getLinkBaseline(String(row.id))).toBeUndefined();
      });

      describe('a saved block a staged object points to an item that cannot be loaded (G1-2 #5)', () => {
        const retarget = { id: 1, collection: 'content_text', item: { id: 'newSlug' } };

        it('re-emits the object, never only its key, after an edit of another block', async () => {
          const { m2aData, state, emit } = createM2AFixture({ baselineRows: [ROW_A, ROW_B], linkedItems: { content_text: [] } });

          await m2aData.reload({ create: [], update: [retarget], delete: [] });
          state.items.value[1].item = { id: 12, url: '/c.jpg' };
          state.emitCurrentState('test');

          expect(emit).toHaveBeenLastCalledWith('input', {
            create: [], delete: [], update: [retarget, { id: 2, collection: 'content_image', item: { id: 12, url: '/c.jpg' } }]
          });
        });

        it('shows the block read-only, offers no action on its item and drops the object on discard', async () => {
          const { m2aData, state, emit } = createM2AFixture({ baselineRows: [ROW_A, ROW_B], linkedItems: { content_text: [] } });

          await m2aData.reload({ create: [], update: [retarget], delete: [] });
          const row = state.items.value[0];

          expect(row).toMatchObject({ id: 1, collection: 'content_text', item: { id: 'newSlug' } });
          expect(state.changesTarget(row)).toBe(true);
          expect(state.hasClearTarget(row)).toBe(false);
          expect(state.isBlockDirty('1')).toBe(true);

          state.discardBlock('1');
          state.emitCurrentState('test');
          expect(state.items.value[0].item).toEqual(ROW_A.item);
          expect(emit).toHaveBeenLastCalledWith('input', undefined);
        });
      });

      it('stays a link when its item is loaded', async () => {
        const { m2aData, state } = createM2AFixture({
          baselineRows: [ROW_A],
          linkedItems: { content_text: [{ id: 'newSlug', title: 'Stored', body: 'Body' }] }
        });

        await m2aData.reload(staged);

        const row = state.items.value[1];
        expect(String(row.id)).toMatch(/^existing_/);
        expect(row.item).toEqual({ id: 'newSlug', title: 'Draft', body: 'Body' });
        expect(state.getLinkBaseline(String(row.id))).toEqual({ id: 'newSlug', title: 'Stored', body: 'Body' });
      });
    });

    it('keeps the staged order of entries writing into the same nested item and shows both blocks with a clear target (G1-3 #4, native patch)', async () => {
      const ROW_7 = { id: 7, collection: 'content_text', item: { id: 11, title: 'Text 11' }, sort: 1 };
      const ROW_8 = { id: 8, collection: 'content_text', item: { id: 12, title: 'Text 12' }, sort: 2 };
      const { m2aData, state } = createM2AFixture({ baselineRows: [ROW_7, ROW_8] });
      const first = { id: 8, collection: 'content_text', item: { id: 12, author: { id: 5, name: 'first' } } };
      const second = { id: 7, collection: 'content_text', item: { id: 11, written_by: { id: 5, name: 'second' } } };

      await m2aData.reload({ create: [], update: [first, second], delete: [] });

      expect(state.items.value.map((row) => state.hasClearTarget(row))).toEqual([true, true]);
      expect(state.buildChanges().update).toEqual([first, second]);
    });

    it('drops the result of a superseded reload', async () => {
      const { m2aData, state, resolveFirst } = createM2AFixture({ deferFirstRequest: true, baselineRows: [] });

      const first = m2aData.reload(undefined);
      await m2aData.reload(undefined);
      resolveFirst([{ id: 9, collection: 'content_text', item: { id: 99 }, sort: 1 }]);
      await first;

      expect(state.items.value).toEqual([]);
    });

    it('reports nothing for a superseded load that fails after the newer one succeeded (G3 #8)', async () => {
      const { m2aData, state, ctx, rejectFirst } = createM2AFixture({ deferFirstRequest: true, baselineRows: [ROW_A] });

      const first = m2aData.reload(undefined);
      await m2aData.reload(undefined);
      // Not retried by the API client (a network error would be)
      rejectFirst(Object.assign(new Error('Forbidden'), { response: { status: 403 } }));
      await first;

      expect(state.loadFailed.value).toBe(false);
      expect(state.items.value.map((row) => row.id)).toEqual([1]);
      expect(ctx.deps.stores.notificationsStore.add).not.toHaveBeenCalled();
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

    it('loads the blocks of a saved parent whose manual primary key is "new" (only "+" marks an unsaved item)', async () => {
      const { m2aData, api, state } = createM2AFixture({ primaryKey: 'new', baselineRows: [ROW_A] });

      await m2aData.reload(undefined);

      expect(api.get).toHaveBeenCalledWith(JUNCTION_PATH, expect.anything());
      expect(state.items.value).toHaveLength(1);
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

    it('offers only collections the relation allows, whatever the field options still name (Codex-7 #6)', async () => {
      // The options were written before a schema change; the relation allows text, image and hero only
      const { m2aData, ctx } = createM2AFixture({
        options: { includeCollections: ['archive', 'content_image'], allowedCollectionsForExisting: ['archive', 'content_text'] }
      });

      await m2aData.loadAllowedCollections();
      await m2aData.loadAllowedCollectionsForExisting();

      expect(ctx.data.allowedCollections.value.map((c) => c.collection)).toEqual(['content_image']);
      expect(ctx.data.allowedCollectionsForExisting.value.map((c) => c.collection)).toEqual(['content_text']);
    });

    it('offers no collection while the relation is unresolved (fail closed)', async () => {
      const { m2aData, ctx } = createM2AFixture({ options: { includeCollections: ['content_text'], allowedCollectionsForExisting: ['content_text'] } });
      ctx.data.relation.value = null;

      await m2aData.loadAllowedCollections();
      await m2aData.loadAllowedCollectionsForExisting();

      expect([ctx.data.allowedCollections.value, ctx.data.allowedCollectionsForExisting.value]).toEqual([[], []]);
    });

    it('maps allowed collections by name', () => {
      const { m2aData, ctx } = createM2AFixture();
      ctx.data.allowedCollections.value = [{ collection: 'content_text', name: 'Text', icon: 'text' }];

      expect(m2aData.allowedCollectionsMap.value.content_text.collection).toBe('content_text');
    });
  });
});
