import { computed } from 'vue';
import { logger } from '../utils/logger-wrapper';
import { isValidPrimaryKey } from '../utils/validation';
import { deepClone } from '../utils/helpers';
import { createApiClient } from '../services/api-client';
import { createNotificationHelpers } from '../utils/notifications';
import { resolveM2ARelation, toInternalRow, buildJunctionQueryFields, DEFAULT_PRIMARY_KEY_FIELD, type M2ARelationConfig } from '../utils/m2a-relation';
import { applyM2AValue, legacyArrayToChanges, type AppliedValue, type PendingLink } from '../utils/m2a-changes';
import { isCollectionActive } from '../utils/collection-access';
import type { IDirectusApiClient } from '../services/api-client.types';
import type { BaselineRow, ItemRecord, PrimaryKey } from '../types';
import type { ExpandableBlocksContext } from '../types/composable-context';

/** Directus endpoint of content versions */
const VERSIONS_PATH = '/versions';

/** A plain list of junction keys, as Directus loads an o2m field and older releases stored it */
function isKeyList(value: unknown): value is PrimaryKey[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string' || typeof entry === 'number');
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
  const { isReloading, loadFailed } = ctx.state;
  const { setBaseline } = ctx.stateFns;
  const { api, props, stores: { relationsStore, fieldsStore, collectionsStore, notificationsStore }, helpers: { m2aHelper } } = ctx.deps;
  const { mergedOptions } = ctx.ui;
  const { relationInfo, relation, relationUnavailable, allowedCollections, allowedCollectionsForExisting, m2aStructure } = ctx.data;

  // Create API client instance
  const apiClient: IDirectusApiClient = createApiClient(api);
  const { notifyError } = createNotificationHelpers(notificationsStore);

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
   * Load allowed collections from various sources
   */
  async function loadAllowedCollections() {
    // Use merged options which already contains field store options
    const fieldOptions = mergedOptions.value || {};
    
    // First, always try to get the M2A configured collections
    const relations = relationsStore.getRelationsForField(props.collection, props.field);
    const junctionRelations = relations?.find((r: any) => r.meta?.junction_field === props.field);
    const m2aRelatedCollection = junctionRelations?.related_collection;
    
    logger.debug('Looking for allowed collections:', {
      fieldOptions,
      hasIncludeCollections: !!fieldOptions.includeCollections,
      includeCollections: fieldOptions.includeCollections,
      hasAllowedCollections: !!fieldOptions.allowedCollections,
      allowedCollections: fieldOptions.allowedCollections,
      m2aRelatedCollection,
      junctionField: junctionRelations?.meta?.junction_field,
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
    // Priority 3: Extract from relation config if it's an M2A relationship
    else if (m2aRelatedCollection) {
      // Look for the relation's collection whitelist
      const field = fieldsStore.getField(props.collection, props.field);
      const meta = field?.meta;
      
      logger.debug('M2A Field meta:', {
        field: props.field,
        meta,
        specialOptions: meta?.special,
        optionsString: meta?.options
      });
      
      // For M2A relations, get the collections from the one_allowed_collections field
      const relatedRelations = relationsStore.getRelations();
      const m2aConfig = relatedRelations.find((r: any) => 
        r.collection === junctionRelations?.collection && 
        r.field === 'collection' &&
        r.schema?.table === junctionRelations?.collection
      );
      
      if (m2aConfig?.meta?.one_allowed_collections) {
        collections = m2aConfig.meta.one_allowed_collections;
        logger.debug('Found collections from M2A config:', collections);
      } else {
        // Fallback: try to parse from the interface options
        if (meta?.options && typeof meta.options === 'object') {
          const interfaceOptions = meta.options as any;
          if (interfaceOptions.allowedCollections) {
            collections = interfaceOptions.allowedCollections;
            logger.debug('Found collections from interface options:', collections);
          }
        }
      }
    }
    
    // Priority 4: If still no collections, check the field's special array
    if (collections.length === 0) {
      const field = fieldsStore.getField(props.collection, props.field);
      if (field?.meta?.special && Array.isArray(field.meta.special)) {
        // Look for m2a special type with collections
        const m2aSpecial = field.meta.special.find((s: string) => s.startsWith('m2a'));
        if (m2aSpecial) {
          logger.debug('Found m2a special type:', m2aSpecial);
        }
      }
    }
    
    // Map collections to proper format using Directus stores instead of API
    if (collections.length > 0) {
      try {
        const mappedCollections = collections.map((col: string) => {
          // Get collection info directly from Directus store
          const collectionInfo = collectionsStore.getCollection(col);
          
          return {
            collection: col,
            name: collectionInfo?.name || col,
            icon: collectionInfo?.meta?.icon || 'box',
            singleton: collectionInfo?.meta?.singleton || false
          };
        });
        
        allowedCollections.value = mappedCollections;
        logger.debug('Loaded allowed collections:', mappedCollections);
      } catch (error) {
        logger.error('Error loading collection details:', error);
        allowedCollections.value = collections.map(col => ({
          collection: col,
          name: col,
          icon: 'box',
          singleton: false
        }));
      }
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
      const collections = fieldOptions.allowedCollectionsForExisting;
      
      try {
        const mappedCollections = collections.map((col: string) => {
          // Get collection info directly from Directus store
          const collectionInfo = collectionsStore.getCollection(col);
          
          return {
            collection: col,
            name: collectionInfo?.name || col,
            icon: collectionInfo?.meta?.icon || 'box',
            singleton: collectionInfo?.meta?.singleton || false
          };
        });
        
        allowedCollectionsForExisting.value = mappedCollections;
      } catch (error) {
        logger.error('Error loading collection details for existing:', error);
        allowedCollectionsForExisting.value = collections.map(col => ({
          collection: col,
          name: col,
          icon: 'box',
          singleton: false
        }));
      }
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
    relation.value = resolveM2ARelation(relationsStore, fieldsStore, props.collection, props.field);
    relationUnavailable.value = relation.value === null;

    if (!relation.value) {
      logger.error('Field is not a resolvable M2A relation', { collection: props.collection, field: props.field });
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

  /** Read access to a collection (permissions are optional in tests and older stores) */
  function canReadCollection(collection: string): boolean {
    return ctx.permissions?.canReadCollection(collection) ?? true;
  }

  function changesContext(currentRelation: M2ARelationConfig) {
    return {
      relation: currentRelation,
      getItemPrimaryKeyField,
      canUpdateCollection: (collection: string) => ctx.permissions?.canUpdateCollection(collection) ?? true,
    };
  }

  /** Junction rows of the current parent, i.e. the saved state of the field */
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
    return records.map((record: Record<string, unknown>) => toInternalRow(record, currentRelation, getItemPrimaryKeyField));
  }

  /** Display data for existing items that a staged value links (one request per collection) */
  async function hydrateLinkedItems(applied: AppliedValue): Promise<void> {
    const byCollection = new Map<string, PendingLink[]>();
    for (const link of applied.pendingLinks) {
      byCollection.set(link.collection, [...(byCollection.get(link.collection) ?? []), link]);
    }

    for (const [collection, links] of byCollection) {
      if (!canReadCollection(collection)) continue;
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
        const row = applied.rows.find((entry) => entry.id === link.rowId);
        const item = found.get(String(link.key));
        if (!row || !item) continue;
        // Staged edits of the linked item win over the loaded values
        row.item = { ...item, ...(row.item as ItemRecord) };
        applied.linkBaselines.set(String(link.rowId), deepClone(item));
      }
    }
  }

  /**
   * A bare list of junction keys is ambiguous inside a version: Directus hands the interface main's
   * keys - possibly cut at the query limit - when the version does not touch this field, while
   * expandable-blocks <= 1.4.0 stored the remaining keys in the version when blocks were removed
   * from the end of the list. Only the version's own delta tells them apart: when it stores exactly
   * this list for the field, the list is complete and means "these blocks and no others".
   */
  async function versionKeyList(
    value: unknown,
    baselineMap: ReadonlyMap<string, BaselineRow>,
    currentRelation: M2ARelationConfig,
  ): Promise<unknown> {
    const versionKey = ctx.ui.versionKey?.value;
    if (!versionKey || !isKeyList(value)) return value;

    const keys = value.map(String);
    if (keys.length === baselineMap.size && keys.every((key) => baselineMap.has(key))) return value;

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
      const stored = response?.data?.data?.[0]?.delta?.[props.field];
      if (isKeyList(stored) && stored.length === keys.length && stored.every((key, index) => String(key) === keys[index])) {
        return legacyArrayToChanges(value, baselineMap, changesContext(currentRelation));
      }
    } catch (error) {
      logger.warn('Could not read the content version - showing the blocks as loaded', error);
    }
    return value;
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

    try {
      const rows = isValidPrimaryKey(props.primaryKey) ? await fetchBaselineRows(currentRelation) : [];
      if (token !== loadToken) return;

      const baselineMap = new Map(rows.map((row) => [String(row.id), row]));
      const effectiveValue = await versionKeyList(value, baselineMap, currentRelation);
      if (token !== loadToken) return;

      const applied = applyM2AValue(baselineMap, effectiveValue, changesContext(currentRelation));
      await hydrateLinkedItems(applied);
      if (token !== loadToken) return;

      setBaseline(rows, applied, value);
      loadFailed.value = false;
    } catch (error) {
      logger.error('Failed to load blocks', error);
      // The list would show a stale state: lock editing instead of emitting it over the field value
      if (token === loadToken) loadFailed.value = true;
      notifyError('Blocks could not be loaded', 'Reload the page. Nothing was changed.');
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
