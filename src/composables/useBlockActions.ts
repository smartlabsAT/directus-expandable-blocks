import { getActualItem, getItemCollection } from '../utils/helpers';
import { logAction, logDebug, logWarn, logEvent, logError } from '../utils/logger-wrapper';
import { isItemObject, isValidPrimaryKey, isValidCollection, isExistingLink } from '../utils/validation';
import { getUserFriendlyErrorMessage } from '../utils/error-helpers';
import { createNotificationHelpers } from '../utils/notifications';
import { setLoadingState, clearLoadingState } from '../utils/state-helpers';
import { RelationChecker, createUncheckedUsageInfo } from '../services/RelationChecker';
import { createApiClient } from '../services/api-client';
import { buildItemCopy, buildLocalItemCopy, type ItemCopyDeps } from '../services/item-copy';
import { diffItemFields } from '../utils/m2a-changes';
import type { IDirectusApiClient } from '../services/api-client.types';
import type { ItemUsageInfo } from '../services/RelationChecker';
import type { JunctionRecord, ItemRecord, PrimaryKey } from '../types';
import type { ExpandableBlocksContext } from '../types/composable-context';

/**
 * Composable for managing all block actions in the expandable blocks extension
 * 
 * Responsibilities:
 * - CRUD operations (add, update, delete, duplicate)
 * - Status management
 * - UI actions (expand/collapse, dialogs)
 * - Sort handling
 */
