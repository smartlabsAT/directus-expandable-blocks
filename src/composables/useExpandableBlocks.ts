import { ref, computed, markRaw, getCurrentInstance, getCurrentScope, onScopeDispose, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useApi, useStores } from '@directus/extensions-sdk';
import { M2AHelper, type M2AFieldInfo } from '../utils/m2a-helper';
import type { M2ARelationConfig } from '../utils/m2a-relation';
import { deepEqual, getLinkedItemRef, remainingBlockCapacity } from '../utils/helpers';
import { isExistingLink, isItemObject } from '../utils/validation';
import { logDebug, logError, logWarn } from '../utils/logger-wrapper';
import { DEFAULT_PRIMARY_KEY_FIELD, relatedCollectionResolver } from '../utils/m2a-relation';
import { createRowAccess, hasItemUpdateRules, isAdminUser } from '../utils/collection-access';
import { areTranslationsResolved, findTranslationCollections, findUnprotectedRequiredFields, type UnprotectedFieldsDeps } from '../utils/unprotected-required-fields';
import { resolveFieldPermissions } from '../utils/field-permissions';
import { createNotificationHelpers } from '../utils/notifications';
import { collectAutoFields, diffItemFields, isSameKey, keyString } from '../utils/m2a-changes';
import { deepClone } from '../utils/state-helpers';
import { onItemSaved } from '../services/item-saves';
import { itemRefOf } from '../utils/m2a-patch';
import { getUsageService, usageKey, type ItemRef } from '../services/usage-service';
import { createUsageSchema } from '../services/usage-relations';
import { toBlockUsageInfo, type BlockUsageInfo } from '../services/RelationChecker';
import { createItemPermissions, type LoadItemPermissionsResult } from '../services/item-permissions';
import { itemReadOnlyReason, type ReadOnlyReason } from '../utils/read-only-reason';
import { ownValue } from '../utils/keyed-records';
import { useBlockState, type M2AFieldValue } from './useBlockState';
import { useBlockActions } from './useBlockActions';
import { useM2AData } from './useM2AData';
import { useBlockWatchers } from './useBlockWatchers';
import { useUIHelpers } from './useUIHelpers';
import { useBlockValidation } from './useBlockValidation';
import { useValidationScope } from './useValidationScope';
import { useUnprotectedFieldsNotice } from './useUnprotectedFieldsNotice';
import { usePermissionChecks } from './usePermissionChecks';
import type { 
  ExpandableBlocksOptions, 
  JunctionRecord, 
  ItemRecord,
  PrimaryKey,
  CollectionInfo, 
  RelationInfo,
  DirectusFieldsStore,
  DirectusRelationsStore,
  DirectusCollectionsStore,
  DirectusNotificationsStore,
  DirectusUserStore
} from '../types';
import type { ExpandableBlocksContext, FieldPermissions, VersionItemRef } from '../types/composable-context';

// Use the UseExpandableBlocksProps from types/index.ts instead
import type { UseExpandableBlocksProps as BaseProps } from '../types';

export interface UseExpandableBlocksProps extends BaseProps {
  options?: ExpandableBlocksOptions;
}

