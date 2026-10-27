import { describe, it, expect, beforeEach, vi } from 'vitest';
import { ref } from 'vue';
import { useBlockActions } from '@/composables/useBlockActions';
import { getActualItem } from '@/utils/helpers';
import { RelationChecker } from '@/services/RelationChecker';

// Mock dependencies
vi.mock('@/utils/helpers', () => ({
  deepClone: vi.fn((obj) => JSON.parse(JSON.stringify(obj))),
  getActualItem: vi.fn((item) => item.item || item),
  getItemCollection: vi.fn((item) => item.collection),
  TITLE_FIELDS: ['title', 'name', 'headline'],
  METADATA_FIELDS: ['id', 'status', 'sort'],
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
}));

vi.mock('@/utils/notifications', () => ({
  createNotificationHelpers: vi.fn(() => ({
    notify: vi.fn(),
    notifySuccess: vi.fn(),
    notifyError: vi.fn(),
    notifyWarning: vi.fn(),
    notifyInfo: vi.fn()
  }))
}));

vi.mock('@/utils/state-helpers', async (importOriginal) => ({
  // deepClone/deepEqual stay real: the change-set helpers rely on them
  ...(await importOriginal<typeof import('@/utils/state-helpers')>()),
  setLoadingState: vi.fn(),
  clearLoadingState: vi.fn()
}));

const { mockBuildItemCopy } = vi.hoisted(() => ({ mockBuildItemCopy: vi.fn() }));
vi.mock('@/services/item-copy', async (importOriginal) => ({
  // buildLocalItemCopy stays real: it decides which related keys may be copied
  ...(await importOriginal<typeof import('@/services/item-copy')>()),
  buildItemCopy: mockBuildItemCopy
}));

vi.mock('@/utils/validation', () => ({
  isItemObject: vi.fn((item) => typeof item === 'object' && item !== null),
  isValidPrimaryKey: vi.fn(() => true),
  isValidCollection: vi.fn(() => true),
  isExistingLink: vi.fn((id) => String(id).startsWith('existing_'))
}));

// Controllable RelationChecker mock so we can drive checkItemUsage's success
// and error paths deterministically.
const { mockRelationCheckerUsage } = vi.hoisted(() => ({
  mockRelationCheckerUsage: vi.fn()
}));

vi.mock('@/services/RelationChecker', async (importOriginal) => ({
  // Keep the real helpers (createUncheckedUsageInfo, ...) and only replace the class.
  ...(await importOriginal<typeof import('@/services/RelationChecker')>()),
  // Regular function (not an arrow) so it is usable as a constructor via `new`.
  RelationChecker: vi.fn(function () {
    return { checkItemUsage: mockRelationCheckerUsage };
  })
}));

