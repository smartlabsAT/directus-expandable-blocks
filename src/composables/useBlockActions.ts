import { getActualItem, getItemCollection, remainingBlockCapacity } from '../utils/helpers';
import { logAction, logDebug, logWarn, logEvent, logError } from '../utils/logger-wrapper';
import { isItemObject, isValidPrimaryKey, isValidCollection, isExistingLink } from '../utils/validation';
import { getUserFriendlyErrorMessage } from '../utils/error-helpers';
import { createNotificationHelpers } from '../utils/notifications';
import { deepClone, deepEqual, setLoadingState, clearLoadingState } from '../utils/state-helpers';
import { RelationChecker, createUncheckedUsageInfo } from '../services/RelationChecker';
import { createApiClient } from '../services/api-client';
import { buildItemCopy, buildLocalItemCopyResult, type ItemCopyDeps } from '../services/item-copy';
import { diffItemFields, isAllowedCollection, keyString, rowIdsInUse, uniqueRowId } from '../utils/m2a-changes';
import { isSameTarget, type ItemTarget } from '../utils/m2a-patch';
import { isFirstDraftSave } from '../utils/content-version';
import type { IDirectusApiClient } from '../services/api-client.types';
import type { ItemUsageInfo } from '../services/RelationChecker';
import type { JunctionRecord, ItemRecord, PrimaryKey } from '../types';
import type { ExpandableBlocksContext } from '../types/composable-context';

/**
 * What an action that awaits a request (or stays open in a dialog or drawer) was started for: the
 * parent item, the content version - its key and the record Directus hands over for it - and the load of
 * the list. When one of them differs once the action continues, its result belongs to something else and
 * is not applied (G1 P2 #3, G3 fix 2 #6).
 */
export interface ActionScope {
  primaryKey: string;
  versionKey: string | null;
  /** Id of the version record (null: none handed over; optional for scopes built elsewhere) */
  versionId?: string | number | null;
  generation: number;
  /** The item the block an action was prepared for pointed to then (R27; see captureScope) */
  target?: ItemTarget;
}

/**
 * Why "Delete permanently" is not available for a block (R32), null when it is:
 * - `version`: a content version or draft is edited - the item would be deleted from the live content at once;
 * - `not-deletable`: the user may not delete the item, the item the block points to once saved is unclear
 *   (R13) or of a collection the relation does not allow (Codex-6 #1), the block has no stored item or is
 *   no longer shown;
 * - `unsaved-changes`: the field holds changes not saved yet, a staged value included - a write of the
 *   field, also a nested one, could create the item again on save.
 * The delete dialog offers it by the same answer the handler checks (never offered, then refused).
 */
export type PermanentDeleteBlocker = 'version' | 'not-deletable' | 'unsaved-changes';

