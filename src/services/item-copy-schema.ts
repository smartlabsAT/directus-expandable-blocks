/**
 * Schema lookups of the copy service (item-copy.ts): relations of a collection, where a field path
 * of the "Duplication Fields" leads, and the fields the copy loads.
 */
import { isGeneratedKeyField } from '../utils/m2a-relation';

/** Fetch every nested row; nested lists are cut at QUERY_LIMIT_DEFAULT otherwise */
const UNLIMITED = -1;
/** Separates the segments of a field path ("author.name") */
const PATH_SEPARATOR = '.';
/** Field path segment that selects every field of its level */
const WILDCARD = '*';
/** Separates an a2o field from the collection a path scopes it to ("item:text") */
const SCOPE_SEPARATOR = ':';
/** Prefix of Directus' system collections (directus_files, directus_users, ...) */
const SYSTEM_COLLECTION_PREFIX = 'directus_';
/** Field specials Directus gives relational alias fields (data model: setSpecialForLocalType) */
const ALIAS_SPECIALS: readonly string[] = ['o2m', 'm2m', 'files', 'm2a', 'translations'];
/** Field specials Directus gives relational fields (data model: setSpecialForLocalType) */
const RELATIONAL_SPECIALS: readonly string[] = ['m2o', 'file', ...ALIAS_SPECIALS];
/** Field type of fields without a column (relational aliases, presentation fields, groups) */
const ALIAS_TYPE = 'alias';
/** Special of alias fields that never hold data (presentation fields, groups) */
const NO_DATA_SPECIAL = 'no-data';
/** Special of a translations field */
const TRANSLATIONS_SPECIAL = 'translations';
/** Specials of fields the API fills in itself (who and when created / updated) */
const AUTO_SPECIALS: readonly string[] = ['user-created', 'user-updated', 'date-created', 'date-updated'];

