/**
 * Builds the create payload for a copy of an existing block item, mirroring Directus' "Save as Copy":
 * related rows are copied as new rows instead of being re-parented. Sending the primary keys of
 * related rows in a create payload makes the API move those rows to the copy - which is how
 * "Duplicate" used to take translations and files away from the original block.
 */
import { deepClone } from '../utils/state-helpers';
import { isItemObject } from '../utils/validation';
import { METADATA_FIELDS, TITLE_FIELDS } from '../utils/helpers';
import { isChangesObject, type M2AChanges } from '../utils/m2a-changes';
import { encodedPath } from '../utils/url-safety';
import type { PrimaryKey } from '../types';

/** Suffix appended to the first title-like field of a copy */
export const COPY_SUFFIX = ' (Copy)';
/** Fetch every nested row; nested lists are cut at QUERY_LIMIT_DEFAULT otherwise */
const UNLIMITED = -1;

interface RelationLike {
  collection: string;
  field: string;
  related_collection: string | null;
  meta?: { one_field?: string | null; junction_field?: string | null; one_collection_field?: string | null } | null;
}

export interface ItemCopyDeps {
  api: { get: (url: string, config: { params: Record<string, unknown> }) => Promise<{ data: { data: Record<string, unknown> } }> };
  getFields: (collection: string) => unknown[];
  /** All relations whose many or one side is the given collection (Directus relations store) */
  getRelationsForCollection: (collection: string) => RelationLike[];
  getPrimaryKeyField: (collection: string) => string;
  /** The collection's "Duplication Fields" setting (meta.item_duplication_fields), null when not configured */
  getDuplicationFields: (collection: string) => string[] | null;
  canRead: (collection: string) => boolean;
}

export interface ItemCopyResult {
  item: Record<string, unknown>;
  /** Relational fields left out because the user cannot read the related rows */
  skipped: string[];
}

/** Applies a nested change set to loaded related rows (their keys are still present) */
export function applyO2MDelta(rows: Record<string, unknown>[], delta: M2AChanges, pkField: string): Record<string, unknown>[] {
  const deleted = new Set(delta.delete.map(String));
  const updates = new Map(delta.update.map((entry) => [String(entry[pkField]), entry]));
  const result = rows
    .filter((row) => !deleted.has(String(row[pkField])))
    .map((row) => ({ ...row, ...(updates.get(String(row[pkField])) ?? {}) }));
  return [...result, ...delta.create.map((entry) => deepClone(entry))];
}

/** o2m-type relations of a collection: translations, o2m children, m2m/m2a junction rows */
function o2mRelations(deps: ItemCopyDeps, collection: string): RelationLike[] {
  return deps.getRelationsForCollection(collection).filter(
    (relation) => relation.related_collection === collection && !!relation.meta?.one_field,
  );
}

/**
 * Collection of the item a junction row points to: the related collection of the junction's second
 * relation (m2m, translations) or the row's collection field (m2a)
 */
function junctionItemCollection(deps: ItemCopyDeps, relation: RelationLike, row: Record<string, unknown>): string | null {
  const junctionField = relation.meta?.junction_field;
  if (!junctionField) return null;
  const second = deps
    .getRelationsForCollection(relation.collection)
    .find((candidate) => candidate.collection === relation.collection && candidate.field === junctionField);
  if (!second) return null;
  if (second.related_collection) return second.related_collection;
  const collectionField = second.meta?.one_collection_field;
  return collectionField ? (row[collectionField] as string | undefined) ?? null : null;
}

/**
 * Turns loaded related rows into rows that will be created for the copy. A copied row - and an
 * expanded item of a junction row - can carry relations of its own: they get the same treatment
 * on every level, since keys of existing rows anywhere in a create payload are moved, not copied.
 */
function copyRelatedRows(deps: ItemCopyDeps, relation: RelationLike, rows: unknown[]): Record<string, unknown>[] {
  const rowPk = deps.getPrimaryKeyField(relation.collection);
  const junctionField = relation.meta?.junction_field;

  return rows.filter(isItemObject).map((row) => {
    // Without its own key the row is created; the API points the parent foreign key at the copy
    const { [rowPk]: _key, [relation.field]: _parent, ...copy } = row as Record<string, unknown>;
    copyRelations(deps, o2mRelations(deps, relation.collection), [], copy);

    if (junctionField && isItemObject(copy[junctionField])) {
      // An expanded related item is copied as well (native "Save as Copy" with nested duplication fields)
      const itemCollection = junctionItemCollection(deps, relation, row as Record<string, unknown>);
      const related = { ...(copy[junctionField] as Record<string, unknown>) };
      if (itemCollection) {
        delete related[deps.getPrimaryKeyField(itemCollection)];
        copyRelations(deps, o2mRelations(deps, itemCollection), [], related);
      }
      copy[junctionField] = related;
    }

    return copy;
  });
}

