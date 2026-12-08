/**
 * Builds the create payload for a copy of a block item, following Directus' native "Save as Copy"
 * (ruling R36; app/src/composables/use-item/index.ts saveAsCopy, v12.7.0 lines 227-458):
 *  1. load the item with the collection's "Duplication Fields" (meta.item_duplication_fields) and
 *     the keys native needs to match related rows (see loadQuery in item-copy-schema.ts),
 *  2. lay the unsaved edits over it field by field and clear the primary key (native 267-272),
 *  3. turn the o2m-type relations (o2m, translations, m2m, m2a) into rows that will be created:
 *     loaded rows lose their generated keys, every update entry is merged into its row, update entries
 *     of rows that were not loaded and the created rows are taken over (native 278-349).
 * Extension-only parts: existing rows are never moved or re-assigned to the copy, also not from
 * unsaved edits (B1/R37), shared records - m2m/translations targets (R35), system records (R39),
 * keyed objects inside copied rows - are linked by key and never carry unsaved edits, linked junction
 * targets take the shape native "Add Existing" stages, an expanded m2o of the item is duplicated
 * without its key (R37), relational lists are staged as change sets (R38), relational fields whose
 * relation the role cannot resolve are left out (R41), the copy suffix never touches a key or
 * relational field, relations the user cannot read are skipped, and the copy is staged as a create
 * in the block list instead of being saved right away.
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
  firstField,
  hasGeneratedKey,
  hasKey,
  isRow,
  isSystemCollection,
  junctionRelation,
  loadQuery,
  o2mRelations,
  pathStep,
  relationalFieldNames,
  scopedCollections,
  scopedSegment,
  translationsFields,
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
  /** Relational fields left out because the user cannot read the related rows */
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
}

/** A related row of the copy */
interface RelatedRow {
  row: Row;
  /**
   * The row holds unsaved edits only (a create entry, an update entry of a row that was not loaded,
   * the data of an unsaved block), no data loaded from the item
   */
  edited: boolean;
  /** The row as loaded, before update entries were merged into it (rows of loaded data only) */
  loaded?: Row;
}

/** Looks a value up once per key */
function memoized<K, V>(lookup: (key: K) => V): (key: K) => V {
  const known = new Map<K, V>();
  return (key) => {
    if (!known.has(key)) known.set(key, lookup(key));
    return known.get(key)!;
  };
}

