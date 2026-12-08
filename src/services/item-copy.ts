/**
 * Builds the create payload for a copy of a block item, following Directus' native "Save as Copy"
 * (ruling R36; app/src/composables/use-item/index.ts saveAsCopy, v12.7.0 lines 227-458):
 *  1. load the item with the collection's "Duplication Fields" (meta.item_duplication_fields) and
 *     the keys native needs to match related rows (see loadQuery in item-copy-schema.ts),
 *  2. lay the unsaved edits over it field by field and clear the primary key (native 267-272),
 *  3. turn the o2m-type relations (o2m, translations, m2m, m2a) into rows that will be created:
 *     loaded rows lose their generated keys, every update entry is merged into its row, update entries
 *     of rows that were not loaded and the created rows are taken over (native 278-349).
 * Existing related items are linked by key, like native "Save as Copy" links a loaded item with its key
 * (user decision 2026-12-08): every m2o/a2o object the copy loads - its key is loaded for every m2o/a2o
 * the Duplication Fields expand, also where native loads none and creates a new item ("author.name") -
 * and every keyed object of the unsaved edits, also m2m/translations targets (R35) and system records
 * (R39). Their loaded fields and unsaved edits are never written into the shared item; only a keyless
 * object of the edits, a new related item, is created with the copy.
 * Further extension-only parts: existing rows are never moved or re-assigned to the copy, also not
 * from unsaved edits (B1), an existing item of a unique m2o (a one-to-one link) is left out and reported
 * (final review #5), linked junction targets take the shape native "Add Existing" stages,
 * relational lists are staged as change sets (R38), relational fields whose relation the role cannot
 * resolve are left out (R41), the copy suffix never touches a key or relational field, relations the
 * user cannot read are skipped, and the copy is staged as a create in the block list instead of being
 * saved right away.
 */
import { mergeWith } from 'lodash-es';
import { deepClone } from '../utils/state-helpers';
import { TITLE_FIELDS } from '../utils/helpers';
import { logWarn } from '../utils/logger-wrapper';
import { isChangesObject, keyString, type M2AChanges } from '../utils/m2a-changes';
import { encodedPath } from '../utils/url-safety';
import { NEW_ITEM_KEY } from '../utils/m2a-relation';
import type { PrimaryKey } from '../types';
import {
  a2oCollection,
  autoFields,
  hasGeneratedKey,
  hasKey,
  isRow,
  isSystemCollection,
  junctionRelation,
  loadQuery,
  o2mRelations,
  relationalFieldNames,
  translationsFields,
  uniqueRelationalFields,
  unresolvedRelationalFields,
  type ItemCopyDeps,
  type RelationLike,
  type Row,
  type UnresolvedField,
} from './item-copy-schema';

export type { ItemCopyDeps } from './item-copy-schema';

/** Suffix appended to the first title-like field of a copy */
export const COPY_SUFFIX = ' (Copy)';

export interface ItemCopyResult {
  item: Record<string, unknown>;
  /**
   * Relational fields left out: the user cannot read the related rows (or the key of a related item), or a
   * unique m2o would link the original's one-to-one item (on any level of the copy)
   */
  skipped: string[];
}

/**
 * The deps of one copy, with the schema facts the copy needs per collection looked up once: the
 * relational fields that cannot be copied (R41), whether the primary key is generated, and whether
 * a relation is a translations field
 */
interface CopyDeps extends ItemCopyDeps {
  unresolved: (collection: string) => readonly UnresolvedField[];
  generatedKey: (collection: string) => boolean;
  isTranslations: (relation: RelationLike) => boolean;
  /** The unique relational fields of a collection (one-to-one links) */
  uniqueLinks: (collection: string) => readonly string[];
  /** Unique relational fields this copy left out, on any level (reported in `skipped`) */
  leftOut: Set<string>;
}

/** A related row of the copy */
interface RelatedRow {
  row: Row;
  /**
   * The row holds unsaved edits only (a create entry, an update entry of a row that was not loaded,
   * the data of an unsaved block), no data loaded from the item
   */
  edited: boolean;
}

