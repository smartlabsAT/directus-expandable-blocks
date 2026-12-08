/**
 * Resolves the junction configuration of an M2A alias field.
 *
 * Mirrors the native `useRelationM2A` composable: `getRelationsForField(parent, field)` returns the
 * o2m relation (junction -> parent, `meta.one_field === field`) followed by the a2o relation
 * (junction -> block items). Every name is read from these relations; nothing is guessed from the
 * parent collection or field name.
 */
import { isItemObject } from './validation';
import type { BaselineRow, PrimaryKey } from '../types';

export type DeselectAction = 'nullify' | 'delete';

export interface M2ARelationConfig {
  /** Junction collection storing one row per block */
  junctionCollection: string;
  /** Primary key field of the junction collection */
  junctionPrimaryKeyField: string;
  /** Junction field referencing the parent item */
  foreignKeyField: string;
  /** Junction field referencing the block item (a2o) */
  junctionField: string;
  /** Junction field storing the block's collection name */
  collectionField: string;
  /** Junction sort field, null for unsorted relations */
  sortField: string | null;
  /** Collections blocks may come from */
  allowedCollections: string[];
  /** What the API does with junction rows removed from the field */
  deselectAction: DeselectAction;
}

interface RelationLike {
  collection: string;
  field: string;
  related_collection: string | null;
  meta?: {
    one_field?: string | null;
    junction_field?: string | null;
    sort_field?: string | null;
    one_collection_field?: string | null;
    one_allowed_collections?: string[] | null;
    one_deselect_action?: string | null;
  } | null;
}

export interface RelationsStoreLike {
  getRelationsForField(collection: string, field: string): RelationLike[] | undefined;
}

export interface PrimaryKeyFieldsStoreLike {
  getPrimaryKeyFieldForCollection?(collection: string): { field: string } | null | undefined;
}

export interface CollectionsStoreLike {
  getCollection?(collection: string): { meta?: { singleton?: boolean | null } | null } | null | undefined;
}

/** Primary key field name Directus uses when a collection does not report one */
export const DEFAULT_PRIMARY_KEY_FIELD = 'id';

/**
 * Key Directus uses for an item that does not exist yet: the native item page of a new item passes it
 * to its form, and native list interfaces stage it as the parent of a linked item (select(),
 * use-relation-multiple 393-426); the API replaces it with the new item's key (payload.ts 952-997)
 */
export const NEW_ITEM_KEY = '+';

/** Special of a primary key the API generates as a uuid */
const UUID_SPECIAL = 'uuid';

/** The parts of a field that tell whether its key is generated */
export interface KeyFieldLike {
  schema?: { has_auto_increment?: boolean | null } | null;
  meta?: { special?: string[] | null } | null;
}

/**
 * Whether a primary key field is generated (auto-increment, or the uuid special) - the test of native
 * clearPrimaryKey (use-item 423-427) and of the native form, which locks such keys. A field without
 * schema information counts as generated.
 */
export function isGeneratedKeyField(field: KeyFieldLike | undefined): boolean {
  if (!field?.schema) return true;
  return !!field.schema.has_auto_increment || !!field.meta?.special?.includes(UUID_SPECIAL);
}

export function resolveM2ARelation(
  relationsStore: RelationsStoreLike,
  fieldsStore: PrimaryKeyFieldsStoreLike,
  collection: string,
  field: string,
  collectionsStore?: CollectionsStoreLike,
): M2ARelationConfig | null {
  const relations = relationsStore.getRelationsForField(collection, field) ?? [];

  const o2m = relations.find((relation) => relation.related_collection === collection && relation.meta?.one_field === field);
  const junctionField = o2m?.meta?.junction_field;
  if (!o2m || !junctionField) return null;

  const a2o = relations.find((relation) => relation.collection === o2m.collection && relation.field === junctionField);
  const collectionField = a2o?.meta?.one_collection_field;
  if (!a2o || !collectionField) return null;

  return {
    junctionCollection: o2m.collection,
    junctionPrimaryKeyField: fieldsStore.getPrimaryKeyFieldForCollection?.(o2m.collection)?.field ?? DEFAULT_PRIMARY_KEY_FIELD,
    foreignKeyField: o2m.field,
    junctionField,
    collectionField,
    sortField: o2m.meta?.sort_field ?? null,
    // Singleton collections are never block targets (native list-m2a filters them out, Codex-8 #2)
    allowedCollections: (a2o.meta?.one_allowed_collections ?? []).filter(
      (name) => collectionsStore?.getCollection?.(name)?.meta?.singleton !== true,
    ),
    deselectAction: o2m.meta?.one_deselect_action === 'delete' ? 'delete' : 'nullify',
  };
}

