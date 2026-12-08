/**
 * Where an item can be used, read from Directus' own data model (Task 14).
 *
 * Every relation that can hold the key of an item of a collection C is a "usage reference":
 * - an M2A field: the a2o relation of its junction (`related_collection` null) - every one, whatever
 *   collections it allows today (rows stay when the allowed collections change, #3); the junction's other
 *   relation leads to the parent item and names the parent's field (`meta.one_field`)
 * - an M2M (or translations) field: a junction relation pointing at C; the junction's other relation leads
 *   to the parent like above
 * - a plain M2O: a relation pointing at C from a collection that is no junction; the referencing item
 *   itself uses C, in its m2o field
 *
 * Fields of C itself are no usages of C: a junction whose other side shows no field for it (an a2o, or a
 * relation without `one_field`) belongs to C's own M2A field, translations or tags; an M2O whose
 * `one_field` is an O2M alias on C holds C's own children (gallery items, slides, a tree - R53). A junction
 * whose other relation the role cannot see is kept without a parent: its rows are usages nothing can show
 * here, so the usage of their items cannot be verified.
 *
 * R53 applies to the usage badges only (R53b): such an M2O may as well be a field of another collection that
 * merely has a reverse alias on C (Directus offers to create one with every M2O, e.g. `articles.hero`), and
 * deleting the item clears or cascades it. The delete check reads them too (findO2MReferences).
 *
 * Mirrors the relation model of the native composables (use-relation-m2a / -m2m / -o2m / -m2o).
 */
import type { RelationLike } from '../utils/m2a-relation';
import { resolvePrimaryKeyField, type PrimaryKeyFieldsStore } from '../utils/primary-key';
import { encodedPath } from '../utils/url-safety';
import { isAdminUser, type AdminUserStoreLike } from '../utils/collection-access';
import { TITLE_FIELDS, renderSimpleTemplate, simpleTemplateFields } from '../utils/helpers';
import { isSystemCollection, SYSTEM_COLLECTION_PREFIX } from './item-copy-schema';
import type { ItemRef, UsageLocation } from './usage-service';

/** Request every matching row: a usage must never be cut off by the default query limit */
const UNLIMITED = -1;
/**
 * Ask for the number of matching rows as well: a server with QUERY_LIMIT_MAX answers `limit=-1` with at most
 * that many rows, so rows left out are detected instead of being taken for "not used"
 */
const USAGE_COUNT_META = 'filter_count';
/** Separates the values of an `_in` list and the names of `fields` in the encoded query */
const LIST_SEPARATOR = ',';

/** Where the titles of the places that use an item come from */
export interface UsageTitleSource {
  /** Fields to read for the title of an item of the collection; null when it has no title to show */
  fieldsOf(collection: string): string[] | null;
  /** The title of an item read with those fields; null when it is empty */
  titleOf(collection: string, item: Record<string, unknown>): string | null;
}

/** What the usage check reads from the data model */
export interface UsageSchema {
  /** Every relation the current user can see; null when they cannot be listed (usage is then not verified) */
  relations(): readonly RelationLike[] | null;
  /** Primary key field of a collection */
  primaryKeyFieldOf(collection: string): string;
  /**
   * Whether the current user reads everything (admin). Only then is usage complete: a client cannot see what
   * the role may not read - hidden relations, junction rows filtered by item permissions (R52).
   */
  isAdmin?(): boolean;
  /** Titles of the places that use an item; without it they are shown as "collection #key" */
  titles?: UsageTitleSource;
}

/** The part of the Directus relations store the usage check reads */
export interface RelationsListStore {
  relations?: unknown;
}

/** The parts of the Directus fields store the usage check reads */
export interface UsageFieldsStore extends PrimaryKeyFieldsStore {
  getFieldsForCollection?(collection: string): Array<{ field?: string }> | null | undefined;
}