/** Looks a value up once per key */
function memoized<K, V>(lookup: (key: K) => V): (key: K) => V {
  const known = new Map<K, V>();
  return (key) => {
    if (!known.has(key)) known.set(key, lookup(key));
    return known.get(key)!;
  };
}

function forOneCopy(itemDeps: ItemCopyDeps): CopyDeps {
  // The fields of a collection are read once per copy, whichever schema fact needs them
  const deps: ItemCopyDeps = { ...itemDeps, getFields: memoized((collection: string) => itemDeps.getFields(collection)) };
  const translations = memoized((collection: string) => translationsFields(deps, collection));
  return {
    ...deps,
    unresolved: memoized((collection: string) => {
      const unresolved = unresolvedRelationalFields(deps, collection);
      if (unresolved.length > 0) {
        logWarn('Copy leaves out relational fields whose relation this role cannot resolve (R41)', { collection, fields: unresolved.map(({ field }) => field) });
      }
      return unresolved;
    }),
    generatedKey: memoized((collection: string) => hasGeneratedKey(deps, collection)),
    isTranslations: (relation) => !!relation.related_collection && translations(relation.related_collection).includes(relation.meta?.one_field ?? ''),
    uniqueLinks: memoized((collection: string) => uniqueRelationalFields(deps, collection)),
    leftOut: new Set(),
  };
}

/**
 * Removes the unique relational fields that link an existing item (hold a key) from an object of the copy,
 * after its m2o/a2o objects were placed: the copy would hold the original's one-to-one item, and the save
 * fails on the unique column (final review #5). A new related item created with the copy (an object) stays.
 * @param keeps - Fields handled elsewhere (the item field of a junction row)
 */
function dropUniqueLinks(deps: CopyDeps, collection: string, object: Row, keeps: (field: string) => boolean = () => false): void {
  for (const field of deps.uniqueLinks(collection)) {
    if (!(field in object) || keeps(field) || isRow(object[field]) || !hasKey(object[field])) continue;
    delete object[field];
    deps.leftOut.add(field);
  }
}

/**
 * Removes the relational fields of a collection whose relation the role cannot resolve from an object
 * of the copy (R41, fail closed): objects and alias lists are dropped; a bare key of an m2o/file field
 * is kept - it links the item, it never moves rows or carries edits. Returns the dropped fields.
 */
function dropUnresolved(deps: CopyDeps, collection: string, object: Row): string[] {
  const dropped: string[] = [];
  for (const { field, alias } of deps.unresolved(collection)) {
    if (!(field in object)) continue;
    const value = object[field];
    if (!alias && !isRow(value) && !Array.isArray(value)) continue;
    delete object[field];
    dropped.push(field);
  }
  return dropped;
}

/**
 * Whether an object holds more than its key (and the other given key fields): native copies such
 * related items, a bare key reference is linked (use-item 449-456)
 */
function carriesContent(object: Row, ...keyFields: string[]): boolean {
  return Object.keys(object).some((key) => !keyFields.includes(key));
}

/** A list of a change set; Directus' alteration actions are optional, a missing (or malformed) list is an empty one */
function listOf<T>(list: readonly T[] | undefined): readonly T[] {
  return Array.isArray(list) ? list : [];
}

/**
 * Rows the copy creates, in native change-set form (R38): native list interfaces (list-o2m,
 * translations, list-m2m) read a plain array as "no change" (use-relation-multiple 87-97), so an edit
 * in the staged copy would drop the copied rows; the API creates the rows of a change set as well
 * (payload.ts 952-997).
 */
function asCreated(rows: Row[]): M2AChanges {
  return { create: rows, update: [], delete: [] };
}

/** Collection an m2o/a2o of this row points to: the related collection, or the one the a2o row names */
function targetOf(relation: RelationLike, data: Row): string | null {
  return relation.related_collection ?? a2oCollection(relation, data);
}

