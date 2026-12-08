/**
 * Translates between the block list shown by the interface and the `{ create, update, delete }`
 * change set Directus applies to o2m/m2a fields (same contract as the native list-m2a interface).
 *
 * Only changes are ever sent: untouched rows, rows the user cannot read, rows other editors added
 * meanwhile and relational fields of unchanged items are never written. Without a staged value the
 * change set is derived from the shown rows and the loaded baseline (buildM2AChanges); a staged value
 * is kept as it came in and patched with the edits made since (m2a-patch.ts).
 */
import { deepClone, deepEqual } from './state-helpers';
import { isExistingLink, isItemObject, isTemporaryId } from './validation';
import type { M2ARelationConfig } from './m2a-relation';
import type { BaselineRow, ItemRecord, JunctionRecord, PrimaryKey } from '../types';

export type { BaselineRow, PrimaryKey };

export interface M2AChanges {
  create: Record<string, unknown>[];
  update: Record<string, unknown>[];
  delete: PrimaryKey[];
}

/**
 * Collection a relational field of an object points to - the related collection of an m2o, the many
 * side of an o2m, the collection an a2o names in the object - or null for a field without a relation
 */
export type RelatedCollectionResolver = (collection: string, field: string, object: Record<string, unknown>) => string | null;

export interface ChangesContext {
  relation: M2ARelationConfig;
  getItemPrimaryKeyField: (collection: string) => string;
  canUpdateCollection: (collection: string) => boolean;
  /**
   * Whether the user may update an existing item (#8): an update permission with an item filter
   * (access 'partial') allows some items of a collection only. `key` is null for an item whose key is
   * not known - it cannot be looked up, so a check that depends on the item refuses it (fail closed).
   * Absent: the collection's permission decides (see canUpdateItemOf).
   */
  canUpdateItem?: (collection: string, key: PrimaryKey | null) => boolean;
  /** Fields Directus fills itself on save, per collection (legacy values of them are never staged) */
  getAutoFields?: (collection: string) => ReadonlySet<string>;
  /** Relational fields of the block items, to find the items Directus 12 stamps (see withoutVersionStamps) */
  getRelatedCollection?: RelatedCollectionResolver;
}

/**
 * String form of a key for comparisons and lookups (numeric vs string keys, UUIDs), or null for a
 * missing key: a missing key never equals any key - not even the string "null"
 */
export function keyString(key: unknown): string | null {
  return key === null || key === undefined ? null : String(key);
}

export interface PendingLink {
  rowId: PrimaryKey;
  collection: string;
  key: PrimaryKey;
  /** Item object the link was staged with (absent for a bare key) */
  staged?: Record<string, unknown>;
}

/** Entries of a staged value a shown row originates from (see m2a-patch.ts) */
export interface RowOrigin {
  /** Position of the create entry the row shows */
  create?: number;
  /** Positions of the update entries for the row's junction key, in staged order */
  update: number[];
  /**
   * The entries point the saved row to a target the block cannot show or edit: several entries
   * (R8), a new item for the row (R5), another collection without an item key or no item (R9). They
   * are passed on as staged, the block is read-only and its item after saving is unclear (R13).
   */
  keepsTarget?: boolean;
}

export interface AppliedValue {
  rows: JunctionRecord[];
  /**
   * The staged value as it came in, as a change set: version stamps removed, an older release's full
   * array converted once (see legacyArrayToChanges). Null when the value stages nothing (a key list,
   * null). Never modified: what the editor does is patched into it (see m2a-patch.ts).
   */
  staged: M2AChanges | null;
  /** Entries of the staged value each shown row originates from, by row id */
  origins: Map<string, RowOrigin>;
  /**
   * Links to existing items whose item data still has to be fetched for display: created links and
   * persisted rows the value points to another item (row id = the junction key as string)
   */
  pendingLinks: PendingLink[];
  /** Item data of those links as staged, keyed by row id, used to diff later edits */
  linkBaselines: Map<string, ItemRecord>;
  /**
   * Row ids of links whose item could not be loaded (set after loading, see
   * stageUnloadedLinksAsCreates): what they point to is unclear
   */
  unloadedTargets?: Set<string>;
}

/** Sort values start at 1, like the native list-m2a interface and the API's own numbering */
export const SORT_OFFSET = 1;
/** Prefix of temporary row ids for rows created from a staged value */
const STAGED_ROW_PREFIX = 'new_staged_';
const STAGED_LINK_PREFIX = 'existing_staged_';
/** Separates the numeric suffix that makes a generated row id unique */
const ROW_ID_SUFFIX_SEPARATOR = '_';

/** Ids a generated row id must not take: the keys of the loaded junction rows and the ids of the shown rows */
export function rowIdsInUse(baseline: ReadonlyMap<string, BaselineRow>, rows: readonly JunctionRecord[]): Set<string> {
  return new Set([...baseline.keys(), ...rows.map((displayRow) => String(displayRow.id))]);
}

/**
 * Id for a row the extension adds: the candidate, or - when it is taken - the candidate with the
 * first free numeric suffix. Any string is a valid junction key, so a saved row may well be called
 * like a generated id; sharing it would make the new row count as that saved row.
 */
export function uniqueRowId(candidate: string, taken: ReadonlySet<string>): string {
  let id = candidate;
  for (let suffix = 1; taken.has(id); suffix++) id = `${candidate}${ROW_ID_SUFFIX_SEPARATOR}${suffix}`;
  return id;
}

/**
 * Whether a display row is a row of the loaded list. Persisted rows are exactly the rows of the
 * baseline, whatever their key looks like.
 */