/** The part of the Directus collections store the titles are read from */
export interface UsageCollectionsStore {
  getCollection?(collection: string): { meta?: { display_template?: string | null } | null } | null | undefined;
}

/** The Directus app stores the data model of the usage check is read from */
export interface UsageSchemaStores {
  relationsStore: RelationsListStore | null | undefined;
  fieldsStore?: UsageFieldsStore | null;
  userStore?: AdminUserStoreLike | null;
  /** Without it no titles are loaded */
  collectionsStore?: UsageCollectionsStore | null;
}

/** Where the rows of a usage reference are shown */
export interface UsageParent {
  /** Collection of the item that uses the referenced item */
  collection: string;
  /** Field of a junction row naming the parent's key; null when the referencing row is the parent itself */
  keyField: string | null;
  /** The parent's field that shows the item: its M2A / M2M alias field, or the m2o field itself */
  field: string;
}

/** Rows of one collection that can hold the key of an item (see the file comment) */
export interface UsageReference {
  /** Collection whose rows hold the key: a junction collection or the referencing collection itself */
  collection: string;
  /** Its primary key field */
  primaryKeyField: string;
  /** Field holding the item's key */
  itemField: string;
  /** Field holding the item's collection (the a2o of an M2A junction); null for a relation to one collection */
  collectionField: string | null;
  /** Collections of the check whose items its rows can hold */
  targets: string[];
  /** Sort field of the junction; null without one */
  sortField: string | null;
  /** Where its rows are shown; null when the role cannot see the junction's other side */
  parent: UsageParent | null;
}

/** A GET of the rows of a usage reference that hold one of the given items */
export interface UsageRequest {
  path: string;
  /** The filter as JSON and the fields as a list - like the Directus SDK sends them: compact and predictable */
  params: { filter: string; fields: string; limit: number; meta: string };
}

/**
 * What a row of a usage reference says:
 * - usage: the row uses the item at the location
 * - hidden: the row uses the item in a place the role cannot see (no parent): the usage is not verified
 * - none: the row uses no item (an a2o without key, a junction row whose parent was removed)
 * - unreadable: a field the check needs is missing - the role cannot read it
 */
export type UsageRowReading =
  | { kind: 'usage'; item: ItemRef; location: UsageLocation }
  | { kind: 'hidden'; item: ItemRef }
  | { kind: 'none' }
  | { kind: 'unreadable' };

function isRelationLike(value: unknown): value is RelationLike {
  const relation = value as RelationLike | null;
  return typeof relation === 'object' && relation !== null &&
    typeof relation.collection === 'string' && typeof relation.field === 'string';
}

/**
 * Titles from the collection's display template when it names fields of the item only, else from its first
 * title-like field (TITLE_FIELDS); no title for a collection with neither.
 */
function createTitleSource(collectionsStore: UsageCollectionsStore, fieldsStore: UsageFieldsStore | null | undefined): UsageTitleSource {
  const templateOf = (collection: string) => collectionsStore.getCollection?.(collection)?.meta?.display_template ?? null;
  const titleFieldOf = (collection: string): string | null => {
    const names = new Set((fieldsStore?.getFieldsForCollection?.(collection) ?? []).map((field) => field?.field));
    return TITLE_FIELDS.find((field) => names.has(field)) ?? null;
  };
  return {
    fieldsOf: (collection) => {
      const templateFields = simpleTemplateFields(templateOf(collection));
      if (templateFields) return templateFields;
      const titleField = titleFieldOf(collection);
      return titleField ? [titleField] : null;
    },
    titleOf: (collection, item) => {
      const template = templateOf(collection);
      if (simpleTemplateFields(template)) return renderSimpleTemplate(template!, item);
      const titleField = titleFieldOf(collection);
      const value = titleField ? item[titleField] : null;
      return typeof value === 'string' && value.trim() !== '' ? value : null;
    }
  };
}