/** Shown after a permanent delete whose field changed meanwhile: nothing was emitted, the blocks are loaded again */
const DELETED_WHILE_CHANGED = 'The item was deleted. The blocks were reloaded - check the list before saving.';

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
      getFields: (collection) => fieldsStore?.getFieldsForCollection?.(collection) ?? [],
      getRelationsForCollection: (collection) => relationsStore.getRelationsForCollection?.(collection) ?? [],
      getPrimaryKeyField: getItemPrimaryKeyField,
      getDuplicationFields: (collection) => collectionsStore.getCollection(collection)?.meta?.item_duplication_fields ?? null,
      canRead: (collection) => ctx.permissions.canReadCollection(collection)
    };
  }

  /**
   * Tell the user which relations could not be copied: the role cannot read them (or the key of a related
   * item), or a unique m2o would link the original's one-to-one item (final review #5)
   */
  function notifySkippedRelations(skipped: string[]): void {
    if (skipped.length > 0) {
      notifyWarning('Copied without some relations', `Left out (no access, or a field that must stay unique): ${skipped.join(', ')}`);
    }
  }

  /**
   * Whether the list must not be edited: a read-only field, a reload in progress (it would replace
   * the edit) or a failed load (the list may be stale, or locked in a content version, R44)
   */
  function isLocked(): boolean {
    return !!props.disabled || isReloading.value || ctx.state.loadFailed.value;
  }

  /**
   * The parent item, version and load an action starts in (see ActionScope)
   * @param row - The block the action is prepared for: the item it points to is kept (R27)
   */
  function captureScope(row?: JunctionRecord): ActionScope {
    return {
      primaryKey: String(props.primaryKey),
      versionKey: ctx.ui.versionKey.value,
      versionId: ctx.ui.versionId.value,
      generation: ctx.state.reloadGeneration.value,
      ...(row ? { target: targetOf(row) } : {})
    };
  }

  /** Whether the scope is still the current one: parent item, version key and record, load of the list */
  function scopeUnchanged(scope: ActionScope): boolean {
    const now = captureScope();
    return (
      now.primaryKey === scope.primaryKey &&
      now.versionKey === scope.versionKey &&
      sameVersionRecord(scope.versionId ?? null, now.versionId ?? null) &&
      now.generation === scope.generation
    );
  }

  /**
   * Whether the version record is still the one captured. The first save of a draft is no change: Directus 12
   * replaces the unsaved draft ("+") by its saved record of the same key and the list is not loaded again (see
   * useBlockWatchers) - a dialog or drawer opened before stays confirmable. A record replaced by another one is
   * a change.
   */
  function sameVersionRecord(captured: string | number | null, now: string | number | null): boolean {
    return captured === now || isFirstDraftSave(captured, now);
  }

  /**
   * After an awaited request: when the list was reloaded meanwhile (or became read-only), or another
   * parent item or version was loaded, the result is not applied - it would land in the wrong place or
   * be replaced by the reload - and the user is asked to repeat the action
   * @param scope - Captured before the request was sent
   */
  function stillEditable(action: string, scope?: ActionScope): boolean {
    if (!isLocked() && (!scope || scopeUnchanged(scope))) return true;
    notifyWarning('Blocks were reloaded', `Please ${action} again.`);
    return false;
  }

  /**
   * A dialog or drawer confirmed while the list is locked (it reloads, its load failed or it is locked in a
   * content version, or the field is read-only): nothing is done and the user is told - the dialog has closed
   * already, so it must not end silently
   */
  function refusedWhileLocked(action: string): boolean {
    if (!isLocked()) return false;
    logWarn('The blocks are locked - the confirmed action was not done', { action });
    notifyWarning('Blocks are locked', `The blocks are loading or cannot be edited right now. Please ${action} again once they can.`);
    return true;
  }

  /**
   * The full scope a dialog or drawer was opened in is still the current one - parent item, version key and
   * record, load of the list (G3 fix 2 #6) - else nothing is done and the user is told. A load of the same
   * parent and version may have replaced the rows the dialog was prepared for (another version record).
   */
  function stillSameScope(scope: ActionScope | undefined, action: string): boolean {
    if (!scope || scopeUnchanged(scope)) return true;
    logWarn('The blocks were loaded again or another parent item or version was loaded before the action ran - nothing done', { action });
    notifyWarning('Blocks were reloaded', `Please ${action} again.`);
    return false;
  }

  /**
   * Whether it is clear which item a block points to once saved (R13): copying, deleting and checking
   * the usage of its item need it
   */
  function hasClearTarget(item: JunctionRecord): boolean {
    return ctx.stateFns.hasClearTarget(item);
  }

  /** Key of the item a block shows: its item object's primary key, or the bare key it carries */
  function shownItemKey(row: JunctionRecord): string | null {
    const related = row.item as unknown;
    return keyString(isItemObject(related) ? (related as ItemRecord)[getItemPrimaryKeyField(row.collection)] : related);
  }

  /** The item a block points to once saved (R27) */
  function targetOf(row: JunctionRecord): ItemTarget {
    return ctx.stateFns.effectiveTargetOf(row);
  }

  /** What an action prepared for a block checks before it runs (see preparedRow) */
  interface PreparedCheck {
    /** The action needs a clear item (R13): every action except unassigning */
    needsClearTarget: boolean;
    /** The item the block pointed to when the action was prepared (R27); absent: the item it showed then */
    target?: ItemTarget;
  }

  /**
   * The block as it is now when it still points to the item it was prepared for - and, unless the action
   * only unassigns it, with a clear item (R13) - else null
   */
  function preparedRow(prepared: JunctionRecord, options: PreparedCheck = { needsClearTarget: true }): JunctionRecord | null {
    const rowId = getItemId(prepared);
    const current = items.value.find((row) => getItemId(row) === rowId);
    if (!current || (options.needsClearTarget && !hasClearTarget(current))) return null;
    const unchanged = options.target
      ? isSameTarget(targetOf(current), options.target)
      : current.collection === prepared.collection && shownItemKey(current) === shownItemKey(prepared);
    return unchanged ? current : null;
  }

  /**
   * The block an action was prepared for, as it is when the action runs (R16): a delete confirmed in
   * the dialog or a copy that had to be loaded first. The list may have been reloaded meanwhile - by a
   * save, a version switch or a pasted value. Returns null, after telling the user, unless the block
   * is still shown with a clear item (R13) and still points to the item the action was prepared for -
   * once saved, not as shown (R27).
   * @param action - What the user is asked to do again, e.g. "delete the item"
   */
  function stillPreparedFor(
    prepared: JunctionRecord,
    action: string,
    options: PreparedCheck = { needsClearTarget: true }
  ): JunctionRecord | null {
    const rowId = getItemId(prepared);
    const current = preparedRow(prepared, options);
    if (current) return current;

    logWarn('Block changed before the action ran - nothing done', { rowId, action, stillShown: items.value.some((row) => getItemId(row) === rowId) });
    notifyWarning('Block changed', `The block changed meanwhile. Please ${action} again.`);
    return null;
  }

  /** A block whose item no longer exists: it can only be unassigned */
  function isDeletedReference(row: JunctionRecord): boolean {
    return ctx.permissions.isDeletedItem(row);
  }

  /**
   * Whether the relation allows blocks of a collection: native list-m2a never offers others, and a block
   * of another collection is an invalid item (Codex-7 #6). The user is told when not; no relation: none.
   */
  function allowsBlocksOf(collection: string): boolean {
    const relation = ctx.data.relation.value;
    if (relation && isAllowedCollection(relation, collection)) return true;
    logWarn('The relation does not allow blocks of this collection - nothing added', { collection });
    notifyWarning('Collection not available', 'Blocks of this collection cannot be added to this field.');
    return false;
  }

  /** Ids a new row must not take: keys of the loaded junction rows and ids of the shown rows */
  function takenRowIds(): Set<string> {
    return rowIdsInUse(ctx.state.baseline.value, items.value);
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
    if (isDeletedReference(currentItem)) {
      logWarn('updateItem: the block references a deleted item - nothing to edit', { index });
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
    if (isLocked() || !allowsBlocksOf(collection)) return;
    
    if (!isValidPrimaryKey(props.primaryKey)) {
      notifyWarning('Save Required', 'Please save the item first before adding blocks.');
      return;
    }
    
    // A new block starts without values, like the native item drawer: its form shows the field
    // defaults and the database applies them. Sending them could include fields outside the
    // user's create permission, which fails the whole save.
    const newItem: JunctionRecord = {
      id: uniqueRowId(`new_${Date.now()}`, takenRowIds()), // Temporary ID for new items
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

    const isDeleted = (item: JunctionRecord) => ctx.permissions.isDeletedItem(item);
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

    // Which item would be copied is unclear while a staged value points the block elsewhere (R13)
    if (!hasClearTarget(item)) {
      notifyWarning('Duplicate not available', 'Save or discard the changes of this block first.');
      return;
    }

    const dupKey = `dup_${Date.now()}`;
    const sourceRowId = getItemId(item);
    const preparedTarget = targetOf(item);
    const actualItem = getActualItem(item);
    const collection = getItemCollection(item);

    if (!isValidCollection(collection)) {
      logEvent('Cannot duplicate: no collection found', {});
      return;
    }

    // A loaded block of a collection the relation no longer allows is an invalid target: never copied into a create
    if (!allowsBlocksOf(collection)) return;

    const scope = captureScope();
    setLoadingState(loading, dupKey);

    try {
      let itemCopy: ItemRecord;
      const sourceKey = isItemObject(actualItem) ? (actualItem as ItemRecord)[getItemPrimaryKeyField(collection)] : undefined;
      // A block whose item will be created (also with a typed key, or a staged link turned into a new
      // item) has no stored item to load: its key may name another item, or none at all
      const willBeCreated = ctx.stateFns.isNewItem(item) && !isExistingLink(item.id);

      if (!willBeCreated && sourceKey !== undefined && sourceKey !== null && sourceKey !== '') {
        // Stored item - saved in this list or linked from the selector or a version: copy it incl.
        // its relations as new rows, plus the edits made here since it was loaded or linked. A row
        // a staged value pointed to another item is diffed against that item, not the loaded one.
        const original = ctx.stateFns.getLinkBaseline(sourceRowId) ?? ctx.stateFns.getBaselineRow(sourceRowId)?.item ?? {};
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
        const { item: copied, skipped } = buildLocalItemCopyResult(copyDeps(), collection, actualItem as ItemRecord);
        itemCopy = copied as ItemRecord;
        notifySkippedRelations(skipped);
      }
      if (!stillEditable('duplicate the block', scope)) return;
      if (!stillPreparedFor(item, 'duplicate the block', { needsClearTarget: true, target: preparedTarget })) return;

      // Create new junction record with temporary ID (no API calls), unique in the list as it is now
      const rowId = uniqueRowId(dupKey, takenRowIds());
      const newItem: JunctionRecord = {
        id: rowId,
        collection: collection,
        item: itemCopy
      };

      // Insert right after the source; the list may have changed while the copy was built
      const sourceIndex = items.value.findIndex((row) => getItemId(row) === sourceRowId);
      const updatedItems = [...items.value];
      updatedItems.splice(sourceIndex === -1 ? updatedItems.length : sourceIndex + 1, 0, newItem);
      items.value = updatedItems;

      // Auto-expand the duplicated item
      expandedItems.value.push(rowId);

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
    if (isLocked() || isDeletedReference(item)) return;
    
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
      updatedItems[index] = {
        ...item,
        item: {
          ...(item.item as ItemRecord),
          status: newStatus as 'published' | 'draft' | 'archived'
        }
      };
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
    if (!ctx.stateFns.getBaselineRow(blockId) && !ctx.stateFns.getLinkBaseline(blockId)) {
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
    const taken = takenRowIds();
    return selectedItems.map((selectedItem, index) => {
      // Process item if needed (e.g., for copying)
      const itemToAdd = options.processItem ? options.processItem(selectedItem) : selectedItem;

      // Create new junction entry
      const newItem: JunctionRecord = {
        id: uniqueRowId(`${options.idPrefix}${Date.now()}_${index}`, taken),
        collection: collection,
        item: itemToAdd
      };
      taken.add(String(newItem.id));
      
      if (isExistingLink(newItem.id)) {
        rememberLinkBaseline(String(newItem.id), itemToAdd);
      }

      return newItem;
    });
  }

  /**
   * Refuses a selection of "Add Existing" larger than the blocks the field still takes (maxBlocks): nothing
   * is added, the user is told how many fit (final review #8). The "Add Existing" button is offered only
   * while one more block fits; several selected items could exceed the limit.
   */
  function refusedOverCapacity(count: number): boolean {
    const remaining = remainingBlockCapacity(mergedOptions.value?.maxBlocks, items.value.length);
    if (count <= remaining) return false;
    logWarn('Selection exceeds maxBlocks - nothing added', { count, remaining });
    notifyWarning('Too many items selected', `You can add ${remaining} more block(s).`);
    return true;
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

    // Native sortItems updates every row in display order, which later edits are ordered after (R30 #2)
    ctx.stateFns.recordRowOrder?.();
    // Emit changes (sort values are planned from the list order)
    emitCurrentState('onSort');
  }

  /**
   * Add existing items from another collection
   * @param collection - The collection name
   * @param selectedItems - Array of full item objects to add
   * @param scope - Scope the selector was opened in: parent item, version, load (see captureScope)
   */
  function addExistingItems(collection: string, selectedItems: ItemRecord[], scope?: ActionScope): void {
    if (refusedWhileLocked('add the items') || !stillSameScope(scope, 'add the items') || !allowsBlocksOf(collection)) return;

    if (!isValidPrimaryKey(props.primaryKey)) {
      notifyWarning('Save Required', 'Please save the item first before adding blocks.');
      return;
    }

    if (!selectedItems || selectedItems.length === 0) {
      return;
    }

    // Filter out items already linked in this record for the same collection. A block counts with the
    // item it points to once saved, not with the item it shows (#9, R27).
    const pkField = getItemPrimaryKeyField(collection);
    const alreadyLinkedIds = new Set<string>();
    for (const row of items.value) {
      const target = targetOf(row);
      if (target.collection === collection && target.key !== null) alreadyLinkedIds.add(target.key);
    }

    const uniqueItems = selectedItems.filter(item => !alreadyLinkedIds.has(String(item[pkField])));
    const skipped = selectedItems.length - uniqueItems.length;
    // Items already linked are not added: only the others count against maxBlocks
    if (refusedOverCapacity(uniqueItems.length)) return;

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
   * @param openedIn - Scope the selector was opened in: parent item, version, load (see captureScope)
   */
  async function addAsNewItems(collection: string, selectedItems: ItemRecord[], openedIn?: ActionScope): Promise<void> {
    if (refusedWhileLocked('add the copies') || !stillSameScope(openedIn, 'add the copies') || !allowsBlocksOf(collection)) return;
    // A copy is a new item: it needs the create permission (the drawer hides the button without it)
    if (!ctx.permissions.canCreateCollection(collection)) {
      logWarn('No create permission for the collection - no copies added', { collection });
      notifyWarning('Permission denied', 'You do not have permission to create items in this collection.');
      return;
    }
    const scope = captureScope();

    if (!isValidPrimaryKey(props.primaryKey)) {
      notifyWarning('Save Required', 'Please save the item first before adding blocks.');
      return;
    }

    if (!selectedItems || selectedItems.length === 0) {
      return;
    }
    if (refusedOverCapacity(selectedItems.length)) return;

    const pkField = getItemPrimaryKeyField(collection);
    logAction('addAsNewItems', {
      collection,
      itemCount: selectedItems.length,
      itemIds: selectedItems.map(item => item[pkField])
    });

    // Copy each selected item with its relations as new rows (one request per item, by key). The read
    // permission applies: an item that cannot be loaded is skipped, the others are copied (G4 #7).
    const copies: ItemRecord[] = [];
    const skipped = new Set<string>();
    let notLoaded = 0;
    for (const selected of selectedItems) {
      try {
        const { item: copied, skipped: notCopied } = await buildItemCopy(copyDeps(), collection, selected[pkField], {});
        copies.push(copied as ItemRecord);
        notCopied.forEach((field) => skipped.add(field));
      } catch (error) {
        notLoaded++;
        logWarn('Item could not be loaded for copying - skipped', { collection, key: selected[pkField], error: String(error) });
      }
    }
    if (!stillEditable('add the copies', scope)) return;
    if (notLoaded > 0) {
      notifyWarning(
        copies.length === 0 ? 'No items were copied' : 'Some items were not copied',
        `${notLoaded} item(s) could not be loaded - you may not have permission to read them.`
      );
    }
    if (copies.length === 0) return;
    // The list may have grown while the copies were built
    if (refusedOverCapacity(copies.length)) return;
    notifySkippedRelations([...skipped]);

    // Create junction entries for the prepared copies
    const newJunctionEntries = createJunctionEntries(collection, copies, {
      idPrefix: 'new_'
    });

    // Add items to list and emit changes
    addItemsToList(newJunctionEntries, 'ADD AS NEW - addAsNewItems', {
      function: 'addAsNewItems',
      collection: collection,
      copiedCount: copies.length
    });
    
    logDebug('Added items as copies', {
      collection,
      count: copies.length,
      totalItems: items.value.length
    });
    
    notifyInfo('Items Copied', `${copies.length} item(s) added as copies. Save to persist changes.`);
  }

  /** The usage checker of the field being edited (R46: its item and field identify the block's own row) */
  function relationChecker(): RelationChecker {
    // The usage is read through the data model (Task 14)
    return new RelationChecker(api, props.primaryKey, props.collection, props.field, ctx.deps.usageSchema);
  }

  /**
   * Check item usage across the system.
   * Never returns null: when usage cannot be checked, a flagged result with the reason is
   * returned so DeleteConfirmationDialog can explain it (null left the dialog without a
   * confirm button and without any explanation).
   * @param options.titles - Load the titles of the places (default true); the re-check before a permanent delete
   *   (R42) passes false and loads them with loadUsageTitles only for an answer it shows
   */
  async function checkItemUsage(item: JunctionRecord, options: { titles?: boolean } = {}): Promise<ItemUsageInfo> {
    // The item the block shows is not the one it points to once saved (R13): nothing to check
    if (!hasClearTarget(item)) return createUncheckedUsageInfo('missing-reference');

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
      
      // The junction row of a saved block: every other usage needs an acknowledgement (R46)
      const junctionKey = ctx.stateFns.getBaselineRow(getItemId(item)) ? item.id : null;
      return await relationChecker().checkItemUsage(collection, itemId, junctionKey, options);
      
    } catch (error) {
      logError('Failed to check item usage', error);
      // Mirror RelationChecker's error contract instead of swallowing to null.
      return createUncheckedUsageInfo('check-failed');
    }
  }

  /** The usage of a check made without titles, with the titles of its places (never rejects) */
  async function loadUsageTitles(info: ItemUsageInfo): Promise<ItemUsageInfo> {
    return relationChecker().withLocationTitles(info);
  }

  /** Key of the stored item a block shows (null: none, e.g. a deleted reference or a new block) */
  function storedItemKey(row: JunctionRecord): PrimaryKey | null {
    const key = isItemObject(row.item) ? (row.item as ItemRecord)[getItemPrimaryKeyField(row.collection)] : null;
    return key === null || key === undefined || key === '' ? null : (key as PrimaryKey);
  }

  /**
   * Why "Delete permanently" is not available for a block, or null when it is (see PermanentDeleteBlocker).
   * The block is checked as it is shown now.
   */
  function permanentDeleteBlocker(row: JunctionRecord): PermanentDeleteBlocker | null {
    if (ctx.ui.isVersion.value) return 'version';
    const rowId = getItemId(row);
    const current = items.value.find((shown) => getItemId(shown) === rowId);
    const relation = ctx.data.relation.value;
    if (!current || !ctx.permissions.canDeleteItem(current) || !hasClearTarget(current) ||
        !relation || !isAllowedCollection(relation, current.collection) || storedItemKey(current) === null) {
      return 'not-deletable';
    }
    return ctx.stateFns.hasUnsavedChanges() ? 'unsaved-changes' : null;
  }

  /**
   * Delete the block's item through the API (on its own, before anything else changes), only when
   * "Delete permanently" is available for it (see permanentDeleteBlocker).
   * Returns the key of the deleted item, or null - after telling the user why - when none was deleted.
   */
  async function deleteRelatedItem(item: JunctionRecord, rowId: string): Promise<PrimaryKey | null> {
    const blocker = permanentDeleteBlocker(item);
    const key = storedItemKey(item);
    if (blocker !== null || key === null) {
      notifyWarning('Delete not available', blocker === 'unsaved-changes'
        ? 'This field holds changes that are not saved yet. Save or discard them first, or unassign the block instead.'
        : 'Unassign the block instead.');
      return null;
    }

    setLoadingState(loading, rowId);
    try {
      await apiClient.deleteItem(item.collection, key);
      return key;
    } catch (error) {
      logError('Failed to delete item permanently', error, { collection: item.collection, key });
      notifyError('Delete failed', getUserFriendlyErrorMessage(error, 'delete'));
      return null;
    } finally {
      clearLoadingState(loading, rowId);
    }
  }

  /**
   * Remove a block confirmed in the delete dialog. "Unassign" is staged like every other change.
   * "Delete permanently" cannot be staged - a change set only covers the junction rows - so the
   * item is deleted right away, on a clean field only (R32); only when that succeeded is the removal of
   * the block emitted - and only when nothing changed meanwhile (see below).
   * The item deleted is the one the dialog was opened for: when the block changed since, nothing
   * is deleted (R16).
   * @param _index - Position when the dialog opened; the block is matched by id because the list
   *   may have changed since
   * @param options.otherUsages - Places other than this item that still use the block's item
   * @param options.scope - Scope the dialog was opened in: parent item, version, load (see captureScope)
   */
  async function deleteItemWithConfirmation(
    item: JunctionRecord,
    _index: number,
    options: { deleteContent: boolean; otherUsages?: number; scope?: ActionScope }
  ): Promise<void> {
    const action = options.deleteContent ? 'delete the item' : 'unassign the block';
    if (refusedWhileLocked(action) || !stillSameScope(options.scope, action)) return;

    const rowId = getItemId(item);
    const scope = captureScope();
    // Both ways act on the block the dialog was opened for (R16), pointing to the item it pointed to then
    // (R27): unassigning it after an external value pointed it to another item would remove that assignment
    const current = stillPreparedFor(item, action, {
      needsClearTarget: options.deleteContent,
      target: options.scope?.target
    });
    if (!current) return;
    if (options.deleteContent) {
      const confirmedTarget = targetOf(current);
      // The field value when the delete was confirmed, as a copy: the parent form may also change the
      // value object in place while the item is deleted (Codex-7 #4)
      const confirmedValue = deepClone(props.value);
      const deletedKey = await deleteRelatedItem(current, rowId);
      if (deletedKey === null) return;
      // The confirmed delete stands. Only when nothing changed meanwhile - the parent item, the version,
      // the load of the list and the field value - is the field still clean and its block's removal the
      // only change; otherwise nothing is emitted or marked in a state that may belong to another item or
      // value (Codex-7 #3), and the blocks are loaded again to show what is left
      const unchanged = !isLocked() && scopeUnchanged(scope) &&
        deepEqual(props.value, confirmedValue) &&
        preparedRow(item, { needsClearTarget: true, target: confirmedTarget }) !== null;
      if (!unchanged) {
        logAction('Item deleted permanently', { collection: item.collection, rowId, stagedRemoval: false });
        notifyWarning('Item deleted', DELETED_WHILE_CHANGED);
        void ctx.stateFns.reload?.(props.value);
        return;
      }
      // Every other block pointing to the item now shows a deleted reference (R28, display only)
      ctx.stateFns.dropDeletedItem?.(current.collection, deletedKey);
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
    captureScope,
    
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
    permanentDeleteBlocker,
    
    // Status & State
    updateItemStatus,
    onSort,
    
    // Usage Checking
    checkItemUsage,
    loadUsageTitles
  };
}