export interface RelationLike {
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

export type Row = Record<string, unknown>;

/** The REST `deep` parameter: per relational field its query (`_limit`, `_filter`) and the queries of its fields */
interface DeepQuery {
  [key: string]: unknown;
}

/** What the copy loads: the fields and the queries of the related lists */
export interface LoadQuery {
  fields: string[];
  deep: DeepQuery;
  /** Keys requested only to compare loaded items with the edits (paths of withKeys that were added) */
  comparisonKeys: string[][];
}

/** Duplication Fields the copy leaves out of its request and keys it adds */
export interface LoadOptions {
  /** Fields of the copied item no path may load (unreadable relations, unresolved lists) */
  skipped: readonly string[];
  /** The relational fields of a collection whose relation the role cannot resolve (R41), on every level of a path */
  unresolvedOf?: (collection: string) => readonly UnresolvedField[];
  /**
   * Key paths of m2o items the unsaved edits name by key ("children.category.id"): a key is loaded when
   * a path expands its item, so the copy can tell whether the edits name the loaded item (R47 d)
   */
  withKeys?: readonly string[][];
}

/** A relational field whose relation the role cannot resolve (R41) */
export interface UnresolvedField {
  field: string;
  /** An alias (o2m-type list) - its value is never copied; a non-alias field keeps a bare key */
  alias: boolean;
}

/**
 * Rows of a list (the junction rows of an m2a) restricted to the collections their a2o names in the
 * Duplication Fields ("content.item:text.title" copies only rows of "text")
 */
interface CollectionFilter {
  /** Field path of the list */
  path: string[];
  /** Field of the rows naming their a2o's collection */
  collectionField: string;
  collections: string[];
}

/** The parts of a Directus field (fields store) the copy reads */
interface FieldLike {
  field: string;
  type?: string;
  schema?: { has_auto_increment?: boolean } | null;
  meta?: { special?: string[] | null } | null;
}

/** One step along a field path: the collection it leads to */
export interface PathStep {
  collection: string;
  /** The step is an o2m-type relation (rows of another collection point to the item) */
  o2m: boolean;
  /** Item field of the junction rows the step leads to (m2m, translations, m2a) */
  junctionField?: string;
  /** Field naming the collection of an a2o the step is scoped to */
  collectionField?: string;
}

export function isRow(value: unknown): value is Row {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function hasKey(key: unknown): boolean {
  return key !== undefined && key !== null && key !== '';
}

/**
 * Whether records of a collection are always linked by key in copies, never duplicated (R39): a
 * second directus_files record would point to the same physical file, and a partial field set of a
 * system record fails on save
 */
export function isSystemCollection(collection: string): boolean {
  return collection.startsWith(SYSTEM_COLLECTION_PREFIX);
}

function isFieldLike(value: unknown): value is FieldLike {
  return isRow(value) && typeof value.field === 'string';
}

/** Fields of a collection as the fields store knows them */
function fieldsOf(deps: ItemCopyDeps, collection: string): FieldLike[] {
  return deps.getFields(collection).filter(isFieldLike);
}

function specialsOf(field: FieldLike | undefined): readonly string[] {
  return field?.meta?.special ?? [];
}

/**
 * Whether the primary key of a collection is generated (auto-increment or uuid special): native
 * "Save as Copy" removes only such keys from copied rows (clearPrimaryKey, use-item 423-427). An
 * unknown key field counts as generated: the key is removed, as the copy did before.
 */
export function hasGeneratedKey(deps: ItemCopyDeps, collection: string): boolean {
  const pkField = deps.getPrimaryKeyField(collection);
  return isGeneratedKeyField(fieldsOf(deps, collection).find((candidate) => candidate.field === pkField));
}

/** Fields the API fills in itself on create (user_created, date_created, ...), told apart by their special, never by name */
export function autoFields(deps: ItemCopyDeps, collection: string): string[] {
  return fieldsOf(deps, collection)
    .filter((field) => specialsOf(field).some((special) => AUTO_SPECIALS.includes(special)))
    .map((field) => field.field);
}

/** The translations fields of a collection (fields store special) */
export function translationsFields(deps: ItemCopyDeps, collection: string): string[] {
  return fieldsOf(deps, collection).filter((field) => specialsOf(field).includes(TRANSLATIONS_SPECIAL)).map((field) => field.field);
}

/** Fields of a collection the fields store marks relational, whether or not the role can resolve their relation */
export function relationalFieldNames(deps: ItemCopyDeps, collection: string): string[] {
  return fieldsOf(deps, collection).filter(isRelationalField).map((field) => field.field);
}

/** Whether the fields store marks a field relational: a relational special, or an alias that holds data */
function isRelationalField(field: FieldLike): boolean {
  const specials = specialsOf(field);
  if (specials.some((special) => RELATIONAL_SPECIALS.includes(special))) return true;
  return field.type === ALIAS_TYPE && !specials.includes(NO_DATA_SPECIAL);
}

/** Whether the relations store resolves a field: its m2o/a2o relation, or its o2m relation incl. the junction's item relation */
function resolvesRelation(deps: ItemCopyDeps, collection: string, field: string): boolean {
  return deps.getRelationsForCollection(collection).some((relation) => {
    if (relation.collection === collection && relation.field === field) return true;
    if (relation.related_collection !== collection || relation.meta?.one_field !== field) return false;
    return !relation.meta?.junction_field || junctionRelation(deps, relation) !== undefined;
  });
}

/**
 * Relational fields of a collection whose relation cannot be resolved for the role (R41): Directus
 * leaves a relation out of the relations store when the role cannot read one of its fields
 * (relations.ts filterForbidden), so the copy could neither link nor copy an object or a list - a key
 * list would move the rows, a loaded object would be written into the shared row. An o2m-type relation
 * whose junction lacks its item relation counts as unresolved as well.
 */
export function unresolvedRelationalFields(deps: ItemCopyDeps, collection: string): UnresolvedField[] {
  const unresolved: UnresolvedField[] = fieldsOf(deps, collection)
    .filter((field) => isRelationalField(field) && !resolvesRelation(deps, collection, field.field))
    .map((field) => ({ field: field.field, alias: field.type === ALIAS_TYPE || specialsOf(field).some((special) => ALIAS_SPECIALS.includes(special)) }));
  for (const relation of o2mRelations(deps, collection)) {
    const field = relation.meta!.one_field!;
    if (!resolvesRelation(deps, collection, field) && !unresolved.some((entry) => entry.field === field)) unresolved.push({ field, alias: true });
  }
  return unresolved;
}

/** o2m-type relations of a collection: translations, o2m children, m2m/m2a junction rows */
export function o2mRelations(deps: ItemCopyDeps, collection: string): RelationLike[] {
  return deps.getRelationsForCollection(collection).filter(
    (relation) => relation.related_collection === collection && !!relation.meta?.one_field,
  );
}

/** The junction's relation to the item a junction row points to (m2m, translations: m2o; m2a: a2o) */
export function junctionRelation(deps: ItemCopyDeps, relation: RelationLike): RelationLike | undefined {
  const junctionField = relation.meta?.junction_field;
  if (!junctionField) return undefined;
  return deps
    .getRelationsForCollection(relation.collection)
    .find((candidate) => candidate.collection === relation.collection && candidate.field === junctionField);
}

/** Collection the a2o of a relation points to in this row, null when the row does not name one */
export function a2oCollection(relation: RelationLike, row: Row): string | null {
  const collectionField = relation.meta?.one_collection_field;
  const collection = collectionField ? row[collectionField] : null;
  return typeof collection === 'string' && collection ? collection : null;
}

/** Where a field path segment of a collection leads, or null for a plain field, a wildcard or an unscoped a2o */
export function pathStep(deps: ItemCopyDeps, collection: string, segment: string): PathStep | null {
  const [field, scope] = segment.split(SCOPE_SEPARATOR);
  for (const relation of deps.getRelationsForCollection(collection)) {
    if (relation.collection === collection && relation.field === field) {
      if (relation.related_collection) return scope ? null : { collection: relation.related_collection, o2m: false };
      return scope ? { collection: scope, o2m: false, collectionField: relation.meta?.one_collection_field ?? undefined } : null;
    }
    if (relation.related_collection === collection && relation.meta?.one_field === field && !scope) {
      return { collection: relation.collection, o2m: true, junctionField: relation.meta?.junction_field ?? undefined };
    }
  }
  return null;
}

/**
 * The Duplication Fields as native "Save as Copy" loads them, as one REST request:
 *  - an o2m field without sub fields gets its rows with every field (native loads them separately
 *    with the API's default fields: findExistingRelatedItems, use-item 382-421, no sub fields),
 *  - o2m rows of the copied item and of its rows get their key, so update entries and removals can be
 *    matched (native adds it, use-item 404),
 *  - an a2o scoped to a collection ("item:text") gets the field naming the collection, without
 *    which the API rejects the nested item (payload.ts 580-585).
 * Like native (get-graphql-query-fields 190-205, `__args` filter), a list whose rows' a2o a path scopes
 * to a collection is filtered to the collections the paths name.
 * Behind an m2o or a2o (author.name, seo.*) no row keys are added: native loads no key there and the
 * object is duplicated (R37). Records the copy links get their key on every level, also inside such
 * duplicated objects (G2-2 #8): the m2m/translations items of junction rows (R35) and records of
 * system collections (R39); nothing behind a linked record reaches the copy.
 */
function withRelatedKeys(deps: ItemCopyDeps, collection: string, configured: string[]): { fields: string[]; filters: CollectionFilter[] } {
  const fields = [...configured];
  const filters: CollectionFilter[] = [];
  const selectsAll = (path: string[]) => {
    const prefix = [...path, WILDCARD].join(PATH_SEPARATOR);
    return fields.some((field) => field === prefix || field.startsWith(`${prefix}${PATH_SEPARATOR}`));
  };
  const add = (path: string[], field: string) => {
    const candidate = [...path, field].join(PATH_SEPARATOR);
    if (!selectsAll(path) && !fields.includes(candidate)) fields.push(candidate);
  };
  const filterRows = (path: string[], collectionField: string, rowCollection: string) => {
    const key = path.join(PATH_SEPARATOR);
    const filter = filters.find((candidate) => candidate.path.join(PATH_SEPARATOR) === key);
    if (!filter) filters.push({ path, collectionField, collections: [rowCollection] });
    else if (!filter.collections.includes(rowCollection)) filter.collections.push(rowCollection);
  };

  for (const configuredPath of configured) {
    const segments = configuredPath.split(PATH_SEPARATOR);
    let current = collection;
    let junctionField: string | undefined;
    let insideObject = false;
    let inList = false;
    for (let index = 0; index < segments.length; index++) {
      const step = pathStep(deps, current, segments[index]);
      if (!step) break;
      const path = segments.slice(0, index + 1);
      const last = index === segments.length - 1;
      const junctionItem = !step.o2m && !step.collectionField && segments[index] === junctionField;
      const linkedRecord = junctionItem || (!step.o2m && isSystemCollection(step.collection));
      if (step.collectionField) {
        add(segments.slice(0, index), step.collectionField);
        // The copied item itself is never filtered (native would filter the root query)
        if (inList) filterRows(segments.slice(0, index), step.collectionField, step.collection);
      }
      if (!last && (linkedRecord || (!insideObject && step.o2m))) add(path, deps.getPrimaryKeyField(step.collection));
      else if (last && index === 0 && step.o2m) add(path, WILDCARD);
      // A linked record is sent as its key: nothing behind it reaches the copy
      if (linkedRecord) break;
      if (!step.o2m) insideObject = true;
      inList = step.o2m;
      junctionField = step.junctionField;
      current = step.collection;
    }
  }
  return { fields, filters };
}

/** The field a Duplication Field path (or one segment) starts with, without the collection an a2o path scopes it to */
export function firstField(path: string): string {
  return path.split(PATH_SEPARATOR)[0].split(SCOPE_SEPARATOR)[0];
}

/** The path segment of an a2o field scoped to a collection ("item:text") */
export function scopedSegment(field: string, collection: string): string {
  return `${field}${SCOPE_SEPARATOR}${collection}`;
}

/**
 * Collections the Duplication Fields scope an a2o field to below a path ("content.item:text.title"
 * scopes "item" below ["content"] to "text")
 */
export function scopedCollections(configured: readonly string[] | null, path: readonly string[], field: string): string[] {
  const collections: string[] = [];
  for (const configuredPath of configured ?? []) {
    const segments = configuredPath.split(PATH_SEPARATOR);
    if (segments.length <= path.length || path.some((segment, index) => segments[index] !== segment)) continue;
    const [segmentField, scope] = segments[path.length].split(SCOPE_SEPARATOR);
    if (segmentField === field && scope && !collections.includes(scope)) collections.push(scope);
  }
  return collections;
}

/**
 * Whether a Duplication Field path can be requested: not through a skipped field, and on no level
 * through a relation the role cannot resolve (R41) - the API would answer the whole request with 403.
 * An unresolved list is never requested, an unresolved m2o/file field only as its bare key.
 */
function isLoadable(deps: ItemCopyDeps, collection: string, path: string, options: LoadOptions): boolean {
  if (options.skipped.includes(firstField(path))) return false;
  const segments = path.split(PATH_SEPARATOR);
  let current = collection;
  for (let index = 0; index < segments.length; index++) {
    const [field, scope] = segments[index].split(SCOPE_SEPARATOR);
    const unresolved = options.unresolvedOf?.(current).find((entry) => entry.field === field);
    if (unresolved && (unresolved.alias || scope !== undefined || index < segments.length - 1)) return false;
    const step = pathStep(deps, current, segments[index]);
    if (!step) return true;
    current = step.collection;
  }
  return true;
}

/**
 * What the copy loads: the Duplication Fields (see withRelatedKeys), or every field and every readable
 * o2m row; the copyable lists of the item are loaded without a row limit
 */
export function loadQuery(deps: ItemCopyDeps, collection: string, copyable: RelationLike[], options: LoadOptions): LoadQuery {
  const { withKeys = [] } = options;
  const deep: DeepQuery = Object.fromEntries(copyable.map((relation) => [relation.meta!.one_field!, { _limit: UNLIMITED }]));
  const configured = deps.getDuplicationFields(collection);
  if (!configured || configured.length === 0) {
    // Native without Duplication Fields: every field, o2m rows with every field (use-item 393-404)
    return { fields: [WILDCARD, ...copyable.map((relation) => `${relation.meta!.one_field}${PATH_SEPARATOR}${WILDCARD}`)], deep, comparisonKeys: [] };
  }

  const { fields, filters } = withRelatedKeys(deps, collection, configured.filter((path) => isLoadable(deps, collection, path, options)));
  const comparisonKeys: string[][] = [];
  for (const keyPath of withKeys) {
    const prefix = `${keyPath.slice(0, -1).join(PATH_SEPARATOR)}${PATH_SEPARATOR}`;
    const expanded = fields.filter((path) => path.startsWith(prefix));
    const key = keyPath.join(PATH_SEPARATOR);
    if (expanded.length === 0 || expanded.includes(`${prefix}${WILDCARD}`) || fields.includes(key)) continue;
    fields.push(key);
    comparisonKeys.push([...keyPath]);
  }
  for (const { path, collectionField, collections } of filters) {
    let level = deep;
    for (const segment of path) level = (level[segment] ??= {}) as DeepQuery;
    level._filter = { [collectionField]: { _in: collections } };
  }
  return { fields, deep, comparisonKeys };
}
