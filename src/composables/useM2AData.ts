import { computed } from 'vue';
import { logger } from '../utils/logger-wrapper';
import { isValidPrimaryKey } from '../utils/validation';
import { deepClone } from '../utils/helpers';
import { createApiClient } from '../services/api-client';
import { createNotificationHelpers } from '../utils/notifications';
import { resolveM2ARelation, toInternalRow, buildJunctionQueryFields, relatedCollectionResolver, DEFAULT_PRIMARY_KEY_FIELD, type M2ARelationConfig } from '../utils/m2a-relation';
import { applyM2AValue, collectAutoFields, isAllowedCollection, isKeyList, keepNewRowIds, keyString, legacyArrayToChanges, stageUnloadedLinksAsCreates, type AppliedValue, type ChangesContext, type PendingLink } from '../utils/m2a-changes';
import { isCollectionActive } from '../utils/collection-access';
import { UNSAVED_VERSION_ID } from '../utils/content-version';
import type { IDirectusApiClient } from '../services/api-client.types';
import type { BaselineRow, CollectionInfo, ItemRecord } from '../types';
import type { ExpandableBlocksContext } from '../types/composable-context';

/** Directus endpoint of content versions */
const VERSIONS_PATH = '/versions';
/** Answer of the API when the role may not read what was requested */
const HTTP_FORBIDDEN = 403;

/** Shown when the list is locked because its key list cannot be matched in the content version (R44) */
const VERSION_LOCK_TITLE = 'Blocks cannot be edited in this content version';
const VERSION_LOCK_TEXT = 'Its stored blocks cannot be matched. Edit them on the main version or ask an administrator.';
/** Shown when the blocks could not be loaded (a reload may help) */
const LOAD_FAILED_TITLE = 'Blocks could not be loaded';
const LOAD_FAILED_TEXT = 'Reload the page. Nothing was changed.';
/** Shown when the server returned fewer junction rows than match (final review #2) */
const TRUNCATED_TITLE = 'Blocks cannot be edited here';
export const TRUNCATED_LIST_TEXT =
  'This field holds more blocks than the server returns at once (QUERY_LIMIT_MAX) - it cannot be edited safely here.';

/**
 * The key list of the field cannot be matched in the content version edited (R44): no version record of
 * the item, a delta that cannot be read or stores another value, or no read access to content versions.
 * Unlike a failed request, loading again gives the same answer.
 */
class VersionListLockError extends Error {
  constructor(reason: string) {
    super(`The key list cannot be matched in the content version: ${reason}`);
    this.name = 'VersionListLockError';
  }
}

/**
 * The server returned fewer junction rows than match the field: Directus caps `limit=-1` at its
 * QUERY_LIMIT_MAX. The rows left out would be taken for removed blocks, e.g. a removal a 1.3.x version
 * stored would be lost (final review #2). Loading again gives the same answer.
 */
class TruncatedListError extends Error {
  constructor(loaded: number, matching: number) {
    super(`The server returned ${loaded} of ${matching} junction rows`);
    this.name = 'TruncatedListError';
  }
}

/** What is known about the content version being edited, for the item of this field (R44, R45) */
type VersionState =
  /** Not saved yet: Directus shows main's item */
  | { kind: 'unsaved' }
  /** A version record of this item; its delta null when it stores no change */
  | { kind: 'record'; delta: Record<string, unknown> | null }
  /** No version record of this item and version, or none whose delta can be read */
  | { kind: 'missing' };

/** A version's delta as Directus stores it: an object of changes by field, or null */
function readDelta(holder: Record<string, unknown>): { readable: boolean; delta: Record<string, unknown> | null } {
  if (!('delta' in holder)) return { readable: false, delta: null };
  const delta = holder.delta;
  if (delta === null) return { readable: true, delta: null };
  const readable = typeof delta === 'object' && !Array.isArray(delta);
  return { readable, delta: readable ? (delta as Record<string, unknown>) : null };
}