export function isPersistedRow(row: JunctionRecord, baseline: ReadonlyMap<string, BaselineRow>): boolean {
  return baseline.has(String(row.id));
}

/**
 * Whether a display row is new: not in the baseline and carrying an id the extension generated.
 * A row that is neither persisted nor new is unknown (no snapshot, no generated id) and is never written.
 */
export function isNewRow(row: JunctionRecord, baseline: ReadonlyMap<string, BaselineRow>): boolean {
  return !isPersistedRow(row, baseline) && isTemporaryId(row.id);
}

export function createEmptyChanges(): M2AChanges {
  return { create: [], update: [], delete: [] };
}

export function isEmptyChanges(changes: M2AChanges): boolean {
  return changes.create.length === 0 && changes.update.length === 0 && changes.delete.length === 0;
}

/** A plain list of junction keys, as Directus loads an o2m field and older releases stored it */
export function isKeyList(value: unknown): value is PrimaryKey[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string' || typeof entry === 'number');
}

export function isChangesObject(value: unknown): value is M2AChanges {
  return isItemObject(value) && !Array.isArray(value) && ['create', 'update', 'delete'].some((key) => key in value);
}

/** Names of the junction fields of an M2A row: the field naming the item's collection and the a2o field holding the item */
export interface M2ARowFields {
  collectionField: string;
  itemField: string;
}

/** Directus' default names of the junction fields of an M2A row */
export const DEFAULT_M2A_ROW_FIELDS: M2ARowFields = { collectionField: 'collection', itemField: 'item' };

/**
 * The rows a nested M2A value shows in the read-only nested-block preview: the value itself when it
 * is a list of M2A rows, or - for an item that will be created (`willBeCreated`) - the created rows of
 * a change set that holds nothing else: a staged copy or a new block stages its whole lists that way
 * (R38). The change set of an existing item holds only its changes (an added nested block, not the
 * loaded ones), and a change set with updates or removals refers to rows that were not loaded: neither
 * is shown. Rows are recognised by their junction field names (`fields`). Null when the value holds no
 * M2A rows.
 */
export function nestedM2ARows(value: unknown, willBeCreated = false, fields: M2ARowFields = DEFAULT_M2A_ROW_FIELDS): Record<string, unknown>[] | null {
  const onlyCreates = willBeCreated && isChangesObject(value) && !hasEntries(value.update) && !hasEntries(value.delete);
  const rows: unknown = onlyCreates ? value.create : value;
  if (!Array.isArray(rows) || rows.length === 0) return null;
  const [first] = rows;
  return isItemObject(first) && !!first[fields.collectionField] && !!first[fields.itemField] ? (rows as Record<string, unknown>[]) : null;
}

function hasEntries(list: unknown): boolean {
  return Array.isArray(list) && list.length > 0;
}

/** Keys Directus 12 writes into every changed item of a saved version delta (who, when) */
const VERSION_STAMP_KEYS: readonly string[] = ['_user', '_date'];

/** The lists of a change set (Directus' alteration actions) */
const CHANGE_SET_ACTIONS: readonly string[] = ['create', 'update', 'delete'];

/** Key that must be written with defineProperty: plain assignment would set the prototype instead */
const PROTO_KEY = '__proto__';

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === '[object Object]';
}

/** Whether an object is a change set: it holds create/update/delete lists (Directus' alteration actions) */
function isChangeSetObject(value: Record<string, unknown>): boolean {
  return CHANGE_SET_ACTIONS.some((action) => Array.isArray(value[action]));
}

/** Sets a key of a fresh object, an own "__proto__" key included */
function setOwnKey(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === PROTO_KEY) {
    Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
  } else {
    target[key] = value;
  }
}

/**
 * The value without the stamps Directus 12 adds to saved version deltas (R25). After every draft
 * autosave the app hands the stamped delta back to the interface; the stamps are neither item data
 * nor a change of the value. Like Directus' VersionsService.trackChanges (12.5.1, 12.7.0) - "only
 * items are stamped, never the contents of a field's own value" - they are dropped only from the
 * change set, its create/update entries and the objects reached from those through relational fields:
 * the block item through the junction's a2o field (its collection named in the entry), and nested
 * items through m2o/o2m/a2o fields the resolver knows. Keys named like a stamp inside any other field
 * value - e.g. a JSON field - are application data and stay.
 * @param relation - The junction configuration (null: only the change set and its entries are known)
 * @param getRelatedCollection - Relational fields of nested items (absent: only the block item is walked)
 */
export function withoutVersionStamps<T>(
  value: T,
  relation: M2ARelationConfig | null = null,
  getRelatedCollection?: RelatedCollectionResolver,
): T {
  const relatedCollection = (collection: string | null, field: string, object: Record<string, unknown>): string | null => {
    if (collection === null) return null;
    if (relation && collection === relation.junctionCollection && field === relation.junctionField) {
      const named = object[relation.collectionField];
      return typeof named === 'string' ? named : null;
    }
    return getRelatedCollection?.(collection, field, object) ?? null;
  };

  const walk = (current: unknown, collection: string | null): unknown => {
    if (Array.isArray(current)) return current.map((entry) => walk(entry, collection));
    if (!isPlainObject(current)) return current;

    const isChangeSet = isChangeSetObject(current);
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(current)) {
      if (VERSION_STAMP_KEYS.includes(key)) continue;
      let kept = entry;
      if (isChangeSet) {
        // A change set holds the items of its collection in its lists, nowhere else
        if (CHANGE_SET_ACTIONS.includes(key)) kept = walk(entry, collection);
      } else {
        // An item holds other items in its relational fields only - an object or a list (R30 #4: like
        // native trackChanges, a primitive is never looked up in the relations store)
        const related = typeof entry === 'object' && entry !== null ? relatedCollection(collection, key, current) : null;
        if (related !== null) kept = walk(entry, related);
      }
      setOwnKey(result, key, kept);
    }
    return result;
  };

  // The field value is the list of junction rows of the parent's o2m field
  return walk(value, relation?.junctionCollection ?? null) as T;
}

