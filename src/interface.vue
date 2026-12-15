<template>
  <div class="expandable-blocks">
    <!--
      Unresolvable relation: never guess junction names, stay read-only. Besides a wrong setup,
      Directus hides a Many-to-Any relation from roles that cannot read all of its collections.
    -->
    <v-notice v-if="relationUnavailable" type="danger" icon="error" class="relation-unavailable-notice">
      The Many-to-Any relation is not configured correctly or you don't have permission to access
      all of its collections. Expandable Blocks cannot edit this field.
    </v-notice>

    <template v-else>
    <!-- The last load failed: the list may be stale, so editing stays locked -->
    <v-notice v-if="loadFailed && versionLocked" type="warning" icon="lock" class="load-failed-notice">
      This list cannot be edited in this content version: its stored blocks cannot be matched. Edit it on the
      main version or ask an administrator.
    </v-notice>
    <v-notice v-else-if="loadFailed && listTruncated" type="warning" icon="lock" class="load-failed-notice">
      {{ TRUNCATED_LIST_TEXT }}
    </v-notice>
    <v-notice v-else-if="loadFailed" type="danger" icon="error" class="load-failed-notice">
      Blocks could not be loaded. Reload the page - nothing was changed.
    </v-notice>

    <!-- Required block fields without NOT NULL (administrators only) -->
    <unprotected-fields-notice
      v-if="unprotectedNoticeVisible"
      :fields="unprotectedFields"
      @dismiss="dismissUnprotectedNotice"
    />

    <!-- Deleted Items Notice -->
    <v-notice
      v-if="deletedItemsCount > 0"
      type="warning"
      icon="delete_sweep"
      class="deleted-items-notice"
    >
      <div class="deleted-items-content">
        <span>
          {{ deletedItemsCount }} {{ deletedItemsCount === 1 ? 'reference' : 'references' }} to deleted items.
          Remove them from this list (applied when you save).
        </span>
        <v-button
          small
          kind="danger"
          :disabled="disabled || isReloading || loadFailed"
          @click="removeAllDeletedItems"
        >
          Remove All Deleted References
        </v-button>
      </div>
    </v-notice>

    <block-list
        v-model="items"
        :expanded-items="expandedItems"
        :loading="loading"
        :sortable="sortable && canSort"
        :disabled="disabled || isReloading || loadFailed"
        :compact-mode="mergedOptions?.compactMode ?? false"
        :show-item-id="shouldShowItemId"
        :show-collection-name="shouldShowCollectionName"
        :allow-duplicate="mergedOptions?.isAllowedDuplicate !== false && canDuplicate"
        :allow-delete="mergedOptions?.isAllowedDelete !== false && canDelete"
        :allow-status-change="canChangeStatus"
        :available-statuses="availableStatuses"
        :expandable-blocks="expandableBlocks"
        @toggle-expand="toggleExpand"
        @update-item="updateItem"
        @update-status="updateItemStatus"
        @duplicate="duplicateItem"
        @discard-changes="discardChanges"
        @unlink="unlinkItem"
        @delete="handleShowDeleteDialog"
        @sort="onSort"
    />

    <add-block-button
        :disabled="disabled || isReloading || loadFailed || !canAddBlocks"
        :collections="allowedCollectionsWithPermissions"
        :collections-for-existing="allowedCollectionsForExistingWithPermissions"
        :can-add="canAddMoreBlocks && canAddBlocks"
        :allow-link-existing="mergedOptions?.allowLinkExisting"
        :allow-duplicate-existing="mergedOptions?.allowDuplicateExisting"
        @add-item="addNewItem"
        @add-existing="itemSelector.open"
    />

    <!-- Item Selector Drawer -->
    <ItemSelectorDrawer
        :open="itemSelector.isOpen.value"
        :collection="itemSelector.selectedCollection.value"
        :collection-name="itemSelector.selectedCollectionName.value ?? undefined"
        :collection-icon="itemSelector.selectedCollectionIcon.value ?? undefined"
        :items="itemSelector.availableItems.value"
        :loading="itemSelector.loading.value"
        :loading-details="itemSelector.loadingDetails.value"
        :current-page="itemSelector.currentPage.value"
        :items-per-page="itemSelector.itemsPerPage.value"
        :total-items="itemSelector.totalItems.value"
        :available-fields="itemSelector.availableFields.value"
        :item-relations="itemSelector.itemRelations.value"
        :translation-info="itemSelector.translationInfo.value"
        :selected-language="itemSelector.selectedLanguage.value"
        :available-languages="itemSelector.availableLanguages.value"
        :get-translated-field-value="itemSelector.getTranslatedFieldValue"
        :is-field-translatable="itemSelector.isFieldTranslatable"
        :api-error="itemSelector.apiError.value"
        :allow-link="mergedOptions?.allowLinkExisting !== false"
        :allow-duplicate="mergedOptions?.allowDuplicateExisting !== false && canCreateSelected"
        :sort-field="itemSelector.sortField.value"
        :sort-direction="itemSelector.sortDirection.value"
        @close="closeSelector"
        @confirm="handleItemSelection"
        @confirm-copy="handleItemSelectionAsCopy"
        @search="itemSelector.handleSearch"
        @update:current-page="itemSelector.handlePageChange"
        @update:selected-language="(lang) => itemSelector.selectedLanguage.value = lang"
        @update:sort="(field, direction) => itemSelector.updateSort(field, direction)"
        @update:items-per-page="(value) => itemSelector.updateItemsPerPage(value)"
        @item-saved="({ collection: savedCollection, key }) => notifyItemSaved(api, savedCollection, key)"
    />

    <!-- Enhanced Delete Confirmation Dialog -->
    <DeleteConfirmationDialog
      :model-value="deleteDialog"
      @update:model-value="handleDeleteDialogToggle"
      :item="itemToDelete?.item || null"
      :item-title="itemToDelete ? getItemTitle(itemToDelete.item) : 'Untitled'"
      :item-icon="itemToDelete ? (getCollectionIcon(itemToDelete.item) || 'box') : 'box'"
      :collection-name="itemToDelete ? (getCollectionName(itemToDelete.item) || 'Unknown') : 'Unknown'"
      :usage-info="deleteUsageInfo"
      :loading="deleteUsageLoading"
      :error="deleteUsageError || null"
      :current-page-id="primaryKey ?? null"
      :current-page-collection="collection"
      :allow-force-delete="mergedOptions?.allowForceDelete || false"
      :is-version="isVersion"
      :permanent-delete-blocker="deleteBlocker"
      :recheck="deleteRecheck"
      @confirm="handleDeleteConfirm"
      @cancel="handleDeleteCancel"
    />
    </template>
  </div>