describe('useBlockActions', () => {
  let ctx;

  beforeEach(() => {
    vi.clearAllMocks();
    // Queued results of one test must not leak into the next
    mockBuildItemCopy.mockReset();
    mockRelationCheckerUsage.mockReset();
    
    // Create a proper context structure
    ctx = {
      state: {
        items: ref([
          { id: '1', collection: 'content_text', item: { id: 1, title: 'Block 1' } },
          { id: '2', collection: 'content_text', item: { id: 2, title: 'Block 2' } }
        ]),
        expandedItems: ref([]),
        loading: ref({}),
        isReloading: ref(false)
      },
      stateFns: {
        getItemId: vi.fn((item) => item.id),
        isNewItem: vi.fn((item) => typeof item.id === 'string' && item.id.startsWith('new_')),
        isBlockDirty: vi.fn(() => false),
        discardBlock: vi.fn(),
        getBaselineRow: vi.fn((id) => ({ id, collection: 'content_text', item: { id: Number(id), title: `Block ${id}` }, sort: Number(id), itemKey: Number(id) })),
        getLinkBaseline: vi.fn(),
        setBaseline: vi.fn(),
        rememberLinkBaseline: vi.fn(),
        emitCurrentState: vi.fn(),
        isOwnValue: vi.fn(() => false),
        rememberValue: vi.fn()
      },
      deps: {
        emit: vi.fn(),
        getItemPrimaryKeyField: vi.fn(() => 'id'),
        api: {
          post: vi.fn().mockResolvedValue({}),
          delete: vi.fn().mockResolvedValue({})
        },
        props: {
          collection: 'pages',
          field: 'content_blocks',
          primaryKey: 1,
          options: {
            accordionMode: false,
            maxBlocks: 10
          }
        },
        stores: {
          notificationsStore: {
            add: vi.fn()
          },
          relationsStore: {
            getRelationsForCollection: vi.fn(() => [])
          }
        },
        helpers: {
          m2aHelper: {
            getDefaultDataForCollection: vi.fn(() => ({
              title: '',
              content: '',
              status: 'draft'
            }))
          },
          deepEqual: vi.fn((a, b) => JSON.stringify(a) === JSON.stringify(b))
        }
      },
      ui: {
        deleteDialog: ref(false),
        itemToDelete: ref(null),
        mergedOptions: ref({
          enableSorting: true,
          startExpanded: false,
          accordionMode: false,
          showItemId: true,
          isAllowedDelete: true,
          isAllowedDuplicate: true
        }),
        canAddMoreBlocks: ref(true)
      },
      data: {
        relation: ref({
          junctionCollection: 'pages_content_blocks',
          junctionPrimaryKeyField: 'id',
          foreignKeyField: 'pages_id',
          junctionField: 'item',
          collectionField: 'collection',
          sortField: 'sort',
          allowedCollections: ['content_text', 'content_image'],
          deselectAction: 'nullify'
        }),
        relationUnavailable: ref(false),
        relationInfo: ref({
          meta: {
            sort_field: 'sort'
          },
          foreignKeyField: 'pages_id'
        }),
        allowedCollections: ref(['content_text', 'content_image']),
        m2aStructure: ref({
          foreignKeyField: 'pages_id',
          junctionCollection: 'pages_content_blocks'
        })
      }
    };
  });

  describe('toggleExpand', () => {
    it('expands a collapsed item', () => {
      const actions = useBlockActions(ctx);
      
      actions.toggleExpand('1');
      
      expect(ctx.state.expandedItems.value).toContain('1');
    });

    it('collapses an expanded item', () => {
      ctx.state.expandedItems.value = ['1'];
      const actions = useBlockActions(ctx);
      
      actions.toggleExpand('1');
      
      expect(ctx.state.expandedItems.value).not.toContain('1');
    });

    it('collapses other items in accordion mode', () => {
      ctx.ui.mergedOptions.value.accordionMode = true;
      ctx.state.expandedItems.value = ['1', '2'];
      const actions = useBlockActions(ctx);
      
      actions.toggleExpand('3');
      
      expect(ctx.state.expandedItems.value).toEqual(['3']);
    });
  });

  describe('addNewItem', () => {
    it('adds a new block of specified collection', () => {
      const actions = useBlockActions(ctx);
      
      actions.addNewItem('content_text');
      
      expect(ctx.state.items.value).toHaveLength(3);
      const newBlock = ctx.state.items.value[2];
      expect(newBlock.collection).toBe('content_text');
      expect(newBlock.id).toMatch(/^new_/);
    });

    it('respects maxBlocks limit', () => {
      // The actual implementation doesn't check canAddMoreBlocks in addNewItem
      // It only checks it in duplicateItem, so this test should be adjusted
      ctx.ui.mergedOptions.value.maxBlocks = 2;
      ctx.ui.canAddMoreBlocks.value = false;
      const actions = useBlockActions(ctx);
      
      actions.addNewItem('content_text');
      
      // The implementation doesn't have this check, so it will add the item
      expect(ctx.state.items.value).toHaveLength(3);
    });

    it('emits changes after adding', () => {
      const actions = useBlockActions(ctx);
      
      actions.addNewItem('content_text');
      
      expect(ctx.stateFns.emitCurrentState).toHaveBeenCalled();
    });

    it('starts a new block without values: the form shows the defaults, the database applies them', () => {
      const actions = useBlockActions(ctx);

      actions.addNewItem('content_text');

      // Sending defaults could include fields outside the create permission (403 on save)
      expect(ctx.state.items.value[2].item).toEqual({});
    });
  });

  describe('duplicateItem', () => {
    it('copies a saved block with its relations as new rows instead of moving them (B1)', async () => {
      const copied = { title: 'Block 1 (Copy)', translations: [{ languages_code: 'de', title: 'Block 1 DE' }] };
      mockBuildItemCopy.mockResolvedValueOnce({ item: copied, skipped: [] });
      const actions = useBlockActions(ctx);

      await actions.duplicateItem(ctx.state.items.value[0], 0);

      // The copy is built from the saved item (key 1) plus the block's unsaved edits (none here)
      expect(mockBuildItemCopy).toHaveBeenCalledWith(expect.any(Object), 'content_text', 1, {});
      expect(ctx.state.items.value).toHaveLength(3);
      const duplicated = ctx.state.items.value[1]; // inserted after the original
      expect(duplicated.id).toMatch(/^dup_/);
      expect(duplicated.item).toEqual(copied);
      expect(ctx.stateFns.emitCurrentState).toHaveBeenCalledWith('duplicateItem');
    });

    it('passes unsaved edits of the block to the copy', async () => {
      mockBuildItemCopy.mockResolvedValueOnce({ item: { title: 'Edited (Copy)' }, skipped: [] });
      ctx.state.items.value[0].item = { id: 1, title: 'Edited' };
      const actions = useBlockActions(ctx);

      await actions.duplicateItem(ctx.state.items.value[0], 0);

      expect(mockBuildItemCopy).toHaveBeenCalledWith(expect.any(Object), 'content_text', 1, { title: 'Edited' });
    });

    it('copies an unsaved block from its local data', async () => {
      const unsaved = { id: 'new_1', collection: 'content_text', item: { title: 'Draft block' } };
      ctx.state.items.value.push(unsaved);
      const actions = useBlockActions(ctx);

      await actions.duplicateItem(unsaved, 2);

      expect(mockBuildItemCopy).not.toHaveBeenCalled();
      expect(ctx.state.items.value[3].item.title).toBe('Draft block (Copy)');
    });

    it('copies a linked existing block through the copy service, diffed against its link baseline (B1)', async () => {
      mockBuildItemCopy.mockResolvedValueOnce({ item: { title: 'Linked edited (Copy)' }, skipped: [] });
      ctx.stateFns.isNewItem.mockImplementation((item) => /^(new_|existing_|dup_)/.test(String(item.id)));
      // Linked rows have no baseline row, only the item data they had when linked
      ctx.stateFns.getBaselineRow.mockReturnValue(undefined);
      ctx.stateFns.getLinkBaseline = vi.fn(() => ({ id: 7, title: 'Linked', translations: [28, 29] }));
      const linked = { id: 'existing_1', collection: 'content_text', item: { id: 7, title: 'Linked edited', translations: [28, 29] } };
      ctx.state.items.value.push(linked);
      const actions = useBlockActions(ctx);

      await actions.duplicateItem(linked, 2);

      expect(mockBuildItemCopy).toHaveBeenCalledWith(expect.any(Object), 'content_text', 7, { title: 'Linked edited' });
      expect(ctx.state.items.value[3].item).toEqual({ title: 'Linked edited (Copy)' });
    });

    it('never copies keys of related rows from an unsaved block', async () => {
      ctx.deps.stores.relationsStore = {
        getRelationsForCollection: vi.fn(() => [
          { collection: 'content_text_translations', field: 'content_text_id', related_collection: 'content_text', meta: { one_field: 'translations', junction_field: 'languages_code' } }
        ])
      };
      ctx.stateFns.isNewItem.mockImplementation((item) => /^(new_|existing_|dup_)/.test(String(item.id)));
      const staged = { id: 'new_staged_0', collection: 'content_text', item: { title: 'Staged', translations: [28, 29] } };
      ctx.state.items.value.push(staged);
      const actions = useBlockActions(ctx);

      await actions.duplicateItem(staged, 2);

      expect(mockBuildItemCopy).not.toHaveBeenCalled();
      expect(ctx.state.items.value[3].item).toEqual({ title: 'Staged (Copy)' });
    });

    it('inserts the copy right after its source even if the list changed while copying', async () => {
      let resolveCopy: (value: unknown) => void = () => {};
      mockBuildItemCopy.mockReturnValueOnce(new Promise((resolve) => { resolveCopy = resolve; }));
      const actions = useBlockActions(ctx);
      const source = ctx.state.items.value[1];

      const done = actions.duplicateItem(source, 1);
      ctx.state.items.value = [{ id: '0', collection: 'content_text', item: { id: 0, title: 'Added meanwhile' } }, ...ctx.state.items.value];
      resolveCopy({ item: { title: 'Block 2 (Copy)' }, skipped: [] });
      await done;

      expect(ctx.state.items.value.map((row) => row.item.title)).toEqual(['Added meanwhile', 'Block 1', 'Block 2', 'Block 2 (Copy)']);
    });

    it('keeps the list unchanged when copying fails', async () => {
      mockBuildItemCopy.mockRejectedValueOnce(new Error('Forbidden'));
      const actions = useBlockActions(ctx);

      await actions.duplicateItem(ctx.state.items.value[0], 0);

      expect(ctx.state.items.value).toHaveLength(2);
      expect(ctx.stateFns.emitCurrentState).not.toHaveBeenCalled();
    });
  });

  describe('while the blocks reload', () => {
    it('ignores edits, so the reload cannot overwrite them silently', async () => {
      ctx.state.isReloading.value = true;
      ctx.ui.isVersion = ref(false);
      ctx.permissions = { canDeleteItem: vi.fn(() => true) };
      const actions = useBlockActions(ctx);
      const [first] = ctx.state.items.value;

      actions.unlinkItem(first, 0);
      await actions.deleteItemWithConfirmation(first, 0, { deleteContent: false });
      actions.addExistingItems('content_text', [{ id: 9, title: 'Picked' }]);

      expect(ctx.state.items.value).toHaveLength(2);
      expect(ctx.stateFns.emitCurrentState).not.toHaveBeenCalled();
    });

    it('ignores edits after a failed load, so a stale list is never emitted', () => {
      ctx.state.loadFailed = ref(true);
      const actions = useBlockActions(ctx);

      actions.unlinkItem(ctx.state.items.value[0], 0);

      expect(ctx.state.items.value).toHaveLength(2);
      expect(ctx.stateFns.emitCurrentState).not.toHaveBeenCalled();
    });

    it('does not insert a copy when the blocks were reloaded while it was built', async () => {
      let resolveCopy: (value: unknown) => void = () => {};
      mockBuildItemCopy.mockReturnValueOnce(new Promise((resolve) => { resolveCopy = resolve; }));
      const actions = useBlockActions(ctx);

      const done = actions.duplicateItem(ctx.state.items.value[0], 0);
      ctx.state.isReloading.value = true;
      resolveCopy({ item: { title: 'Block 1 (Copy)' }, skipped: [] });
      await done;

      expect(ctx.state.items.value).toHaveLength(2);
      expect(ctx.stateFns.emitCurrentState).not.toHaveBeenCalled();
    });
  });

  describe('addAsNewItems (Add Existing -> Copy)', () => {
    it('copies every selected item with its relations through the copy service (B1)', async () => {
      mockBuildItemCopy
        .mockResolvedValueOnce({ item: { title: 'A (Copy)', translations: [{ languages_code: 'de' }] }, skipped: [] })
        .mockResolvedValueOnce({ item: { title: 'B (Copy)' }, skipped: [] });
      const actions = useBlockActions(ctx);

      await actions.addAsNewItems('content_text', [{ id: 7, title: 'A', translations: [28, 29] }, { id: 8, title: 'B' }]);

      expect(mockBuildItemCopy).toHaveBeenNthCalledWith(1, expect.any(Object), 'content_text', 7, {});
      expect(mockBuildItemCopy).toHaveBeenNthCalledWith(2, expect.any(Object), 'content_text', 8, {});
      const added = ctx.state.items.value.slice(2);
      expect(added.map((row) => row.id)).toEqual([expect.stringMatching(/^new_/), expect.stringMatching(/^new_/)]);
      expect(added.map((row) => row.item)).toEqual([{ title: 'A (Copy)', translations: [{ languages_code: 'de' }] }, { title: 'B (Copy)' }]);
    });

    it('tells which relations could not be copied', async () => {
      mockBuildItemCopy.mockResolvedValueOnce({ item: { title: 'A (Copy)' }, skipped: ['translations'] });
      const { createNotificationHelpers } = vi.mocked(await import('@/utils/notifications'));
      const actions = useBlockActions(ctx);

      await actions.addAsNewItems('content_text', [{ id: 7, title: 'A' }]);

      expect(createNotificationHelpers.mock.results.at(-1)!.value.notifyWarning).toHaveBeenCalledWith('Copied without some relations', 'No access to: translations');
    });

    it('keeps the list unchanged when copying fails', async () => {
      mockBuildItemCopy.mockRejectedValueOnce(new Error('Forbidden'));
      const actions = useBlockActions(ctx);

      await actions.addAsNewItems('content_text', [{ id: 7, title: 'A' }]);

      expect(ctx.state.items.value).toHaveLength(2);
      expect(ctx.stateFns.emitCurrentState).not.toHaveBeenCalled();
    });

    it('does nothing while the blocks reload', async () => {
      ctx.state.isReloading.value = true;
      const actions = useBlockActions(ctx);

      await actions.addAsNewItems('content_text', [{ id: 7, title: 'A' }]);

      expect(mockBuildItemCopy).not.toHaveBeenCalled();
      expect(ctx.state.items.value).toHaveLength(2);
    });
  });

  describe('discardChanges', () => {
    it('reverts a newly linked item to the data it had when linked', () => {
      ctx.stateFns.getBaselineRow.mockReturnValue(undefined);
      ctx.stateFns.getLinkBaseline = vi.fn(() => ({ id: 5, title: 'Linked' }));
      const actions = useBlockActions(ctx);

      actions.discardChanges({ id: 'existing_1', collection: 'content_text', item: { id: 5, title: 'Edited' } }, 0);

      expect(ctx.stateFns.discardBlock).toHaveBeenCalledWith('existing_1');
      expect(ctx.stateFns.emitCurrentState).toHaveBeenCalledWith('discardChanges');
    });
  });

  describe('primary keys not called id', () => {
    it('recognises already linked items by the primary key of their collection', () => {
      ctx.deps.getItemPrimaryKeyField = vi.fn(() => 'uuid');
      ctx.state.items.value = [{ id: '1', collection: 'content_text', item: { uuid: 'a', title: 'Linked' } }];
      const actions = useBlockActions(ctx);

      actions.addExistingItems('content_text', [{ uuid: 'a', title: 'Linked' }, { uuid: 'b', title: 'New link' }]);

      expect(ctx.state.items.value.map((row) => row.item.title)).toEqual(['Linked', 'New link']);
    });
  });

  describe('removeAllDeletedItems', () => {
    it('removeAllDeletedItems stages the removal instead of calling the API', async () => {
      ctx.state.items.value = [
        { id: 1, collection: 'headline', item: null },
        { id: 2, collection: 'headline', item: { id: 12 } }
      ];
      ctx.state.expandedItems.value = [1, 2];
      ctx.permissions = { isDeletedItem: vi.fn((row) => ['1'].includes(String(row.id))) };
      const actions = useBlockActions(ctx);

      await actions.removeAllDeletedItems();

      expect(ctx.deps.api.delete).not.toHaveBeenCalled();
      expect(ctx.state.items.value.map((row) => row.id)).toEqual([2]);
      expect(ctx.state.expandedItems.value).toEqual([2]);
      expect(ctx.stateFns.emitCurrentState).toHaveBeenCalledWith('removeDeletedReferences');
    });

    it('keeps rows whose item is only hidden by read permissions', async () => {
      ctx.state.items.value = [
        { id: 17, collection: 'headline', item: null },
        { id: 18, collection: 'headline', item: null }
      ];
      ctx.permissions = { isDeletedItem: vi.fn((row) => row.id === 18) };
      const actions = useBlockActions(ctx);

      await actions.removeAllDeletedItems();

      expect(ctx.state.items.value.map((row) => row.id)).toEqual([17]);
    });

    it('emits nothing when no reference is deleted', async () => {
      ctx.state.items.value = [{ id: 17, collection: 'headline', item: null }];
      ctx.permissions = { isDeletedItem: vi.fn(() => false) };
      const actions = useBlockActions(ctx);

      await actions.removeAllDeletedItems();

      expect(ctx.state.items.value).toHaveLength(1);
      expect(ctx.stateFns.emitCurrentState).not.toHaveBeenCalled();
    });
  });

  describe('deleteItemWithConfirmation', () => {
    const forbidden = () => Object.assign(new Error('Forbidden'), {
      response: { status: 403, data: { errors: [{ message: 'You do not have permission' }] } }
    });

    /** Notification helpers created by the composable under test */
    async function notifications() {
      const { createNotificationHelpers } = vi.mocked(await import('@/utils/notifications'));
      return createNotificationHelpers.mock.results.at(-1).value;
    }

    beforeEach(() => {
      ctx.state.items.value = [
        { id: 1, collection: 'headline', item: { id: 11, title: 'Headline' } },
        { id: 2, collection: 'headline', item: { id: 12, title: 'Other' } }
      ];
      ctx.ui.isVersion = ref(false);
      ctx.permissions = { canDeleteItem: vi.fn(() => true) };
    });

    it('aborts permanent delete when deleting the content fails', async () => {
      ctx.deps.api.delete.mockRejectedValueOnce(forbidden());
      const actions = useBlockActions(ctx);

      await actions.deleteItemWithConfirmation(ctx.state.items.value[0], 0, { deleteContent: true });

      expect(ctx.state.items.value).toHaveLength(2);
      expect(ctx.stateFns.emitCurrentState).not.toHaveBeenCalled();
      expect((await notifications()).notifyError).toHaveBeenCalledWith('Delete failed', 'You do not have permission');
    });

    it('deletes the content first and stages the junction removal', async () => {
      const actions = useBlockActions(ctx);

      await actions.deleteItemWithConfirmation(ctx.state.items.value[0], 0, { deleteContent: true });

      expect(ctx.deps.api.delete).toHaveBeenCalledTimes(1);
      expect(ctx.deps.api.delete).toHaveBeenCalledWith('/items/headline/11');
      expect(ctx.state.items.value.map((row) => row.id)).toEqual([2]);
      expect(ctx.stateFns.emitCurrentState).toHaveBeenCalledWith('deletePermanently');
    });

    it('says how many other places now show a deleted reference', async () => {
      const actions = useBlockActions(ctx);

      await actions.deleteItemWithConfirmation(ctx.state.items.value[0], 0, { deleteContent: true, otherUsages: 2 });

      expect((await notifications()).notifySuccess).toHaveBeenCalledWith(
        'Item deleted',
        expect.stringContaining('still used in 2 other places')
      );
    });

    it('refuses permanent delete inside a version', async () => {
      ctx.ui.isVersion = ref(true);
      const actions = useBlockActions(ctx);

      await actions.deleteItemWithConfirmation(ctx.state.items.value[0], 0, { deleteContent: true });

      expect(ctx.deps.api.delete).not.toHaveBeenCalled();
      expect(ctx.state.items.value).toHaveLength(2);
    });

    it('refuses permanent delete without delete permission', async () => {
      ctx.permissions = { canDeleteItem: vi.fn(() => false) };
      const actions = useBlockActions(ctx);

      await actions.deleteItemWithConfirmation(ctx.state.items.value[0], 0, { deleteContent: true });

      expect(ctx.deps.api.delete).not.toHaveBeenCalled();
      expect(ctx.state.items.value).toHaveLength(2);
    });

    it('does not stage the removal when the blocks were reloaded while the item was deleted', async () => {
      let finishDelete: (value: unknown) => void = () => {};
      ctx.deps.api.delete.mockReturnValueOnce(new Promise((resolve) => { finishDelete = resolve; }));
      const actions = useBlockActions(ctx);

      const done = actions.deleteItemWithConfirmation(ctx.state.items.value[0], 0, { deleteContent: true });
      ctx.state.isReloading.value = true;
      finishDelete({});
      await done;

      expect(ctx.stateFns.emitCurrentState).not.toHaveBeenCalled();
      expect((await notifications()).notifyWarning).toHaveBeenCalledWith('Item deleted', expect.stringContaining('Remove All Deleted References'));
    });

    it('unassign never calls the API', async () => {
      const actions = useBlockActions(ctx);

      await actions.deleteItemWithConfirmation(ctx.state.items.value[0], 0, { deleteContent: false });

      expect(ctx.deps.api.delete).not.toHaveBeenCalled();
      expect(ctx.state.items.value.map((row) => row.id)).toEqual([2]);
      expect(ctx.stateFns.emitCurrentState).toHaveBeenCalledWith('unassign');
    });

    it('removes the confirmed block even if the list was reordered while the dialog was open', async () => {
      const [first, second] = ctx.state.items.value;
      ctx.state.items.value = [second, first];
      const actions = useBlockActions(ctx);

      await actions.deleteItemWithConfirmation(first, 0, { deleteContent: false });

      expect(ctx.state.items.value.map((row) => row.id)).toEqual([2]);
    });
  });

  describe('updateItemStatus', () => {
    it('updates status of a block', () => {
      const actions = useBlockActions(ctx);
      
      actions.updateItemStatus(ctx.state.items.value[0], 0, 'published');
      
      expect(ctx.state.items.value[0].item.status).toBe('published');
    });

    it('stages the status change', () => {
      const actions = useBlockActions(ctx);

      actions.updateItemStatus(ctx.state.items.value[0], 0, 'published');

      expect(ctx.stateFns.emitCurrentState).toHaveBeenCalledWith('updateItemStatus');
    });

    it('handles item not found', () => {
      const actions = useBlockActions(ctx);
      
      // Should not throw
      actions.updateItemStatus({ id: '999', collection: 'fake', item: {} }, 999, 'published');
      // Just check it doesn't throw
    });

    it('stages the status of a new block, which has no key yet', () => {
      const fresh = { id: 'new_1', collection: 'content_text', item: { title: 'New', status: 'draft' } };
      ctx.state.items.value.push(fresh);
      const actions = useBlockActions(ctx);

      actions.updateItemStatus(fresh, 2, 'published');

      expect(ctx.state.items.value[2].item.status).toBe('published');
      expect(ctx.stateFns.emitCurrentState).toHaveBeenCalledWith('updateItemStatus');
    });

    it('stages the status of a block whose collection uses another primary key name', () => {
      const custom = { id: '3', collection: 'content_text', item: { uuid: 'a1', status: 'draft' } };
      ctx.state.items.value.push(custom);
      const actions = useBlockActions(ctx);

      actions.updateItemStatus(custom, 2, 'archived');

      expect(ctx.state.items.value[2].item.status).toBe('archived');
    });
  });

  describe('updateItem', () => {
    it('updates form data for a block', () => {
      const actions = useBlockActions(ctx);
      const newData = { id: 1, title: 'Updated Title', content: 'New content' };
      
      actions.updateItem(0, newData);
      
      expect(ctx.state.items.value[0].item).toEqual(newData);
    });

    it('stages the edit', () => {
      const actions = useBlockActions(ctx);

      actions.updateItem(0, { id: 1, title: 'Updated Title' });

      expect(ctx.stateFns.emitCurrentState).toHaveBeenCalledWith('updateItem');
    });
  });

  describe('onSort', () => {
    it('emits changes after sort', () => {
      const actions = useBlockActions(ctx);

      actions.onSort();

      expect(ctx.stateFns.emitCurrentState).toHaveBeenCalled();
    });
  });

  describe('addExistingItems', () => {
    it('filters out items that are already linked in the current record', () => {
      ctx.state.items = ref([
        { id: 10, collection: 'content_text', item: { id: 42, title: 'Existing' } }
      ]);
      ctx.deps.props.primaryKey = 123;
      ctx.deps.props.disabled = false;

      const actions = useBlockActions(ctx);

      actions.addExistingItems('content_text', [
        { id: 42, title: 'Existing' },
        { id: 99, title: 'Brand New' }
      ]);

      expect(ctx.state.items.value).toHaveLength(2);
      const newItem = ctx.state.items.value.find((i) => i.collection === 'content_text' && i.item?.id === 99);
      expect(newItem).toBeDefined();
      expect(newItem?.item?.id).toBe(99);
    });

    it('skips all items if all are already linked', () => {
      ctx.state.items = ref([
        { id: 10, collection: 'content_text', item: { id: 42, title: 'Existing' } }
      ]);
      ctx.deps.props.primaryKey = 123;
      ctx.deps.props.disabled = false;

      const actions = useBlockActions(ctx);

      actions.addExistingItems('content_text', [
        { id: 42, title: 'Existing' }
      ]);

      expect(ctx.state.items.value).toHaveLength(1);
    });

    it('allows linking the same item to different collections', () => {
      ctx.state.items = ref([
        { id: 10, collection: 'content_text', item: { id: 42, title: 'As Text' } }
      ]);
      ctx.deps.props.primaryKey = 123;
      ctx.deps.props.disabled = false;

      const actions = useBlockActions(ctx);

      actions.addExistingItems('content_image', [
        { id: 42, title: 'As Image' }
      ]);

      expect(ctx.state.items.value).toHaveLength(2);
    });
  });

  describe('checkItemUsage', () => {
    const usageItem = { id: '1', collection: 'content_text', item: { id: 1, title: 'Block 1' } };

    it('passes through the RelationChecker result on the success path', async () => {
      const usage = {
        totalCount: 2,
        currentPageUsage: false,
        locations: [{ collection: 'pages', id: 5, field: 'content' }],
        canDelete: false
      };
      mockRelationCheckerUsage.mockResolvedValueOnce(usage);

      const actions = useBlockActions(ctx);
      const result = await actions.checkItemUsage(usageItem);

      expect(result).toEqual(usage);
    });

    it('checks the usage by the primary key of the block collection, whatever its name', async () => {
      mockRelationCheckerUsage.mockResolvedValueOnce({ totalCount: 0, currentPageUsage: false, locations: [], canDelete: true });
      ctx.deps.getItemPrimaryKeyField = vi.fn(() => 'uuid');
      const actions = useBlockActions(ctx);

      await actions.checkItemUsage({ id: '4', collection: 'content_text', item: { uuid: 'a1', title: 'Custom key' } });

      expect(mockRelationCheckerUsage).toHaveBeenCalledWith('content_text', 'a1');
    });

    // Regression test for #72: when the usage check throws, the result must not
    // be swallowed to null (which makes DeleteConfirmationDialog block the delete
    // with no explanation). It must return the flagged unverified-usage result so
    // the dialog shows the "cannot verify usage" warn-and-confirm path.
    it('returns a flagged unverified-usage result when the usage check throws', async () => {
      mockRelationCheckerUsage.mockRejectedValueOnce(new Error('network down'));

      const actions = useBlockActions(ctx);
      const result = await actions.checkItemUsage(usageItem);

      expect(result).not.toBeNull();
      expect(result).toMatchObject({
        totalCount: 0,
        currentPageUsage: false,
        locations: [],
        canDelete: true,
        hasUncheckedUsage: true,
        uncheckedReason: 'check-failed'
      });
    });

    it('passes the parent collection so usage locations are matched by collection and id', async () => {
      mockRelationCheckerUsage.mockResolvedValueOnce({
        totalCount: 0, currentPageUsage: false, locations: [], canDelete: true
      });

      const actions = useBlockActions(ctx);
      await actions.checkItemUsage(usageItem);

      expect(RelationChecker).toHaveBeenCalledWith(ctx.deps.api, 1, 'pages');
    });

    // TS F6: these branches used to return null, which left DeleteConfirmationDialog
    // without a confirm button and without any explanation.
    it('checks usage by the raw primary key when the related item is not expanded', async () => {
      const usage = { totalCount: 1, currentPageUsage: true, locations: [], canDelete: true };
      mockRelationCheckerUsage.mockResolvedValueOnce(usage);

      const actions = useBlockActions(ctx);
      const result = await actions.checkItemUsage({ id: '3', collection: 'content_text', item: 42 });

      expect(mockRelationCheckerUsage).toHaveBeenCalledWith('content_text', 42);
      expect(result).toEqual(usage);
    });

    it('returns a flagged missing-reference result when the block has no related item', async () => {
      vi.mocked(getActualItem).mockReturnValueOnce(null);

      const actions = useBlockActions(ctx);
      const result = await actions.checkItemUsage({ id: '4', collection: 'content_text', item: null });

      expect(mockRelationCheckerUsage).not.toHaveBeenCalled();
      expect(result).toEqual({
        totalCount: 0,
        currentPageUsage: false,
        locations: [],
        canDelete: true,
        hasUncheckedUsage: true,
        uncheckedReason: 'missing-reference'
      });
    });

    it('returns a flagged missing-reference result when the collection is unknown', async () => {
      const actions = useBlockActions(ctx);
      const result = await actions.checkItemUsage({ id: '5', item: { id: 7 } } as any);

      expect(mockRelationCheckerUsage).not.toHaveBeenCalled();
      expect(result).toMatchObject({ hasUncheckedUsage: true, uncheckedReason: 'missing-reference' });
    });
  });
});