/** The first Directus release that stamps only items along relational paths (VersionsService.trackChanges) */
const RELATIONAL_STAMPS_SINCE: readonly number[] = [12, 4, 0];
/** major.minor.patch with an optional pre-release (e.g. 12.4.0-rc.1) */
const VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)(-.+)?$/;

/**
 * Whether the Directus host may stamp every object of a saved version delta, JSON values included:
 * releases below 12.4.0 do (12.0 - 12.3), and an unknown or unreadable version may (fail safe for the
 * echo comparison, R29 narrowed by Codex-6 #7). A pre-release of 12.4.0 counts as below it.
 * @param version - The host's version as the server store reports it (info.version)
 */
export function stampsAtEveryDepth(version: unknown): boolean {
  const match = typeof version === 'string' ? VERSION_PATTERN.exec(version.trim()) : null;
  if (!match) return true;
  const parts = [Number(match[1]), Number(match[2]), Number(match[3])];
  for (let index = 0; index < RELATIONAL_STAMPS_SINCE.length; index++) {
    if (parts[index] !== RELATIONAL_STAMPS_SINCE[index]) return parts[index] < RELATIONAL_STAMPS_SINCE[index];
  }
  return match[4] !== undefined;
}

/**
 * The value without `_user` / `_date` at EVERY depth, JSON values included. Directus 12.0 - 12.3 stamp
 * every plain object of a saved version delta; its promote strips them at every depth as well
 * (split-recursive). Only for comparing a version's echo with the value last emitted on such a host
 * (R29, see stampsAtEveryDepth): the relational-only strip of withoutVersionStamps is the one that keeps
 * application data.
 */
export function withoutStampsAtEveryDepth<T>(value: T): T {
  const walk = (current: unknown): unknown => {
    if (Array.isArray(current)) return current.map(walk);
    if (!isPlainObject(current)) return current;
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(current)) {
      if (!VERSION_STAMP_KEYS.includes(key)) setOwnKey(result, key, walk(entry));
    }
    return result;
  };
  return walk(value) as T;
}

/** Specials of the fields Directus fills itself when it saves an item (who / when created or updated) */
const AUTO_FIELD_SPECIALS: readonly string[] = ['user-created', 'user-updated', 'date-created', 'date-updated'];

/** Names of the fields Directus fills itself when it saves an item */
export function collectAutoFields(
  fields: ReadonlyArray<{ field: string; meta?: { special?: string[] | null } | null }>,
): Set<string> {
  return new Set(
    fields
      .filter((field) => field.meta?.special?.some((special) => AUTO_FIELD_SPECIALS.includes(special)))
      .map((field) => field.field),
  );
}

/** The object without the given keys; any other value is returned unchanged */
function withoutKeys(value: unknown, dropped: ReadonlySet<string>): unknown {
  if (!dropped.size || !isPlainObject(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !dropped.has(key)));
}

/**
 * The value without the fields Directus fills itself on save. Directus 12 hands a newly created
 * draft back with them inside the change-set entries and their items; they are not edits. Only
 * those two levels are cleaned, each with the auto fields of its own collection: a JSON field of
 * an item may legitimately hold a key named like an auto field.
 */
export function withoutEntryAutoFields(
  value: unknown,
  relation: M2ARelationConfig,
  getAutoFields: (collection: string) => ReadonlySet<string>,
): unknown {
  if (!isPlainObject(value)) return value;
  const entryAutoFields = getAutoFields(relation.junctionCollection);
  const cleanEntry = (entry: unknown): unknown => {
    if (!isPlainObject(entry)) return entry;
    const collection = entry[relation.collectionField];
    const cleaned = withoutKeys(entry, entryAutoFields) as Record<string, unknown>;
    if (typeof collection !== 'string' || !(relation.junctionField in cleaned)) return cleaned;
    return { ...cleaned, [relation.junctionField]: withoutKeys(cleaned[relation.junctionField], getAutoFields(collection)) };
  };
  const result: Record<string, unknown> = { ...value };
  for (const key of ['create', 'update'] as const) {
    if (Array.isArray(value[key])) result[key] = (value[key] as unknown[]).map(cleanEntry);
  }
  return result;
}

/** Field values of a block item as stored in the junction row (primary key name varies per collection) */
export type ItemValues = Record<string, any>;

/** Changed fields of `current` compared to `baseline`; display-only `$` keys and undefined values are ignored */
export function diffItemFields(baseline: ItemValues | null, current: ItemValues | null): Record<string, unknown> {
  if (!current) return {};

  const changes: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(current)) {
    if (key.startsWith('$') || value === undefined) continue;
    if (!baseline || !deepEqual(value, baseline[key])) changes[key] = deepClone(value);
  }

  return changes;
}

function stripForCreate(item: ItemRecord): Record<string, unknown> {
  const payload: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(item)) {
    if (key.startsWith('$') || value === undefined) continue;
    payload[key] = deepClone(value);
  }

  return payload;
}