</template>

<script setup lang="ts">
import {toRefs, ref, computed, onMounted, onUnmounted, watch} from 'vue';
import { debounce } from 'lodash-es';
import {useExpandableBlocks} from './composables/useExpandableBlocks';
import {useItemSelector} from './composables/useItemSelector';
import {useUserPresets} from './composables/useUserPresets';
import {useApi} from '@directus/extensions-sdk';
import BlockList from './components/BlockList.vue';
import AddBlockButton from './components/AddBlockButton.vue';
import ItemSelectorDrawer from './components/ItemSelectorDrawer.vue';
import DeleteConfirmationDialog from './components/DeleteConfirmationDialog.vue';
import type {UseExpandableBlocksProps} from './composables/useExpandableBlocks';
import { TRUNCATED_LIST_TEXT } from './composables/useM2AData';
import type { ActionScope } from './composables/useBlockActions';
import { isSameUsage, type ItemUsageInfo, type UsageRecheck } from './services/RelationChecker';
import type { JunctionRecord } from './types';
import { logDebug } from './utils/logger-wrapper';
import { notifyItemSaved } from './services/item-saves';
import UnprotectedFieldsNotice from './components/UnprotectedFieldsNotice.vue';

interface Props extends UseExpandableBlocksProps {
}

// The explicit undefined default stops Vue's Boolean casting: an absent comparisonMode (Directus 11.11)
// stays distinguishable from false
const props = withDefaults(defineProps<Props>(), { comparisonMode: undefined });
const emit = defineEmits(['input']);


// Get refs for reactive props
const {value: _modelValue, collection: _collection, field: _field, primaryKey: _primaryKey, disabled, options: _options} = toRefs(props);

// Component lifecycle state
const isMounted = ref(false);

// Initialize expandable blocks composable
const expandableBlocks = useExpandableBlocks(
    props,
    (event, value) => emit(event, value)
);

