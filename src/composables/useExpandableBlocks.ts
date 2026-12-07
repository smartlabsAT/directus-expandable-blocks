import { ref, computed, markRaw, getCurrentInstance } from 'vue';
import { useRoute } from 'vue-router';
import { useApi, useStores } from '@directus/extensions-sdk';
import { M2AHelper, type M2AFieldInfo } from '../utils/m2a-helper';
import type { M2ARelationConfig } from '../utils/m2a-relation';
import { deepEqual, getLinkedItemRef } from '../utils/helpers';
import { isExistingLink } from '../utils/validation';
import { logDebug, logError, logWarn } from '../utils/logger-wrapper';
import { DEFAULT_PRIMARY_KEY_FIELD, relatedCollectionResolver } from '../utils/m2a-relation';
import { createRowAccess } from '../utils/collection-access';
import { resolveFieldPermissions } from '../utils/field-permissions';
import { collectAutoFields } from '../utils/m2a-changes';
import { getUsageService, usageKey, type ItemRef } from '../services/usage-service';
import { toBlockUsageInfo, type BlockUsageInfo } from '../services/RelationChecker';
import { useBlockState, type M2AFieldValue } from './useBlockState';
import { useBlockActions } from './useBlockActions';
import { useM2AData } from './useM2AData';
import { useBlockWatchers } from './useBlockWatchers';
import { useUIHelpers } from './useUIHelpers';
import { useBlockValidation } from './useBlockValidation';
import { usePermissionChecks } from './usePermissionChecks';
import type { 
  ExpandableBlocksOptions, 
  JunctionRecord, 
  CollectionInfo, 
  RelationInfo,
  DirectusFieldsStore,
  DirectusRelationsStore,
  DirectusCollectionsStore,
  DirectusNotificationsStore,
  DirectusUserStore
} from '../types';
import type { ExpandableBlocksContext, FieldPermissions } from '../types/composable-context';

// Use the UseExpandableBlocksProps from types/index.ts instead
import type { UseExpandableBlocksProps as BaseProps } from '../types';

export interface UseExpandableBlocksProps extends BaseProps {
  options?: ExpandableBlocksOptions;
}

/** Query parameter Directus uses for the content version being edited */
const VERSION_QUERY_PARAM = 'version';
/** Field the block header shows and changes as the block's status */
const STATUS_FIELD = 'status';