/**
 * Sort values to write per row index. `undefined` means "leave as is" (persisted rows) or
 * "let the API append" (new rows). Rows are only renumbered when the relative order of persisted
 * rows differs from the loaded order, or when a new row sits between persisted rows.
 */
function planSortValues(rows: readonly JunctionRecord[], baseline: ReadonlyMap<string, BaselineRow>): (number | undefined)[] {
  const persisted = rows.filter((row) => isPersistedRow(row, baseline)).map((row) => String(row.id));
  const baselineOrder = [...baseline.keys()].filter((key) => persisted.includes(key));
  const orderChanged = persisted.some((key, index) => key !== baselineOrder[index]);
  const lastPersistedIndex = rows.reduce((last, row, index) => (isPersistedRow(row, baseline) ? index : last), -1);
  const insertedBetween = rows.some((row, index) => isNewRow(row, baseline) && index < lastPersistedIndex);

  if (!orderChanged && !insertedBetween) return rows.map(() => undefined);

  return rows.map((row, index) => {
    const target = index + SORT_OFFSET;
    if (isNewRow(row, baseline)) return target;
    if (!isPersistedRow(row, baseline)) return undefined;
    return baseline.get(String(row.id))?.sort === target ? undefined : target;
  });
}

/** Key of the item a junction value points to: an item object's primary key or a bare key (null: none) */
export function relatedKeyOf(related: unknown, pkField: string): PrimaryKey | null {
  const key = isItemObject(related) ? (related as Record<string, unknown>)[pkField] : related;
  return key === undefined || key === null ? null : (key as PrimaryKey);
}

/**
 * Whether a junction value is an item object without a key: on save Directus creates a new item from
 * it and points the junction row to that item
 */
function isNewItemValue(related: unknown, pkField: string): boolean {
  return isItemObject(related) && relatedKeyOf(related, pkField) === null;
}

/**
 * Whether edits of an existing item may be written: per item where the context checks items (an item
 * without a known key is passed as null), else per collection
 */
export function canUpdateItemOf(ctx: ChangesContext, collection: string, key: PrimaryKey | null | undefined): boolean {
  return ctx.canUpdateItem ? ctx.canUpdateItem(collection, key ?? null) : ctx.canUpdateCollection(collection);
}

/** Key of the item a display row points to */
function linkedKey(row: JunctionRecord, ctx: ChangesContext): PrimaryKey | null {
  return relatedKeyOf(row.item, ctx.getItemPrimaryKeyField(row.collection));
}

/** Whether two keys name the same row or item (see keyString) */
export function isSameKey(left: unknown, right: unknown): boolean {
  const leftKey = keyString(left);
  return leftKey !== null && leftKey === keyString(right);
}

/** Key of the item a junction row was loaded with */
function loadedItemKey(base: BaselineRow, ctx: ChangesContext): PrimaryKey | null {
  return (base.item?.[ctx.getItemPrimaryKeyField(base.collection)] as PrimaryKey | undefined) ?? base.itemKey;
}

/**
 * Whether a junction value points a persisted row to another item than the one it was loaded with:
 * another key or another collection. A value without a key is not a retarget; a key for a row
 * loaded without one is.
 */
function isRetarget(base: BaselineRow, collection: string, key: PrimaryKey | null, ctx: ChangesContext): boolean {
  if (key === null) return false;
  return collection !== base.collection || !isSameKey(key, loadedItemKey(base, ctx));
}

/**
 * Whether a staged junction entry changes the row's target without naming an item key (R9): another
 * collection without an item key (the loaded key in that collection), or no item (`item: null`)
 */
function changesTargetWithoutItem(entry: Record<string, unknown>, relation: M2ARelationConfig, loadedCollection: string): boolean {
  const related = entry[relation.junctionField];
  if (related === null) return true;
  const collection = entry[relation.collectionField];
  return related === undefined && typeof collection === 'string' && collection !== loadedCollection;
}

/** Whether the relation allows blocks of a collection (one_allowed_collections; native hasAllowedCollection) */
export function isAllowedCollection(relation: M2ARelationConfig, collection: unknown): collection is string {
  return typeof collection === 'string' && relation.allowedCollections.includes(collection);
}

/**
 * Whether a staged junction entry points its row to no valid target, whatever item it names (native
 * list-m2a shows an invalid item, hasAllowedCollection): it names a collection that is no collection
 * name - null, a number (R9, Codex-5 #2) - or the collection it names - else the row's own - is none
 * the relation allows (Codex-6 #1). Such a target is never loaded, edited or deleted.
 * @param rowCollection - The collection of the row the entry is for (undefined for a create entry)
 */
function pointsToInvalidTarget(entry: Record<string, unknown>, relation: M2ARelationConfig, rowCollection?: string): boolean {
  const named = entry[relation.collectionField];
  return !isAllowedCollection(relation, named === undefined ? rowCollection : named);
}

/** Collection a staged junction entry names, or the given one when it names none */
function stagedCollectionOf(entry: Record<string, unknown>, relation: M2ARelationConfig, fallback: string): string {
  const collection = entry[relation.collectionField];
  return typeof collection === 'string' ? collection : fallback;
}

/**
 * Junction value of a row that links an existing item: the key it was linked with, with the edits made
 * since (diffed against `linkBaselines`) when there are any and the user may update the item. A key
 * typed into the block's form never links another item: it is not an edit either (C2).
 */