/**
 * Turns the relational values of a copy into rows that will be created: loaded rows lose their keys,
 * nested change sets keep only their creates, and bare keys (unexpanded or unreadable rows) are
 * dropped. A relation without new rows is left out of the copy.
 */
function copyRelations(deps: ItemCopyDeps, relations: RelationLike[], skipped: string[], item: Record<string, unknown>): void {
  for (const relation of relations) {
    const field = relation.meta!.one_field!;
    if (!(field in item)) continue;

    const value = item[field];
    const rows = skipped.includes(field)
      ? []
      : Array.isArray(value)
        ? copyRelatedRows(deps, relation, value)
        : isChangesObject(value)
          ? copyRelatedRows(deps, relation, value.create)
          : [];

    if (rows.length === 0) delete item[field];
    else item[field] = rows;
  }
}

/** Appends the copy suffix to the first title-like field */
function addCopySuffix(item: Record<string, unknown>): void {
  for (const titleField of TITLE_FIELDS) {
    if (typeof item[titleField] === 'string' && item[titleField]) {
      item[titleField] = `${item[titleField]}${COPY_SUFFIX}`;
      break;
    }
  }
}

/** The item without its primary key and system metadata */
function withoutKeys(source: Record<string, unknown>, primaryKeyField: string): Record<string, unknown> {
  const item: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if ((METADATA_FIELDS as readonly string[]).includes(key) || key === primaryKeyField) continue;
    item[key] = value;
  }
  return item;
}

/**
 * Copy of a block item that exists only in this form (new, duplicated or staged by a version):
 * nothing can be loaded, but its data may still carry keys of existing related rows - e.g. a create
 * staged by an older release - and those must never reach the copy (B1).
 */
export function buildLocalItemCopy(deps: ItemCopyDeps, collection: string, source: Record<string, unknown>): Record<string, unknown> {
  const item = withoutKeys(deepClone(source), deps.getPrimaryKeyField(collection));
  copyRelations(deps, o2mRelations(deps, collection), [], item);
  addCopySuffix(item);
  return item;
}

export async function buildItemCopy(
  deps: ItemCopyDeps,
  collection: string,
  sourceKey: PrimaryKey,
  unsavedEdits: Record<string, unknown>,
): Promise<ItemCopyResult> {
  const relations = o2mRelations(deps, collection);
  const skipped = relations.filter((relation) => !deps.canRead(relation.collection)).map((relation) => relation.meta!.one_field!);
  const copyable = relations.filter((relation) => deps.canRead(relation.collection));

  const configured = deps.getDuplicationFields(collection);
  const fields =
    configured && configured.length > 0
      ? configured.filter((field) => !skipped.includes(field.split('.')[0]))
      : ['*', ...copyable.map((relation) => `${relation.meta!.one_field}.*`)];
  const deep = Object.fromEntries(copyable.map((relation) => [relation.meta!.one_field!, { _limit: UNLIMITED }]));

  // SEC-1 helper: every segment is encoded, dot segments are refused
  const response = await deps.api.get(encodedPath`/items/${collection}/${sourceKey}`, { params: { fields, deep } });
  const primaryKeyField = deps.getPrimaryKeyField(collection);
  const item = withoutKeys(deepClone(response.data.data ?? {}), primaryKeyField);

  // Unsaved edits of the block: plain fields win, nested change sets are applied to the loaded rows
  for (const [key, value] of Object.entries(unsavedEdits)) {
    const relation = relations.find((entry) => entry.meta?.one_field === key);
    if (!relation) {
      if (key !== primaryKeyField) item[key] = deepClone(value);
    } else if (isChangesObject(value) && Array.isArray(item[key])) {
      item[key] = applyO2MDelta(item[key] as Record<string, unknown>[], value, deps.getPrimaryKeyField(relation.collection));
    }
  }

  // Never send related keys: unreadable or unexpanded relations are left out of the copy
  copyRelations(deps, relations, skipped, item);
  addCopySuffix(item);

  return { item, skipped };
}