/** Decides what an m2o/a2o object of a row becomes in the copy; undefined leaves the field out */
type PlaceObject = (deps: CopyDeps, relation: RelationLike, data: Row) => unknown;

/** Places the m2o/a2o objects of a level (of the fields `accepts` names) with `place`; undefined leaves a field out */
function placeObjects(deps: CopyDeps, collection: string, data: Row, place: PlaceObject, accepts: (field: string) => boolean = () => true): void {
  for (const relation of deps.getRelationsForCollection(collection)) {
    if (relation.collection !== collection || !isRow(data[relation.field]) || !accepts(relation.field)) continue;
    const placed = place(deps, relation, data);
    if (placed === undefined) delete data[relation.field];
    else data[relation.field] = placed;
  }
}

/**
 * A direct m2o/a2o object of the copied item as loaded: an existing item, linked by its key (user
 * decision 2026-12-08; loadQuery loads the key of every m2o/a2o the Duplication Fields expand). Its
 * loaded fields are never written - native sends the loaded object and the API writes the snapshot into
 * the shared item (payload.ts 613-660, 716-763). An object whose key could not be loaded is left out
 * (fail closed, as for system records, R39): it can neither be linked nor be created from loaded fields;
 * buildItemCopy reports such a field in `skipped`.
 */
const placeLoaded: PlaceObject = (deps, relation, data) => {
  const target = targetOf(relation, data);
  const key = target ? (data[relation.field] as Row)[deps.getPrimaryKeyField(target)] : undefined;
  return hasKey(key) ? key : undefined;
};

/**
 * An m2o/a2o object of the unsaved edits or inside a copied row or a new related item, pointing to
 * `target`: a keyed object names an existing item (picked, maybe edited) and is linked by its key - its
 * edits stay with the original, a copy never writes into a shared item (G2-2 #3, user decision
 * 2026-12-08). This includes a new item whose key was entered manually in the same unsaved session
 * (known issue: the copy saves only while the original still creates it). An object without a key is a
 * new related item, created with the copy (createdObject); a new system record is left out (R39).
 */
function linkedOrCreated(deps: CopyDeps, target: string, object: Row, edited: boolean): unknown {
  const key = object[deps.getPrimaryKeyField(target)];
  if (hasKey(key)) return key;
  return isSystemCollection(target) ? undefined : createdObject(deps, target, object, edited);
}

/**
 * A direct m2o/a2o object of the copied item set by the unsaved edits (or of an unsaved block), see
 * linkedOrCreated; an a2o naming no collection stays as staged, like native (use-item 267-270)
 */
const placeEdited: PlaceObject = (deps, relation, data) => {
  const target = targetOf(relation, data);
  return target ? linkedOrCreated(deps, target, data[relation.field] as Row, true) : data[relation.field];
};

/** An m2o/a2o object inside a copied row or a new related item, see linkedOrCreated; left out without a target */
function placeNested(edited: boolean): PlaceObject {
  return (deps, relation, data) => {
    const target = targetOf(relation, data);
    return target ? linkedOrCreated(deps, target, data[relation.field] as Row, edited) : undefined;
  };
}

/**
 * A related object created with the copy: a new related item of the unsaved edits (`edited`), or a
 * loaded m2a item native copies (placeJunctionItem). It is created without its key, its m2o/a2o objects
 * are linked or created as well (placeNested) and its o2m-type lists keep only rows created with it
 * (copyNestedRelations).
 */
function createdObject(deps: CopyDeps, collection: string, object: Row, edited: boolean): Row {
  const copy = { ...object };
  delete copy[deps.getPrimaryKeyField(collection)];
  dropUnresolved(deps, collection, copy);
  placeObjects(deps, collection, copy, placeNested(edited));
  dropUniqueLinks(deps, collection, copy);
  copyNestedRelations(deps, collection, copy, edited);
  return copy;
}