function forOneCopy(deps: ItemCopyDeps): CopyDeps {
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
  };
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
 * A direct m2o/a2o object of the copied item as loaded. Loaded data is a snapshot: native sends it as
 * loaded, so a `{ key }` object links the row, a keyed object with more fields updates and links the
 * shared row, and an object without a key creates a new row (payload.ts 613-660, 716-763).
 *  - a record of a system collection (R39): linked by key, never duplicated; without its key it is
 *    left out (fail closed),
 *  - an m2o object that carries content (Duplication Fields like "author.name" or "seo.*"): duplicated
 *    without its key (R37, createdObject) - like native when its key is not loaded; for a keyed object a
 *    deliberate deviation (native would write the snapshot into the shared row and link it), so a
 *    one-to-one row like "seo" is never silently shared,
 *  - a bare `{ key }` reference, and an a2o of a junction block loaded with its key (R36 #2): linked,
 *  - an a2o loaded without its key: duplicated like native (R37).
 */
const placeLoaded: PlaceObject = (deps, relation, data) => {
  const object = data[relation.field] as Row;
  const target = targetOf(relation, data);
  if (!target) return undefined;
  const pkField = deps.getPrimaryKeyField(target);
  if (isSystemCollection(target)) return hasKey(object[pkField]) ? object[pkField] : undefined;
  if (relation.related_collection && carriesContent(object, pkField)) return createdObject(deps, target, object, false);
  return hasKey(object[pkField]) ? object[pkField] : createdObject(deps, target, object, false);
};

/** Key of the item a loaded m2o/a2o value names (a bare key or a keyed object) at the same place, null when none */
function loadedKeyOf(deps: CopyDeps, relation: RelationLike, loaded: Row | undefined, target: string): string | null {
  if (!loaded || targetOf(relation, loaded) !== target) return null;
  const value = loaded[relation.field];
  return keyString(isRow(value) ? value[deps.getPrimaryKeyField(target)] : value);
}

/**
 * Whether a keyed related object of the copy names an existing item (R47): always for a record of a
 * system collection (R39) and for a generated key (auto-increment, uuid - the test of native
 * clearPrimaryKey; an unknown key field counts as generated), which cannot be typed in for a new
 * item. A manually entered key names an existing item only when it is the key of the value loaded at
 * the same place; otherwise it may be a new item whose key was typed in.
 */
function namesExistingItem(deps: CopyDeps, relation: RelationLike, target: string, key: unknown, loaded: Row | undefined): boolean {
  if (isSystemCollection(target) || deps.generatedKey(target)) return true;
  return keyString(key) === loadedKeyOf(deps, relation, loaded, target);
}

/**
 * A keyed m2o/a2o object of the copy (R47): an existing item is linked by key and its edits are never
 * carried into the copy - the original carries them (G2-2 #3); a new item with a manually entered key
 * is kept as an object like native (Directus creates it, or upserts it when the original created it
 * first) - with its key, but cleaned like a created object: no records it would write into (R39), no
 * rows it would take from others (R37), no unresolved relations (R41).
 */
function placeKeyed(deps: CopyDeps, relation: RelationLike, object: Row, target: string, loaded: Row | undefined): unknown {
  const key = object[deps.getPrimaryKeyField(target)];
  return namesExistingItem(deps, relation, target, key, loaded) ? key : createdObject(deps, target, object, true, { keepKey: true });
}

/**
 * A direct m2o/a2o object of the copied item set by the unsaved edits (or of an unsaved block), next to
 * the item as loaded (none for an unsaved block). Native keeps the edits as staged (use-item 267-270,
 * R36 #9). Deviations: a keyed object naming an existing item is linked by key (R47, placeKeyed), a
 * record of a system collection without its key is left out (R39), and a new related item without a
 * key never takes existing rows with it (R37, G2-2 #2: createdObject).
 */
function placeEdited(loaded: Row | undefined): PlaceObject {
  return (deps, relation, data) => {
    const object = data[relation.field] as Row;
    const target = targetOf(relation, data);
    if (!target) return object;
    if (hasKey(object[deps.getPrimaryKeyField(target)])) return placeKeyed(deps, relation, object, target, loaded);
    return isSystemCollection(target) ? undefined : createdObject(deps, target, object, true);
  };
}

/**
 * An m2o/a2o object inside a copied row or a created object, next to the row as loaded (R35, task 5,
 * G2-2 #3, R47): a keyed object naming an existing item is linked by key - also when the unsaved
 * edits changed it, a copy never carries edits of shared records - and a new manual-key item is kept
 * (placeKeyed); a system record without its key is left out (R39); an object without a key is created
 * with the copy (createdObject).
 */
function placeNested(edited: boolean, loaded: Row | undefined): PlaceObject {
  return (deps, relation, data) => {
    const object = data[relation.field] as Row;
    const target = targetOf(relation, data);
    if (!target) return undefined;
    if (hasKey(object[deps.getPrimaryKeyField(target)])) return placeKeyed(deps, relation, object, target, loaded);
    return isSystemCollection(target) ? undefined : createdObject(deps, target, object, edited);
  };
}

/** How createdObject treats an object */
interface CreatedObjectOptions {
  /** Keep the key: a new item with a manually entered key (R47) */
  keepKey?: boolean;
  /** The object as loaded; a duplicated object of loaded data is its own loaded value */
  loaded?: Row;
}

/**
 * A related object created with the copy: duplicated from loaded data (R37) or a new related item of
 * the unsaved edits (`edited`). It is created without its key (unless kept, R47), its m2o/a2o objects
 * are linked or created as well (placeNested) and its o2m-type lists keep only rows created with it
 * (copyNestedRelations).
 */
function createdObject(deps: CopyDeps, collection: string, object: Row, edited: boolean, options: CreatedObjectOptions = {}): Row {
  const copy = { ...object };
  if (!options.keepKey) delete copy[deps.getPrimaryKeyField(collection)];
  dropUnresolved(deps, collection, copy);
  placeObjects(deps, collection, copy, placeNested(edited, options.loaded ?? (edited ? undefined : object)));
  copyNestedRelations(deps, collection, copy, edited);
  return copy;
}

/**
 * The rows a list below the copied item (in a copied row or a created object) keeps: only rows created
 * with the copy - a copy never re-assigns existing rows (R37, also for unsaved edits: G2-2 #2, #8).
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
    .map((row) => ({ row, edited, loaded: edited ? undefined : row }));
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
 * within one item, never across two items and never from a loaded item into a new one. `asLoaded` is the
 * row as loaded, with the keys loaded only for this comparison; a loaded object without its key stays
 * without it, so R37 still duplicates it with the edits merged in (R47 d). A bare key of the same item
 * keeps the loaded object.
 */
function mergeEdit(deps: CopyDeps, collection: string, row: Row, entry: Row, asLoaded?: Row): void {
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
    const loadedObject = isRow(asLoaded?.[relation.field]) ? (asLoaded![relation.field] as Row) : undefined;
    const currentKey = hasKey(current[pkField]) ? current[pkField] : loadedObject?.[pkField];
    const editKey = isRow(value) ? value[pkField] : value;
    if (!hasKey(editKey) || keyString(editKey) !== keyString(currentKey)) row[relation.field] = value;
    else if (isRow(value)) {
      const { [pkField]: _key, ...fields } = value;
      mergeEdit(deps, target, current, hasKey(current[pkField]) ? value : fields, loadedObject);
    }
  }
  mergeUpdate(row, edit);
}