// Destructure everything we need
const {
  // State
  items,
  expandedItems,
  loading,
  deleteDialog,
  itemToDelete,
  mergedOptions,
  availableStatuses,
  allowedCollections,
  allowedCollectionsForExisting: _allowedCollectionsForExisting,
  deletedItemsCount,
  relationUnavailable,
  isReloading,
  loadFailed,
  versionLocked,
  listTruncated,
  isVersion,

  // Computed
  sortable,
  shouldShowItemId,
  shouldShowCollectionName,
  canAddMoreBlocks,
  allowedCollectionsWithPermissions,
  allowedCollectionsForExistingWithPermissions,

  // Methods
  initialize,
  getItemId: _getItemId,
  getActualItemId: _getActualItemId,
  isNewItem: _isNewItem,
  isBlockDirty: _isBlockDirty,
  getItemTitle,
  getCollectionName,
  getCollectionIcon,
  getFieldsForItem: _getFieldsForItem,
  toggleExpand,
  updateItem,
  addNewItem,
  captureScope,
  addExistingItems,
  addAsNewItems,
  unlinkItem,
  removeAllDeletedItems,
  duplicateItem,
  discardChanges,
  updateItemStatus,
  onSort,
  checkItemUsage,
  loadUsageTitles,
  deleteItemWithConfirmation,
  hasClearTarget,
  permanentDeleteBlocker,
  hasStatusField: _hasStatusField,
  getItemStatus: _getItemStatus,
  getStatusLabel: _getStatusLabel,
  hasNestedM2A: _hasNestedM2A,
  getM2AFields: _getM2AFields,
  formatFieldName: _formatFieldName,
  loadBlockUsageData,
  usageKeySignature,
  canReadItem: _canReadItem,
  canUpdateItem: _canUpdateItem,
  
  // Permissions
  canChangeStatus,
  canSort,
  canAddBlocks,
  canDelete,
  canDuplicate,
  canCreateCollection,
  unprotectedFieldsNotice
} = expandableBlocks;

// Top-level refs, so the template unwraps them
const {
  fields: unprotectedFields,
  visible: unprotectedNoticeVisible,
  dismiss: dismissUnprotectedNotice
} = unprotectedFieldsNotice;

// Whether "Delete permanently" is available: re-evaluated on real changes only, not on every render
const deleteBlocker = computed(() => (itemToDelete.value ? permanentDeleteBlocker(itemToDelete.value.item) : null));

// Initialize API
const api = useApi();

// Initialize user presets
const userPresets = useUserPresets();
const userPresetsInitialized = ref(false);

// Initialize item selector composable
const itemSelector = useItemSelector(
  api,
  allowedCollections.value.map(({ collection }) => collection),
  mergedOptions.value
);

// The drawer's copy button makes new items: it needs the create permission on the selected collection
const canCreateSelected = computed(() => {
  const collection = itemSelector.selectedCollection.value;
  return !!collection && canCreateCollection(collection);
});

// Scope the selector drawer was opened in (parent item, version, load): its result is not applied to another one
let selectorScope: ActionScope | undefined;

// Override the open function to include user preferences
const originalOpen = itemSelector.open;
itemSelector.open = async (collection: string) => {
  selectorScope = captureScope();
  // Get user preferences for the collection
  const userPrefs = {
    selectedLanguage: userPresets.getSelectedLanguage(collection),
    itemsPerPage: userPresets.getItemsPerPage(collection),
    sortField: userPresets.getSortField(collection),
    sortDirection: userPresets.getSortDirection(collection)
  };
  
  logDebug('Opening item selector with user preferences', { collection, userPrefs });
  
  // Call the original open function with preferences
  await originalOpen(collection, userPrefs);
};

/** Closes the drawer; a confirm that still arrives afterwards has no scope and is refused */
function closeSelector() {
  selectorScope = undefined;
  itemSelector.close();
}

// Handle item selection from drawer
function handleItemSelection(selectedItems: any[]) {
  if (!selectorScope) {
    logDebug('Item selection refused: the drawer is not open', {});
    closeSelector();
    return;
  }
  if (selectedItems.length > 0 && itemSelector.selectedCollection.value) {
    // Use the addExistingItems function from the composable
    addExistingItems(itemSelector.selectedCollection.value, selectedItems, selectorScope);
  }
  closeSelector();
}

// Handle item selection as copy from drawer
function handleItemSelectionAsCopy(selectedItems: any[]) {
  if (!selectorScope) {
    logDebug('Item selection refused: the drawer is not open', {});
    closeSelector();
    return;
  }
  if (selectedItems.length > 0 && itemSelector.selectedCollection.value) {
    // Use the addAsNewItems function from the composable
    addAsNewItems(itemSelector.selectedCollection.value, selectedItems, selectorScope);
  }
  closeSelector();
}