function linkValue(row: JunctionRecord, ctx: ChangesContext, linkBaselines: ReadonlyMap<string, ItemRecord>): unknown {
  const pkField = ctx.getItemPrimaryKeyField(row.collection);
  const linked = linkBaselines.get(String(row.id));
  const key = relatedKeyOf(linked, pkField) ?? linkedKey(row, ctx);
  const edits = canUpdateItemOf(ctx, row.collection, key)
    ? diffItemFields(linked ?? null, isItemObject(row.item) ? (row.item as ItemRecord) : null)
    : {};
  delete edits[pkField];
  return Object.keys(edits).length > 0 ? { [pkField]: key, ...edits } : key;
}

/** Create entry of a new row: a link of an existing item by its key (with edits), or a new item */
export function newRowCreate(
  row: JunctionRecord,
  sortValue: number | undefined,
  ctx: ChangesContext,
  linkBaselines: ReadonlyMap<string, ItemRecord>,
): Record<string, unknown> {
  const { relation } = ctx;
  const create: Record<string, unknown> = { [relation.collectionField]: row.collection };
  create[relation.junctionField] = isExistingLink(row.id)
    ? linkValue(row, ctx, linkBaselines)
    : stripForCreate((row.item ?? {}) as ItemRecord);
  if (relation.sortField && sortValue !== undefined) create[relation.sortField] = sortValue;
  return create;
}

/** Update entry of a persisted row for its move and the edits of its item, or null when there are none */
export function persistedRowUpdate(
  row: JunctionRecord,
  base: BaselineRow,
  sortValue: number | undefined,
  ctx: ChangesContext,
  linkBaselines: ReadonlyMap<string, ItemRecord>,
): Record<string, unknown> | null {
  const { relation } = ctx;
  const update: Record<string, unknown> = {};
  if (relation.sortField && sortValue !== undefined) update[relation.sortField] = sortValue;

  const current = isItemObject(row.item) ? (row.item as ItemRecord) : null;
  if (linkBaselines.has(String(row.id))) {
    // A staged value pointed the row to another item (registered by applyM2AValue): link that item
    // by its key. Writing through the item loaded before would overwrite it - and it may be used
    // elsewhere.
    update[relation.collectionField] = row.collection;
    update[relation.junctionField] = linkValue(row, ctx, linkBaselines);
  } else if (current && base.item && canUpdateItemOf(ctx, base.collection, loadedItemKey(base, ctx))) {
    // Edits of the loaded item. Its key is no edit: a key typed into the block's form never points
    // the row to another item - only a staged value does (C2)
    const pkField = ctx.getItemPrimaryKeyField(base.collection);
    const fieldChanges = diffItemFields(base.item, current);
    delete fieldChanges[pkField];

    if (Object.keys(fieldChanges).length > 0) {
      update[relation.collectionField] = base.collection;
      update[relation.junctionField] = { [pkField]: loadedItemKey(base, ctx), ...fieldChanges };
    }
  }

  return Object.keys(update).length > 0 ? { [relation.junctionPrimaryKeyField]: base.id, ...update } : null;
}

/**
 * The change set for the shown rows when no staged value is applied: every row is compared with the
 * loaded baseline (a staged value is patched instead, see m2a-patch.ts)
 */
export function buildM2AChanges(
  rows: readonly JunctionRecord[],
  baseline: ReadonlyMap<string, BaselineRow>,
  ctx: ChangesContext,
  linkBaselines: ReadonlyMap<string, ItemRecord> = new Map(),
): M2AChanges {
  const { relation } = ctx;
  const changes = createEmptyChanges();
  const sortValues = relation.sortField ? planSortValues(rows, baseline) : rows.map(() => undefined);
  const present = new Set<string>();

  rows.forEach((row, index) => {
    if (isNewRow(row, baseline)) {
      changes.create.push(newRowCreate(row, sortValues[index], ctx, linkBaselines));
      return;
    }

    const key = String(row.id);
    const base = baseline.get(key);
    if (!base) return; // never write a row we hold no snapshot of
    present.add(key);

    const update = persistedRowUpdate(row, base, sortValues[index], ctx, linkBaselines);
    if (update) changes.update.push(update);
  });

  for (const [key, base] of baseline) {
    if (!present.has(key)) changes.delete.push(base.id);
  }

  return changes;
}

/**
 * Converts the full array emitted by expandable-blocks before 1.4.0 (still stored in content versions and
 * drafts) into the change set the API effectively applied for it: listed objects are created/updated,
 * baseline rows missing from the array are deselected.
 */