/** Query parameter Directus uses for the content version being edited */
const VERSION_QUERY_PARAM = 'version';
/** Path of an item in the Directus content module: /content/:collection/:primaryKey (singletons: no key) */
const CONTENT_ITEM_PATH = /^(?:.*\/)?content\/([^/?#]+)(?:\/([^/?#]+))?\/?(?:[?#].*)?$/;
/** Field the block header shows and changes as the block's status */
const STATUS_FIELD = 'status';
/** Warning shown once per load when item permissions could not be checked (R40: the blocks stay read-only) */
const ITEM_PERMISSIONS_FAILED_TITLE = 'Some blocks are read-only';
const ITEM_PERMISSIONS_FAILED_TEXT = 'Their permissions could not be checked. Reload the page to check them again.';
/** Warning per block whose unsaved changes were removed because its item may no longer be updated (R51) */
const ITEM_EDITS_WITHDRAWN_TITLE = 'Unsaved changes removed';
const ITEM_EDITS_WITHDRAWN_TEXT = ' can no longer be edited by you; its unsaved changes were removed so the page can be saved.';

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
  const { notifyWarning } = createNotificationHelpers(notificationsStore);
  const permissionsStore = usePermissionsStore ? usePermissionsStore() : null;
  const userStore = useUserStore ? (useUserStore() as DirectusUserStore) : null;
  /** The stores the permission checks of the Directus app read */
  const permissionStores = { permissionsStore, userStore };
  // The server store reports the host's Directus version (hydrated by the app before any interface mounts)
  const serverStore = stores.useServerStore ? (stores.useServerStore() as { info?: { version?: string } }) : null;

  // Initialize M2A Helper and the shared (session-wide) usage service, which reads the usage of the blocks
  // through every relation of the data model that can reference them (Task 14)
  const m2aHelper = new M2AHelper(api, stores);
  const usageSchema = createUsageSchema({ relationsStore, fieldsStore, userStore, collectionsStore });
  const usageService = getUsageService(api, usageSchema);
  // Update permissions of single items, for collections whose update permission has an item filter (#8)
  const itemPermissions = createItemPermissions(api);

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
  // Like native list-m2a: dragging needs a sort field to store the order in; without one a swap would not persist
  const sortable = computed(() => mergedOptions.value?.enableSorting !== false && !!relation.value?.sortField);
  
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

  /** Id of the version record Directus hands over (null: none) - part of every action scope (G3 fix 2 #6) */
  const versionId = computed<string | number | null>(() => props.version?.id ?? null);

  /** The item the route shows - the form's top-level item (unit tests without a router: the page URL) */
  function routeItem(): VersionItemRef | null {
    const param = (value: unknown): string | null => {
      const text = Array.isArray(value) ? value[0] : value;
      return typeof text === 'string' && text !== '' ? text : null;
    };
    if (route && param(route.params?.collection)) {
      return { collection: param(route.params.collection)!, primaryKey: param(route.params.primaryKey) };
    }
    const path = route ? route.path : typeof window !== 'undefined' ? window.location.pathname : '';
    const match = CONTENT_ITEM_PATH.exec(path ?? '');
    if (!match) return null;
    return { collection: decodeURIComponent(match[1]), primaryKey: match[2] ? decodeURIComponent(match[2]) : null };
  }

  /**
   * The item the content version context belongs to (R50): the item of the version record Directus hands
   * over, else - a version not saved yet, Directus 11.11 - 11.14, a nested form - the item the route shows.
   * A field of any other item is a nested field: it never reads a version record of its own item.
   */
  const versionItem = computed<VersionItemRef | null>(() => {
    const version = props.version;
    if (version?.collection && version.item !== null && version.item !== undefined) {
      return { collection: version.collection, primaryKey: String(version.item) };
    }
    return routeItem();
  });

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

  const canAddMoreBlocks = computed(() => remainingBlockCapacity(mergedOptions.value?.maxBlocks, items.value.length) > 0);

  /** Fields Directus fills itself on save in a collection */
  const getAutoFields = (collection: string): ReadonlySet<string> =>
    collectAutoFields(Array.isArray(fieldsStore.fields) ? fieldsStore.fields.filter((field) => field.collection === collection) : []);

  // Initialize block state
  const blockState = useBlockState({
    emit,
    relation,
    isVersion,
    canUpdateCollection: (collection: string) => canUpdateCollection(collection),
    canUpdateItem: (collection: string, key: PrimaryKey | null) => canWriteItemEdits(collection, key),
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
    versionLocked,
    listTruncated,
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
    itemBeforeEdits,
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
      versionLocked,
      listTruncated,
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
      getItemPrimaryKeyField,
      usageSchema
    },
    ui: {
      deleteDialog,
      itemToDelete,
      mergedOptions: computed(() => mergedOptions.value),
      canAddMoreBlocks,
      availableStatuses,
      isVersion,
      versionKey,
      versionId,
      versionItem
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
      canCreateCollection,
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
    reload: reloadBlocks,
    versionKey: () => versionKey.value,
    versionId: () => versionId.value,
    // Only a key list the version decides about is shown differently after a switch (R54); a locked list has no
    // editor to disturb and is retried
    reloadsOnVersionSwitch: () => loadFailed.value || m2aData.readsVersion(props.value)
  });
  const uiHelpers = useUIHelpers(ctx);

  // Watch the field value from the start, synchronously in setup: Vue stops the watchers when the
  // interface unmounts, and Directus 12 swaps in a version's or draft's delta once the versions are
  // loaded - possibly before or while the blocks load. A newer reload supersedes an older one.
  watchers.setupWatchers();

  /**
   * The existing items whose update permission only the API knows (see hasItemUpdateRules), by
   * collection: of every block that may be edited once it is known - not of blocks whose item will be
   * created, whose item the user cannot read (restricted or deleted references) or whose item after
   * saving is unclear, and none while the field is disabled
   */
  const itemPermissionTargets = computed(() => {
    const targets = new Map<string, Set<string>>();
    if (props.disabled) return targets;
    for (const row of items.value) {
      if (!row?.collection || !isItemObject(row.item) || (isNewItem(row) && !isExistingLink(row.id))) continue;
      if (!hasItemUpdateRules(permissionStores, row.collection)) continue;
      if (!hasClearTarget(row)) continue;
      const key = keyString(editedItemKey(row));
      if (key !== null) targets.set(row.collection, (targets.get(row.collection) ?? new Set<string>()).add(key));
    }
    return targets;
  });

  /** Changes only when the set of those items changes - not on edits, moves or status changes */
  const itemPermissionSignature = computed(() =>
    JSON.stringify([...itemPermissionTargets.value.keys()].sort().map((collection) => [collection, [...itemPermissionTargets.value.get(collection)!].sort()])));

  /** Counts the item permission loads: only the latest one reports lookups that failed */
  let itemPermissionLoad = 0;
  /** The user was told in this load of the blocks that permissions could not be checked (R40, G4 #5) */
  let itemPermissionFailureReported = false;
  /**
   * Items (see itemRefOf) whose re-check failed after they were allowed (R51b): their unsaved edits stay in
   * what is emitted - the server enforces the rule on save - while their forms are read-only. Until the
   * next load of the blocks or a definite answer.
   */
  const editsKeptUnchecked = new Set<string>();

  /** Tells the user once per load of the blocks - not per block or per lookup - why blocks stay read-only */
  function reportFailedItemPermissions(results: readonly LoadItemPermissionsResult[]): void {
    if (itemPermissionFailureReported || !results.some((result) => result.failed.length > 0)) return;
    itemPermissionFailureReported = true;
    notifyWarning(ITEM_PERMISSIONS_FAILED_TITLE, ITEM_PERMISSIONS_FAILED_TEXT);
  }

  // Item permissions load next to the list, never before it (not awaited). An item linked meanwhile is
  // asked for once; a load of the blocks - a save, a discard, a version switch - forgets every answer,
  // also those of blocks no longer shown, since what the user may update can have changed with the saved
  // data. Blocks whose permission could not be checked stay read-only (fail closed) and are asked again by
  // the next load of the blocks; the user is told once per load, not per block (R40, G4 #5).
  watch([itemPermissionSignature, () => reloadGeneration.value], async ([, generation], [, previousGeneration]) => {
    if (generation !== previousGeneration) {
      itemPermissions.reset();
      itemPermissionFailureReported = false;
      editsKeptUnchecked.clear();
    }
    const load = ++itemPermissionLoad;
    const results = await Promise.all(
      [...itemPermissionTargets.value].map(([collection, keys]) => itemPermissions.load(collection, [...keys])),
    );
    // A newer load waits for the same lookups (or asks again) and reports them itself
    if (load !== itemPermissionLoad) return;
    reportFailedItemPermissions(results);
  });

  /** The field is gone (unmounted): its item permissions ask nothing more and report nothing (G4 fix 2 #6) */
  let disposed = false;

  /**
   * Checks the update permission of an item again after it was saved outside the field - in the item
   * selector's edit drawer of this or another field of the page (G4 #2, G4 fix 2 #4): what the user may
   * update can have changed with the saved data (e.g. an item filter that passes drafts only).
   * R51: while it is asked, the answer before stays in force - for the forms and for what is emitted. When
   * the new answer denies it, the unsaved changes of its blocks are removed and emitted once more (see
   * withdrawItemEdits); when it allows it again, nothing removed comes back (the user edits again), so
   * nothing is emitted. R51b: a lookup that fails withdraws nothing - edits emitted before stay emitted
   * (see canWriteItemEdits) - but the blocks are read-only for new edits and it is reported (R40).
   * Collections without item rules need no answer; an item no block shows is only forgotten (asked for
   * when it is linked).
   */
  function recheckItemPermission(collection: string, key: PrimaryKey): void {
    if (disposed || !hasItemUpdateRules(permissionStores, collection)) return;
    const shownKey = keyString(key);
    if (shownKey === null || !itemPermissionTargets.value.get(collection)?.has(shownKey)) {
      itemPermissions.forget(collection, key);
      return;
    }
    const generation = reloadGeneration.value;
    void itemPermissions.refresh(collection, key).then(({ previous, answer }) => {
      // A load of the blocks meanwhile asked every item again and reports itself
      if (disposed || reloadGeneration.value !== generation) return;
      const ref = itemRefOf(collection, key)!;
      // Its edits were written until now: allowed, or kept after a failed re-check
      const wasWritten = previous === 'allowed' || (previous === 'unchecked' && editsKeptUnchecked.has(ref));
      if (answer === 'unchecked') {
        if (wasWritten) editsKeptUnchecked.add(ref);
        reportFailedItemPermissions([{ failed: [key] }]);
        return;
      }
      editsKeptUnchecked.delete(ref);
      if (answer === 'denied' && wasWritten) withdrawItemEdits(collection, key);
    });
  }

  /**
   * Removes the unsaved changes of the blocks of an item the user may no longer update (R51), so the page
   * can be saved: their item data goes back to what the change set diffs them with, the change set is
   * emitted once more (without them, see canUpdateItemKey) and one warning names the item - also when
   * several of its blocks had changes. Nothing is done while the blocks load (the load asks every item again).
   */
  function withdrawItemEdits(collection: string, key: PrimaryKey): void {
    if (isReloading.value || loadFailed.value) return;
    const withdrawn: JunctionRecord[] = [];
    const rows = items.value.map((row) => {
      // The item a block edits is the one it points to once saved (see editedItemKey)
      const targetCollection = effectiveTargetOf(row).collection;
      if (targetCollection !== collection || !isSameKey(editedItemKey(row), key) || !isItemObject(row.item)) return row;
      const before = itemBeforeEdits(getItemId(row));
      if (!before) return row;
      const edits = diffItemFields(before, row.item as ItemRecord);
      delete edits[getItemPrimaryKeyField(collection)];
      if (Object.keys(edits).length === 0) return row;
      const restored = { ...row, item: deepClone(before) };
      withdrawn.push(restored);
      return restored;
    });
    if (withdrawn.length === 0) return;
    items.value = rows;
    emitCurrentState('item permission withdrawn (R51)');
    // The blocks show the same item: one warning names it
    const title = uiHelpers.getItemTitle?.(withdrawn[0]) ?? String(key);
    notifyWarning(ITEM_EDITS_WITHDRAWN_TITLE, `${title}${ITEM_EDITS_WITHDRAWN_TEXT}`);
  }

  // A save of an item in any selector of the page (G4 fix 2 #4); the field's lookups end with it (G4 fix 2 #6).
  // Only inside a scope (the component's setup), whose end stops the listening again.
  if (getCurrentScope()) {
    const stopListeningToSaves = onItemSaved(api, recheckItemPermission);
    onScopeDispose(() => {
      disposed = true;
      stopListeningToSaves();
      itemPermissions.dispose();
    });
  }

  /** References to items that no longer exist (rows the user merely cannot see are not counted) */
  const deletedItemsCount = computed(() => items.value.filter((item) => isDeletedItem(item)).length);

  // Whether this instance reports block errors (comparison views no, collaboration lock yes)
  const validationScope = useValidationScope(props);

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
    isEnabled: () => validationScope.reports.value,
    canEditRow: canEditItem,
    getDefaultValues: (row) => m2aHelper.getDefaultDataForCollection(row.collection)
  });

  // Administrator notice: required block columns that NOT NULL does not protect on the server
  const unprotectedFieldsDeps: UnprotectedFieldsDeps = {
    getFields: (collection) => fieldsStore?.getFieldsForCollection?.(collection) ?? [],
    getRelationsForField: (collection, field) => relationsStore?.getRelationsForField?.(collection, field) ?? [],
    getCollectionName: (collection) => collectionsStore?.getCollection?.(collection)?.name ?? collection
  };
  const unprotectedFieldsNotice = useUnprotectedFieldsNotice({
    collection: props.collection,
    field: props.field,
    // Every collection the Many-to-Any relation allows, not only the "Create New" offer
    blockCollections: computed(() => relation.value?.allowedCollections ?? []),
    findFields: (collections) => findUnprotectedRequiredFields(collections, unprotectedFieldsDeps),
    findTranslationCollections: (collections) => findTranslationCollections(collections, unprotectedFieldsDeps),
    areTranslationsResolved: (collections) => areTranslationsResolved(collections, unprotectedFieldsDeps),
    isCollectionLoaded: (collection) => unprotectedFieldsDeps.getFields(collection).length > 0,
    isAdmin: () => isAdminUser(userStore),
    scope: validationScope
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
  
  // Check if user can update the existing item of a block (see canUpdateItemKey)
  function canUpdateItem(item: JunctionRecord): boolean {
    // M2A structure: item.collection contains the target collection name
    const collection = item.collection;

    if (!collection) {
      logWarn('No collection found for item, assuming can update', { item });
      return true;
    }

    return canUpdateItemKey(collection, editedItemKey(item));
  }

  /**
   * Whether the user may update an existing item (#8): the collection's update permission and, where it
   * has an item filter, the API's answer for the item - read-only until it is known, and when it could
   * not be loaded (fail closed)
   */
  function canUpdateItemKey(collection: string, key: PrimaryKey | null): boolean {
    if (!canUpdateCollection(collection)) return false;
    if (!hasItemUpdateRules(permissionStores, collection)) return true;
    return key !== null && itemPermissions.canUpdate(collection, key) === true;
  }

  /**
   * Whether the change set writes the edits of an existing item: where the user may update it (see
   * canUpdateItemKey), and - R51b - where its re-check failed after it was allowed, since the edits emitted
   * before stay (the block is read-only, so they are the only ones). 'full'/'none' follow the collection.
   */
  function canWriteItemEdits(collection: string, key: PrimaryKey | null): boolean {
    if (canUpdateItemKey(collection, key)) return true;
    if (key === null || !canUpdateCollection(collection) || !hasItemUpdateRules(permissionStores, collection)) return false;
    return itemPermissions.answerOf(collection, key) === 'unchecked' && editsKeptUnchecked.has(itemRefOf(collection, key)!);
  }

  /**
   * Key of the existing item a block edits: the item it points to once saved (R27; for a block that may
   * be edited, the one it shows)
   */
  function editedItemKey(row: JunctionRecord): PrimaryKey | null {
    return effectiveTargetOf(row).key;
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
   * create permission, an existing item - also one linked from the selector - the update permission,
   * per item where it has an item filter (#8, see canUpdateItemKey).
   * A block whose item after saving is unclear (see hasClearTarget) is read-only: a staged value points
   * it to a target it cannot show (R5, R8, R9, passed on as staged) or to an item that could not be
   * loaded (G1-3 #2).
   */
  function canEditItem(item: JunctionRecord): boolean {
    if (!item.collection) return true;
    if (!hasClearTarget(item)) return false;
    const willBeCreated = isNewItem(item) && !isExistingLink(item.id);
    return willBeCreated ? canCreateCollection(item.collection) : canUpdateItemKey(item.collection, editedItemKey(item));
  }

  /**
   * Why a block's form is read-only (asked for blocks canEditItem refuses): for an item of a collection
   * whose update permission has an item filter, the state of its answer - still being checked (no
   * notice), denied, or not checked - else the collection's update permission
   */
  function readOnlyReason(item: JunctionRecord): ReadOnlyReason {
    if (!item?.collection || !isItemObject(item.item) || (isNewItem(item) && !isExistingLink(item.id))) return 'collection';
    if (!canUpdateCollection(item.collection) || !hasItemUpdateRules(permissionStores, item.collection)) return 'collection';
    if (!hasClearTarget(item)) return 'collection';
    const key = editedItemKey(item);
    return key === null ? 'unchecked' : itemReadOnlyReason(itemPermissions.answerOf(item.collection, key));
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
   * Uses one batched request per relation that can reference the blocks via the shared, cached usage
   * service (never one request per block or collection) and skips item sets it already loaded.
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
      let failed = false;

      entries.forEach((entry, key) => {
        // Partial access is the complete answer for the role (R52): its places are shown, not asked again
        const isAnswer = entry.status === 'verified' || entry.reason === 'partial-access';
        failed = failed || !isAnswer;
        // The places found are shown as "at least" when the usage is not verified
        const usage = toBlockUsageInfo(entry, currentItem);
        if (usage) {
          nextUsageData[key] = usage;
        } else if (isAnswer) {
          delete nextUsageData[key];
        }
        // else: unknown is not "unused" - keep the last known data and allow a later retry
      });

      if (failed && lastUsageSignature === signature) {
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
    const data = ownValue(blockUsageDataStore.value, usageKey(ref));
    // Shallow copy to avoid reactivity chains
    return data ? { ...data } : null;
  }

  // Return all public methods and state
  return {
      // State
      items,
      // Reporting decision, shared with nested instances
      validationScope,
      unprotectedFieldsNotice,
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
      versionLocked,
      listTruncated,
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
    canCreateCollection,
    canEditStatus,
    readOnlyReason,
    recheckItemPermission,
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
    loadUsageTitles: blockActions.loadUsageTitles,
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