// Delete dialog state
let deleteScope: ActionScope | undefined;
const deleteUsageInfo = ref<ItemUsageInfo | null>(null);
const deleteUsageLoading = ref(false);
const deleteUsageError = ref<string | null>(null);
/** Why the check made when "Delete permanently" was confirmed stopped the delete (R42); null: it did not */
const deleteRecheck = ref<UsageRecheck | null>(null);

/** Shown in the delete dialog when its usage check failed */
const USAGE_CHECK_FAILED_MESSAGE = 'Failed to check item usage. Please try again.';

/**
 * Token of the latest usage check of the delete dialog (#3): every check takes a new one and closing the
 * dialog invalidates it. An answer is applied only while its token is the latest and the dialog is open,
 * so an older answer never changes the block, usage or loading state the dialog shows.
 */
let deleteUsageRequest = 0;

/**
 * "Delete Everywhere": opens the dialog at once while the usage of the block's item is checked. The dialog
 * is modal, so the list cannot start another check meanwhile; one that still starts replaces this one.
 */
async function handleShowDeleteDialog(item: JunctionRecord, index: number) {
  // The item the block shows is not the one it points to once saved (R13): only unassign is possible
  if (!hasClearTarget(item)) {
    logDebug('Delete dialog not opened: the item of the block is unclear', { index });
    return;
  }
  logDebug('Opening delete dialog', { item, index });

  const request = ++deleteUsageRequest;
  // The scope keeps the item the block points to now (R27)
  itemToDelete.value = { item, index };
  deleteScope = captureScope(item);
  deleteUsageInfo.value = null;
  deleteUsageError.value = null;
  deleteRecheck.value = null;
  deleteUsageLoading.value = true;
  deleteDialog.value = true;

  const answer = await checkUsageOf(item);
  if (request !== deleteUsageRequest || !deleteDialog.value) {
    logDebug('Usage answer ignored: the delete dialog was closed or opened for another block', { index });
    return;
  }
  showUsageAnswer(answer);
  logDebug('Item usage check complete', { usageInfo: answer.usageInfo });
}

/** The answer of a usage check of the delete dialog: the usage, or the message of a failed check */
interface UsageAnswer {
  usageInfo: ItemUsageInfo | null;
  error: string | null;
}

/** @param options.titles - Load the titles of the places (default true; see usageUnchangedSince) */
async function checkUsageOf(item: JunctionRecord, options: { titles?: boolean } = {}): Promise<UsageAnswer> {
  try {
    return { usageInfo: await checkItemUsage(item, options), error: null };
  } catch (error) {
    logDebug('Error checking item usage', { error });
    return { usageInfo: null, error: USAGE_CHECK_FAILED_MESSAGE };
  }
}

function showUsageAnswer(answer: UsageAnswer): void {
  deleteUsageInfo.value = answer.usageInfo;
  deleteUsageError.value = answer.error;
  deleteUsageLoading.value = false;
}

/** Closes the delete dialog: its state is cleared and a usage answer still on its way is ignored (#3) */
function closeDeleteDialog() {
  deleteUsageRequest++;
  deleteScope = undefined;
  deleteDialog.value = false;
  itemToDelete.value = null;
  deleteUsageInfo.value = null;
  deleteUsageError.value = null;
  deleteRecheck.value = null;
  deleteUsageLoading.value = false;
}

// Handle delete confirmation
async function handleDeleteConfirm(options: { deleteContent: boolean; otherUsages: number }) {
  const target = itemToDelete.value;
  const scope = deleteScope;
  // Fail closed: without the scope of the open dialog (closed or cancelled meanwhile) nothing is done
  if (!target || !scope) return;
  // "Delete permanently" needs the usage answer for the block the dialog shows now (#3); unassigning
  // does not depend on it
  const shownUsage = deleteUsageInfo.value;
  if (options.deleteContent && (deleteUsageLoading.value || !shownUsage)) {
    logDebug('Permanent delete refused: the usage of the item is not checked yet', { index: target.index });
    return;
  }

  if (options.deleteContent && shownUsage && !(await usageUnchangedSince(target.item, shownUsage))) return;

  // Closed before the action runs: a dialog opened while it runs keeps its own state
  closeDeleteDialog();
  await deleteItemWithConfirmation(target.item, target.index, { ...options, scope });
}

/**
 * "Delete permanently" was confirmed for the usage shown: the usage is checked again right before the item
 * is deleted (R42) - it may have been linked elsewhere since. Only the same answer lets the delete run.
 * Another one (or a failed check) is shown instead, to be checked and confirmed again; the dialog starts
 * over (choices and acknowledgements reset). While the check runs the dialog shows it loading, so a second
 * confirm is refused. Cancelling meanwhile deletes nothing.
 */
