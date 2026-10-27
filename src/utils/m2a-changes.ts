/**
 * Translates between the block list shown by the interface and the `{ create, update, delete }`
 * change set Directus applies to o2m/m2a fields (same contract as the native list-m2a interface).
 *
 * Only changes are ever sent: untouched rows, rows the user cannot read, rows other editors added
 * meanwhile and relational fields of unchanged items are never written.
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

export interface ChangesContext {
  relation: M2ARelationConfig;
  getItemPrimaryKeyField: (collection: string) => string;
  canUpdateCollection: (collection: string) => boolean;
}

export interface PendingLink {
  rowId: PrimaryKey;
  collection: string;
  key: PrimaryKey;
}

export interface AppliedValue {
  rows: JunctionRecord[];
  /** Staged entries for rows that are not displayed; re-emitted unchanged */
  passthrough: M2AChanges;
  /** Created links whose item data still has to be fetched for display */
  pendingLinks: PendingLink[];
  /** Item data of created links as staged, used to diff later edits */
  linkBaselines: Map<string, ItemRecord>;
}

/** Sort values start at 1, like the native list-m2a interface and the API's own numbering */
const SORT_OFFSET = 1;
/** Prefix of temporary row ids for rows created from a staged value */
const STAGED_ROW_PREFIX = 'new_staged_';
/**
 * Display-row key for the parts of a staged entry the interface does not show or edit: junction
 * fields other than collection, item and sort, and item edits of a block the user cannot read. They
 * are emitted again with the row - and disappear with it when the block is removed.
 */
const JUNCTION_EXTRAS = '$junction';
const STAGED_LINK_PREFIX = 'existing_staged_';

export function createEmptyChanges(): M2AChanges {
  return { create: [], update: [], delete: [] };
}

export function isEmptyChanges(changes: M2AChanges): boolean {
  return changes.create.length === 0 && changes.update.length === 0 && changes.delete.length === 0;
}

export function isChangesObject(value: unknown): value is M2AChanges {
  return isItemObject(value) && !Array.isArray(value) && ['create', 'update', 'delete'].some((key) => key in value);
}

/** Keys Directus 12 writes into every changed object of a saved version delta (who, when) */
const VERSION_STAMP_KEYS: readonly string[] = ['_user', '_date'];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Object.prototype.toString.call(value) === '[object Object]';
}

/** The value with the dropped keys left out of every object in it */
function withoutKeysDeep<T>(value: T, isDropped: (key: string) => boolean): T {
  if (Array.isArray(value)) return value.map((entry) => withoutKeysDeep(entry, isDropped)) as T;
  if (!isPlainObject(value)) return value;

  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!isDropped(key)) result[key] = withoutKeysDeep(entry, isDropped);
  }
  return result as T;
}

/**
 * The value without the stamps Directus 12 adds to saved version deltas. After every draft autosave
 * the app hands the stamped delta back to the interface; the stamps are neither item data nor a
 * change of the value.
 */