export function useExpandableBlocks(
  props: UseExpandableBlocksProps,
  emit: (event: 'input', value: M2AFieldValue) => void
) {
  // API and stores
  const api = useApi();
  const stores = useStores();
  const { useFieldsStore, useRelationsStore, useCollectionsStore, useNotificationsStore, usePermissionsStore, useUserStore } = stores;
  const fieldsStore = useFieldsStore() as DirectusFieldsStore;
  const relationsStore = useRelationsStore() as DirectusRelationsStore;
  const collectionsStore = useCollectionsStore() as DirectusCollectionsStore;
  const notificationsStore = useNotificationsStore() as DirectusNotificationsStore;
  const permissionsStore = usePermissionsStore ? usePermissionsStore() : null;
  const userStore = useUserStore ? (useUserStore() as DirectusUserStore) : null;
  // The server store reports the host's Directus version (hydrated by the app before any interface mounts)
  const serverStore = stores.useServerStore ? (stores.useServerStore() as { info?: { version?: string } }) : null;

  // Initialize M2A Helper and the shared (session-wide) usage service
  const m2aHelper = new M2AHelper(api, stores);
  const usageService = getUsageService(api);

  // Local state
  const relationInfo = ref<RelationInfo | null>(null);
  const relation = ref<M2ARelationConfig | null>(null);
  const relationUnavailable = ref(false);

  // Deleted vs. hidden related items (filtered read, no read, collection not expanded by the block query)
  const rowAccess = createRowAccess({
    permissionsStore,
    userStore,
    collectionsStore,
    isLoadedCollection: (collection: string) => relation.value?.allowedCollections.includes(collection) ?? false
  });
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
  
  // The app's route (vue-router is shared with extensions). Outside a component - unit tests - the
  // page URL stands in for it.
  const route = getCurrentInstance() ? useRoute() : undefined;

  /** Version key from the route query (Directus 11 passes no version to interfaces) */
  function queryVersionKey(): string | null {
    if (route) {
      const value = route.query[VERSION_QUERY_PARAM];
      const key = Array.isArray(value) ? value[0] : value;
      return typeof key === 'string' ? key : null;
    }
    return typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get(VERSION_QUERY_PARAM) : null;
  }

  /**
   * Content version or draft being edited (null on main). Directus 12 passes the version to the
   * item form's interfaces; Directus 11 does not, and a form inside a block (nested instance) passes
   * its default null even in a draft - then the route query decides, reactively, because switching
   * versions in the item header only changes the query and does not remount the form.
   */
  const versionKey = computed<string | null>(() => props.version?.key ?? queryVersionKey());

  /** Editing a content version or draft */
  const isVersion = computed(() => !!props.version || queryVersionKey() !== null);

  /** Primary key field of a block collection */
  function getItemPrimaryKeyField(collection: string): string {
    return fieldsStore.getPrimaryKeyFieldForCollection?.(collection)?.field ?? DEFAULT_PRIMARY_KEY_FIELD;
  }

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

  /** Fields Directus fills itself on save in a collection */
  const getAutoFields = (collection: string): ReadonlySet<string> =>
    collectAutoFields(Array.isArray(fieldsStore.fields) ? fieldsStore.fields.filter((field) => field.collection === collection) : []);

  // Initialize block state
  const blockState = useBlockState({
    emit,
    relation,
    isVersion,
    canUpdateCollection: (collection: string) => canUpdateCollection(collection),
    getItemPrimaryKeyField,
    getAutoFields,
    getRelatedCollection: relatedCollectionResolver(relationsStore),
    hostVersion: () => serverStore?.info?.version,
  });
  const {
    items,
    expandedItems,
    loading,
    isReloading,
    reloadGeneration,
    loadFailed,
    baseline,
    linkBaselines,
    isBlockDirty,
    changesTarget,
    discardBlock,
    dropDeletedItem,
    showsDeletedItem,
    hasUnsavedChanges,
    hasClearTarget,
    effectiveTargetOf,
    getBaselineRow,
    getLinkBaseline,
    setBaseline,
    rememberLinkBaseline,
    emitCurrentState,
    recordRowOrder,
    isOwnValue,
    rememberValue,
    getItemId,
    isNewItem
  } = blockState;

  /**
   * References to items that no longer exist (see createRowAccess). A block a staged value points to
   * a target - another item, a new one, another collection, several entries - is none, whatever it was
   * loaded with: what it references once saved follows that value (G1-2 #2). A block pointing to an
   * item deleted permanently here since the last load is one, whatever the user may read (R28).
   */
  function isDeletedItem(row: JunctionRecord): boolean {
    return showsDeletedItem(row) || (rowAccess.isDeletedItem(row) && !changesTarget(row));
  }

  /** Rows whose usage is not shown: unsaved rows and rows whose item after saving is unclear (R13) */
  const hasNoUsage = (row: JunctionRecord): boolean => isNewItem(row) || !hasClearTarget(row);

  /** Persisted content items linked by the blocks (unique; unsaved and deleted rows excluded). */
  const usageRefs = computed<ItemRef[]>(() => {
    const seen = new Set<string>();
    const refs: ItemRef[] = [];
    for (const item of items.value) {
      const ref = getLinkedItemRef(item, getItemPrimaryKeyField(item.collection), hasNoUsage);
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
      isReloading,
      reloadGeneration,
      loadFailed,
      baseline
    },
    stateFns: {
      getItemId,
      isNewItem,
      isBlockDirty,
      discardBlock,
      dropDeletedItem,
      hasUnsavedChanges,
      reload: reloadBlocks,
      hasClearTarget,
      effectiveTargetOf,
      getBaselineRow,
      getLinkBaseline,
      setBaseline,
      rememberLinkBaseline,
      emitCurrentState,
      recordRowOrder,
      isOwnValue,
      rememberValue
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
      },
      getItemPrimaryKeyField
    },
    ui: {
      deleteDialog,
      itemToDelete,
      mergedOptions: computed(() => mergedOptions.value),
      canAddMoreBlocks,
      availableStatuses,
      isVersion,
      versionKey
    },
    data: {
      relationInfo,
      relation,
      relationUnavailable,
      allowedCollections,
      allowedCollectionsForExisting,
      m2aStructure
    },
    permissions: {
      canUpdateItem,
      canReadItem,
      canDeleteItem,
      canReadCollection,
      canUpdateCollection,
      getFieldPermissions,
      ...rowAccess,
      isDeletedItem
    }
  };

  // Initialize composables with context
  const blockActions = useBlockActions(ctx);
  const m2aData = useM2AData(ctx);

  /**
   * Load the blocks again with a field value. Usage is refreshed as well because a save or a version
   * switch changes which items are linked (not awaited: nothing waits for usage requests).
   */
  async function reloadBlocks(value: unknown): Promise<void> {
    await m2aData.reload(value);
    void refreshBlockUsageData();
  }

  // Every external value change reloads the blocks
  const watchers = useBlockWatchers({
    props,
    state: { isOwnValue, rememberValue },
    reload: reloadBlocks
  });
  const uiHelpers = useUIHelpers(ctx);

  // Watch the field value from the start, synchronously in setup: Vue stops the watchers when the
  // interface unmounts, and Directus 12 swaps in a version's or draft's delta once the versions are
  // loaded - possibly before or while the blocks load. A newer reload supersedes an older one.
  watchers.setupWatchers();

  /** References to items that no longer exist (rows the user merely cannot see are not counted) */
  const deletedItemsCount = computed(() => items.value.filter((item) => isDeletedItem(item)).length);

  // Required fields (#89): reported to Directus' nested validation, which blocks the parent's save
  const validation = useBlockValidation({
    field: props.field,
    items,
    getItemId,
    // Linked existing items are not created, so they need not submit every required field
    isNewItem: (row) => isNewItem(row) && !isExistingLink(row.id),
    // A row a staged value pointed to another item is compared with that item, not the loaded one
    getOriginalItem: (rowId) => linkBaselines.value.get(rowId) ?? getBaselineRow(rowId)?.item ?? null,
    getFieldsForItem: (row) => uiHelpers.getFieldsForItem(row),
    getItemTitle: (row) => uiHelpers.getItemTitle(row),
    isEnabled: () => !props.disabled,
    canEditRow: canEditItem,
    getDefaultValues: (row) => m2aHelper.getDefaultDataForCollection(row.collection)
  });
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
  
  // Check if user can create items in a collection
  function canCreateCollection(collection: string): boolean {
    if (!permissionsStore) return true; // If no permissions store, assume full access
    return permissionsStore.hasPermission(collection, 'create');
  }

  /** Whether the user may create items in the block's collection (e.g. a copy of the block) */
  function canCreateItem(item: JunctionRecord): boolean {
    return !item.collection || canCreateCollection(item.collection);
  }

  /**
   * Whether the user may fill in a block's fields: a block whose item will be created needs the
   * create permission, an existing item - also one linked from the selector - the update permission.
   * A block whose item after saving is unclear (see hasClearTarget) is read-only: a staged value points
   * it to a target it cannot show (R5, R8, R9, passed on as staged) or to an item that could not be
   * loaded (G1-3 #2).
   */
  function canEditItem(item: JunctionRecord): boolean {
    if (!item.collection) return true;
    // A block state without the check (partial test contexts, R14) means the shown item; production
    // always provides it
    if (typeof hasClearTarget === 'function' && !hasClearTarget(item)) return false;
    const willBeCreated = isNewItem(item) && !isExistingLink(item.id);
    return willBeCreated ? canCreateCollection(item.collection) : canUpdateCollection(item.collection);
  }

  /** Fields the user may read and write in a block form (see utils/field-permissions) */
  function getFieldPermissions(collection: string, willBeCreated: boolean): FieldPermissions {
    return resolveFieldPermissions({ permissionsStore, userStore }, collection, willBeCreated ? 'create' : 'update');
  }

  /**
   * Whether the block header may change the block's status. The status field is not part of the
   * inline form, so its own settings (read-only, hidden) and the field permissions are checked here.
   */
  function canEditStatus(item: JunctionRecord): boolean {
    if (!item.collection || !canEditItem(item)) return false;
    const statusField = fieldsStore.getField(item.collection, STATUS_FIELD);
    if (!statusField || statusField.meta?.readonly || statusField.meta?.hidden) return false;
    const willBeCreated = isNewItem(item) && !isExistingLink(item.id);
    const writable = getFieldPermissions(item.collection, willBeCreated).writable;
    return writable === null || writable.includes(STATUS_FIELD);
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
    
    try {
      // Load field options first
      await loadFieldOptions();

      // Initialize M2A data
      await m2aData.initialize();

      // Implement startExpanded option
      if (mergedOptions.value?.startExpanded && items.value.length > 0) {
        expandedItems.value = items.value.map(item => getItemId(item));
      }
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
    const ref = item && typeof item === 'object' ? getLinkedItemRef(item, getItemPrimaryKeyField(item.collection), hasNoUsage) : null;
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
      isReloading,
      loadFailed,
      isVersion,
      mergedOptions,
      availableStatuses,
      blockUsageData,
      usageKeySignature,
      deletedItemsCount,
    
    // Computed
    sortable,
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
    hasClearTarget,
    loadBlockUsageData,
    refreshBlockUsageData,
    getBlockUsageData,
    canReadCollection,
    canUpdateCollection,
    canDeleteCollection,
    canReadItem,
    canUpdateItem,
    canDeleteItem,
    canEditItem,
    canCreateItem,
    canEditStatus,
    getFieldPermissions,
    getItemPrimaryKeyField,
    
    // Actions from blockActions
    toggleExpand: blockActions.toggleExpand,
    addNewItem: blockActions.addNewItem,
    captureScope: blockActions.captureScope,
    addExistingItems: blockActions.addExistingItems,
    addAsNewItems: blockActions.addAsNewItems,
    updateItem: blockActions.updateItem,
    unlinkItem: blockActions.unlinkItem,
    removeAllDeletedItems: blockActions.removeAllDeletedItems,
    duplicateItem: blockActions.duplicateItem,
    discardChanges: blockActions.discardChanges,
    updateItemStatus: blockActions.updateItemStatus,
    onSort: blockActions.onSort,
    checkItemUsage: blockActions.checkItemUsage,
    deleteItemWithConfirmation: blockActions.deleteItemWithConfirmation,
    permanentDeleteBlocker: blockActions.permanentDeleteBlocker,
    
    // UI helpers
    ...uiHelpers,
    
    // From useM2AData
    reload: m2aData.reload,

    // Validation
    getBlockErrors: validation.getBlockErrors,
    
    // Permissions
    ...permissions
  };
}