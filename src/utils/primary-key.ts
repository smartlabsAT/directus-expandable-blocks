import { DEFAULT_PRIMARY_KEY_FIELD } from './m2a-relation';

/** Minimal slice of the Directus fields store needed to resolve a primary key. */
export interface PrimaryKeyFieldsStore {
  getPrimaryKeyFieldForCollection?(collection: string): { field: string } | null | undefined;
}

/**
 * Name of a collection's primary key field. Falls back to `id` when the collection is unknown
 * or the fields store is unavailable.
 */
export function resolvePrimaryKeyField(
  fieldsStore: PrimaryKeyFieldsStore | null | undefined,
  collection: string | null | undefined
): string {
  if (!collection) return DEFAULT_PRIMARY_KEY_FIELD;
  return fieldsStore?.getPrimaryKeyFieldForCollection?.(collection)?.field ?? DEFAULT_PRIMARY_KEY_FIELD;
}
