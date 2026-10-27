import { ref, computed, nextTick, markRaw, type Ref } from 'vue';
import { useApi, useStores } from '@directus/extensions-sdk';
import { M2AHelper, type M2AFieldInfo } from '../utils/m2a-helper';
import type { M2ARelationConfig } from '../utils/m2a-relation';
import { deepClone, deepEqual, getLinkedItemRef } from '../utils/helpers';
import { logDebug, logError, logWarn } from '../utils/logger-wrapper';
import { isItemObject } from '../utils/validation';
import { getUsageService, usageKey, type ItemRef } from '../services/usage-service';
import { toBlockUsageInfo, type BlockUsageInfo } from '../services/RelationChecker';
import { useBlockState } from './useBlockState';
import { useBlockActions } from './useBlockActions';
import { useM2AData } from './useM2AData';
import { useBlockWatchers } from './useBlockWatchers';
import { useUIHelpers } from './useUIHelpers';
import { usePermissionChecks } from './usePermissionChecks';
import type { 
  ExpandableBlocksOptions, 
  JunctionRecord, 
  CollectionInfo, 
  RelationInfo,
  DirectusFormValues,
  DirectusFieldsStore,
  DirectusRelationsStore,
  DirectusCollectionsStore,
  DirectusNotificationsStore
} from '../types';
import type { ExpandableBlocksContext } from '../types/composable-context';

// Use the UseExpandableBlocksProps from types/index.ts instead
import type { UseExpandableBlocksProps as BaseProps } from '../types';

// Extend to allow null values
export interface UseExpandableBlocksProps extends Omit<BaseProps, 'value'> {
  value: JunctionRecord[] | null;
  options?: ExpandableBlocksOptions;
}