/**
 * The rows a list below the copied item (in a copied row or a created object) keeps: only rows created
 * with the copy - a copy never re-assigns existing rows (B1, also for unsaved edits: G2-2 #2, #8).
 * Loaded rows that carry content are copied as new rows and the creates of a change set are taken
 * over; bare keys, `{ key }` entries, update entries (they name existing rows by key) and keyed
 * objects of unsaved edits reference existing rows and are dropped. Deliberate deviation from native,
 * which sends such lists as they are and lets the API move the rows to the copy (B1).
 */
function nestedRows(deps: CopyDeps, relation: RelationLike, value: unknown, edited: boolean): RelatedRow[] {
  if (isChangesObject(value)) return listOf(value.create).filter(isRow).map((row) => ({ row, edited: true }));
  if (!Array.isArray(value)) return [];
  const pkField = deps.getPrimaryKeyField(relation.collection);
  return value
    .filter((row): row is Row => isRow(row) && (edited ? !hasKey(row[pkField]) : carriesContent(row, pkField, relation.field)))
    .map((row) => ({ row, edited }));
}

/** The o2m-type lists of a copied row or a created object, see nestedRows */
function copyNestedRelations(deps: CopyDeps, collection: string, object: Row, edited: boolean): void {
  for (const relation of o2mRelations(deps, collection)) {
    const field = relation.meta!.one_field!;
    if (field in object) setCopiedRows(deps, relation, object, nestedRows(deps, relation, object[field], edited));
  }
}

/** Native merge of an update entry into its row: nested objects are merged, a loaded array stays (use-item 325-328) */
function mergeUpdate(row: Row, entry: Row): void {
  mergeWith(row, deepClone(entry), (current: unknown) => (Array.isArray(current) ? current : undefined));
}

/**
 * Merges an update entry into a related row like native (mergeUpdate), except for its m2o/a2o values
 * (R48a): an edited value replaces the loaded one unless it names the same item - fields are merged only
 * within one item (the item of an m2a row, which the copy copies with the edits), never across two
 * items and never from a loaded item into a new one. A bare key of the same item keeps the loaded object.
 */
function mergeEdit(deps: CopyDeps, collection: string, row: Row, entry: Row): void {
  const edit = deepClone(entry);
  for (const relation of deps.getRelationsForCollection(collection)) {
    if (relation.collection !== collection || !(relation.field in edit)) continue;
    const value = edit[relation.field];
    const current = row[relation.field];
    delete edit[relation.field];

    const target = targetOf(relation, row);
    const sameTarget = !!target && target === targetOf(relation, { ...row, ...edit, [relation.field]: value });
    if (!sameTarget || !isRow(current)) {
      row[relation.field] = value;
      continue;
    }
    const pkField = deps.getPrimaryKeyField(target);
    const editKey = isRow(value) ? value[pkField] : value;
    if (!hasKey(editKey) || keyString(editKey) !== keyString(current[pkField])) row[relation.field] = value;
    else if (isRow(value)) mergeEdit(deps, target, current, value);
  }
  mergeUpdate(row, edit);
}

/** How mergeChanges treats the rows of a relation */
interface MergeOptions {
  /** Whether an update entry of a row that was not loaded becomes a row */
  copiesUnloaded: (entry: Row) => boolean;
  /** Merges an update entry into a row */
  merge: (row: Row, entry: Row) => void;
}

/**
 * Applies a change set to loaded related rows like native "Save as Copy" (use-item 310-347): deleted
 * rows are left out, update entries are merged into their rows in staged order - every entry for a
 * key, also several (R36 #11) -, update entries of rows that were not loaded become rows too (native
 * 331-333: an o2m "Add Existing" stages an update entry, use-relation-multiple 395-399) and the
 * created rows are appended. Rows keep the order they are shown in (loaded, picked, created).
 * Deviations: an update entry of a removed row does not bring the row back (native would create it
 * from the entry); loaded rows without a key cannot be matched and are left out, as in native.
 */
