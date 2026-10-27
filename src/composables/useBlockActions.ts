import { getActualItem, getItemCollection, TITLE_FIELDS, METADATA_FIELDS } from '../utils/helpers';
import { logAction, logDebug, logWarn, logEvent, logError } from '../utils/logger-wrapper';
import { isValidPrimaryKey, isValidCollection, isExistingLink } from '../utils/validation';
import { createNotificationHelpers } from '../utils/notifications';
import { setLoadingState, clearLoadingState } from '../utils/state-helpers';
import { RelationChecker, createUncheckedUsageInfo } from '../services/RelationChecker';
import { createApiClient } from '../services/api-client';
import { buildItemCopy, type ItemCopyDeps } from '../services/item-copy';
import { diffItemFields } from '../utils/m2a-changes';
import type { IDirectusApiClient } from '../services/api-client.types';
import type { ItemUsageInfo } from '../services/RelationChecker';
import type { JunctionRecord, ItemRecord } from '../types';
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
  const { items, expandedItems, loading } = ctx.state;
  const { getItemId, isNewItem, emitCurrentState, discardBlock, rememberLinkBaseline } = ctx.stateFns;
  const { api, props, stores: { notificationsStore, fieldsStore, relationsStore, collectionsStore }, helpers: { m2aHelper }, getItemPrimaryKeyField } = ctx.deps;
  const { deleteDialog, itemToDelete, mergedOptions, canAddMoreBlocks } = ctx.ui;
  const { relation } = ctx.data;
  
  // Create API client instance
  const apiClient: IDirectusApiClient = createApiClient(api);

  /**
   * Clean metadata fields from an item copy
   */
  function cleanItemMetadata(item: ItemRecord | JunctionRecord): ItemRecord | JunctionRecord {
    const cleaned = { ...item };
    // Remove all metadata fields using the constant
    for (const field of METADATA_FIELDS) {
      delete cleaned[field];
    }
    return cleaned;
  }

  /**
   * Add copy suffix to item title/name
   */
  function addCopySuffix(item: ItemRecord): void {
    // Find the first available title field and add suffix
    for (const field of TITLE_FIELDS) {
      if (item[field] && typeof item[field] === 'string') {
        item[field] += ' (Copy)';
        break;
      }
    }
  }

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

  // Create notification helpers bound to the notifications store
  const { notifySuccess, notifyError, notifyWarning, notifyInfo } = createNotificationHelpers(notificationsStore);

  /**
   * Get junction collection name
   */
  function getJunctionCollection(): string {
    if (!relation.value) {
      // Fail closed: never write to a guessed junction collection
      throw new Error(`Field ${props.collection}.${props.field} is not a resolvable M2A relation`);
    }
    return relation.value.junctionCollection;
  }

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
    if (props.disabled) return;
    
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
    if (props.disabled) return;
    
    if (!isValidPrimaryKey(props.primaryKey)) {
      notifyWarning('Save Required', 'Please save the item first before adding blocks.');
      return;
    }
    
    // Get default data for the collection
    const defaultData = m2aHelper.getDefaultDataForCollection(collection);
    
    // Create new item structure WITHOUT ID (important!)
    // The ID will be assigned by the API when saving
    const newItem: JunctionRecord = {
      id: 'new_' + Date.now(), // Temporary ID for new items
      collection: collection,
      item: defaultData // Just the default data, no ID
    };
    
    // Add to items array
    items.value = [...items.value, newItem];
    
    // Auto-expand the new item
    expandedItems.value.push(getItemId(newItem));
    
    // Emit changes
    emitCurrentState('addNewItem');
    
    notifyInfo('Block Added', 'New block added. Save to persist changes.');
  }

  /**
   * Show delete confirmation dialog
   */
  function showDeleteDialog(item: JunctionRecord, index: number): void {
    // For new items that haven't been saved yet, just unlink them immediately
    if (isNewItem(item)) {
      unlinkItem(item, index);
      return;
    }
    
    // For existing items, show the delete dialog as before
    itemToDelete.value = { item, index };
    deleteDialog.value = true;
    logDebug('Delete dialog shown for item', { itemId: getItemId(item) });
  }

  /**
   * Unlink item without deleting the actual content
   * Only removes the junction record from the list
   */
  function unlinkItem(item: JunctionRecord, index: number): void {
    const itemId = getItemId(item);
    
    // Remove from expanded items
    expandedItems.value = expandedItems.value.filter(id => id !== itemId);
    
    // Remove from items array
    const updatedItems = [...items.value];
    updatedItems.splice(index, 1);
    items.value = updatedItems;
    
    // Emit changes to activate save button
    emitCurrentState('unlinkItem');
    
    logDebug('Item unlinked', { itemId, remainingItems: updatedItems.length });
    notifySuccess('Unlinked', 'Block unlinked successfully');
  }

  /**
   * Remove all deleted items (items with null data)
   */
  async function removeAllDeletedItems(): Promise<void> {
    const deletedItems = items.value.filter(item => item && item.item === null);
    
    if (deletedItems.length === 0) return;
    
    logAction('Removing all deleted items', { count: deletedItems.length });
    
    try {
      const junctionCollection = getJunctionCollection();
      
      // Delete all junction records for deleted items
      const deletePromises = deletedItems.map(async (item) => {
        if (item.id && !isNewItem(item)) {
          try {
            await apiClient.deleteItem(junctionCollection, item.id);
            logDebug(`Removed deleted item junction: ${item.id}`);
          } catch (error) {
            logWarn(`Failed to remove deleted item junction: ${item.id}`, { error });
          }
        }
      });
      
      await Promise.all(deletePromises);
      
      // Remove from state
      const deletedIds = deletedItems.map(item => getItemId(item));
      expandedItems.value = expandedItems.value.filter(id => !deletedIds.includes(id));
      
      items.value = items.value.filter(item => !(item && item.item === null));
      
      // Emit changes
      emitCurrentState('removeAllDeletedItems');
      
      logAction('Successfully removed all deleted items');
      
      // Show success notification
      notifySuccess('Deleted References Removed', `${deletedItems.length} deleted ${deletedItems.length === 1 ? 'reference' : 'references'} removed successfully.`);
    } catch (error) {
      logError('Failed to remove deleted items', error);
    }
  }

  /**
   * Confirm and execute deletion
   */
  async function confirmDeleteItem(): Promise<void> {
    if (!itemToDelete.value) return;
    
    const { item, index } = itemToDelete.value;
    deleteDialog.value = false;
    
    try {
      const itemId = getItemId(item);
      setLoadingState(loading, itemId);
      
      // Delete junction record
      if (item.id && !isNewItem(item)) {
        const junctionCollection = getJunctionCollection();
        await apiClient.deleteItem(junctionCollection, item.id);
        
        // Optionally delete the actual item
        if (item.item && typeof item.item === 'object' && item.item !== null && item.collection) {
          try {
            await apiClient.deleteItem(item.collection, (item.item as ItemRecord).id);
          } catch (error) {
            logWarn('Failed to delete content item', { error });
          }
        }
      }
      
      // Remove from state
      expandedItems.value = expandedItems.value.filter(id => id !== itemId);

      const updatedItems = [...items.value];
      updatedItems.splice(index, 1);
      items.value = updatedItems;
      
      // Emit changes
      emitCurrentState('confirmDeleteItem');
      
      itemToDelete.value = null;
      
      notifySuccess('Deleted', 'Block deleted successfully');
      
    } catch (error) {
      logEvent('Error deleting block', { error });
      notifyError('Error', 'Failed to delete block');
    } finally {
      clearLoadingState(loading, getItemId(item));
    }
  }

  /**
   * Duplicate an existing block
   */
  async function duplicateItem(item: JunctionRecord, index: number): Promise<void> {
    if (props.disabled) return;

    // Check if we can add more blocks
    if (!canAddMoreBlocks.value) {
      notifyWarning('Maximum Reached', `Maximum number of blocks (${mergedOptions.value?.maxBlocks}) reached`);
      return;
    }

    const dupKey = `dup_${Date.now()}`;
    const actualItem = getActualItem(item);
    const collection = getItemCollection(item);

    if (!isValidCollection(collection)) {
      logEvent('Cannot duplicate: no collection found', {});
      return;
    }

    setLoadingState(loading, dupKey);

    try {
      let itemCopy: ItemRecord;
      const baseline = isNewItem(item) ? undefined : ctx.stateFns.getBaselineRow(getItemId(item));
      const sourceKey = baseline?.item ? baseline.item[getItemPrimaryKeyField(collection)] ?? baseline.itemKey : null;

      if (baseline && sourceKey !== null && sourceKey !== undefined) {
        // Saved block: copy the stored item incl. its relations as new rows, plus the unsaved edits
        const { item: copied, skipped } = await buildItemCopy(
          copyDeps(),
          collection,
          sourceKey,
          diffItemFields(baseline.item, actualItem as ItemRecord)
        );
        itemCopy = copied as ItemRecord;
        notifySkippedRelations(skipped);
      } else {
        // Unsaved block: its data holds no keys of existing rows yet
        itemCopy = cleanItemMetadata(actualItem as ItemRecord) as ItemRecord;
        addCopySuffix(itemCopy);
      }

      // Create new junction record with temporary ID (no API calls)
      const newItem: JunctionRecord = {
        id: dupKey,
        collection: collection,
        item: itemCopy
      };

      // Insert at position
      const updatedItems = [...items.value];
      updatedItems.splice(index + 1, 0, newItem);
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
    if (props.disabled) return;
    
    try {
      const actualItem = getActualItem(item);
      const itemId = (actualItem as ItemRecord).id;
      const collection = getItemCollection(item);
      
      if (!itemId || !isValidCollection(collection)) {
        logEvent('Cannot update status: missing item ID or collection', {});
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
    if (props.disabled) return;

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
    if (props.disabled) return;
    
    // Emit changes (sort values are planned from the list order)
    emitCurrentState('onSort');
  }

  /**
   * Add existing items from another collection
   * @param collection - The collection name
   * @param selectedItems - Array of full item objects to add
   */
  function addExistingItems(collection: string, selectedItems: ItemRecord[]): void {
    if (props.disabled) return;

    if (!isValidPrimaryKey(props.primaryKey)) {
      notifyWarning('Save Required', 'Please save the item first before adding blocks.');
      return;
    }

    if (!selectedItems || selectedItems.length === 0) {
      return;
    }

    // Filter out items already linked in this record for the same collection
    const alreadyLinkedIds = new Set(
      items.value
        .filter(i => i.collection === collection && i.item)
        .map(i => {
          const itemData = i.item;
          return typeof itemData === 'object' && itemData !== null
            ? String((itemData as ItemRecord).id)
            : String(itemData);
        })
        .filter(Boolean)
    );

    const uniqueItems = selectedItems.filter(item => !alreadyLinkedIds.has(String(item.id)));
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
    if (props.disabled) return;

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
      const itemId = actualItem !== null && typeof actualItem === 'object'
        ? (actualItem as ItemRecord).id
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
   * Delete item with usage confirmation
   */
  async function deleteItemWithConfirmation(
    item: JunctionRecord, 
    index: number,
    options: {
      deleteContent: boolean;
      selectedLocations?: string[];
    }
  ): Promise<void> {
    try {
      const itemId = getItemId(item);
      setLoadingState(loading, itemId);
      
      const junctionCollection = getJunctionCollection();
      
      // If we have selected locations, we need to remove the item from those locations
      if (options.selectedLocations && options.selectedLocations.length > 0) {
        // Parse location strings (format: "collection:id")
        const locationIds = options.selectedLocations.map(loc => {
          const [, id] = loc.split(':');
          return id;
        });
        
        // Find and delete junction records for these locations
        // This is a simplified version - you might need to adjust based on your junction structure
        logDebug('Removing item from selected locations', { locationIds });
      }
      
      // Delete the junction record for current page
      if (item.id && !isNewItem(item)) {
        await apiClient.deleteItem(junctionCollection, item.id);
        logDebug('Deleted junction record', { junctionId: item.id });
      }
      
      // Delete the content item if requested
      if (options.deleteContent && item.item && typeof item.item === 'object' && item.collection) {
        try {
          const contentItemId = (item.item as ItemRecord).id;
          await apiClient.deleteItem(item.collection, contentItemId);
          logDebug('Deleted content item', { collection: item.collection, id: contentItemId });
        } catch (error) {
          logWarn('Failed to delete content item', { error });
          // Continue even if content deletion fails
        }
      }
      
      // Remove from state
      expandedItems.value = expandedItems.value.filter(id => id !== itemId);

      // Update items array
      const updatedItems = [...items.value];
      updatedItems.splice(index, 1);
      items.value = updatedItems;
      
      // Emit changes
      emitCurrentState('deleteItemWithConfirmation');
      
      // Show appropriate notification
      if (options.deleteContent) {
        notifySuccess('Deleted', 'Item and all references deleted successfully');
      } else {
        notifySuccess('Unassigned', 'Item reference removed successfully');
      }
      
    } catch (error) {
      logError('Error deleting item', error);
      notifyError('Error', 'Failed to delete item');
    } finally {
      clearLoadingState(loading, getItemId(item));
    }
  }

  return {
    // UI Actions
    toggleExpand,
    showDeleteDialog,
    
    // CRUD Operations
    addNewItem,
    addExistingItems,
    addAsNewItems,
    updateItem,
    unlinkItem,
    confirmDeleteItem,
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