export function useExpandableBlocks(
  props: UseExpandableBlocksProps,
  emit: (event: 'input', value: any[]) => void,
  values: Ref<DirectusFormValues>,
  initialValues: Ref<DirectusFormValues>
) {
  // API and stores
  const api = useApi();
  const stores = useStores();
  const { useFieldsStore, useRelationsStore, useCollectionsStore, useNotificationsStore, usePermissionsStore } = stores;
  const fieldsStore = useFieldsStore() as DirectusFieldsStore;
  const relationsStore = useRelationsStore() as DirectusRelationsStore;
  const collectionsStore = useCollectionsStore() as DirectusCollectionsStore;
  const notificationsStore = useNotificationsStore() as DirectusNotificationsStore;
  const permissionsStore = usePermissionsStore ? usePermissionsStore() : null;

  // Initialize M2A Helper and the shared (session-wide) usage service
  const m2aHelper = new M2AHelper(api, stores);
  const usageService = getUsageService(api);

  // Local state
  const relationInfo = ref<RelationInfo | null>(null);
  const relation = ref<M2ARelationConfig | null>(null);
  const relationUnavailable = ref(false);
  const m2aStructure = ref<M2AFieldInfo | null>(null);
  const allowedCollections = ref<CollectionInfo[]>([]);
  const allowedCollectionsForExisting = ref<CollectionInfo[]>([]);
  const deleteDialog = ref(false);
  const itemToDelete = ref<{ item: JunctionRecord; index: number } | null>(null);
  const mergedOptions = ref<ExpandableBlocksOptions>({});

  // Status configuration
  const availableStatuses = [
    { value: 'published', label: 'Published' },
    { value: 'draft', label: 'Draft' },
    { value: 'archived', label: 'Archived' }
  ];
  
  // Usage data state - use markRaw to prevent Vue reactivity
  const blockUsageDataStore = ref<Record<string, BlockUsageInfo>>(markRaw({}));
  const blockUsageData = computed(() => blockUsageDataStore.value);
  /** Signature of the item set whose usage was last requested (null = retry allowed). */
  let lastUsageSignature: string | null = null;
  /** Running forced refresh, shared by concurrent after-save triggers. */
  let usageRefresh: Promise<void> | null = null;

  // Computed properties
  const sortable = computed(() => mergedOptions.value?.enableSorting !== false);
  
  const saveButtonWouldBeActive = computed(() => {
    if (!values.value || !initialValues.value || !props.field) return false;
    const currentValue = values.value[props.field];
    const initialValue = initialValues.value[props.field];
    return JSON.stringify(currentValue) !== JSON.stringify(initialValue);
  });

  const shouldShowItemId = computed(() => {
    const value = mergedOptions.value?.showItemId;
    if (value === false) return false;
    if (value === undefined) return true;
    return value;
  });

  const shouldShowCollectionName = computed(() => {
    const value = mergedOptions.value?.showCollectionName;
    if (value === false) return false;
    if (value === undefined) return true;
    return value;
  });

  const canAddMoreBlocks = computed(() => {
    const maxBlocks = mergedOptions.value?.maxBlocks;
    if (!maxBlocks || maxBlocks <= 0) return true;
    return items.value.length < maxBlocks;
  });

  // Initialize block state
  const blockState = useBlockState();
  const {
    items,
    expandedItems,
    loading,
    blockOriginalStates,
    blockDirtyStates,
    originalItemOrder,
    isInitialLoad,
    isInternalUpdate,
    isFullyInitialized,
    deletedItemsCount,
    isBlockDirty,
    prepareItemsForEmit,
    resetBlockState,
    markBlockDirty,
    clearStateTracking,
    updateOriginalState,
    updateOriginalItemOrder,
    removeBlockState,
    getItemId,
    isNewItem
  } = blockState;

  /** Persisted content items linked by the blocks (unique; unsaved and deleted rows excluded). */
  const usageRefs = computed<ItemRef[]>(() => {
    const seen = new Set<string>();
    const refs: ItemRef[] = [];
    for (const item of items.value) {
      const ref = getLinkedItemRef(item);
      if (!ref) continue;
      const key = usageKey(ref);
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push(ref);
    }
    return refs;
  });

  /** Changes only when the set of linked items changes - not on reorder, edits or status changes. */
  const usageKeySignature = computed(() => usageRefs.value.map(usageKey).sort().join('|'));

  // Create context object
  const ctx: ExpandableBlocksContext = {
    state: {
      items,
      expandedItems,
      loading,
      blockOriginalStates,
      blockDirtyStates,
      originalItemOrder,
      isInternalUpdate,
      isInitialLoad,
      isFullyInitialized,
      deletedItemsCount
    },
    stateFns: {
      getItemId,
      isNewItem,
      prepareItemsForEmit,
      updateOriginalState,
      markBlockDirty,
      removeBlockState,
      isBlockDirty,
      resetBlockState
    },
    deps: {
      api,
      emit,
      props,
      stores: {
        notificationsStore,
        fieldsStore,
        relationsStore,
        collectionsStore
      },
      helpers: {
        m2aHelper,
        deepEqual
      }
    },
    ui: {
      deleteDialog,
      itemToDelete,
      mergedOptions: computed(() => mergedOptions.value),
      canAddMoreBlocks,
      availableStatuses
    },
    data: {
      relationInfo,
      relation,
      relationUnavailable,
      allowedCollections,
      allowedCollectionsForExisting,
      m2aStructure,
      values,
      initialValues
    },
    permissions: {
      canUpdateItem,
      canReadItem,
      canDeleteItem
    }
  };

  // Initialize composables with context
  const blockActions = useBlockActions(ctx);
  const m2aData = useM2AData(ctx, updateOriginalItemOrder, clearStateTracking);
  /**
   * Reload blocks; after a save also refresh usage, because the saved links of
   * this parent changed (not awaited: watchers must not wait for usage requests).
   */
  async function loadFullItemDataAndRefreshUsage(isAfterSave: boolean = false): Promise<void> {
    await m2aData.loadFullItemData(isAfterSave);
    if (isAfterSave) {
      void refreshBlockUsageData();
    }
  }
  const watchers = useBlockWatchers(ctx, updateOriginalItemOrder, clearStateTracking, loadFullItemDataAndRefreshUsage, m2aData.processPasteData);
  const uiHelpers = useUIHelpers(ctx);
  const permissions = usePermissionChecks(computed(() => mergedOptions.value));
  
  // Computed collections filtered by permissions
  const allowedCollectionsWithPermissions = computed(() => {
    if (!permissionsStore) return allowedCollections.value;
    
    // Filter collections where user has create permission
    return allowedCollections.value.filter(collection => {
      const hasCreatePermission = permissionsStore.hasPermission(collection.collection, 'create');
      if (!hasCreatePermission) {
        logDebug('User has no create permission for collection', { collection: collection.collection });
      }
      return hasCreatePermission;
    });
  });
  
  const allowedCollectionsForExistingWithPermissions = computed(() => {
    if (!permissionsStore) return allowedCollectionsForExisting.value;
    
    // Filter collections where user has read permission AND either create or update permission
    // This ensures users can actually do something with the items they select
    return allowedCollectionsForExisting.value.filter(collection => {
      const hasReadPermission = permissionsStore.hasPermission(collection.collection, 'read');
      if (!hasReadPermission) {
        logDebug('User has no read permission for collection', { collection: collection.collection });
        return false;
      }
      
      // Check if user can either create (for duplicate) or update (for link) items
      const hasCreatePermission = permissionsStore.hasPermission(collection.collection, 'create');
      const hasUpdatePermission = permissionsStore.hasPermission(collection.collection, 'update');
      
      if (!hasCreatePermission && !hasUpdatePermission) {
        logDebug('User has read but no create/update permission for collection', { 
          collection: collection.collection,
          permissions: { read: true, create: hasCreatePermission, update: hasUpdatePermission }
        });
        return false;
      }
      
      return true;
    });
  });
  
  // Check if user can read a specific collection
  function canReadCollection(collection: string): boolean {
    if (!permissionsStore) return true; // If no permissions store, assume full access
    const canRead = permissionsStore.hasPermission(collection, 'read');
    if (!canRead) {
      logDebug('User has no read permission for collection', { collection });
    }
    return canRead;
  }
  
  // Check if user can update a specific collection
  function canUpdateCollection(collection: string): boolean {
    if (!permissionsStore) return true; // If no permissions store, assume full access
    const canUpdate = permissionsStore.hasPermission(collection, 'update');
    if (!canUpdate) {
      logDebug('User has no update permission for collection', { collection });
    }
    return canUpdate;
  }
  
  // Check if user can read a specific item
  function canReadItem(item: JunctionRecord): boolean {
    const collection = item.collection;
    
    if (!collection) {
      logWarn('No collection found for item, assuming can read', { item });
      return true;
    }
    
    return canReadCollection(collection);
  }
  
  // Check if user can update a specific item
  function canUpdateItem(item: JunctionRecord): boolean {
    // M2A structure: item.collection contains the target collection name
    const collection = item.collection;
    
    // logDebug('Checking update permission for item', {
    //   collection,
    //   itemStructure: {
    //     hasCollection: !!item.collection,
    //     hasItem: !!item.item,
    //     collectionValue: item.collection
    //   }
    // });
    //
    if (!collection) {
      logWarn('No collection found for item, assuming can update', { item });
      return true;
    }
    
    return canUpdateCollection(collection);
  }
  
  // Check if user can delete a specific collection
  function canDeleteCollection(collection: string): boolean {
    if (!permissionsStore) return true; // If no permissions store, assume full access
    const canDelete = permissionsStore.hasPermission(collection, 'delete');
    if (!canDelete) {
      logDebug('User has no delete permission for collection', { collection });
    }
    return canDelete;
  }
  
  // Check if user can delete a specific item
  function canDeleteItem(item: JunctionRecord): boolean {
    const collection = item.collection;
    
    if (!collection) {
      logWarn('No collection found for item, assuming can delete', { item });
      return true;
    }
    
    return canDeleteCollection(collection);
  }

  /**
   * Load all options from field configuration
   */
  async function loadFieldOptions() {
    let fieldOptions = { ...props.options };
    
    try {
      const fields = fieldsStore.getFieldsForCollection(props.collection);
      const fieldConfig = fields.find((f: any) => f.field === props.field);
      if (fieldConfig?.meta?.options) {
        fieldOptions = { ...fieldOptions, ...fieldConfig.meta.options };
        logDebug('Loaded field options from store', { options: fieldConfig.meta.options });
      }
    } catch (error) {
      logDebug('Failed to get field options from store', { error });
    }
    
    mergedOptions.value = fieldOptions;
    logDebug('Final merged options', { options: mergedOptions.value });
  }

  /**
   * Initialize the component
   */
  async function initialize() {
    logDebug('Component mounted', {
      field: props.field,
      primaryKey: props.primaryKey,
      props
    });
    
    // Store the original order from props.value
    if (Array.isArray(props.value)) {
      originalItemOrder.value = props.value.map(item => {
        return isItemObject(item) ? item.id : item;
      });
    }
    
    try {
      // Load field options first
      await loadFieldOptions();
      
      // Copy values to initialValues if needed
      if (initialValues.value && values.value && props.field) {
        if (!initialValues.value[props.field] && values.value[props.field]) {
          initialValues.value[props.field] = deepClone(values.value[props.field]);
        }
      }
      
      // Initialize M2A data
      await m2aData.initialize();
      
      // Implement startExpanded option
      if (mergedOptions.value?.startExpanded && items.value.length > 0) {
        expandedItems.value = items.value.map(item => getItemId(item));
      }
      
      // Setup watchers
      watchers.setupWatchers();
      
      // Mark as fully initialized
      await nextTick();
      setTimeout(() => {
        isFullyInitialized.value = true;
      }, 100);
      
    } catch (error) {
      logError('Error initializing expandable blocks', error);
      notificationsStore.add({
        title: 'Initialization Error',
        text: 'Failed to initialize expandable blocks. Please refresh the page.',
        type: 'error'
      });
    }
  }

  /**
   * Load usage data for existing blocks.
   * Uses one batched request per collection via the shared, cached usage
   * service (never one request per block) and skips item sets it already loaded.
   * @param options.force - Bypass cached usage, e.g. after the parent item was saved
   */
  async function loadBlockUsageData(options: { force?: boolean } = {}): Promise<void> {
    const refs = usageRefs.value;
    const signature = usageKeySignature.value;
    if (refs.length === 0 || (!options.force && signature === lastUsageSignature)) {
      return;
    }
    lastUsageSignature = signature;

    try {
      const entries = await usageService.fetchUsage(refs, { force: options.force });
      // Usages on the item being edited are matched by collection AND id
      const currentItem = { collection: props.collection, id: props.primaryKey };
      const nextUsageData: Record<string, BlockUsageInfo> = { ...blockUsageDataStore.value };
      let complete = true;

      entries.forEach((entry, key) => {
        if (entry.status !== 'verified') {
          // Unknown is not "unused": keep the last known data and allow a later retry
          complete = false;
          return;
        }
        const usage = toBlockUsageInfo(entry, currentItem);
        if (usage) {
          nextUsageData[key] = usage;
        } else {
          delete nextUsageData[key];
        }
      });

      if (!complete && lastUsageSignature === signature) {
        lastUsageSignature = null;
      }
      // Update once with a raw object to avoid deep reactivity on large pages
      blockUsageDataStore.value = markRaw(nextUsageData);
    } catch (error) {
      lastUsageSignature = null;
      logError('Error loading block usage data', error);
    }
  }

  /**
   * Force-reload usage of all blocks; concurrent callers share one run.
   */
  function refreshBlockUsageData(): Promise<void> {
    if (!usageRefresh) {
      usageRefresh = loadBlockUsageData({ force: true }).finally(() => {
        usageRefresh = null;
      });
    }
    return usageRefresh;
  }
  
  /**
   * Get usage data for a specific block
   */
  function getBlockUsageData(item: JunctionRecord): BlockUsageInfo | null {
    const ref = item && typeof item === 'object' ? getLinkedItemRef(item) : null;
    if (!ref) {
      return null;
    }
    const data = blockUsageDataStore.value[usageKey(ref)];
    // Shallow copy to avoid reactivity chains
    return data ? { ...data } : null;
  }

  // Return all public methods and state
  return {
      // State
      items,
      expandedItems,
      loading,
      relationInfo,
      relation,
      relationUnavailable,
      m2aStructure,
      allowedCollections,
      allowedCollectionsForExisting,
      deleteDialog,
      itemToDelete,
      isInitialLoad,
      mergedOptions,
      blockOriginalStates,
      originalItemOrder,
      availableStatuses,
      blockUsageData,
      usageKeySignature,
      deletedItemsCount,
    
    // Computed
    sortable,
    saveButtonWouldBeActive,
    shouldShowItemId,
    shouldShowCollectionName,
    canAddMoreBlocks,
    allowedCollectionsMap: m2aData.allowedCollectionsMap,
    allowedCollectionsWithPermissions,
    allowedCollectionsForExistingWithPermissions,
    
    // Core methods
    initialize,
    getItemId,
    isNewItem,
    isBlockDirty,
    loadBlockUsageData,
    refreshBlockUsageData,
    getBlockUsageData,
    canReadCollection,
    canUpdateCollection,
    canDeleteCollection,
    canReadItem,
    canUpdateItem,
    canDeleteItem,
    
    // Actions from blockActions
    toggleExpand: blockActions.toggleExpand,
    showDeleteDialog: blockActions.showDeleteDialog,
    addNewItem: blockActions.addNewItem,
    addExistingItems: blockActions.addExistingItems,
    addAsNewItems: blockActions.addAsNewItems,
    updateItem: blockActions.updateItem,
    unlinkItem: blockActions.unlinkItem,
    confirmDeleteItem: blockActions.confirmDeleteItem,
    removeAllDeletedItems: blockActions.removeAllDeletedItems,
    duplicateItem: blockActions.duplicateItem,
    discardChanges: blockActions.discardChanges,
    updateItemStatus: blockActions.updateItemStatus,
    onSort: blockActions.onSort,
    checkItemUsage: blockActions.checkItemUsage,
    deleteItemWithConfirmation: blockActions.deleteItemWithConfirmation,
    
    // UI helpers
    ...uiHelpers,
    
    // From useM2AData (for interface.vue if needed)
    loadFullItemData: m2aData.loadFullItemData,
    processLoadedRecords: m2aData.processLoadedRecords,
    processPasteData: m2aData.processPasteData,
    
    // Permissions
    ...permissions
  };
}