function mergeChanges(rows: readonly unknown[], delta: Partial<M2AChanges>, pkField: string, options: MergeOptions): RelatedRow[] {
  const deleted = new Set(listOf(delta.delete).map((key) => keyString(key)));
  const loaded = new Map<string, Row>();
  for (const row of rows) {
    const key = isRow(row) ? keyString(row[pkField]) : null;
    if (key !== null && !deleted.has(key)) loaded.set(key, deepClone(row as Row));
  }

  const unloaded = new Map<string, Row>();
  const keyless: Row[] = [];
  for (const entry of listOf(delta.update)) {
    if (!isRow(entry)) continue;
    const key = keyString(entry[pkField]);
    if (key !== null && deleted.has(key)) continue;
    const row = key === null ? undefined : loaded.get(key) ?? unloaded.get(key);
    if (row) options.merge(row, entry);
    else if (key === null) keyless.push(deepClone(entry));
    else unloaded.set(key, deepClone(entry));
  }

  return [
    ...[...loaded.values()].map((row) => ({ row, edited: false })),
    ...[...unloaded.values(), ...keyless].filter(options.copiesUnloaded).map((row) => ({ row, edited: true })),
    ...listOf(delta.create).filter(isRow).map((row) => ({ row: deepClone(row), edited: true })),
  ];
}

/** Applies a nested change set to loaded related rows (their keys are still present), see mergeChanges */
export function applyO2MDelta(rows: Record<string, unknown>[], delta: Partial<M2AChanges>, pkField: string): Record<string, unknown>[] {
  const options: MergeOptions = { copiesUnloaded: () => true, merge: mergeUpdate };
  return mergeChanges(rows, delta, pkField, options).map(({ row }) => row);
}

/**
 * Whether an update entry of a row that was not loaded can become a new row. Native always takes it
 * over. Deviations: an entry holding only the key and the parent foreign key (an Add Existing pick
 * without edits) would be an empty row that may block the save through required fields; a junction
 * row that names no item is a link row pointing nowhere - an a2o without its collection even makes
 * the API reject the whole save (payload.ts 580-585). Both are left out.
 */
function copiesAsNewRow(deps: CopyDeps, relation: RelationLike, entry: Row): boolean {
  if (!carriesContent(entry, deps.getPrimaryKeyField(relation.collection), relation.field)) return false;
  const junctionField = relation.meta?.junction_field;
  if (!junctionField) return true;
  if (!hasKey(entry[junctionField]) || Array.isArray(entry[junctionField])) return false;
  const itemRelation = junctionRelation(deps, relation);
  return !itemRelation || !!itemRelation.related_collection || a2oCollection(itemRelation, entry) !== null;
}

/**
 * Applies an edited array to the loaded rows: only listed rows are kept; an object with a key updates
 * its loaded row like Directus does, an object without a key is a new row. Keys of rows that are not
 * loaded are ignored (fail closed).
 */
function applyO2MArray(rows: Row[], listed: unknown[], pkField: string): RelatedRow[] {
  const listedRows = new Map<string, Row>();
  const created: Row[] = [];
  for (const entry of listed) {
    if (isRow(entry)) {
      const key = entry[pkField];
      if (!hasKey(key)) created.push(deepClone(entry));
      else listedRows.set(String(key), entry);
    } else if (entry !== undefined && entry !== null) listedRows.set(String(entry), {});
  }
  const kept = rows
    .filter((row) => listedRows.has(String(row[pkField])))
    .map((row) => ({ row: { ...row, ...deepClone(listedRows.get(String(row[pkField]))!) }, edited: false }));
  return [...kept, ...created.map((row) => ({ row, edited: true }))];
}