/**
 * The data model as the Directus app stores hold it. Relations are read anew on every call (the store is
 * hydrated again after schema changes). Every M2A field has two relations, so an empty list is a store
 * that is not loaded - never "nothing is related".
 */
export function createUsageSchema(stores: UsageSchemaStores): UsageSchema {
  const { relationsStore, fieldsStore, userStore, collectionsStore } = stores;
  return {
    relations: () => {
      const relations = relationsStore?.relations;
      if (!Array.isArray(relations) || relations.length === 0) return null;
      return relations.filter(isRelationLike);
    },
    primaryKeyFieldOf: (collection) => resolvePrimaryKeyField(fieldsStore, collection),
    isAdmin: () => isAdminUser(userStore),
    ...(collectionsStore ? { titles: createTitleSource(collectionsStore, fieldsStore) } : {})
  };
}

/**
 * Collections whose items a relation can hold: the related collection, or - for an a2o - every requested
 * collection: its allowed collections may have changed while rows of others remain (#3)
 */
function heldCollections(relation: RelationLike, wanted: ReadonlySet<string>): readonly string[] {
  if (relation.related_collection) return [relation.related_collection];
  return relation.meta?.one_collection_field ? [...wanted] : [];
}

/** An M2O (no junction) whose O2M alias is shown on the referenced collection: R53 leaves it out of the usage */
function isAliasedM2O(relation: RelationLike): boolean {
  return !relation.meta?.junction_field && !!relation.related_collection && !!relation.meta?.one_field;
}

/**
 * Where the rows of a relation are shown. undefined: the junction belongs to a field of the referenced item
 * itself (no usage); null: the junction's other relation is not visible to the role.
 */
function parentOf(
  relations: readonly RelationLike[],
  relation: RelationLike
): { parent: UsageParent; sortField: string | null } | null | undefined {
  const junctionField = relation.meta?.junction_field;
  if (!junctionField) {
    return { parent: { collection: relation.collection, keyField: null, field: relation.field }, sortField: null };
  }
  const other = relations.find((candidate) => candidate.collection === relation.collection && candidate.field === junctionField);
  if (!other) return null;
  const field = other.meta?.one_field;
  if (!other.related_collection || !field) return undefined;
  return {
    parent: { collection: other.related_collection, keyField: other.field, field },
    sortField: other.meta?.sort_field ?? null
  };
}

/**
 * The references of the relations that can hold the key of an item of the given collections: the usages, or
 * (`aliased`) the M2O relations whose O2M alias is shown on the item's collection (R53, R53b)
 */
function referencesOf(
  relations: readonly RelationLike[],
  collections: Iterable<string>,
  primaryKeyFieldOf: (collection: string) => string,
  aliased: boolean
): UsageReference[] {
  const wanted = new Set(collections);
  const references: UsageReference[] = [];
  for (const relation of relations) {
    if (isAliasedM2O(relation) !== aliased) continue;
    const targets = heldCollections(relation, wanted).filter((collection) => wanted.has(collection));
    if (targets.length === 0) continue;
    const shown = parentOf(relations, relation);
    if (shown === undefined) continue;
    references.push({
      collection: relation.collection,
      primaryKeyField: primaryKeyFieldOf(relation.collection),
      itemField: relation.field,
      collectionField: relation.related_collection ? null : relation.meta?.one_collection_field ?? null,
      targets: [...new Set(targets)],
      sortField: shown?.sortField ?? null,
      parent: shown?.parent ?? null
    });
  }
  return references;
}

/**
 * Every relation that can hold the key of an item of the given collections, one reference per relation for
 * all of them (an M2A junction is asked for all its collections at once). An M2O whose O2M alias is shown on
 * the item's collection is no usage (R53, see findO2MReferences).
 */
export function findUsageReferences(
  relations: readonly RelationLike[],
  collections: Iterable<string>,
  primaryKeyFieldOf: (collection: string) => string
): UsageReference[] {
  return referencesOf(relations, collections, primaryKeyFieldOf, false);
}