/** How mergeChanges treats the rows of a relation */
interface MergeOptions {
  /** Whether an update entry of a row that was not loaded becomes a row */
  copiesUnloaded: (entry: Row) => boolean;
  /** Merges an update entry into a row; `asLoaded` is the loaded row as loaded (none for an entry of a row not loaded) */
  merge: (row: Row, entry: Row, asLoaded?: Row) => void;
  /** A loaded row as loaded, with the keys loaded for comparisons */
  asLoaded: (row: Row) => Row;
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
  const loaded = new Map<string, RelatedRow>();
  for (const row of rows) {
    const key = isRow(row) ? keyString(row[pkField]) : null;
    if (key !== null && !deleted.has(key)) loaded.set(key, { row: deepClone(row as Row), edited: false, loaded: options.asLoaded(row as Row) });
  }

  const unloaded = new Map<string, Row>();
  const keyless: Row[] = [];
  for (const entry of listOf(delta.update)) {
    if (!isRow(entry)) continue;
    const key = keyString(entry[pkField]);
    if (key !== null && deleted.has(key)) continue;
    const loadedRow = key === null ? undefined : loaded.get(key);
    const row = loadedRow?.row ?? (key === null ? undefined : unloaded.get(key));
    if (row) options.merge(row, entry, loadedRow?.loaded);
    else if (key === null) keyless.push(deepClone(entry));
    else unloaded.set(key, deepClone(entry));
  }

  return [
    ...loaded.values(),
    ...[...unloaded.values(), ...keyless].filter(options.copiesUnloaded).map((row) => ({ row, edited: true })),
    ...listOf(delta.create).filter(isRow).map((row) => ({ row: deepClone(row), edited: true })),
  ];
}