/** The rows a relation value stands for: a change set over the loaded rows, an edited array, or loaded/local rows */
function relatedRows(deps: CopyDeps, relation: RelationLike, value: unknown, loadedValue: unknown): RelatedRow[] {
  const pkField = deps.getPrimaryKeyField(relation.collection);
  const loadedRows = Array.isArray(loadedValue) ? loadedValue.filter(isRow) : null;
  if (isChangesObject(value)) {
    return mergeChanges(loadedRows ?? [], value, pkField, {
      copiesUnloaded: (entry) => copiesAsNewRow(deps, relation, entry),
      merge: (row, entry) => mergeEdit(deps, relation.collection, row, entry),
    });
  }
  if (!Array.isArray(value)) return [];
  if (loadedRows && value !== loadedValue) return applyO2MArray(loadedRows, value, pkField);
  const edited = value !== loadedValue;
  return value.filter(isRow).map((row) => ({ row, edited }));
}

/**
 * The item of a junction row in the copy; false when the row cannot be copied.
 *  - m2m/translations target (a language, file, tag) and a system record (R35, R39): a keyed target is
 *    shared and referenced by key, also when it carries content or unsaved edits (G2-2 #3) - deliberate
 *    deviation from native, which would create a duplicate language or file record (use-item 449-456).
 *    A loaded target without its key cannot be linked: the row is left out. A new target without a key
 *    is created with the copy (a new system record is left out, R39).
 *  - m2a item (native clearJunctionRelatedKey, use-item 429-457): a loaded item that carries content is
 *    copied as a new item (createdObject; also a manually entered key is removed, the API would update
 *    and link the shared item otherwise); a key reference stays a reference; a keyed item of the
 *    unsaved edits (picked with Add Existing, maybe edited) is referenced by key; a new item without a
 *    key is created with the copy.
 */
function placeJunctionItem(deps: CopyDeps, relation: RelationLike, row: Row, edited: boolean): boolean {
  const junctionField = relation.meta!.junction_field!;
  const item = row[junctionField];
  const itemRelation = junctionRelation(deps, relation);
  const target = itemRelation ? targetOf(itemRelation, row) : null;
  if (!isRow(item) || !target) return true;

  const pkField = deps.getPrimaryKeyField(target);
  const shared = !!itemRelation!.related_collection || isSystemCollection(target);
  if (hasKey(item[pkField])) {
    const copied = !shared && !edited && carriesContent(item, pkField);
    row[junctionField] = copied ? createdObject(deps, target, item, false) : item[pkField];
    return true;
  }
  if (shared && (!edited || isSystemCollection(target))) return false;
  row[junctionField] = createdObject(deps, target, item, edited);
  return true;
}

/**
 * A related row as a row of the copy: without its parent foreign key (the API points the row at the
 * copy); its junction item, m2o/a2o objects and lists are placed like the copied item's. Like native
 * clearPrimaryKey (use-item 423-427) only a generated key is removed, a manually entered one stays - in
 * a created row as well; rows are staged as creates (R38), so a kept key of an existing row makes the
 * save fail instead of moving the row (known issue, as natively). Null when the row cannot be copied.
 */
function copyRow(deps: CopyDeps, relation: RelationLike, { row, edited }: RelatedRow): Row | null {
  const { [relation.field]: _parent, ...copy } = row;
  if (deps.generatedKey(relation.collection)) delete copy[deps.getPrimaryKeyField(relation.collection)];
  dropUnresolved(deps, relation.collection, copy);

  const junctionField = relation.meta?.junction_field ?? undefined;
  if (junctionField && !placeJunctionItem(deps, relation, copy, edited)) return null;
  placeObjects(deps, relation.collection, copy, placeNested(edited), (field) => field !== junctionField);
  dropUniqueLinks(deps, relation.collection, copy, (field) => field === junctionField);
  copyNestedRelations(deps, relation.collection, copy, edited);
  referenceJunctionTarget(deps, relation, copy);
  return copy;
}

/** Stages the copied rows of a list as created (R38); a list without rows is left out of the copy */
function setCopiedRows(deps: CopyDeps, relation: RelationLike, object: Row, rows: RelatedRow[]): void {
  const field = relation.meta!.one_field!;
  const copies = rows.map((entry) => copyRow(deps, relation, entry)).filter((row): row is Row => row !== null);
  if (copies.length === 0) delete object[field];
  else object[field] = asCreated(copies);
}