/**
 * The M2O relations of the given collections that the usage leaves out because they show as an O2M field on
 * them (R53): the item's own child rows (gallery items, slides) and M2O fields of other collections with a
 * reverse alias (`articles.hero`). Deleting the item clears or cascades them, so the delete check reads them
 * as well and the dialog shows them grouped per relation (R53b); the badges never do.
 */
export function findO2MReferences(
  relations: readonly RelationLike[],
  collections: Iterable<string>,
  primaryKeyFieldOf: (collection: string) => string
): UsageReference[] {
  return referencesOf(relations, collections, primaryKeyFieldOf, true);
}

/**
 * The collections whose items hold (or show) items of the given collection in a field of their own: the
 * collection of an M2O (an a2o: of every collection - its allowed collections may have changed, #3) and the
 * related collection of an M2O that has an O2M alias there. M2M and M2A fields are covered through their
 * junction: the parent shows the junction rows (O2M), a junction row holds the item.
 */
function holdersOf(relations: readonly RelationLike[], collection: string): string[] {
  const holders: string[] = [];
  for (const relation of relations) {
    const holdsCollection = relation.related_collection
      ? relation.related_collection === collection
      : !!relation.meta?.one_collection_field;
    if (holdsCollection) holders.push(relation.collection);
    if (relation.collection === collection && relation.related_collection && relation.meta?.one_field) {
      holders.push(relation.related_collection);
    }
  }
  return holders;
}

/**
 * Every collection whose items can reach an item of the given collections through relations - the
 * transitive closure upwards (cycle-safe): the direct parents, the collections whose M2O, O2M, M2M or M2A
 * fields reach those parents, and so on, junction collections included (final review #1). A saved content
 * version of any of them can hold a nested change that uses the item: Directus stores the change of a
 * section's blocks made in a campaign's form on the campaign's version. Every relation counts here, also the
 * ones the usage leaves out (R53). The given collections are part of it only when they reach themselves.
 * A directus_* collection is named when it reaches the item but never followed further up: system
 * collections hold no content versions of block content, and almost every collection reaches
 * directus_users or directus_files (controller ruling).
 */
export function collectionsReaching(relations: readonly RelationLike[], collections: Iterable<string>): string[] {
  const reached = new Set<string>();
  const queue = [...new Set(collections)];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const holder of holdersOf(relations, next)) {
      if (reached.has(holder)) continue;
      reached.add(holder);
      if (!isSystemCollection(holder)) queue.push(holder);
    }
  }
  return [...reached];
}

/** Path of the items of a collection: /items/:collection, or the own endpoint of a system collection */
export function itemsPath(collection: string): string {
  return isSystemCollection(collection)
    ? encodedPath`/${collection.slice(SYSTEM_COLLECTION_PREFIX.length)}`
    : encodedPath`/items/${collection}`;
}

/** Fields a usage reference needs from its rows to tell where they use an item */
function requiredFields(reference: UsageReference): string[] {
  return [
    reference.primaryKeyField,
    reference.itemField,
    ...(reference.collectionField ? [reference.collectionField] : []),
    ...(reference.parent?.keyField ? [reference.parent.keyField] : [])
  ];
}