/** Applies a nested change set to loaded related rows (their keys are still present), see mergeChanges */
export function applyO2MDelta(rows: Record<string, unknown>[], delta: Partial<M2AChanges>, pkField: string): Record<string, unknown>[] {
  const options: MergeOptions = { copiesUnloaded: () => true, merge: mergeUpdate, asLoaded: (row) => row };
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
function applyO2MArray(rows: Row[], listed: unknown[], pkField: string, asLoaded: (row: Row) => Row): RelatedRow[] {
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
    .map((row) => ({ row: { ...row, ...deepClone(listedRows.get(String(row[pkField]))!) }, edited: false, loaded: asLoaded(row) }));
  return [...kept, ...created.map((row) => ({ row, edited: true }))];
}

/**
 * The rows a relation value stands for: a change set over the loaded rows, an edited array, or
 * loaded/local rows. `asLoadedValue` holds the loaded rows as loaded, with the keys loaded only for
 * comparisons with the edits.
 */
function relatedRows(deps: CopyDeps, relation: RelationLike, value: unknown, loadedValue: unknown, asLoadedValue: unknown): RelatedRow[] {
  const pkField = deps.getPrimaryKeyField(relation.collection);
  const loadedRows = Array.isArray(loadedValue) ? loadedValue.filter(isRow) : null;
  const asLoadedRows = new Map((Array.isArray(asLoadedValue) ? asLoadedValue.filter(isRow) : []).map((row) => [keyString(row[pkField]), row]));
  const asLoaded = (row: Row): Row => asLoadedRows.get(keyString(row[pkField])) ?? row;
  if (isChangesObject(value)) {
    return mergeChanges(loadedRows ?? [], value, pkField, {
      copiesUnloaded: (entry) => copiesAsNewRow(deps, relation, entry),
      merge: (row, entry, loaded) => mergeEdit(deps, relation.collection, row, entry, loaded),
      asLoaded,
    });
  }
  if (!Array.isArray(value)) return [];
  if (loadedRows && value !== loadedValue) return applyO2MArray(loadedRows, value, pkField, asLoaded);
  const edited = value !== loadedValue;
  return value.filter(isRow).map((row) => ({ row, edited, loaded: edited ? undefined : asLoaded(row) }));
}

/**
 * The item of a junction row in the copy; false when the row cannot be copied.
 *  - m2m/translations target (a language, file, tag) and a system record (R35, R39): an existing
 *    target is shared and referenced by key, also when it carries content or unsaved edits (G2-2 #3,
 *    R47) - deliberate deviation from native, which would create a duplicate language or file record
 *    (use-item 449-456); a new target with a manually entered key is kept (placeKeyed), so the API
 *    never creates a stub record holding only the key. A loaded target without its key cannot be
 *    linked: the row is left out. A new target without a key is created with the copy (a new system
 *    record is left out, R39).
 *  - m2a item (native clearJunctionRelatedKey, use-item 429-457): a loaded item that carries content is
 *    copied as a new item (createdObject; also a manually entered key is removed, the API would update
 *    and link the shared item otherwise); a key reference stays a reference; a keyed item of the
 *    unsaved edits (picked with Add Existing, maybe edited) is referenced by key when it names an
 *    existing item and kept as a new manual-key item otherwise (R47, placeKeyed); a new item without
 *    a key is created with the copy.
 */
function placeJunctionItem(deps: CopyDeps, relation: RelationLike, row: Row, { edited, loaded }: RelatedRow): boolean {
  const junctionField = relation.meta!.junction_field!;
  const item = row[junctionField];
  const itemRelation = junctionRelation(deps, relation);
  const target = itemRelation ? targetOf(itemRelation, row) : null;
  if (!isRow(item) || !target) return true;

  const pkField = deps.getPrimaryKeyField(target);
  const key = item[pkField];
  if (itemRelation!.related_collection || isSystemCollection(target)) {
    if (hasKey(key)) row[junctionField] = placeKeyed(deps, itemRelation!, item, target, loaded);
    else if (edited && !isSystemCollection(target)) row[junctionField] = createdObject(deps, target, item, true);
    else return false;
    return true;
  }
  if (!hasKey(key)) row[junctionField] = createdObject(deps, target, item, edited);
  else if (edited) row[junctionField] = placeKeyed(deps, itemRelation!, item, target, loaded);
  else row[junctionField] = carriesContent(item, pkField) ? createdObject(deps, target, item, false) : key;
  return true;
}

/**
 * A related row as a row of the copy: without its parent foreign key (the API points the row at the
 * copy); its junction item, m2o/a2o objects and lists are placed like the copied item's. Like native
 * clearPrimaryKey (use-item 423-427) only a generated key is removed, a manually entered one stays - in
 * a created row as well; rows are staged as creates (R38), so a kept key of an existing row makes the
 * save fail instead of moving the row (known issue, as natively). Null when the row cannot be copied.
 */
function copyRow(deps: CopyDeps, relation: RelationLike, entry: RelatedRow): Row | null {
  const { row, edited, loaded } = entry;
  const { [relation.field]: _parent, ...copy } = row;
  if (deps.generatedKey(relation.collection)) delete copy[deps.getPrimaryKeyField(relation.collection)];
  dropUnresolved(deps, relation.collection, copy);

  const junctionField = relation.meta?.junction_field ?? undefined;
  if (junctionField && !placeJunctionItem(deps, relation, copy, entry)) return null;
  placeObjects(deps, relation.collection, copy, placeNested(edited, loaded), (field) => field !== junctionField);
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
function copyRelations(deps: CopyDeps, collection: string, item: Row, loaded: Row, asLoaded: Row = loaded, skipped: readonly string[] = []): void {
  for (const relation of o2mRelations(deps, collection)) {
    const field = relation.meta!.one_field!;
    if (!(field in item)) continue;
    const rows = skipped.includes(field) ? [] : relatedRows(deps, relation, item[field], loaded[field], asLoaded[field]);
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
 * R37 with unsaved edits: when the copy duplicates the loaded related object, edits of that same item
 * (its key in the edits) are merged into the duplicate (native merge, use-item 325-328) and never
 * written into the shared item - whether the copy shares or duplicates never depends on a drawer edit.
 * Undefined when R37 does not duplicate the loaded value or the edits name another item.
 */
function duplicateWithEdits(deps: CopyDeps, relation: RelationLike, asLoaded: Row, item: Row, comparisonKeys: readonly string[][]): Row | undefined {
  const target = relation.related_collection;
  if (!target || isSystemCollection(target)) return undefined;
  const pkField = deps.getPrimaryKeyField(target);
  const loadedObject = asLoaded[relation.field];
  if (!isRow(loadedObject) || !carriesContent(loadedObject, pkField) || !hasKey(loadedObject[pkField])) return undefined;
  if (keyString(editedKeyOf(deps, relation, item)) !== keyString(loadedObject[pkField])) return undefined;

  // The duplicate is the copy data of the item: keys loaded only for comparisons below it are removed
  // (its nested items stay R37 duplicates), the item as loaded keeps them for the comparisons
  const merged = deepClone(loadedObject);
  for (const keyPath of comparisonKeys) {
    if (keyPath.length > 2 && keyPath[0] === relation.field) removeComparisonKey(deps, target, merged, keyPath.slice(1));
  }
  const edit = item[relation.field];
  if (isRow(edit)) mergeEdit(deps, target, merged, edit, loadedObject);
  return createdObject(deps, target, merged, false, { loaded: loadedObject });
}

/** Key of the item the unsaved edits set for a direct m2o (a bare key or a keyed object), undefined when none */
function editedKeyOf(deps: CopyDeps, relation: RelationLike, edits: Row): unknown {
  const edit = edits[relation.field];
  return isRow(edit) ? edit[deps.getPrimaryKeyField(relation.related_collection!)] : edit;
}

/**
 * Key paths of the m2o/a2o items the unsaved edits name by key - on the copied item, inside update
 * entries of its rows and inside those items ("children.category.id", "content.item:text.id") - so the
 * copy can load the key of an item that R37 or native clearJunctionRelatedKey would duplicate and tell
 * whether the edits name that same item (R47 d at every level). An a2o item is scoped to the collection
 * its row names, or else to the collections the Duplication Fields scope it to.
 */
function keyedEditPaths(deps: CopyDeps, collection: string, edits: Row, configured: readonly string[] | null, path: string[] = []): string[][] {
  const paths: string[][] = [];
  const follow = (field: string, segment: string, target: string) => {
    const value = edits[field];
    const pkField = deps.getPrimaryKeyField(target);
    const fieldPath = [...path, segment];
    if (hasKey(isRow(value) ? value[pkField] : value)) paths.push([...fieldPath, pkField]);
    if (isRow(value)) paths.push(...keyedEditPaths(deps, target, value, configured, fieldPath));
  };
  for (const relation of deps.getRelationsForCollection(collection)) {
    const target = relation.related_collection;
    if (relation.collection === collection && relation.field in edits) {
      if (target && !isSystemCollection(target)) follow(relation.field, relation.field, target);
      if (!target) {
        const named = a2oCollection(relation, edits);
        for (const scope of named ? [named] : scopedCollections(configured, path, relation.field)) {
          follow(relation.field, scopedSegment(relation.field, scope), scope);
        }
      }
    }
    const oneField = target === collection ? relation.meta?.one_field : null;
    if (oneField && isChangesObject(edits[oneField])) {
      for (const entry of listOf((edits[oneField] as M2AChanges).update).filter(isRow)) {
        paths.push(...keyedEditPaths(deps, relation.collection, entry, configured, [...path, oneField]));
      }
    }
  }
  return paths;
}

/**
 * Removes a key loaded only for comparisons from loaded data of a collection, so R37 treats its item as
 * configured; a scoped a2o segment ("item:text") only reaches rows naming that collection
 */
function removeComparisonKey(deps: CopyDeps, collection: string, value: unknown, path: readonly string[]): void {
  if (Array.isArray(value)) {
    for (const entry of value) removeComparisonKey(deps, collection, entry, path);
    return;
  }
  if (!isRow(value) || path.length === 0) return;
  const [segment, ...rest] = path;
  if (rest.length === 0) {
    delete value[segment];
    return;
  }
  const step = pathStep(deps, collection, segment);
  if (!step || (step.collectionField && value[step.collectionField] !== step.collection)) return;
  removeComparisonKey(deps, step.collection, value[firstField(segment)], rest);
}

/** Direct m2o relations of a collection to a collection that is no system collection (those R37 may duplicate) */
function duplicableRelations(deps: CopyDeps, collection: string): RelationLike[] {
  return deps.getRelationsForCollection(collection).filter(
    (relation) => relation.collection === collection && !!relation.related_collection && !isSystemCollection(relation.related_collection),
  );
}

/**
 * Copy of a block item that exists only in this form (new, duplicated or staged by a version): native
 * "Save as Copy" with nothing loaded - its data are the edits, kept as staged (R36 #9: a new related
 * item stays a nested create, see placeEdited), only existing related rows never reach the copy (B1).
 */
export function buildLocalItemCopy(itemDeps: ItemCopyDeps, collection: string, source: Record<string, unknown>): Record<string, unknown> {
  const deps = forOneCopy(itemDeps);
  const item = withoutKeys(deps, collection, deepClone(source));
  placeObjects(deps, collection, item, placeEdited(undefined));
  dropUnresolved(deps, collection, item);
  copyRelations(deps, collection, item, {});
  addCopySuffix(deps, collection, item);
  return item;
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
  // R37 with edits: the key of a duplicated m2o is needed to tell whether the edits name the same item
  const withKeys = keyedEditPaths(deps, collection, unsavedEdits, deps.getDuplicationFields(collection));

  const { fields, deep, comparisonKeys } = loadQuery(deps, collection, copyable, { skipped, unresolvedOf: deps.unresolved, withKeys });

  // No field left to request (all through relations the role cannot resolve): nothing is loaded - an
  // empty field list would make the API return every field (G2 round 3 #7). SEC-1 helper: every
  // segment is encoded, dot segments are refused.
  const response = fields.length > 0 ? await deps.api.get(encodedPath`/items/${collection}/${sourceKey}`, { params: { fields, deep } }) : null;
  const primaryKeyField = deps.getPrimaryKeyField(collection);
  const asLoaded = deepClone(response?.data.data ?? {});
  const loaded = deepClone(asLoaded);
  for (const keyPath of comparisonKeys) removeComparisonKey(deps, collection, loaded, keyPath);
  placeObjects(deps, collection, loaded, placeLoaded);

  // Native 267-272: the unsaved edits replace loaded values field by field, the primary key is cleared
  const item = withoutKeys(deps, collection, loaded);
  const edited = new Set(Object.keys(unsavedEdits).filter((key) => key !== primaryKeyField));
  for (const key of edited) item[key] = deepClone(unsavedEdits[key]);
  for (const relation of duplicableRelations(deps, collection)) {
    const duplicate = edited.has(relation.field) ? duplicateWithEdits(deps, relation, asLoaded, item, comparisonKeys) : undefined;
    if (duplicate) {
      item[relation.field] = duplicate;
      edited.delete(relation.field);
    }
  }
  // Linking is applied again to the edited relations: a copy never carries edits of shared records (G2-2 #3)
  placeObjects(deps, collection, item, placeEdited(asLoaded), (field) => edited.has(field));
  const dropped = dropUnresolved(deps, collection, item);

  // Unreadable relations are left out of the copy
  copyRelations(deps, collection, item, loaded, asLoaded, skipped);
  addCopySuffix(deps, collection, item);

  return { item, skipped: [...skipped, ...dropped.filter((field) => !skipped.includes(field))] };
}