export function withoutVersionStamps<T>(value: T): T {
  return withoutKeysDeep(value, (key) => VERSION_STAMP_KEYS.includes(key));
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

/**
 * The value without the fields Directus fills itself on save. Directus 12 hands a newly created
 * draft back with them inside the items of the change set; they are not edits.
 */
export function withoutAutoFields<T>(value: T, autoFields: ReadonlySet<string>): T {
  return withoutKeysDeep(value, (key) => autoFields.has(key));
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
 * rows changed or a new row sits between persisted rows.
 */
function planSortValues(rows: JunctionRecord[], baseline: ReadonlyMap<string, BaselineRow>): (number | undefined)[] {
  const persisted = rows.filter((row) => !isTemporaryId(row.id)).map((row) => String(row.id));
  const baselineOrder = [...baseline.keys()].filter((key) => persisted.includes(key));
  const orderChanged = persisted.some((key, index) => key !== baselineOrder[index]);
  const lastPersistedIndex = rows.reduce((last, row, index) => (isTemporaryId(row.id) ? last : index), -1);
  const insertedBetween = rows.some((row, index) => isTemporaryId(row.id) && index < lastPersistedIndex);

  if (!orderChanged && !insertedBetween) return rows.map(() => undefined);

  return rows.map((row, index) => {
    const target = index + SORT_OFFSET;
    if (isTemporaryId(row.id)) return target;
    return baseline.get(String(row.id))?.sort === target ? undefined : target;
  });
}

function linkedKey(row: JunctionRecord, ctx: ChangesContext): PrimaryKey {
  if (!isItemObject(row.item)) return row.item as PrimaryKey;
  return (row.item as ItemRecord)[ctx.getItemPrimaryKeyField(row.collection)] as PrimaryKey;
}

export function buildM2AChanges(
  rows: JunctionRecord[],
  baseline: ReadonlyMap<string, BaselineRow>,
  ctx: ChangesContext,
  linkBaselines: ReadonlyMap<string, ItemRecord> = new Map(),
): M2AChanges {
  const { relation } = ctx;
  const changes = createEmptyChanges();
  const sortValues = relation.sortField ? planSortValues(rows, baseline) : rows.map(() => undefined);
  const present = new Set<string>();

  rows.forEach((row, index) => {
    const sortValue = sortValues[index];

    if (isTemporaryId(row.id)) {
      const create: Record<string, unknown> = { ...(row[JUNCTION_EXTRAS] ?? {}), [relation.collectionField]: row.collection };

      if (isExistingLink(row.id)) {
        const key = linkedKey(row, ctx);
        const edits = ctx.canUpdateCollection(row.collection)
          ? diffItemFields(linkBaselines.get(String(row.id)) ?? null, isItemObject(row.item) ? (row.item as ItemRecord) : null)
          : {};
        const pkField = ctx.getItemPrimaryKeyField(row.collection);
        delete edits[pkField];
        create[relation.junctionField] = Object.keys(edits).length > 0 ? { [pkField]: key, ...edits } : key;
      } else {
        create[relation.junctionField] = stripForCreate((row.item ?? {}) as ItemRecord);
      }

      if (relation.sortField && sortValue !== undefined) create[relation.sortField] = sortValue;
      changes.create.push(create);
      return;
    }

    const key = String(row.id);
    const base = baseline.get(key);
    if (!base) return; // never write a persisted row we hold no snapshot of
    present.add(key);

    const update: Record<string, unknown> = {};
    if (relation.sortField && sortValue !== undefined) update[relation.sortField] = sortValue;

    const current = isItemObject(row.item) ? (row.item as ItemRecord) : null;
    if (current && base.item && ctx.canUpdateCollection(row.collection)) {
      const pkField = ctx.getItemPrimaryKeyField(row.collection);
      const fieldChanges = diffItemFields(base.item, current);
      delete fieldChanges[pkField];

      if (Object.keys(fieldChanges).length > 0) {
        update[relation.collectionField] = row.collection;
        update[relation.junctionField] = { [pkField]: base.item[pkField] ?? base.itemKey, ...fieldChanges };
      }
    }

    const entry = { ...(row[JUNCTION_EXTRAS] ?? {}), ...update };
    if (Object.keys(entry).length > 0) changes.update.push({ [relation.junctionPrimaryKeyField]: base.id, ...entry });
  });

  for (const [key, base] of baseline) {
    if (!present.has(key)) changes.delete.push(base.id);
  }

  return changes;
}

/** Union of two change sets; entries of `primary` win for the same junction key */
export function mergeChanges(primary: M2AChanges, extra: M2AChanges, junctionPrimaryKeyField: string): M2AChanges {
  const updatedKeys = new Set(primary.update.map((entry) => String(entry[junctionPrimaryKeyField])));

  return {
    create: [...primary.create, ...extra.create],
    update: [...primary.update, ...extra.update.filter((entry) => !updatedKeys.has(String(entry[junctionPrimaryKeyField])))],
    delete: [...new Set([...primary.delete, ...extra.delete])],
  };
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
      referenced.add(String(entry));
      if (!baseline.has(String(entry))) changes.update.push({ [relation.junctionPrimaryKeyField]: entry });
      continue;
    }

    const record = entry as Record<string, unknown>;
    const key = record[relation.junctionPrimaryKeyField];

    if (key === undefined || key === null || isTemporaryId(key as PrimaryKey)) {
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
    if (relation.sortField && record[relation.sortField] !== undefined) update[relation.sortField] = record[relation.sortField];

    const related = record[relation.junctionField];
    if (isItemObject(related) && base.item) {
      const pkField = ctx.getItemPrimaryKeyField(base.collection);
      const fieldChanges = diffItemFields(base.item, related as ItemRecord);
      delete fieldChanges[pkField];

      if (Object.keys(fieldChanges).length > 0) {
        update[relation.collectionField] = base.collection;
        update[relation.junctionField] = { [pkField]: base.item[pkField] ?? base.itemKey, ...fieldChanges };
      }
    }

    if (Object.keys(update).length > 1) changes.update.push(update);
  }

  for (const [key, base] of baseline) {
    if (!referenced.has(key)) changes.delete.push(base.id);
  }

  return changes;
}

function rowFromBaseline(base: BaselineRow): JunctionRecord {
  return { id: base.id, collection: base.collection, item: (base.item ? deepClone(base.item) : null) as unknown as ItemRecord };
}

/** Display rows for the field value Directus hands to the interface (form edits, version or draft delta) */
export function applyM2AValue(baseline: ReadonlyMap<string, BaselineRow>, stampedValue: unknown, ctx: ChangesContext): AppliedValue {
  const { relation } = ctx;
  const value = withoutVersionStamps(stampedValue);
  const result: AppliedValue = { rows: [], passthrough: createEmptyChanges(), pendingLinks: [], linkBaselines: new Map() };

  let changes: M2AChanges | null = null;
  if (isChangesObject(value)) changes = { ...createEmptyChanges(), ...value };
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

  const byKey = new Map(rows.map((displayRow) => [String(displayRow.id), displayRow]));

  for (const entry of changes.update) {
    const target = byKey.get(String(entry[relation.junctionPrimaryKeyField]));
    if (!target) {
      result.passthrough.update.push(deepClone(entry));
      continue;
    }
    if (relation.sortField && typeof entry[relation.sortField] === 'number') sortOf.set(target, entry[relation.sortField] as number);
    const related = entry[relation.junctionField];
    const itemShown = isItemObject(related) && isItemObject(target.item);
    if (itemShown) target.item = { ...(target.item as ItemRecord), ...deepClone(related) };

    const {
      [relation.junctionPrimaryKeyField]: _key,
      [relation.collectionField]: collection,
      [relation.junctionField]: _related,
      ...rest
    } = entry;
    if (relation.sortField) delete rest[relation.sortField];
    // Item edits this user cannot emit again - the block is not readable, or its collection not
    // updatable for them - are kept as they are (shown when readable, never dropped)
    const keepItemEdits = isItemObject(related) && (!itemShown || !ctx.canUpdateCollection(target.collection));
    const extras: Record<string, unknown> = keepItemEdits
      ? { ...rest, [relation.collectionField]: collection, [relation.junctionField]: deepClone(related) }
      : rest;
    if (Object.keys(extras).length > 0) target[JUNCTION_EXTRAS] = deepClone(extras);
  }

  const deleted = new Set<string>();
  for (const key of changes.delete) {
    if (byKey.has(String(key))) deleted.add(String(key));
    else result.passthrough.delete.push(key);
  }

  const kept = rows.filter((displayRow) => !deleted.has(String(displayRow.id)));

  changes.create.forEach((entry, index) => {
    const collection = entry[relation.collectionField] as string;
    const related = entry[relation.junctionField];
    const pkField = ctx.getItemPrimaryKeyField(collection);
    const isLink = !isItemObject(related) || pkField in (related as Record<string, unknown>);
    const id = `${isLink ? STAGED_LINK_PREFIX : STAGED_ROW_PREFIX}${index}`;
    const key = isItemObject(related) ? (related as Record<string, PrimaryKey>)[pkField] : (related as PrimaryKey);
    const displayRow: JunctionRecord = {
      id,
      collection,
      item: isItemObject(related) ? deepClone(related as ItemRecord) : ({ [pkField]: key } as ItemRecord),
    };
    const { [relation.collectionField]: _collection, [relation.junctionField]: _item, ...extras } = entry;
    if (relation.sortField) delete extras[relation.sortField];
    if (Object.keys(extras).length > 0) displayRow[JUNCTION_EXTRAS] = deepClone(extras);

    if (isLink) {
      result.pendingLinks.push({ rowId: id, collection, key });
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
