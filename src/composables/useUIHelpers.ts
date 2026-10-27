import { logger } from '../utils/logger-wrapper';
import { extractItemTitle, getActualItemId, getActualItem, getItemCollection, METADATA_FIELDS } from '../utils/helpers';
import { isExistingLink, isTemporaryId, isValidCollection } from '../utils/validation';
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
    const willBeCreated = isTemporaryId(item.id) && !isExistingLink(item.id);
    const permissions = ctx.permissions?.getFieldPermissions?.(collection, willBeCreated);

    const shown = fieldsStore.getFieldsForCollection(collection)
      .filter((field: any) => {
        if (field.meta?.hidden || field.meta?.readonly) return false;
        if (METADATA_FIELDS.includes(field.field)) return false;
        if (field.field === 'status') return false; // Status is shown in block header
        if (!field.meta?.interface) return false;
        if (permissions?.readable && !permissions.readable.includes(field.field)) return false;
        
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
      .map((field: any) =>
        permissions?.writable && !permissions.writable.includes(field.field)
          ? { ...field, meta: { ...field.meta, readonly: true } }
          : field
      );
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
    
    for (const [key, value] of Object.entries(item.item)) {
      if (Array.isArray(value) && value.length > 0 && value[0]?.collection && value[0]?.item) {
        m2aFields[key] = value;
      }
    }
    
    return m2aFields;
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

  return {
    // Item helpers (directly from utils/helpers)
    getActualItemId,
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