/**
 * A junction row of the copy that links an existing target gets the shape native "Add Existing"
 * stages (select(), use-relation-multiple 393-426; translations: create() in translations.vue): the
 * target as `{ pk: key }`, never a bare key, and - except for translations - the reverse field set.
 * Native list interfaces recognise only this shape as a linked existing item (isItemSelected,
 * translations getItemWithLang): with a bare key an edit of the staged copy would open an empty
 * drawer, create a second target or a second translation of the same language.
 */
function referenceJunctionTarget(deps: CopyDeps, relation: RelationLike, row: Row): void {
  const junctionField = relation.meta?.junction_field;
  const itemRelation = junctionRelation(deps, relation);
  if (!junctionField || !itemRelation) return;
  const target = itemRelation.related_collection ?? a2oCollection(itemRelation, row);
  if (!target) return;

  const pkField = deps.getPrimaryKeyField(target);
  const value = row[junctionField];
  if (Array.isArray(value) || (isRow(value) && carriesContent(value, pkField))) return;
  const key = isRow(value) ? value[pkField] : value;
  if (!hasKey(key)) return;

  row[junctionField] = { [pkField]: key };
  if (!deps.isTranslations(relation)) row[relation.field] = NEW_ITEM_KEY;
}

/**
 * Turns the o2m-type relations of the copied item into the rows the copy creates (native 278-349),
 * staged as a change set (R38). `loaded` holds the rows loaded for the item; without them (copies of
 * unsaved items) arrays are the rows themselves and bare keys are dropped - they would move the row
 * (B1). A relation without rows is left out of the copy.
 */
function copyRelations(deps: CopyDeps, collection: string, item: Row, loaded: Row, skipped: readonly string[] = []): void {
  for (const relation of o2mRelations(deps, collection)) {
    const field = relation.meta!.one_field!;
    if (!(field in item)) continue;
    const rows = skipped.includes(field) ? [] : relatedRows(deps, relation, item[field], loaded[field]);
    setCopiedRows(deps, relation, item, rows);
  }
}

/**
 * Fields of a collection holding keys: the primary key, m2o/a2o fields and an a2o's collection field,
 * o2m aliases, and every field the fields store marks relational - also when the role cannot resolve
 * its relation and its bare key is kept (R41, G2 round 3 #9)
 */
function keyFields(deps: CopyDeps, collection: string): Set<string> {
  const fields = new Set([deps.getPrimaryKeyField(collection), ...relationalFieldNames(deps, collection)]);
  for (const relation of deps.getRelationsForCollection(collection)) {
    if (relation.collection === collection) {
      fields.add(relation.field);
      if (relation.meta?.one_collection_field) fields.add(relation.meta.one_collection_field);
    }
    if (relation.related_collection === collection && relation.meta?.one_field) fields.add(relation.meta.one_field);
  }
  return fields;
}

/** Appends the copy suffix to the first title-like text field; never to a key or relational field (R36 #8) */
function addCopySuffix(deps: CopyDeps, collection: string, item: Row): void {
  const keys = keyFields(deps, collection);
  for (const titleField of TITLE_FIELDS) {
    if (!keys.has(titleField) && typeof item[titleField] === 'string' && item[titleField]) {
      item[titleField] = `${item[titleField]}${COPY_SUFFIX}`;
      break;
    }
  }
}

/**
 * The item without its primary key and the fields the API fills in on create. Only the collection's
 * actual primary key is removed, never a field because of its name (a regular field may be called
 * "id"). Deliberate deviation from native: the copied item's own key is removed also when it is
 * entered manually - the staged copy would otherwise point to the source item.
 */
function withoutKeys(deps: CopyDeps, collection: string, source: Record<string, unknown>): Record<string, unknown> {
  const removed = new Set([deps.getPrimaryKeyField(collection), ...autoFields(deps, collection)]);
  const item: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    if (!removed.has(key)) item[key] = value;
  }
  return item;
}

