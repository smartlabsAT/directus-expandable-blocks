import { logger } from '../utils/logger-wrapper';
import { AUDIT_FIELDS, extractItemTitle, getActualItemId, getActualItem, getItemCollection } from '../utils/helpers';
import { DEFAULT_PRIMARY_KEY_FIELD, isGeneratedKeyField, resolveM2ARelation } from '../utils/m2a-relation';
import { isExistingLink, isItemObject, isValidCollection } from '../utils/validation';
import { canReadField, withWriteAccess } from '../utils/field-permissions';
import { DEFAULT_M2A_ROW_FIELDS, isChangesObject, nestedM2ARows, type M2ARowFields } from '../utils/m2a-changes';
import { resolvePrimaryKeyField } from '../utils/primary-key';
import type { JunctionRecord, ItemRecord } from '../types';
import type { ExpandableBlocksContext } from '../types/composable-context';

/**
 * Composable for UI helper functions in the expandable blocks extension
 * 
 * Responsibilities:
 * - Collection name and icon retrieval
 * - Field filtering and display
 * - Status field handling
 * - Nested M2A detection
 * - Field name formatting
 */
export function useUIHelpers(ctx: ExpandableBlocksContext) {
  // Destructure what we need from context
  const { stores: { fieldsStore, collectionsStore } } = ctx.deps;
  const { mergedOptions, availableStatuses } = ctx.ui;
  const { m2aStructure } = ctx.data;
  
  // Note: These are kept for backward compatibility
  // They just re-export the helper functions

  // Collection helpers
  function getCollectionName(item: JunctionRecord): string {
    if (!item || typeof item !== 'object') return 'Unknown';
    
    const collection = getItemCollection(item);
    if (!collection) return 'Unknown';
    const collectionInfo = collectionsStore.getCollection(collection);
    return collectionInfo?.name || collection;
  }

  function getCollectionIcon(item: JunctionRecord): string | null {
    if (!item || typeof item !== 'object') return null;
    
    const collection = getItemCollection(item);
    if (!collection) return null;
    const collectionInfo = collectionsStore.getCollection(collection);
    return collectionInfo?.meta?.icon || null;
  }

  // Field helpers
  function getFieldsForItem(item: JunctionRecord): any[] {
    if (!item || typeof item !== 'object') {
      logger.warn('Invalid item passed to getFieldsForItem:', item);
      return [];
    }
    
    const actualItem = getActualItem(item);
    const collection = item.collection || (actualItem as any)?.collection;
    
    if (!isValidCollection(collection)) {
      logger.warn('No valid collection found for item:', { item, collection });
      return [];
    }
    
    // Field permissions as the app applies them to forms: a block whose item will be created
    // follows the create permission, an existing (also a linked) item the update permission
    const willBeCreated = ctx.stateFns.isNewItem(item) && !isExistingLink(item.id);
    const permissions = ctx.permissions?.getFieldPermissions?.(collection, willBeCreated);
    const primaryKeyField = ctx.deps.getItemPrimaryKeyField?.(collection) ?? DEFAULT_PRIMARY_KEY_FIELD;

    const shown = fieldsStore.getFieldsForCollection(collection)
      .filter((field: any) => {
        if (field.meta?.hidden || field.meta?.readonly) return false;
        // The primary key is hidden by the schema, never by its name: only a generated key; a manual key is
        // shown (editable for an item that will be created, read-only otherwise - see BlockItem)
        if (field.field === primaryKeyField || field.schema?.is_primary_key) {
          if (isGeneratedKeyField(field)) return false;
        } else if (AUDIT_FIELDS.includes(field.field)) return false;
        if (field.field === 'status') return false; // Status is shown in block header
        if (!field.meta?.interface) return false;
        if (!canReadField(permissions, field.field)) return false;
        
        if (mergedOptions.value?.showFieldsFilter && mergedOptions.value?.showFieldsFilter.length > 0) {
          return mergedOptions.value?.showFieldsFilter.includes(field.field);
        }
        
        return true;
      });

    // The form renders a field inside a group only through that group: fields of a group that is
    // not shown (hidden, filtered out, missing) are never rendered and could not be filled in
    const shownByName = new Map(shown.map((field: any) => [field.field, field]));
    const isRendered = (field: any, visited: Set<string> = new Set()): boolean => {
      const group = field.meta?.group;
      if (!group) return true;
      const parent = shownByName.get(group);
      if (!parent || visited.has(group)) return false;
      visited.add(group);
      return isRendered(parent, visited);
    };

    return shown
      .filter((field: any) => isRendered(field))
      .map((field: any) => withWriteAccess(field, permissions));
  }

  // Status helpers
  function hasStatusField(item: JunctionRecord): boolean {
    const actualItem = getActualItem(item);
    const collection = item.collection || (actualItem as any).collection;
    
    if (!isValidCollection(collection)) return false;
    
    const fields = fieldsStore.getFieldsForCollection(collection);
    return fields.some((field: any) => field.field === 'status');
  }

  function getItemStatus(item: JunctionRecord): string {
    const actualItem = getActualItem(item);
    // Handle null/deleted items
    if (!actualItem || actualItem === null) {
      return 'deleted';  // or 'unknown' or whatever makes sense
    }
    // Handle items that are just IDs
    if (typeof actualItem === 'string' || typeof actualItem === 'number') {
      return 'draft';  // Default status for items without data
    }
    const status = (actualItem as ItemRecord).status;
    if (status) return status;
    // A new block starts without values: show the status the database will apply
    const collection = getItemCollection(item);
    const fieldDefault = collection ? fieldsStore.getField?.(collection, 'status')?.schema?.default_value : undefined;
    return typeof fieldDefault === 'string' && fieldDefault ? fieldDefault : 'draft';
  }

  function getStatusLabel(status: string): string {
    const statusConfig = availableStatuses.find(s => s.value === status);
    return statusConfig?.label || status;
  }

  // Nested M2A helpers
  function hasNestedM2A(item: JunctionRecord): boolean {
    // Handle null/deleted items
    if (!item || !item.item || item.item === null || typeof item.item !== 'object') return false;
    if (!m2aStructure.value?.nestedM2AFields) return false;
    
    const collection = item.collection;
    return !!m2aStructure.value?.nestedM2AFields?.[collection];
  }

  function getM2AFields(item: JunctionRecord): Record<string, any> {
    // Handle null/deleted items
    if (!item || !item.item || item.item === null || typeof item.item !== 'object') return {};
    
    const m2aFields: Record<string, any> = {};
    // Only a block that will be created holds its whole nested lists in change sets (staged copies, R38)
    const willBeCreated = ctx.stateFns.isNewItem(item) && !isExistingLink(item.id);
    
    for (const [key, value] of Object.entries(item.item)) {
      // Lists of M2A rows, also the change sets of a staged copy (R38)
      const rows = previewRows(item.collection, key, value, willBeCreated);
      if (rows) m2aFields[key] = rows;
    }
    
    return m2aFields;
  }

  /** Junction field names of an M2A field (relations store); Directus' default names when it is not resolved */
  function m2aRowFields(collection: string, field: string): M2ARowFields {
    const relationsStore = ctx.deps.stores.relationsStore;
    if (typeof relationsStore?.getRelationsForField !== 'function') return DEFAULT_M2A_ROW_FIELDS;
    const relation = resolveM2ARelation(relationsStore, fieldsStore, collection, field);
    return relation ? { collectionField: relation.collectionField, itemField: relation.junctionField } : DEFAULT_M2A_ROW_FIELDS;
  }

  /**
   * The nested M2A rows of a value as the nested-block preview shows them: the item's collection and the
   * item under Directus' default names - also for junction fields named otherwise (G2 round 3 #10) - and
   * the nested M2A lists of the item resolved the same way. Null when the value holds no M2A rows.
   */
  function previewRows(collection: string, field: string, value: unknown, willBeCreated: boolean): Record<string, unknown>[] | null {
    // Only lists and change sets can hold M2A rows: other values need no relation lookup
    if (!Array.isArray(value) && !isChangesObject(value)) return null;
    const fields = m2aRowFields(collection, field);
    const rows = nestedM2ARows(value, willBeCreated, fields);
    if (!rows) return null;
    return rows.map((row) => {
      const rowCollection = row[fields.collectionField];
      const rowItem = row[fields.itemField];
      if (typeof rowCollection !== 'string' || !isItemObject(rowItem) || Array.isArray(rowItem)) return { ...row, collection: rowCollection, item: rowItem };
      const shownItem: Record<string, unknown> = { ...rowItem };
      for (const [key, nested] of Object.entries(rowItem)) {
        const nestedRows = previewRows(rowCollection, key, nested, willBeCreated);
        if (nestedRows) shownItem[key] = nestedRows;
      }
      return { ...row, collection: rowCollection, item: shownItem };
    });
  }

  /** The row references an item that no longer exists (see utils/collection-access) */
  function isDeletedItem(item: JunctionRecord): boolean {
    return ctx.permissions ? ctx.permissions.isDeletedItem(item) : !!item && item.item === null;
  }

  /** The row references an item this user cannot see; it is shown like a block without read access */
  function isRestrictedItem(item: JunctionRecord): boolean {
    return ctx.permissions ? ctx.permissions.isRestrictedItem(item) : false;
  }

  // Formatting helpers
  function formatFieldName(name: string): string {
    return name
      .replace(/_/g, ' ')
      .replace(/\b\w/g, l => l.toUpperCase());
  }

  /** Key of the item a block shows, by the primary key field of its collection (the block header's ID) */
  function getShownItemId(item: JunctionRecord): string | number {
    return getActualItemId(item, resolvePrimaryKeyField(fieldsStore, item?.collection));
  }

  return {
    // Item helpers (directly from utils/helpers)
    getActualItemId: getShownItemId,
    getItemTitle: extractItemTitle,
    
    // Collection helpers
    getCollectionName,
    getCollectionIcon,
    getFieldsForItem,
    
    // Status helpers
    hasStatusField,
    getItemStatus,
    getStatusLabel,
    
    // Nested M2A helpers
    hasNestedM2A,
    getM2AFields,
    
    // Item state helpers
    isDeletedItem,
    isRestrictedItem,
    
    // Formatting
    formatFieldName
  };
}