export function legacyArrayToChanges(value: unknown[], baseline: ReadonlyMap<string, BaselineRow>, ctx: ChangesContext): M2AChanges {
  const { relation } = ctx;
  const changes = createEmptyChanges();
  const referenced = new Set<string>();

  for (const entry of value) {
    if (!isItemObject(entry)) {
      const entryKey = keyString(entry);
      if (entryKey !== null) referenced.add(entryKey);
      if (entryKey === null || !baseline.has(entryKey)) changes.update.push({ [relation.junctionPrimaryKeyField]: entry });
      continue;
    }

    const record = entry as Record<string, unknown>;
    const key = record[relation.junctionPrimaryKeyField];

    const isListed = key !== undefined && key !== null && baseline.has(String(key));

    if (!isListed && (key === undefined || key === null || isTemporaryId(key as PrimaryKey))) {
      const { [relation.junctionPrimaryKeyField]: _temporary, [relation.foreignKeyField]: _parent, ...create } = record;
      changes.create.push(deepClone(create));
      continue;
    }

    referenced.add(String(key));
    const base = baseline.get(String(key));

    if (!base) {
      changes.update.push(deepClone(record));
      continue;
    }

    const update: Record<string, unknown> = { [relation.junctionPrimaryKeyField]: base.id };
    // A sort equal to the loaded one is no change: a full array of 1.3.x stages nothing for untouched rows (R24)
    if (relation.sortField && record[relation.sortField] !== undefined && !deepEqual(record[relation.sortField], base.sort)) {
      update[relation.sortField] = record[relation.sortField];
    }
    // Other junction fields of the row (#7): kept whatever happens to its target below, but only those
    // that differ from the loaded row - an untouched row stays unstaged - never the fields Directus
    // fills itself (R21) and never fields the loaded row lacks (R22)
    const autoFields = ctx.getAutoFields?.(relation.junctionCollection) ?? new Set<string>();
    const targetFields = new Set<string>([
      relation.junctionPrimaryKeyField,
      relation.foreignKeyField,
      relation.collectionField,
      relation.junctionField,
      ...(relation.sortField ? [relation.sortField] : []),
    ]);
    for (const [field, fieldValue] of Object.entries(record)) {
      // A field the loaded junction row lacks is one this role cannot read, so it cannot write it either (R22)
      if (targetFields.has(field) || autoFields.has(field) || !base.junction || !(field in base.junction)) continue;
      if (deepEqual(base.junction[field], fieldValue)) continue;
      update[field] = deepClone(fieldValue);
    }

    const related = record[relation.junctionField];
    // An explicit collection that is no collection name is an invalid target, kept verbatim like in a
    // change set - never replaced by the loaded collection (Codex-8 #4)
    const namedCollection = record[relation.collectionField];
    if (namedCollection !== undefined && typeof namedCollection !== 'string') {
      update[relation.collectionField] = deepClone(namedCollection);
      if (relation.junctionField in record) update[relation.junctionField] = deepClone(related);
      changes.update.push(update);
      continue;
    }
    const collection = stagedCollectionOf(record, relation, base.collection);
    const pkField = ctx.getItemPrimaryKeyField(collection);
    // An `item: null` here is no target change (unlike in a change set, see applyM2AValue), whatever
    // the collection (R9-legacy-2): releases before 1.4.0 wrote the whole row - with the null they
    // showed for an item the user could not read - whenever the block moved, and the row's collection
    // may have changed on main since.
    if (collection !== base.collection && related !== null) {
      // Another collection, without an item key or with one: a target change, kept as staged (R9). The
      // target fields are kept verbatim; the other junction fields follow the rules of an ordinary row
      // above - only those that differ from the loaded row, never auto fields or unreadable ones (R21, R22)
      update[relation.collectionField] = deepClone(record[relation.collectionField]);
      if (relation.junctionField in record) update[relation.junctionField] = deepClone(related);
      changes.update.push(update);
      continue;
    }

    if (isRetarget(base, collection, relatedKeyOf(related, pkField), ctx) || isNewItemValue(related, pkField)) {
      // The row was pointed to another item, or to a new one created from the object: keep that as
      // the API applied it, never as an edit of the item loaded before
      update[relation.collectionField] = collection;
      update[relation.junctionField] = deepClone(related);
    } else if (isItemObject(related) && base.item) {
      const fieldChanges = diffItemFields(base.item, related as ItemRecord);
      delete fieldChanges[pkField];

      if (Object.keys(fieldChanges).length > 0) {
        update[relation.collectionField] = base.collection;
        update[relation.junctionField] = { [pkField]: base.item[pkField] ?? base.itemKey, ...fieldChanges };
      }
    } else if (isItemObject(related)) {
      // Edits of an item this user cannot read cannot be diffed: kept as they are, so that
      // applyM2AValue keeps them for the block as it does for a change set (I9)
      update[relation.collectionField] = collection;
      update[relation.junctionField] = deepClone(related);
    }

    if (Object.keys(update).length > 1) changes.update.push(update);
  }

  for (const [key, base] of baseline) {
    if (!referenced.has(key)) changes.delete.push(base.id);
  }

  return changes;
}

/**
 * Staged links whose item could not be loaded - no item has the key (yet), or this user cannot read
 * it (R10). Their staged entries are passed on as staged (see m2a-patch.ts) - an item object such a
 * link was staged with is never reduced to the bare key of an item that may not exist - and the blocks
 * are read-only: what they point to is unclear (R13), so fields of an item that was never loaded are
 * never written. A created link staged with an object becomes a new block showing the object (no state
 * to discard to); a saved row a staged object points to another item (G1-2 #5) shows the object and
 * discards to its loaded item. The row ids of all links that were not loaded become
 * `applied.unloadedTargets`. `applied` is updated in place.
 * @param loadedRowIds - Row ids of the links whose item was loaded
 */
export function stageUnloadedLinksAsCreates(
  applied: AppliedValue,
  loadedRowIds: ReadonlySet<string>,
  baseline: ReadonlyMap<string, BaselineRow>,
): void {
  const unloaded = applied.pendingLinks.filter((link) => !loadedRowIds.has(String(link.rowId)));
  const unloadedByRowId = new Map(unloaded.map((link) => [String(link.rowId), link]));
  const renamed = new Map<string, string>();

  const takenIds = rowIdsInUse(baseline, applied.rows);
  applied.rows = applied.rows.map((displayRow) => {
    const rowId = String(displayRow.id);
    const link = unloadedByRowId.get(rowId);
    if (!link?.staged) return displayRow;

    applied.linkBaselines.delete(rowId);
    if (isPersistedRow(displayRow, baseline)) return displayRow;

    const id = uniqueRowId(rowId.replace(STAGED_LINK_PREFIX, STAGED_ROW_PREFIX), takenIds);
    takenIds.add(id);
    renamed.set(rowId, id);
    const origin = applied.origins.get(rowId);
    if (origin) {
      applied.origins.delete(rowId);
      applied.origins.set(id, origin);
    }
    return { ...displayRow, id, item: deepClone(link.staged) as ItemRecord };
  });

  applied.unloadedTargets = new Set([
    ...(applied.unloadedTargets ?? []),
    ...unloaded.map((link) => renamed.get(String(link.rowId)) ?? String(link.rowId)),
  ]);
}

