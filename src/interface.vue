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
    <v-notice v-if="loadFailed" type="danger" icon="error" class="load-failed-notice">
      Blocks could not be loaded. Reload the page - nothing was changed.
    </v-notice>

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
      v-model="deleteDialog"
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
import type { ActionScope } from './composables/useBlockActions';
import type { ItemUsageInfo } from './services/RelationChecker';
import { logDebug } from './utils/logger-wrapper';
import { notifyItemSaved } from './services/item-saves';

interface Props extends UseExpandableBlocksProps {
}

const props = defineProps<Props>();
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
  canCreateCollection
} = expandableBlocks;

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

// Parent item and version the selector drawer was opened in: its result is not applied to another one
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

// Check item usage BEFORE opening delete dialog
async function handleShowDeleteDialog(item: any, index: number) {
  // The item the block shows is not the one it points to once saved (R13): only unassign is possible
  if (!hasClearTarget(item)) {
    logDebug('Delete dialog not opened: the item of the block is unclear', { index });
    return;
  }
  logDebug('Preparing to show delete dialog', { item, index });
  
  // Set the item to delete; the scope keeps the item the block points to now (R27)
  itemToDelete.value = { item, index };
  deleteScope = captureScope(item);
  
  // Load usage info first
  deleteUsageLoading.value = true;
  deleteUsageError.value = null;
  deleteUsageInfo.value = null;
  
  try {
    const usageInfo = await checkItemUsage(item);
    deleteUsageInfo.value = usageInfo;
    logDebug('Item usage check complete', { usageInfo });
    
    // Now show the dialog with the usage info already loaded
    deleteDialog.value = true;
  } catch (error) {
    deleteUsageError.value = 'Failed to check item usage. Please try again.';
    logDebug('Error checking item usage', { error });
    
    // Still show dialog even on error
    deleteDialog.value = true;
  } finally {
    deleteUsageLoading.value = false;
  }
}

// Handle delete confirmation
async function handleDeleteConfirm(options: { deleteContent: boolean; otherUsages: number }) {
  // Fail closed: without the scope of the open dialog (closed or cancelled meanwhile) nothing is done
  if (!itemToDelete.value || !deleteScope) return;
  
  deleteDialog.value = false;
  
  await deleteItemWithConfirmation(
    itemToDelete.value.item,
    itemToDelete.value.index,
    { ...options, scope: deleteScope }
  );
  
  // Reset state
  deleteScope = undefined;
  itemToDelete.value = null;
  deleteUsageInfo.value = null;
  deleteUsageError.value = null;
}

// Handle delete cancel
function handleDeleteCancel() {
  deleteScope = undefined;
  deleteDialog.value = false;
  itemToDelete.value = null;
  deleteUsageInfo.value = null;
  deleteUsageError.value = null;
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