/**
 * Collection a relational field of an object points to, as the relations store tells it (mirrors
 * Directus' VersionsService.getRelatedCollection): the related collection of an m2o, the collection
 * an a2o names in the object's collection field, the many side of an o2m. Null for a field without a
 * relation and for an a2o whose collection the object does not name.
 */
export function relatedCollectionOf(
  relationsStore: RelationsStoreLike,
  collection: string,
  field: string,
  object: Record<string, unknown>,
): string | null {
  const relations = relationsStore.getRelationsForField(collection, field) ?? [];
  const own = relations.find((relation) => relation.collection === collection && relation.field === field);
  if (own) {
    if (own.related_collection) return own.related_collection;
    const collectionField = own.meta?.one_collection_field;
    const named = collectionField ? object[collectionField] : undefined;
    return typeof named === 'string' ? named : null;
  }
  const o2m = relations.find((relation) => relation.related_collection === collection && relation.meta?.one_field === field);
  return o2m?.collection ?? null;
}

/** relatedCollectionOf bound to a relations store; undefined for a store that cannot list relations */
export function relatedCollectionResolver(
  relationsStore: Partial<RelationsStoreLike> | null | undefined,
): ((collection: string, field: string, object: Record<string, unknown>) => string | null) | undefined {
  if (typeof relationsStore?.getRelationsForField !== 'function') return undefined;
  const store = relationsStore as RelationsStoreLike;
  return (collection, field, object) => relatedCollectionOf(store, collection, field, object);
}

/**
 * Converts a raw junction row from the API into the baseline row the extension works with.
 * A related item the user cannot read (or that was deleted) arrives as `null` or as a bare key.
 *
 * @param getItemPrimaryKeyField - Primary key field of a block collection
 */
export function toInternalRow(
  raw: Record<string, unknown>,
  relation: M2ARelationConfig,
  getItemPrimaryKeyField: (collection: string) => string = () => DEFAULT_PRIMARY_KEY_FIELD,
): BaselineRow {
  const collection = raw[relation.collectionField] as string;
  const related = raw[relation.junctionField];
  const item = isItemObject(related) ? (related as Record<string, any>) : null;
  const itemKey = item
    ? ((item[getItemPrimaryKeyField(collection)] as PrimaryKey | undefined) ?? null)
    : ((related as PrimaryKey | null | undefined) ?? null);
  const sortValue = relation.sortField ? raw[relation.sortField] : null;

  const handled = new Set([
    relation.junctionPrimaryKeyField,
    relation.foreignKeyField,
    relation.collectionField,
    relation.junctionField,
    ...(relation.sortField ? [relation.sortField] : []),
  ]);
  const junction = Object.fromEntries(Object.entries(raw).filter(([field]) => !handled.has(field)));

  return {
    id: raw[relation.junctionPrimaryKeyField] as PrimaryKey,
    collection,
    item,
    sort: typeof sortValue === 'number' ? sortValue : null,
    itemKey,
    ...(Object.keys(junction).length > 0 ? { junction } : {}),
  };
}

/** Fields to request for the junction rows of one parent (same scoped syntax as native list-m2a) */
export function buildJunctionQueryFields(relation: M2ARelationConfig, readableCollections: string[]): string[] {
  const fields = [relation.junctionPrimaryKeyField, relation.collectionField, relation.junctionField];
  if (relation.sortField) fields.push(relation.sortField);

  for (const collection of readableCollections) {
    fields.push(`${relation.junctionField}:${collection}.*`);
  }
  // The junction's own fields (what Directus lets this user read), to tell a legacy value from the loaded one
  fields.push('*');

  return fields;
}