/**
 * Whether a key list names exactly the loaded junction rows, each once, in any order (G3 #7): the same
 * multiset of keys. [1, 1] for rows 1 and 2 is not the loaded list - row 2 is missing.
 */
function namesLoadedRows(keys: string[], baselineMap: ReadonlyMap<string, BaselineRow>): boolean {
  if (keys.length !== baselineMap.size) return false;
  const sortedKeys = [...keys].sort();
  const loadedKeys = [...baselineMap.keys()].sort();
  return sortedKeys.every((key, index) => key === loadedKeys[index]);
}

/**
 * Composable for data loading and M2A handling in the expandable blocks extension
 *
 * Responsibilities:
 * - M2A relation resolution and structure analysis
 * - Allowed collection management
 * - Loading the baseline (junction rows) and applying the field value on top of it
 */
export function useM2AData(ctx: ExpandableBlocksContext) {
  // Destructure what we need from context
  const { isReloading, loadFailed, versionLocked, listTruncated } = ctx.state;
  const { setBaseline, rememberValue } = ctx.stateFns;
  const { api, props, stores: { relationsStore, fieldsStore, collectionsStore, notificationsStore }, helpers: { m2aHelper } } = ctx.deps;
  const { mergedOptions } = ctx.ui;
  const { relationInfo, relation, relationUnavailable, allowedCollections, allowedCollectionsForExisting, m2aStructure } = ctx.data;

  // Create API client instance
  const apiClient: IDirectusApiClient = createApiClient(api);
  const { notifyError, notifyWarning } = createNotificationHelpers(notificationsStore);

  // Computed property for allowed collections map
  const allowedCollectionsMap = computed(() => {
    const map: Record<string, any> = {};
    allowedCollections.value.forEach(col => {
      if (typeof col === 'string') {
        map[col] = { collection: col };
      } else if (col && col.collection) {
        map[col.collection] = col;
      }
    });
    return map;
  });

  /**
   * The collections a list of names may offer: only those the relation allows (native list-m2a never
   * offers others) - field options written before a schema change may still name a collection the
   * relation no longer allows (Codex-7 #6). None while the relation is unresolved (fail closed).
   */
  function offeredCollections(names: string[]): string[] {
    const currentRelation = relation.value;
    if (!currentRelation) return [];
    const offered = names.filter((name) => isAllowedCollection(currentRelation, name));
    if (offered.length < names.length) {
      logger.warn('Field options name collections the relation does not allow - not offered', {
        field: props.field,
        collections: names.filter((name) => !offered.includes(name)),
      });
    }
    return offered;
  }

  /** Collection names with their name, icon and singleton flag from the Directus collections store */
  function toCollectionInfos(collections: string[]): CollectionInfo[] {
    try {
      return collections.map((col) => {
        const collectionInfo = collectionsStore.getCollection(col);
        return {
          collection: col,
          name: collectionInfo?.name || col,
          icon: collectionInfo?.meta?.icon || 'box',
          singleton: collectionInfo?.meta?.singleton || false
        };
      });
    } catch (error) {
      logger.error('Error loading collection details:', error);
      return collections.map((col) => ({ collection: col, name: col, icon: 'box', singleton: false }));
    }
  }

  /**
   * Load allowed collections from various sources
   */
  async function loadAllowedCollections() {
    // Use merged options which already contains field store options
    const fieldOptions = mergedOptions.value || {};
    
    logger.debug('Looking for allowed collections:', {
      includeCollections: fieldOptions.includeCollections,
      allowedCollections: fieldOptions.allowedCollections,
      relationCollections: relation.value?.allowedCollections,
      currentField: props.field
    });
    
    // Determine allowed collections
    let collections: string[] = [];
    
    // Priority 1: includeCollections from field options (already includes field store settings)
    if (fieldOptions.includeCollections && Array.isArray(fieldOptions.includeCollections) && fieldOptions.includeCollections.length > 0) {
      collections = fieldOptions.includeCollections;
      logger.debug('Using includeCollections from options:', collections);
    }
    // Priority 2: allowedCollections from field options (legacy support)
    else if (fieldOptions.allowedCollections && Array.isArray(fieldOptions.allowedCollections) && fieldOptions.allowedCollections.length > 0) {
      collections = fieldOptions.allowedCollections;
      logger.debug('Using allowedCollections from options:', collections);
    }
    // Priority 3: the collections the M2A relation allows (resolved from the relations store)
    else if (relation.value?.allowedCollections.length) {
      collections = relation.value.allowedCollections;
      logger.debug('Using the allowed collections of the M2A relation:', collections);
    }
    collections = offeredCollections(collections);
    
    if (collections.length > 0) {
      allowedCollections.value = toCollectionInfos(collections);
      logger.debug('Loaded allowed collections:', allowedCollections.value);
    } else {
      logger.warn('No allowed collections found for field:', props.field);
      allowedCollections.value = [];
    }
  }

  /**
   * Load allowed collections for existing blocks (linking/duplicating)
   */
  async function loadAllowedCollectionsForExisting() {
    const fieldOptions = mergedOptions.value || {};
    
    // If allowedCollectionsForExisting is specified, use it
    if (fieldOptions.allowedCollectionsForExisting && Array.isArray(fieldOptions.allowedCollectionsForExisting) && fieldOptions.allowedCollectionsForExisting.length > 0) {
      allowedCollectionsForExisting.value = toCollectionInfos(offeredCollections(fieldOptions.allowedCollectionsForExisting));
    } else {
      // Fallback: use the same collections as allowedCollections (as documented in option note)
      allowedCollectionsForExisting.value = [...allowedCollections.value];
    }
  }

  /**
   * Primary key field of a block collection
   */
  function getItemPrimaryKeyField(collection: string): string {
    return fieldsStore.getPrimaryKeyFieldForCollection?.(collection)?.field ?? DEFAULT_PRIMARY_KEY_FIELD;
  }

  /**
   * Resolve the M2A relation (junction collection, foreign key, item/collection/sort fields)
   * from the relations store. Nothing is guessed: an unresolvable field stays read-only.
   */
  function loadRelationInfo() {
    relationInfo.value = relationsStore.getRelationsForField(props.collection, props.field)?.[0] ?? null;
    relation.value = resolveM2ARelation(relationsStore, fieldsStore, props.collection, props.field, collectionsStore);
    relationUnavailable.value = relation.value === null;

    if (!relation.value) {
      // Directus also hides the relation from roles that cannot read every allowed collection
      logger.error('M2A relation is not configured or not readable for this role', {
        collection: props.collection,
        field: props.field,
      });
    }
  }

  /**
   * Analyze M2A structure using helper
   */
  async function analyzeM2AStructure() {
    try {
      m2aStructure.value = await m2aHelper.analyzeM2AStructure(
        props.collection,
        props.field
      );
      logger.debug('M2A structure analyzed:', m2aStructure.value);
    } catch (error) {
      logger.warn('Failed to analyze M2A structure:', error);
      m2aStructure.value = null;
    }
  }

  /** Read access to a collection */
  function canReadCollection(collection: string): boolean {
    return ctx.permissions.canReadCollection(collection);
  }

  function changesContext(currentRelation: M2ARelationConfig): ChangesContext {
    return {
      relation: currentRelation,
      getItemPrimaryKeyField,
      canUpdateCollection: (collection: string) => ctx.permissions.canUpdateCollection(collection),
      getAutoFields: (collection: string) =>
        collectAutoFields(Array.isArray(fieldsStore.fields) ? fieldsStore.fields.filter((field: { collection: string }) => field.collection === collection) : []),
      getRelatedCollection: relatedCollectionResolver(relationsStore),
    };
  }

  /**
   * Junction rows of the current parent, i.e. the saved state of the field. The number of matching rows is
   * read with them (meta filter_count): a list the server cut at its QUERY_LIMIT_MAX throws (fail closed).
   */
  async function fetchBaselineRows(currentRelation: M2ARelationConfig): Promise<BaselineRow[]> {
    const readable = currentRelation.allowedCollections.filter(
      (collection) => canReadCollection(collection) && isCollectionActive(collectionsStore.getCollection(collection)),
    );
    const response = await apiClient.searchItems(currentRelation.junctionCollection, {
      fields: buildJunctionQueryFields(currentRelation, readable),
      filter: { [currentRelation.foreignKeyField]: { _eq: props.primaryKey } },
      sort: [currentRelation.sortField ?? currentRelation.junctionPrimaryKeyField, currentRelation.junctionPrimaryKeyField],
      limit: -1,
    });
    const records = Array.isArray(response.data) ? response.data : [];
    const matching = Number(response.meta?.filter_count);
    if (Number.isFinite(matching) && matching > records.length) {
      logger.warn('The server returned fewer blocks than the field holds - locking the blocks', {
        field: props.field,
        loaded: records.length,
        matching,
      });
      throw new TruncatedListError(records.length, matching);
    }
    return records.map((record: Record<string, unknown>) => toInternalRow(record, currentRelation, getItemPrimaryKeyField));
  }

  /**
   * Display data for existing items that a staged value links (one request per collection)
   * @returns Row ids of the links whose item was loaded
   */
  async function hydrateLinkedItems(applied: AppliedValue, currentRelation: M2ARelationConfig): Promise<Set<string>> {
    const loaded = new Set<string>();
    const byCollection = new Map<string, PendingLink[]>();
    for (const link of applied.pendingLinks) {
      byCollection.set(link.collection, [...(byCollection.get(link.collection) ?? []), link]);
    }

    for (const [collection, links] of byCollection) {
      // Never an item outside the relation (Codex-6 #1: applyM2AValue links none), nor one of an inactive
      // collection: requests naming it fail (Directus 12 license)
      if (!isAllowedCollection(currentRelation, collection)) continue;
      if (!canReadCollection(collection) || !isCollectionActive(collectionsStore.getCollection(collection))) continue;
      const pkField = getItemPrimaryKeyField(collection);
      const response = await apiClient.searchItems(collection, {
        fields: ['*'],
        filter: { [pkField]: { _in: links.map((link) => link.key) } },
        limit: -1,
      });
      const found = new Map(
        (Array.isArray(response.data) ? response.data : []).map((item: ItemRecord) => [String(item[pkField]), item]),
      );

      for (const link of links) {
        // Row ids of retargeted persisted rows are junction keys as strings
        const row = applied.rows.find((entry) => String(entry.id) === String(link.rowId));
        // A missing key names no item (not even one whose key is the string "null")
        const itemKey = keyString(link.key);
        const item = itemKey === null ? undefined : found.get(itemKey);
        if (!row || !item) continue;
        // Staged edits of the linked item win over the loaded values
        row.item = { ...item, ...(row.item as ItemRecord) };
        applied.linkBaselines.set(String(link.rowId), deepClone(item));
        loaded.add(String(link.rowId));
      }
    }
    return loaded;
  }

  /** Whether the content version context belongs to this field's item (R50); unknown: no (fail closed) */
  function ownsVersionContext(): boolean {
    const owner = ctx.ui.versionItem?.value;
    if (!owner || owner.collection !== props.collection) return false;
    return owner.primaryKey === null || owner.primaryKey === String(props.primaryKey);
  }

  /**
   * The version being edited as Directus already hands it to the interface (R45): Directus 11.15+ passes the
   * version record it loaded - delta included - to the interfaces of the item form, Directus 12 also one not
   * saved yet. Null when that is not the version of this field's item (a nested form, Directus 11.11 - 11.14)
   * or carries no readable delta: then the API is asked.
   */
  function versionFromProps(versionKey: string): VersionState | null {
    const version = props.version;
    if (!version || version.key !== versionKey) return null;
    if (version.id === UNSAVED_VERSION_ID) return { kind: 'unsaved' };
    const ofThisItem = version.collection === props.collection &&
      version.item !== null && version.item !== undefined && String(version.item) === String(props.primaryKey);
    if (!ofThisItem) return null;
    const { readable, delta } = readDelta(version as Record<string, unknown>);
    return readable ? { kind: 'record', delta } : null;
  }

  /** The version record of this item, read from the API. Throws when it cannot be read. */
  async function versionFromApi(versionKey: string): Promise<VersionState> {
    try {
      const response = await api.get(VERSIONS_PATH, {
        params: {
          filter: {
            _and: [
              { collection: { _eq: props.collection } },
              { item: { _eq: String(props.primaryKey) } },
              { key: { _eq: versionKey } },
            ],
          },
          fields: ['delta'],
          limit: 1,
        },
      });
      const record: unknown = response?.data?.data?.[0];
      if (!record || typeof record !== 'object') return { kind: 'missing' };
      const { readable, delta } = readDelta(record as Record<string, unknown>);
      return readable ? { kind: 'record', delta } : { kind: 'missing' };
    } catch (error) {
      // Without the delta the list cannot be told apart from main's: showing main's blocks would let
      // the next edit overwrite a removal stored in the version. reload locks the list instead.
      logger.warn('Could not read the content version - locking the blocks', error);
      const status = (error as { response?: { status?: number } } | null)?.response?.status;
      // A role that may not read content versions gets the same answer on every load
      if (status === HTTP_FORBIDDEN) throw ambiguousKeyList('no read access to content versions');
      throw error;
    }
  }

  /** A key list whose meaning in the version is unknown: reload locks the list (fail closed) */
  function ambiguousKeyList(reason: string): VersionListLockError {
    logger.warn('The key list of the content version is ambiguous - locking the blocks', { field: props.field, reason });
    return new VersionListLockError(reason);
  }

  /**
   * A bare list of junction keys is ambiguous inside a version: Directus hands the interface main's
   * keys - possibly cut at the query limit - when the version does not touch this field, while
   * expandable-blocks before 1.4.0 stored the remaining keys in the version when blocks were removed
   * from the end of the list. Only the version's own delta tells them apart (R44, R45):
   * - a version not saved yet, or a version record whose delta does not store this field: main's list
   *   (the blocks as loaded);
   * - a delta storing exactly this list: the complete list, "these blocks and no others";
   * - a nested field (the version belongs to another item, R50), no version record of this item, a delta
   *   that cannot be read or one storing another value: unknown - throws, the list is locked.
   * The delta comes from the version Directus hands to the interface, else from the API.
   */
  async function versionKeyList(
    value: unknown,
    baselineMap: ReadonlyMap<string, BaselineRow>,
    currentRelation: M2ARelationConfig,
  ): Promise<unknown> {
    const versionKey = ctx.ui.versionKey?.value;
    if (!versionKey || !isKeyList(value)) return value;

    const keys = value.map(String);
    if (namesLoadedRows(keys, baselineMap)) return value;
    // A nested field: its changes sit in the version of the item it is shown in - a version record of its
    // own item with the same key says nothing about them (R50)
    if (!ownsVersionContext()) throw ambiguousKeyList('a nested field: the version belongs to another item');

    const version = versionFromProps(versionKey) ?? (await versionFromApi(versionKey));
    if (version.kind === 'unsaved') return value;
    if (version.kind === 'missing') throw ambiguousKeyList('no readable version record of this item');
    if (!version.delta || !(props.field in version.delta)) return value;

    const stored = version.delta[props.field];
    if (isKeyList(stored) && stored.length === keys.length && stored.every((key, index) => String(key) === keys[index])) {
      return legacyArrayToChanges(value, baselineMap, changesContext(currentRelation));
    }
    throw ambiguousKeyList('the version stores another value for this field');
  }

  /**
   * Whether the content version decides how this field value is shown: a key list that does not name exactly
   * the loaded rows is read through the version (see versionKeyList - R44, R45, R50). Every other value - a
   * change set, a full array of an older release, a key list of the loaded rows - is shown the same in every
   * version (R54).
   */
  function readsVersion(value: unknown): boolean {
    return isKeyList(value) && !namesLoadedRows(value.map(String), ctx.state.baseline.value);
  }

  let loadToken = 0;

  /**
   * Load the baseline from the API and show the field value applied on top of it. Used on mount
   * and for every external value change (save, discard, version switch, pasted raw value).
   * A newer reload discards the results of an older one. Nothing is written to the API.
   */
  async function reload(value: unknown): Promise<void> {
    const currentRelation = relation.value;
    if (!currentRelation) return;

    const token = ++loadToken;
    isReloading.value = true;
    // The value being loaded counts as seen: the form may hand over an equal value again meanwhile
    // (re-render), which must not start a second load. A different value still supersedes this one.
    rememberValue(value);

    try {
      const rows = isValidPrimaryKey(props.primaryKey) ? await fetchBaselineRows(currentRelation) : [];
      if (token !== loadToken) return;

      const baselineMap = new Map(rows.map((row) => [String(row.id), row]));
      const effectiveValue = await versionKeyList(value, baselineMap, currentRelation);
      if (token !== loadToken) return;

      const applied = applyM2AValue(baselineMap, effectiveValue, changesContext(currentRelation));
      const loadedLinks = await hydrateLinkedItems(applied, currentRelation);
      if (token !== loadToken) return;
      // Links whose item could not be loaded: staged objects are kept as they are, and what each of
      // these links points to stays unclear
      stageUnloadedLinksAsCreates(applied, loadedLinks, baselineMap);
      // The same new blocks as shown keep their ids, so an expanded editor stays open (G3 fix 2 #9)
      keepNewRowIds(applied, ctx.state.items.value, baselineMap);

      setBaseline(rows, applied, value);
      loadFailed.value = false;
      if (versionLocked) versionLocked.value = false;
      if (listTruncated) listTruncated.value = false;
    } catch (error) {
      // A superseded load reports nothing: a newer one decides what is shown and whether it failed (G3 #8)
      if (token !== loadToken) {
        logger.debug('A superseded load of the blocks failed - ignored', { error });
        return;
      }
      logger.error('Failed to load blocks', error);
      // The list would show a stale state: lock editing instead of emitting it over the field value
      loadFailed.value = true;
      // A key list the version cannot explain, or a list the server cuts, stays so on every load: no reload
      // advice (Fix round 1 #2, final review #2)
      const lockedByVersion = error instanceof VersionListLockError;
      const truncated = error instanceof TruncatedListError;
      if (versionLocked) versionLocked.value = lockedByVersion;
      if (listTruncated) listTruncated.value = truncated;
      if (lockedByVersion) notifyWarning(VERSION_LOCK_TITLE, VERSION_LOCK_TEXT);
      else if (truncated) notifyWarning(TRUNCATED_TITLE, TRUNCATED_LIST_TEXT);
      else notifyError(LOAD_FAILED_TITLE, LOAD_FAILED_TEXT);
    } finally {
      if (token === loadToken) isReloading.value = false;
    }
  }

  /**
   * Initialize M2A data loading
   */
  async function initialize(): Promise<void> {
    try {
      // Resolve the junction configuration first; everything below depends on it
      loadRelationInfo();
      if (!relation.value) return;

      await analyzeM2AStructure();
      await loadAllowedCollections();
      await loadAllowedCollectionsForExisting();
      await reload(props.value);
    } catch (error) {
      logger.error('Error initializing M2A data:', error);
    }
  }

  return {
    // Data
    allowedCollectionsMap,

    // Loading
    reload,
    readsVersion,
    getItemPrimaryKeyField,

    // M2A Structure
    analyzeM2AStructure,
    loadAllowedCollections,
    loadAllowedCollectionsForExisting,
    loadRelationInfo,

    // Initialize
    initialize
  };
}