/**
 * A load that applies the value the list already shows keeps the ids of its unchanged new rows (G3 fix 2 #9):
 * the expanded editor of a new block stays open, e.g. when Directus saves a draft and hands the same value
 * over again. A row the value creates takes the id of a shown new row of the same kind (new item or link),
 * collection and item data - each shown id once, in order, never one another row of the result uses.
 * @param shownRows - The rows shown before the load
 */
export function keepNewRowIds(applied: AppliedValue, shownRows: readonly JunctionRecord[], baseline: ReadonlyMap<string, BaselineRow>): void {
  const candidates = shownRows.filter((row) => isNewRow(row, baseline));
  if (candidates.length === 0) return;
  const sameNewRow = (shown: JunctionRecord, row: JunctionRecord): boolean =>
    shown.collection === row.collection &&
    isExistingLink(shown.id) === isExistingLink(row.id) &&
    deepEqual(stripForCreate((shown.item ?? {}) as ItemRecord), stripForCreate((row.item ?? {}) as ItemRecord));

  const takenIds = rowIdsInUse(baseline, applied.rows);
  const kept = new Set<string>();
  const renamed = new Map<string, string>();
  applied.rows = applied.rows.map((row) => {
    if (!isNewRow(row, baseline)) return row;
    const rowId = String(row.id);
    const match = candidates.find((shown) => {
      const shownId = String(shown.id);
      return !kept.has(shownId) && (shownId === rowId || !takenIds.has(shownId)) && sameNewRow(shown, row);
    });
    if (!match) return row;
    const id = String(match.id);
    kept.add(id);
    if (id === rowId) return row;
    takenIds.add(id);
    renamed.set(rowId, id);
    return { ...row, id: match.id };
  });
  if (renamed.size === 0) return;

  const rekey = <T>(map: Map<string, T>): Map<string, T> =>
    new Map([...map].map(([rowId, entry]) => [renamed.get(rowId) ?? rowId, entry]));
  applied.origins = rekey(applied.origins);
  applied.linkBaselines = rekey(applied.linkBaselines);
  applied.pendingLinks = applied.pendingLinks.map((link) => {
    const id = renamed.get(String(link.rowId));
    return id === undefined ? link : { ...link, rowId: id };
  });
  if (applied.unloadedTargets) {
    applied.unloadedTargets = new Set([...applied.unloadedTargets].map((rowId) => renamed.get(rowId) ?? rowId));
  }
}

function rowFromBaseline(base: BaselineRow): JunctionRecord {
  return { id: base.id, collection: base.collection, item: (base.item ? deepClone(base.item) : null) as unknown as ItemRecord };
}

/** The last sort value the entries set, or null when none sets one */
export function lastSortOf(entries: readonly Record<string, unknown>[], sortField: string): number | null {
  const sorts = entries.map((entry) => entry[sortField]).filter((sort): sort is number => typeof sort === 'number');
  return sorts.length > 0 ? sorts[sorts.length - 1] : null;
}

/**
 * Display rows for the field value Directus hands to the interface (form edits, version or draft
 * delta, pasted raw value), and the staged value they show with the entries each row originates from
 */