/**
 * Copy of a block item that exists only in this form (new, duplicated or staged by a version): native
 * "Save as Copy" with nothing loaded - its data are the edits, kept as staged (R36 #9: a new related
 * item stays a nested create, an existing one is linked, see placeEdited), only existing related rows
 * never reach the copy (B1). `skipped` names the unique links left out (final review #5).
 */
export function buildLocalItemCopyResult(itemDeps: ItemCopyDeps, collection: string, source: Record<string, unknown>): ItemCopyResult {
  const deps = forOneCopy(itemDeps);
  const item = withoutKeys(deps, collection, deepClone(source));
  placeObjects(deps, collection, item, placeEdited);
  dropUniqueLinks(deps, collection, item);
  dropUnresolved(deps, collection, item);
  copyRelations(deps, collection, item, {});
  addCopySuffix(deps, collection, item);
  return { item, skipped: [...deps.leftOut] };
}

/** The item of buildLocalItemCopyResult */
export function buildLocalItemCopy(itemDeps: ItemCopyDeps, collection: string, source: Record<string, unknown>): Record<string, unknown> {
  return buildLocalItemCopyResult(itemDeps, collection, source).item;
}

export async function buildItemCopy(
  itemDeps: ItemCopyDeps,
  collection: string,
  sourceKey: PrimaryKey,
  unsavedEdits: Record<string, unknown>,
): Promise<ItemCopyResult> {
  const deps = forOneCopy(itemDeps);
  const unresolved = deps.unresolved(collection);
  const unresolvedLists = unresolved.filter(({ alias }) => alias).map(({ field }) => field);
  const relations = o2mRelations(deps, collection).filter((relation) => !unresolvedLists.includes(relation.meta!.one_field!));
  const unreadable = relations.filter((relation) => !deps.canRead(relation.collection)).map((relation) => relation.meta!.one_field!);
  const skipped = [...unreadable, ...unresolvedLists];
  const copyable = relations.filter((relation) => deps.canRead(relation.collection));

  const { fields, deep } = loadQuery(deps, collection, copyable, { skipped, unresolvedOf: deps.unresolved });

  // No field left to request (all through relations the role cannot resolve): nothing is loaded - an
  // empty field list would make the API return every field (G2 round 3 #7). SEC-1 helper: every
  // segment is encoded, dot segments are refused.
  const response = fields.length > 0 ? await deps.api.get(encodedPath`/items/${collection}/${sourceKey}`, { params: { fields, deep } }) : null;
  const primaryKeyField = deps.getPrimaryKeyField(collection);
  const edited = new Set(Object.keys(unsavedEdits).filter((key) => key !== primaryKeyField));
  const loaded = deepClone(response?.data.data ?? {});
  const loadedFields = Object.keys(loaded);
  placeObjects(deps, collection, loaded, placeLoaded);
  // Related items left out because their key could not be loaded (placeLoaded) are reported, unless an edit replaces them
  const unlinked = loadedFields.filter((field) => !(field in loaded) && !edited.has(field));
  if (unlinked.length > 0) logWarn('Copy leaves out related items whose key could not be loaded', { collection, fields: unlinked });

  // Native 267-272: the unsaved edits replace loaded values field by field, the primary key is cleared
  const item = withoutKeys(deps, collection, loaded);
  for (const key of edited) item[key] = deepClone(unsavedEdits[key]);
  // Linking is applied again to the edited relations: a copy never carries edits of shared records (G2-2 #3)
  placeObjects(deps, collection, item, placeEdited, (field) => edited.has(field));
  dropUniqueLinks(deps, collection, item);
  const dropped = dropUnresolved(deps, collection, item);

  // Unreadable relations are left out of the copy
  copyRelations(deps, collection, item, loaded, skipped);
  addCopySuffix(deps, collection, item);

  return { item, skipped: [...new Set([...skipped, ...dropped, ...unlinked, ...deps.leftOut])] };
}