export function useBlockActions(ctx: ExpandableBlocksContext) {
  // Destructure what we need from context
  const { items, expandedItems, loading, isReloading } = ctx.state;
  const { getItemId, emitCurrentState, discardBlock, rememberLinkBaseline } = ctx.stateFns;
  const { api, props, stores: { notificationsStore, fieldsStore, relationsStore, collectionsStore }, getItemPrimaryKeyField } = ctx.deps;
  const { mergedOptions, canAddMoreBlocks } = ctx.ui;
  
  // Create API client instance
  const apiClient: IDirectusApiClient = createApiClient(api);

  /** Stores and permissions the copy service needs (Directus "Save as Copy" semantics) */
  function copyDeps(): ItemCopyDeps {
    return {
      api,
      getFields: (collection) => fieldsStore.getFieldsForCollection(collection),
      getRelationsForCollection: (collection) => relationsStore.getRelationsForCollection?.(collection) ?? [],
      getPrimaryKeyField: getItemPrimaryKeyField,
      getDuplicationFields: (collection) => collectionsStore.getCollection(collection)?.meta?.item_duplication_fields ?? null,
      canRead: (collection) => ctx.permissions?.canReadCollection(collection) ?? true
    };
  }

  /** Tell the user which relations could not be copied */
  function notifySkippedRelations(skipped: string[]): void {
    if (skipped.length > 0) {
      notifyWarning('Copied without some relations', `No access to: ${skipped.join(', ')}`);
    }
  }

  /**
   * Whether the list must not be edited: a read-only field, a reload in progress (it would replace
   * the edit) or a failed load (the list may be stale)
   */
  function isLocked(): boolean {
    return !!props.disabled || isReloading.value || !!ctx.state.loadFailed?.value;
  }

  /**
   * After an awaited copy: when the list was reloaded meanwhile (or became read-only), the result
   * is not inserted - the reload would replace it - and the user is asked to repeat the action
   */
  function stillEditable(action: string): boolean {
    if (!isLocked()) return true;
    notifyWarning('Blocks were reloaded', `Please ${action} again.`);
    return false;
  }

  // Create notification helpers bound to the notifications store
  const { notifySuccess, notifyError, notifyWarning, notifyInfo } = createNotificationHelpers(notificationsStore);

  /**
   * Toggle expand/collapse state for a block
   */
  function toggleExpand(itemId: string): void {
    if (props.disabled) return;
    
    const index = expandedItems.value.indexOf(itemId);
    
    if (mergedOptions.value?.accordionMode) {
      if (index > -1) {
        expandedItems.value = [];
      } else {
        expandedItems.value = [itemId];
      }
    } else {
      if (index > -1) {
        expandedItems.value.splice(index, 1);
      } else {
        expandedItems.value.push(itemId);
      }
    }
  }

  /**
   * Update item data and handle dirty state
   */
  function updateItem(index: number, newData: Partial<ItemRecord>): void {
    if (isLocked()) return;
    
    const currentItem = items.value[index];
    if (!currentItem) {
      logWarn('updateItem: Invalid index', { index });
      return;
    }
    
    const itemId = getItemId(currentItem);
    
    logDebug(`updateItem called for ${itemId}`, {
      index,
      hasNewData: !!newData,
      newDataKeys: newData ? Object.keys(newData) : []
    });
    
    // Update local state
    const updatedItems = [...items.value];
    updatedItems[index] = {
      ...currentItem,
      item: { ...(currentItem.item as ItemRecord), ...newData }
    };
    items.value = updatedItems;

    // Emit the staged changes
    emitCurrentState('updateItem');
  }

  /**
   * Add a new block of the specified collection type
   */
  function addNewItem(collection: string): void {
    if (isLocked()) return;
    
    if (!isValidPrimaryKey(props.primaryKey)) {
      notifyWarning('Save Required', 'Please save the item first before adding blocks.');
      return;
    }
    
    // A new block starts without values, like the native item drawer: its form shows the field
    // defaults and the database applies them. Sending them could include fields outside the
    // user's create permission, which fails the whole save.
    const newItem: JunctionRecord = {
      id: 'new_' + Date.now(), // Temporary ID for new items
      collection: collection,
      item: {} as ItemRecord
    };
    
    // Add to items array
    items.value = [...items.value, newItem];
    
    // Auto-expand the new item
    expandedItems.value.push(getItemId(newItem));
    
    // Emit changes
    emitCurrentState('addNewItem');
    
    notifyInfo('Block Added', 'New block added. Save to persist changes.');
  }

  /** Remove a block from the list; like every list change it is applied when the item is saved */
  function removeRow(rowId: string): void {
    expandedItems.value = expandedItems.value.filter((id) => id !== rowId);
    items.value = items.value.filter((row) => getItemId(row) !== rowId);
  }

  /**
   * Unassign a block: removes it from this list and keeps its item (staged until save)
   */
  function unlinkItem(item: JunctionRecord, _index: number): void {
    if (isLocked()) return;
    const itemId = getItemId(item);
    removeRow(itemId);
    emitCurrentState('unlinkItem');

    logDebug('Item unlinked', { itemId, remainingItems: items.value.length });
    notifySuccess('Unassigned', 'Removed from this list. Applied when you save.');
  }

  /**
   * Remove the references to deleted items from the list. Staged like every other change: Directus
   * removes the junction rows (or clears their parent key, per the relation) when the item is saved.
   * Rows whose item the user merely cannot see are kept - other users still see those blocks.
   */
  function removeAllDeletedItems(): void {
    if (isLocked()) return;

    const isDeleted = (item: JunctionRecord) => ctx.permissions?.isDeletedItem(item) ?? item?.item === null;
    const removedIds = items.value.filter(isDeleted).map(getItemId);
    if (removedIds.length === 0) return;

    expandedItems.value = expandedItems.value.filter((id) => !removedIds.includes(id));
    items.value = items.value.filter((item) => !isDeleted(item));
    emitCurrentState('removeDeletedReferences');

    logAction('Staged removal of deleted references', { count: removedIds.length });
    notifyInfo(
      'References removed',
      `${removedIds.length} deleted ${removedIds.length === 1 ? 'reference' : 'references'} will be removed when you save.`
    );
  }

  /**
   * Duplicate an existing block
   */
  async function duplicateItem(item: JunctionRecord, _index: number): Promise<void> {
    if (isLocked()) return;

    // Check if we can add more blocks
    if (!canAddMoreBlocks.value) {
      notifyWarning('Maximum Reached', `Maximum number of blocks (${mergedOptions.value?.maxBlocks}) reached`);
      return;
    }

    const dupKey = `dup_${Date.now()}`;
    const sourceRowId = getItemId(item);
    const actualItem = getActualItem(item);
    const collection = getItemCollection(item);

    if (!isValidCollection(collection)) {
      logEvent('Cannot duplicate: no collection found', {});
      return;
    }

    setLoadingState(loading, dupKey);

    try {
      let itemCopy: ItemRecord;
      const sourceKey = isItemObject(actualItem) ? (actualItem as ItemRecord)[getItemPrimaryKeyField(collection)] : undefined;

      if (sourceKey !== undefined && sourceKey !== null && sourceKey !== '') {
        // Stored item - saved in this list or linked from the selector or a version: copy it incl.
        // its relations as new rows, plus the edits made here since it was loaded or linked
        const original = ctx.stateFns.getBaselineRow(sourceRowId)?.item ?? ctx.stateFns.getLinkBaseline(sourceRowId) ?? {};
        const { item: copied, skipped } = await buildItemCopy(
          copyDeps(),
          collection,
          sourceKey,
          diffItemFields(original as ItemRecord, actualItem as ItemRecord)
        );
        itemCopy = copied as ItemRecord;
        notifySkippedRelations(skipped);
      } else {
        // Item that exists only here: copied from its data, never with keys of existing related rows
        itemCopy = buildLocalItemCopy(copyDeps(), collection, actualItem as ItemRecord) as ItemRecord;
      }
      if (!stillEditable('duplicate the block')) return;

      // Create new junction record with temporary ID (no API calls)
      const newItem: JunctionRecord = {
        id: dupKey,
        collection: collection,
        item: itemCopy
      };

      // Insert right after the source; the list may have changed while the copy was built
      const sourceIndex = items.value.findIndex((row) => getItemId(row) === sourceRowId);
      const updatedItems = [...items.value];
      updatedItems.splice(sourceIndex === -1 ? updatedItems.length : sourceIndex + 1, 0, newItem);
      items.value = updatedItems;

      // Auto-expand the duplicated item
      expandedItems.value.push(dupKey);

      // Emit changes
      emitCurrentState('duplicateItem');

      notifySuccess('Duplicated', 'Block duplicated. Save to persist changes.');

    } catch (error) {
      logError('Error duplicating block', error);
      notifyError('Error', 'Failed to duplicate block');
    } finally {
      clearLoadingState(loading, dupKey);
    }
  }

  /**
   * Update item status
   */
  async function updateItemStatus(item: JunctionRecord, index: number, newStatus: string): Promise<void> {
    if (isLocked()) return;
    
    try {
      // The status is staged like any field edit: new blocks (no key yet) and collections with
      // another primary key name work the same way
      if (!isItemObject(item.item) || !isValidCollection(getItemCollection(item))) {
        logEvent('Cannot update status: block without item data or collection', {});
        return;
      }
      
      // No API call - just update local state
      
      // Update local state only
      const updatedItems = [...items.value];
      if (item.item) {
        updatedItems[index] = {
          ...item,
          item: {
            ...(item.item as ItemRecord),
            status: newStatus as 'published' | 'draft' | 'archived'
          }
        };
      } else {
        updatedItems[index] = {
          ...item,
          status: newStatus as 'published' | 'draft' | 'archived'
        };
      }
      items.value = updatedItems;

      // Emit changes
      emitCurrentState('updateItemStatus');
      
      // Don't show notification - status not saved yet
      
    } catch (error) {
      logEvent('Error updating status', { error });
      notifyError('Error', 'Failed to update status');
    }
  }

  /**
   * Discard changes for a specific block
   */
  function discardChanges(item: JunctionRecord, _index: number): void {
    if (isLocked()) return;

    const blockId = getItemId(item);
    if (!ctx.stateFns.getBaselineRow(blockId)) {
      logWarn('No saved state found for block', { blockId });
      return;
    }

    // Restore the loaded item data; the change set no longer contains edits for this block
    discardBlock(blockId);
    emitCurrentState('discardChanges');

    // Show notification
    notifySuccess('Changes Discarded', 'Block reverted to last saved state');
  }

  /**
   * Create junction entries for selected items
   */
  function createJunctionEntries(
    collection: string,
    selectedItems: ItemRecord[],
    options: {
      idPrefix: string;
      processItem?: (item: ItemRecord) => ItemRecord;
    }
  ): JunctionRecord[] {
    return selectedItems.map((selectedItem, index) => {
      // Process item if needed (e.g., for copying)
      const itemToAdd = options.processItem ? options.processItem(selectedItem) : selectedItem;
      
      // Create new junction entry
      const newItem: JunctionRecord = {
        id: `${options.idPrefix}${Date.now()}_${index}`,
        collection: collection,
        item: itemToAdd
      };
      
      if (isExistingLink(newItem.id)) {
        rememberLinkBaseline(String(newItem.id), itemToAdd);
      }

      return newItem;
    });
  }

  /**
   * Add junction entries to the items list and emit changes
   */
  function addItemsToList(
    junctionEntries: JunctionRecord[],
    source: string,
    debugData: Record<string, unknown>
  ): void {
    // Add all new entries to items array
    items.value = [...items.value, ...junctionEntries];
    
    // Auto-expand the first new item
    if (junctionEntries.length > 0) {
      expandedItems.value.push(getItemId(junctionEntries[0]));
    }
    
    // Emit changes
    logDebug(source, debugData);
    emitCurrentState(source);
  }

  /**
   * Handle sort order changes
   */
  function onSort(): void {
    if (isLocked()) return;
    
    // Emit changes (sort values are planned from the list order)
    emitCurrentState('onSort');
  }

  /**
   * Add existing items from another collection
   * @param collection - The collection name
   * @param selectedItems - Array of full item objects to add
   */
  function addExistingItems(collection: string, selectedItems: ItemRecord[]): void {
    if (isLocked()) return;

    if (!isValidPrimaryKey(props.primaryKey)) {
      notifyWarning('Save Required', 'Please save the item first before adding blocks.');
      return;
    }

    if (!selectedItems || selectedItems.length === 0) {
      return;
    }

    // Filter out items already linked in this record for the same collection
    const pkField = getItemPrimaryKeyField(collection);
    const alreadyLinkedIds = new Set(
      items.value
        .filter(i => i.collection === collection && i.item)
        .map(i => {
          const itemData = i.item;
          return typeof itemData === 'object' && itemData !== null
            ? String((itemData as ItemRecord)[pkField])
            : String(itemData);
        })
        .filter(Boolean)
    );

    const uniqueItems = selectedItems.filter(item => !alreadyLinkedIds.has(String(item[pkField])));
    const skipped = selectedItems.length - uniqueItems.length;

    if (skipped > 0) {
      notifyWarning('Duplicates Skipped', `${skipped} item(s) already linked, skipped.`);
    }

    if (uniqueItems.length === 0) {
      return;
    }

    logAction('addExistingItems', {
      collection,
      itemCount: uniqueItems.length,
      itemIds: uniqueItems.map(item => item.id),
      skippedDuplicates: skipped
    });

    // Create junction entries using helper
    const newJunctionEntries = createJunctionEntries(collection, uniqueItems, {
      idPrefix: 'existing_'
    });

    // Add items to list and emit changes
    addItemsToList(newJunctionEntries, 'ADD EXISTING - addExistingItems', {
      function: 'addExistingItems',
      collection: collection,
      addedCount: uniqueItems.length,
      skippedDuplicates: skipped
    });

    logDebug('Added existing items', {
      collection,
      count: uniqueItems.length,
      skipped,
      totalItems: items.value.length
    });
  }

  /**
   * Add items as new copies (duplicates)
   * @param collection - The collection name
   * @param selectedItems - Array of full item objects to copy
   */
  async function addAsNewItems(collection: string, selectedItems: ItemRecord[]): Promise<void> {
    if (isLocked()) return;

    if (!isValidPrimaryKey(props.primaryKey)) {
      notifyWarning('Save Required', 'Please save the item first before adding blocks.');
      return;
    }

    if (!selectedItems || selectedItems.length === 0) {
      return;
    }

    const pkField = getItemPrimaryKeyField(collection);
    logAction('addAsNewItems', {
      collection,
      itemCount: selectedItems.length,
      itemIds: selectedItems.map(item => item[pkField])
    });

    // Copy each selected item with its relations as new rows (one request per item)
    const copies: ItemRecord[] = [];
    const skipped = new Set<string>();
    try {
      for (const selected of selectedItems) {
        const { item: copied, skipped: notCopied } = await buildItemCopy(copyDeps(), collection, selected[pkField], {});
        copies.push(copied as ItemRecord);
        notCopied.forEach((field) => skipped.add(field));
      }
    } catch (error) {
      logError('Error copying items', error);
      notifyError('Error', 'Failed to copy the selected items');
      return;
    }
    if (!stillEditable('add the copies')) return;
    notifySkippedRelations([...skipped]);

    // Create junction entries for the prepared copies
    const newJunctionEntries = createJunctionEntries(collection, copies, {
      idPrefix: 'new_'
    });

    // Add items to list and emit changes
    addItemsToList(newJunctionEntries, 'ADD AS NEW - addAsNewItems', {
      function: 'addAsNewItems',
      collection: collection,
      copiedCount: selectedItems.length
    });
    
    logDebug('Added items as copies', {
      collection,
      count: selectedItems.length,
      totalItems: items.value.length
    });
    
    notifyInfo('Items Copied', `${selectedItems.length} item(s) added as copies. Save to persist changes.`);
  }

  /**
   * Check item usage across the system.
   * Never returns null: when usage cannot be checked, a flagged result with the reason is
   * returned so DeleteConfirmationDialog can explain it (null left the dialog without a
   * confirm button and without any explanation).
   */
  async function checkItemUsage(item: JunctionRecord): Promise<ItemUsageInfo> {
    try {
      const actualItem = getActualItem(item);
      const collection = getItemCollection(item);
      // Junction rows whose related item was not expanded (e.g. no read permission on the
      // related collection) carry the raw primary key instead of an object.
      const itemId = !collection
        ? undefined
        : actualItem !== null && typeof actualItem === 'object'
          ? (actualItem as ItemRecord)[getItemPrimaryKeyField(collection)]
          : actualItem;
      
      if (!collection || itemId === null || itemId === undefined || itemId === '') {
        logWarn('Cannot check item usage - block has no item reference', {
          collection,
          hasItem: actualItem !== null && actualItem !== undefined
        });
        return createUncheckedUsageInfo('missing-reference');
      }
      
      const relationChecker = new RelationChecker(api, props.primaryKey, props.collection);
      return await relationChecker.checkItemUsage(collection, itemId);
      
    } catch (error) {
      logError('Failed to check item usage', error);
      // Mirror RelationChecker's error contract instead of swallowing to null.
      return createUncheckedUsageInfo('check-failed');
    }
  }

  /**
   * Delete the block's item through the API (on its own, before anything else changes).
   * Returns false - after telling the user why - when the item was not deleted.
   */
  async function deleteRelatedItem(item: JunctionRecord, rowId: string): Promise<boolean> {
    // A content version or draft would still delete the item from the live content immediately
    if (ctx.ui.isVersion.value || !ctx.permissions?.canDeleteItem(item)) {
      notifyWarning('Delete not available', 'Unassign the block instead.');
      return false;
    }

    const key = isItemObject(item.item) ? (item.item as ItemRecord)[getItemPrimaryKeyField(item.collection)] : null;
    if (key === null || key === undefined) {
      notifyWarning('Delete not available', 'This block has no stored item to delete. Unassign it instead.');
      return false;
    }

    setLoadingState(loading, rowId);
    try {
      await apiClient.deleteItem(item.collection, key as PrimaryKey);
      return true;
    } catch (error) {
      logError('Failed to delete item permanently', error, { collection: item.collection, key });
      notifyError('Delete failed', getUserFriendlyErrorMessage(error, 'delete'));
      return false;
    } finally {
      clearLoadingState(loading, rowId);
    }
  }

  /**
   * Remove a block confirmed in the delete dialog. "Unassign" is staged like every other change.
   * "Delete permanently" cannot be staged - a change set only covers the junction rows - so the
   * item is deleted right away; only when that succeeded is the block removed (staged as well).
   * @param _index - Position when the dialog opened; the block is matched by id because the list
   *   may have changed since
   * @param options.otherUsages - Places other than this item that still use the block's item
   */
  async function deleteItemWithConfirmation(
    item: JunctionRecord,
    _index: number,
    options: { deleteContent: boolean; otherUsages?: number }
  ): Promise<void> {
    if (isLocked()) return;

    const rowId = getItemId(item);
    if (options.deleteContent && !(await deleteRelatedItem(item, rowId))) return;
    if (options.deleteContent && isLocked()) {
      // Reloaded (or read-only) meanwhile: the row may be gone or replaced, so nothing is staged
      logAction('Item deleted permanently', { collection: item.collection, rowId, stagedRemoval: false });
      notifyWarning('Item deleted', 'The blocks were reloaded meanwhile. Unassign its block or use "Remove All Deleted References", then save.');
      return;
    }

    removeRow(rowId);
    emitCurrentState(options.deleteContent ? 'deletePermanently' : 'unassign');

    if (!options.deleteContent) {
      notifySuccess('Unassigned', 'Removed from this list. Applied when you save.');
      return;
    }
    const others = options.otherUsages ?? 0;
    const otherUsageText = others > 0
      ? ` It was still used in ${others} other ${others === 1 ? 'place' : 'places'}; those now show a deleted reference.`
      : '';
    logAction('Item deleted permanently', { collection: item.collection, rowId, otherUsages: others });
    notifySuccess('Item deleted', `The item was deleted. Save to remove it from this list.${otherUsageText}`);
  }

  return {
    // UI Actions
    toggleExpand,
    
    // CRUD Operations
    addNewItem,
    addExistingItems,
    addAsNewItems,
    updateItem,
    unlinkItem,
    removeAllDeletedItems,
    duplicateItem,
    discardChanges,
    deleteItemWithConfirmation,
    
    // Status & State
    updateItemStatus,
    onSort,
    
    // Usage Checking
    checkItemUsage
  };
}