export function applyM2AValue(baseline: ReadonlyMap<string, BaselineRow>, stampedValue: unknown, ctx: ChangesContext): AppliedValue {
  const { relation } = ctx;
  const value = withoutVersionStamps(stampedValue, relation, ctx.getRelatedCollection);
  const result: AppliedValue = { rows: [], staged: null, origins: new Map(), pendingLinks: [], linkBaselines: new Map() };

  let changes: M2AChanges | null = null;
  if (isChangesObject(value)) changes = { create: value.create ?? [], update: value.update ?? [], delete: value.delete ?? [] };
  else if (Array.isArray(value) && value.some(isItemObject)) changes = legacyArrayToChanges(value, baseline, ctx);

  const sortOf = new Map<JunctionRecord, number | null>();
  const rows: JunctionRecord[] = [...baseline.values()].map((base) => {
    const displayRow = rowFromBaseline(base);
    sortOf.set(displayRow, base.sort);
    return displayRow;
  });

  if (!changes) {
    result.rows = rows;
    return result;
  }
  result.staged = deepClone(changes);

  const byKey = new Map(rows.map((displayRow) => [String(displayRow.id), displayRow]));
  /** The shown row a staged junction key names (a missing key names none) */
  const rowOf = (key: unknown): JunctionRecord | undefined => {
    const lookup = keyString(key);
    return lookup === null ? undefined : byKey.get(lookup);
  };

  const deleted = new Set<string>();
  for (const key of changes.delete) {
    if (rowOf(key)) deleted.add(String(key));
  }

  // Staged update entries per shown row, with their position in the value. Entries of rows the value
  // removes (G1-2 #7) or the list does not show are passed on as they are.
  const entriesOf = new Map<JunctionRecord, { order: number; entry: Record<string, unknown> }[]>();
  changes.update.forEach((entry, order) => {
    const target = rowOf(entry[relation.junctionPrimaryKeyField]);
    if (target && !deleted.has(String(target.id))) entriesOf.set(target, [...(entriesOf.get(target) ?? []), { order, entry }]);
  });

  for (const [target, entries] of entriesOf) {
    const origin: RowOrigin = { update: entries.map(({ order }) => order) };
    result.origins.set(String(target.id), origin);

    if (entries.length > 1) {
      // Several entries for one row (R8): Directus applies them one after the other - possibly to
      // different items - which no single entry or edit can express. The row shows as loaded, where
      // the last sort they set puts it.
      origin.keepsTarget = true;
      const sort = relation.sortField ? lastSortOf(entries.map(({ entry }) => entry), relation.sortField) : null;
      if (sort !== null) sortOf.set(target, sort);
      continue;
    }

    const [{ entry }] = entries;
    if (relation.sortField && typeof entry[relation.sortField] === 'number') sortOf.set(target, entry[relation.sortField] as number);
    if (pointsToInvalidTarget(entry, relation, target.collection)) {
      // No valid target (Codex-5 #2, Codex-6 #1): shown as loaded, read-only, never loaded, passed on as staged
      origin.keepsTarget = true;
      continue;
    }
    const related = entry[relation.junctionField];
    const base = baseline.get(String(target.id));
    const stagedCollection = stagedCollectionOf(entry, relation, target.collection);
    const pkField = ctx.getItemPrimaryKeyField(stagedCollection);
    const stagedKey = relatedKeyOf(related, pkField);
    const createsItem = isNewItemValue(related, pkField);
    // A new item for the saved row (R5), or a target change without an item key (R9): another
    // collection for the loaded key, or no item
    if (createsItem || changesTargetWithoutItem(entry, relation, target.collection)) origin.keepsTarget = true;
    if (createsItem) {
      // Created on save: shown with the staged fields only (merged below), never as an edit of the
      // item loaded before
      target.collection = stagedCollection;
      target.item = {} as ItemRecord;
    } else if (base && isRetarget(base, stagedCollection, stagedKey, ctx)) {
      // The saved row points to another item now. It is shown and diffed like a newly linked item:
      // its data is loaded for display, and later edits are diffed against it - never against the
      // item loaded before, which the row no longer points to
      const rowId = String(target.id);
      target.collection = stagedCollection;
      target.item = { [pkField]: stagedKey } as ItemRecord;
      result.pendingLinks.push({
        rowId,
        collection: stagedCollection,
        key: stagedKey as PrimaryKey,
        ...(isItemObject(related) ? { staged: deepClone(related) as Record<string, unknown> } : {}),
      });
      result.linkBaselines.set(rowId, { [pkField]: stagedKey } as ItemRecord);
    }
    if (isItemObject(related) && isItemObject(target.item)) target.item = { ...(target.item as ItemRecord), ...deepClone(related) };
  }

  const kept = rows.filter((displayRow) => !deleted.has(String(displayRow.id)));
  const takenIds = rowIdsInUse(baseline, rows);

  changes.create.forEach((entry, index) => {
    if (pointsToInvalidTarget(entry, relation)) {
      // Like native hasAllowedCollection: no valid target, so the block is shown without an item,
      // read-only, with no link to load, and the entry is passed on as staged (R30 #1, Codex-6 #1)
      const id = uniqueRowId(`${STAGED_ROW_PREFIX}${index}`, takenIds);
      takenIds.add(id);
      result.origins.set(id, { create: index, update: [], keepsTarget: true });
      const invalidRow: JunctionRecord = { id, collection: '', item: null as unknown as ItemRecord };
      sortOf.set(invalidRow, relation.sortField && typeof entry[relation.sortField] === 'number' ? (entry[relation.sortField] as number) : null);
      kept.push(invalidRow);
      return;
    }
    const collection = entry[relation.collectionField] as string;
    const related = entry[relation.junctionField];
    const pkField = ctx.getItemPrimaryKeyField(collection);
    const isLink = !isItemObject(related) || pkField in (related as Record<string, unknown>);
    const id = uniqueRowId(`${isLink ? STAGED_LINK_PREFIX : STAGED_ROW_PREFIX}${index}`, takenIds);
    takenIds.add(id);
    const key = isItemObject(related) ? (related as Record<string, PrimaryKey>)[pkField] : (related as PrimaryKey);
    const displayRow: JunctionRecord = {
      id,
      collection,
      item: isItemObject(related) ? deepClone(related as ItemRecord) : ({ [pkField]: key } as ItemRecord),
    };
    result.origins.set(id, { create: index, update: [] });

    if (isLink) {
      result.pendingLinks.push({ rowId: id, collection, key, ...(isItemObject(related) ? { staged: deepClone(related) } : {}) });
      result.linkBaselines.set(id, { [pkField]: key } as ItemRecord);
    }

    sortOf.set(displayRow, relation.sortField && typeof entry[relation.sortField] === 'number' ? (entry[relation.sortField] as number) : null);
    kept.push(displayRow);
  });

  if (relation.sortField) {
    const position = new Map(kept.map((displayRow, index) => [displayRow, index]));
    kept.sort((left, right) => {
      const a = sortOf.get(left) ?? Number.POSITIVE_INFINITY;
      const b = sortOf.get(right) ?? Number.POSITIVE_INFINITY;
      return a === b ? position.get(left)! - position.get(right)! : a - b;
    });
  }

  result.rows = kept;
  return result;
}