async function usageUnchangedSince(item: JunctionRecord, shownUsage: ItemUsageInfo): Promise<boolean> {
  const request = ++deleteUsageRequest;
  deleteUsageLoading.value = true;
  // Titles do not count for the comparison: they are loaded only for an answer that is shown instead
  const answer = await checkUsageOf(item, { titles: false });
  const stillOpen = () => request === deleteUsageRequest && deleteDialog.value;
  if (!stillOpen()) {
    logDebug('Permanent delete not run: the delete dialog was closed or opened for another block meanwhile');
    return false;
  }
  if (answer.usageInfo && isSameUsage(shownUsage, answer.usageInfo)) return true;

  if (answer.usageInfo) {
    answer.usageInfo = await loadUsageTitles(answer.usageInfo);
    if (!stillOpen()) return false;
  }

  // A failed check is answered as unverified usage (checkItemUsage does not reject): it is told apart from a
  // usage that changed, and deleting then needs the own-risk acknowledgement (Fix round 1 #3)
  const recheck: UsageRecheck = answer.usageInfo && !answer.usageInfo.hasUncheckedUsage ? 'changed' : 'unverified';
  logDebug('Permanent delete not run: the usage of the item is not the one shown', { recheck, usageInfo: answer.usageInfo });
  deleteRecheck.value = recheck;
  showUsageAnswer(answer);
  return false;
}

// Handle delete cancel
function handleDeleteCancel() {
  closeDeleteDialog();
}

/** The dialog closes itself (Cancel, Escape, a click outside it): handled like cancel */
function handleDeleteDialogToggle(open: boolean) {
  if (!open) closeDeleteDialog();
}

/** Coalesces bursts of block changes into one usage reload. */
const USAGE_RELOAD_DEBOUNCE_MS = 1000;

// Store debounced function for cleanup
const debouncedLoadUsageData = debounce(() => {
  if (isMounted.value) {
    void loadBlockUsageData();
  }
}, USAGE_RELOAD_DEBOUNCE_MS);

// Reload usage only when the set of linked items changes (not on reorder, edits or
// status changes). loadBlockUsageData() skips sets it already loaded, e.g. the one
// loaded by onMounted below.
const stopWatcher = watch(usageKeySignature, () => debouncedLoadUsageData());

// Initialize on mount
onMounted(async () => {
  isMounted.value = true;
  
  // Initialize user presets first
  try {
    await userPresets.initialize();
    userPresetsInitialized.value = true;
  } catch (err) {
    logDebug('Failed to initialize user presets', { error: err });
  }
  
  await initialize();
  
  // Load usage data for existing blocks
  if (items.value.length > 0) {
    await loadBlockUsageData();
  }
});

// Cleanup on unmount
onUnmounted(() => {
  isMounted.value = false;

  // Every pending dialog answer is void: no usage check of a dialog that is gone - in particular the check
  // made when "Delete permanently" was confirmed - may still lead to a DELETE (G3 fix 2 #8)
  closeDeleteDialog();
  closeSelector();
  
  // Cancel any pending debounced calls
  debouncedLoadUsageData.cancel?.();
  
  // Stop the watcher
  stopWatcher();
});
</script>

<style lang="scss" scoped>
/*
 * Every rule of this extension is scoped to the SFC that renders the markup (Vue adds a
 * data-v attribute), including slot content that core components teleport into
 * #menu-outlet / #dialog-outlet. The extension ships no global CSS;
 * config/scripts/css-guard.mjs fails the build on any unanchored selector.
 *
 * Only C-style comments are allowed in SFC style blocks: Vue's scoped-style transform
 * runs on the raw SCSS source (before Sass), where `//` is a syntax error. A block must
 * also contain at least one literal rule, otherwise rollup-plugin-styler drops it (#85).
 */
@use './styles/tokens' as *;

/* Root container of this interface */
.expandable-blocks {
  display: flex;
  flex-direction: column;
  gap: $spacing-sm;
}

/* Deleted items notice */
.deleted-items-notice {
  margin-bottom: $spacing-md;
}

.deleted-items-notice .deleted-items-content {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: $spacing-md;
}

/* :deep() keeps matching the spans/buttons rendered inside the core v-button */
.deleted-items-notice .deleted-items-content :deep(span) {
  flex: 1;
}

.deleted-items-notice .deleted-items-content :deep(button) {
  flex-shrink: 0;
}
</style>
