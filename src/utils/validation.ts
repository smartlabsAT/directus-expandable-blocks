/**
 * Validation utilities for the expandable blocks extension
 * 
 * This module provides common validation functions to reduce code duplication
 * across composables and ensure consistent validation logic.
 */

/**
 * Key Directus 11 and 12 use for an item that does not exist yet: the native item page of a new item
 * passes it to its form, and native list interfaces stage it as the parent of a linked item (select(),
 * use-relation-multiple 393-426); the API replaces it with the new item's key (payload.ts 952-997).
 * Not the id of a content version that is not saved yet (UNSAVED_VERSION_ID in content-version.ts), which is
 * also "+" but names a version record, not an item.
 */
export const NEW_ITEM_KEY = '+';

/**
 * Check if a primary key is valid for operations
 * @param primaryKey - The primary key to validate
 * @returns false only for an item that is not saved yet: no key, '+' (the only marker Directus uses) or ''
 *   (no key at all - never a path segment); 0 and a manual key such as 'new' are keys (G4 #3, G4 fix 2 #8)
 */
export function isValidPrimaryKey(primaryKey: string | number | undefined): boolean {
  return primaryKey !== undefined && primaryKey !== null && primaryKey !== '' && primaryKey !== NEW_ITEM_KEY;
}

/**
 * Check if an item is an object (not just an ID)
 * @param item - The item to check
 * @returns true if item is an object, false if it's null or a primitive
 */
export function isItemObject(item: any): item is Record<string, any> {
  return typeof item === 'object' && item !== null;
}

/**
 * Check if a value is not null and not undefined
 * @param value - The value to check
 * @returns true if value is neither null nor undefined
 */
export function isNotNullish<T>(value: T | null | undefined): value is T {
  return value !== null && value !== undefined;
}

/**
 * Check if an ID represents a new/temporary item
 * @param id - The ID to check
 * @returns true if the ID represents a new item
 */
export function isTemporaryId(id: string | number | undefined): boolean {
  // A missing id is no saved row; 0 is a key - a generated temporary id is a prefixed string (G4 fix 2 #9)
  if (id === undefined || id === null || id === '') return true;
  const idStr = String(id);
  return idStr.startsWith('temp_') || idStr.startsWith('idx_') || idStr.startsWith('new_') || idStr.startsWith('dup_') || idStr.startsWith('existing_');
}

/**
 * Check if an ID represents a linked existing item (not a truly new item)
 * @param id - The ID to check
 * @returns true if the ID was created by addExistingItems (existing_ prefix)
 */
export function isExistingLink(id: string | number | undefined): boolean {
  if (!id) return false;
  return String(id).startsWith('existing_');
}

/**
 * Validate that a collection name is provided
 * @param collection - The collection name to validate
 * @returns true if collection name is valid
 */
export function isValidCollection(collection: string | undefined): collection is string {
  return typeof collection === 'string' && collection.length > 0;
}

/**
 * Check if a field configuration is valid for M2A relationships
 * @param field - The field configuration to validate
 * @returns true if field has required M2A properties
 */
export function isValidM2AField(field: any): boolean {
  return (
    field &&
    typeof field === 'object' &&
    typeof field.field === 'string' &&
    field.field.length > 0
  );
}