/** Unique values, compared as strings (keys of different types that are the same key) */
function uniqueByString<T>(values: T[]): T[] {
  const seen = new Set<string>();
  return values.filter((value) => {
    const key = String(value);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The request for the rows of a reference that hold one of the items: all their collections and keys in one
 * request. An a2o stores keys as strings, so they are sent as strings; an m2o gets them as they are.
 */
export function usageRequest(reference: UsageReference, items: ItemRef[]): UsageRequest {
  const keyFilter = reference.collectionField
    ? { [reference.itemField]: { _in: uniqueByString(items.map((item) => String(item.id))) } }
    : { [reference.itemField]: { _in: uniqueByString(items.map((item) => item.id)) } };
  const filter = reference.collectionField
    ? { _and: [{ [reference.collectionField]: { _in: uniqueByString(items.map((item) => item.collection)) } }, keyFilter] }
    : keyFilter;
  const fields = [...new Set([...requiredFields(reference), ...(reference.sortField ? [reference.sortField] : [])])];
  return {
    path: itemsPath(reference.collection),
    params: { filter: JSON.stringify(filter), fields: fields.join(LIST_SEPARATOR), limit: UNLIMITED, meta: USAGE_COUNT_META }
  };
}

/** Length of the query string of a request with every parameter percent-encoded (an upper bound of what is sent) */
export function usageQueryLength(request: Pick<UsageRequest, 'params'>): number {
  return Object.entries(request.params)
    .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`)
    .join('&').length;
}

/** Encoded length a value adds to an `_in` list of the JSON filter (with its separator) */
function listEntryLength(value: string | number): number {
  return encodeURIComponent(JSON.stringify(value) + LIST_SEPARATOR).length;
}

/**
 * The items of a reference in request-sized chunks: at most `maxItems` items and a query string of at most
 * `maxQueryLength` characters each (#8: a long URL is refused with 414). The length is added up per key and
 * collection, as they extend the request's `_in` lists.
 */
export function chunkUsageItems(reference: UsageReference, items: ItemRef[], maxItems: number, maxQueryLength: number): ItemRef[][] {
  const baseLength = usageQueryLength(usageRequest(reference, []));
  const keyOf = (item: ItemRef) => (reference.collectionField ? String(item.id) : item.id);
  const chunks: ItemRef[][] = [];
  let current: ItemRef[] = [];
  let length = baseLength;
  let keys = new Set<string>();
  let collections = new Set<string>();

  /** What an item adds to the query of the current chunk: its key and collection, unless already listed */
  const addedLength = (item: ItemRef): number =>
    (keys.has(String(keyOf(item))) ? 0 : listEntryLength(keyOf(item))) +
    (reference.collectionField && !collections.has(item.collection) ? listEntryLength(item.collection) : 0);

  for (const item of items) {
    if (current.length > 0 && (current.length >= maxItems || length + addedLength(item) > maxQueryLength)) {
      chunks.push(current);
      current = [];
      length = baseLength;
      keys = new Set();
      collections = new Set();
    }
    length += addedLength(item);
    keys.add(String(keyOf(item)));
    collections.add(item.collection);
    current.push(item);
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

const hasValue = (value: unknown): boolean => value !== null && value !== undefined && value !== '';

/** What a row of a usage reference says (see UsageRowReading) */
export function readUsageRow(reference: UsageReference, row: unknown): UsageRowReading {
  if (typeof row !== 'object' || row === null) return { kind: 'unreadable' };
  const record = row as Record<string, unknown>;
  if (!requiredFields(reference).every((field) => Object.prototype.hasOwnProperty.call(record, field))) {
    return { kind: 'unreadable' };
  }

  const itemKey = record[reference.itemField];
  const itemCollection = reference.collectionField ? record[reference.collectionField] : reference.targets[0];
  if (!hasValue(itemKey) || typeof itemCollection !== 'string') return { kind: 'none' };
  const item: ItemRef = { collection: itemCollection, id: itemKey as string | number };

  const { parent } = reference;
  if (!parent) return { kind: 'hidden', item };

  const ownKey = record[reference.primaryKeyField] as string | number;
  const parentKey = parent.keyField ? record[parent.keyField] : ownKey;
  if (!hasValue(parentKey)) return { kind: 'none' };

  const location: UsageLocation = { collection: parent.collection, id: parentKey as string | number, field: parent.field };
  if (parent.keyField) location.junction_id = ownKey;
  const sort = reference.sortField ? record[reference.sortField] : undefined;
  if (typeof sort === 'number') location.sort = sort;
  return { kind: 'usage', item, location };
}
