/**
 * A staged value is patched the way Directus' native list-m2a interface patches it (app composable
 * use-relation-multiple: create / update / remove keep the incoming change set and change it in place).
 *
 * A staged value - a content version or draft delta, a pasted raw value, a value the API wrote - is
 * never derived again from the shown rows. It is kept as it came in, and what the editor does after it
 * was applied is patched into it:
 * - an edit or a move of a block that shows a staged entry goes into that entry, where it is;
 * - edits and moves of the other blocks, and new blocks, are appended after the staged entries, the
 *   way the change set of a list without a staged value writes them (see buildM2AChanges);
 * - a removed block drops the create entry it showed, or keeps its update entries and is deleted;
 * - a discarded block drops its staged entries.
 * Entries the editor does not touch stay as they are and where they are: Directus creates the create
 * entries, then applies the update entries one after the other, so their order can decide the final
 * value of an item several entries write into. Blocks whose entries point them to a target they cannot
 * show (R5, R8, R9) or whose item could not be loaded (R10) are never patched, only moved.
 */
import { deepClone } from './state-helpers';
import { isExistingLink, isItemObject } from './validation';
import { logDebug } from './logger-wrapper';
import {
  SORT_OFFSET,
  buildM2AChanges,
  canUpdateItemOf,
  diffItemFields,
  isEmptyChanges,
  isNewRow,
  isPersistedRow,
  keyString,
  newRowCreate,
  persistedRowUpdate,
  type AppliedValue,
  type ChangesContext,
  type M2AChanges,
  type RowOrigin,
} from './m2a-changes';
import type { M2ARelationConfig } from './m2a-relation';
import type { BaselineRow, ItemRecord, JunctionRecord } from '../types';

export interface StagedPatch {
  /** The staged value as it came in (see AppliedValue.staged); never modified */
  value: M2AChanges;
  /** Entries of the value each row shown with it originates from, by row id */
  origins: ReadonlyMap<string, RowOrigin>;
  /** The rows as shown right after the value was applied - the virtual baseline - by row id, in their order */
  virtual: ReadonlyMap<string, JunctionRecord>;
  /** Positions of the entries of discarded blocks: spliced from the value */
  dropped: { create: ReadonlySet<number>; update: ReadonlySet<number> };
}

/** The update entries the patch emits for a saved block */
export interface RowEntries {
  /** Its staged update entry as patched, emitted where the staged one is */
  patched?: Record<string, unknown>;
  /** The update entry the patch adds for it after the staged entries */
  added?: Record<string, unknown>;
}

/** What the editor did since the staged value was applied, as far as the patch has to know it */
export interface PatchOperations {
  /**
   * Row ids in the order of their first operation since the value was applied: the entries the patch
   * adds for blocks follow the staged entries in this order, like native create()/update() push them
   * (R26). Blocks not listed follow in the order shown.
   */
  order: readonly string[];
  /** The entries saved blocks had when the editor removed them, by row id (Codex-5 #3, native remove) */
  removed: ReadonlyMap<string, RowEntries>;
  /**
   * Row ids of the saved blocks in the order the editor removed them: their deletes follow the staged
   * ones in this order, like native remove() pushes them (Codex-6 #9, R26). Absent: in the order loaded.
   */
  deleted?: readonly string[];
  /**
   * Row ids in display order at the last drag since the value was applied (absent: none). Native
   * sortItems writes every block's position 1..n on each drag, whatever sorts were staged (Codex-6 #8)
   * - also of a block that stays where it is (Codex-7 #7). Later operations keep these sorts for the
   * blocks they do not move, like native remove() and update() do.
   */
  dragOrder?: readonly string[];
}

export interface PatchInput {
  /** The rows as shown now */
  rows: readonly JunctionRecord[];
  baseline: ReadonlyMap<string, BaselineRow>;
  linkBaselines?: ReadonlyMap<string, ItemRecord>;
  /** Rows linked to an item that could not be loaded (R10): never patched (required: omitting it must not fail open, R24) */
  unloadedTargets: ReadonlySet<string>;
  /** What the editor did since the value was applied (absent: nothing recorded, see PatchOperations) */
  operations?: PatchOperations;
}

/** A patched staged value and what it holds for each block */
export interface PatchResult {
  changes: M2AChanges;
  /** The update entries of each saved block shown, by row id (see RowEntries) */
  entries: Map<string, RowEntries>;
  /** Row ids of the blocks the patch added an entry for (create or update), in the order emitted */
  added: string[];
}

/** Nothing done yet since a value was applied */
export function noOperations(): PatchOperations {
  return { order: [], removed: new Map(), deleted: [] };
}

/** The patch for a value just applied - after its links were loaded - or null when it stages nothing */
export function createStagedPatch(applied: AppliedValue): StagedPatch | null {
  if (!applied.staged || isEmptyChanges(applied.staged)) return null;
  return {
    value: applied.staged,
    origins: new Map(applied.origins),
    virtual: new Map(applied.rows.map((row) => [String(row.id), deepClone(row)])),
    dropped: { create: new Set(), update: new Set() },
  };
}

/** Identifies an item across collections (null: no item, e.g. no key or no collection name) */
export function itemRefOf(collection: string | null, key: unknown): string | null {
  const keyText = keyString(key);
  return collection === null || keyText === null ? null : JSON.stringify([collection, keyText]);
}

/** Entries of the value a row still originates from (discarded ones left out), or null when none */
export function stagedOriginOf(patch: StagedPatch | null, rowId: string): RowOrigin | null {
  const origin = patch?.origins.get(rowId);
  if (!patch || !origin) return null;
  const create = origin.create !== undefined && !patch.dropped.create.has(origin.create) ? origin.create : undefined;
  const update = origin.update.filter((index) => !patch.dropped.update.has(index));
  if (create === undefined && update.length === 0) return null;
  const { create: _staged, ...rest } = origin;
  return create === undefined ? { ...rest, update } : { ...rest, update, create };
}

/** The staged entries a row still originates from, in staged order (create entry first) */
export function stagedEntriesOf(patch: StagedPatch | null, rowId: string): Record<string, unknown>[] {
  const origin = stagedOriginOf(patch, rowId);
  if (!patch || !origin) return [];
  const create = origin.create !== undefined ? [patch.value.create[origin.create]] : [];
  return [...create, ...origin.update.map((index) => patch.value.update[index])];
}

/** The patch without the staged entries of a block, e.g. when the block's changes are discarded */
export function withoutStagedEntries(patch: StagedPatch, rowId: string): StagedPatch {
  const origin = patch.origins.get(rowId);
  if (!origin) return patch;
  const origins = new Map(patch.origins);
  origins.delete(rowId);
  return {
    ...patch,
    origins,
    dropped: {
      create: origin.create === undefined ? patch.dropped.create : new Set([...patch.dropped.create, origin.create]),
      update: new Set([...patch.dropped.update, ...origin.update]),
    },
  };
}

/**
 * The item a block points to once saved (R27): the collection of the junction row - null when it holds
 * no collection name - and the item key - null for no item or a new item created on save
 */
export interface ItemTarget {
  collection: string | null;
  key: string | null;
}

/** No target yet: the start for a row a create entry adds */
export const NO_TARGET: Readonly<ItemTarget> = { collection: null, key: null };

/**
 * The target junction entries point a row to, applied one after the other - as Directus applies them -
 * over the target it had before (R27): a collection without an item keeps the key, an item names its
 * key (an item object without one, or `null`, names none)
 */
export function applyEntriesToTarget(
  start: ItemTarget,
  entries: readonly Record<string, unknown>[],
  relation: M2ARelationConfig,
  getItemPrimaryKeyField: (collection: string) => string,
): ItemTarget {
  let { collection, key } = start;
  for (const entry of entries) {
    const named = entry[relation.collectionField];
    if (named !== undefined) collection = typeof named === 'string' ? named : null;
    const related = entry[relation.junctionField];
    if (related === undefined) continue;
    if (isItemObject(related)) {
      key = collection === null ? null : keyString((related as Record<string, unknown>)[getItemPrimaryKeyField(collection)]);
    } else {
      key = keyString(related);
    }
  }
  return { collection, key };
}

/** The item a loaded junction row points to */
export function loadedTargetOf(base: BaselineRow, getItemPrimaryKeyField: (collection: string) => string): ItemTarget {
  const collection = typeof base.collection === 'string' ? base.collection : null;
  const loadedKey = collection !== null ? base.item?.[getItemPrimaryKeyField(collection)] : undefined;
  return { collection, key: keyString(loadedKey ?? base.itemKey) };
}

/**
 * The item a block points to once saved (R27): the row's staged entries applied in order over the row
 * as loaded - over nothing for a row a staged create adds, over `shown()` for a block the editor added.
 * The one place the effective target is assembled (without a relation: the start only).
 * @param shown - The target of a row that is neither loaded nor added by a staged create
 */
export function effectiveTargetOf(
  patch: StagedPatch | null,
  rowId: string,
  base: BaselineRow | undefined,
  relation: M2ARelationConfig | null,
  getItemPrimaryKeyField: (collection: string) => string,
  shown: () => ItemTarget,
): ItemTarget {
  const createdByValue = stagedOriginOf(patch, rowId)?.create !== undefined;
  const start = base ? loadedTargetOf(base, getItemPrimaryKeyField) : createdByValue ? NO_TARGET : shown();
  return relation ? applyEntriesToTarget(start, stagedEntriesOf(patch, rowId), relation, getItemPrimaryKeyField) : start;
}

/** Whether two targets name the same item */
export function isSameTarget(left: ItemTarget, right: ItemTarget): boolean {
  return left.collection === right.collection && left.key === right.key;
}

/** The change set to emit for the shown rows: the staged value patched, or - without one - derived */
export function emitM2AChanges(patch: StagedPatch | null, input: PatchInput, ctx: ChangesContext): M2AChanges {
  return patch ? patchStagedValue(patch, input, ctx).changes : buildM2AChanges(input.rows, input.baseline, ctx, input.linkBaselines);
}

/** The ids in the order of their first operation (R26), the others after them in the order given */
function inOperationOrder(ids: Iterable<string>, order: readonly string[]): string[] {
  const pending = new Set(ids);
  const first = order.filter((id) => pending.delete(id));
  return [...first, ...pending];
}

/** The staged value with the edits, moves, additions and removals made since it was applied */
export function patchStagedValue(patch: StagedPatch, input: PatchInput, ctx: ChangesContext): PatchResult {
  const { relation } = ctx;
  const { rows, baseline } = input;
  const { order, removed, deleted = [] } = input.operations ?? noOperations();
  const linkBaselines = input.linkBaselines ?? new Map<string, ItemRecord>();
  const shown = new Map(rows.map((row) => [String(row.id), row]));
  const ownerOfCreate = new Map<number, string>();
  const ownerOfUpdate = new Map<number, string>();
  for (const [rowId, origin] of patch.origins) {
    if (origin.create !== undefined) ownerOfCreate.set(origin.create, rowId);
    for (const index of origin.update) ownerOfUpdate.set(index, rowId);
  }
  const sorts = relation.sortField ? planPatchedSorts(patch, input, relation.sortField) : new Map<string, number>();
  const changes: M2AChanges = { create: [], update: [], delete: [] };
  const entries = new Map<string, RowEntries>();
  const entriesOf = (rowId: string): RowEntries => entries.get(rowId) ?? entries.set(rowId, {}).get(rowId)!;

  patch.value.create.forEach((entry, index) => {
    if (patch.dropped.create.has(index)) return;
    const rowId = ownerOfCreate.get(index);
    const row = rowId === undefined ? undefined : shown.get(rowId);
    // A removed block drops the create entry it showed, like a native "created" item
    if (rowId !== undefined && !row) return;
    changes.create.push(row ? patchedEntry(entry, row, patch, input, ctx, sorts.get(rowId!)) : deepClone(entry));
  });

  patch.value.update.forEach((entry, index) => {
    if (patch.dropped.update.has(index)) return;
    const rowId = ownerOfUpdate.get(index);
    const row = rowId === undefined ? undefined : shown.get(rowId);
    // Several entries of one block (R8) and entries of rows the list does not show stay as they are
    const single = rowId !== undefined && stagedOriginOf(patch, rowId)?.update.length === 1;
    if (single && row) {
      const patched = patchedEntry(entry, row, patch, input, ctx, sorts.get(rowId!));
      entriesOf(rowId!).patched = patched;
      changes.update.push(patched);
      return;
    }
    // A removed block keeps its entry as it was then, its edits included (native remove, Codex-5 #3)
    const kept = single && !row ? removed.get(rowId!)?.patched : undefined;
    changes.update.push(deepClone(kept ?? entry));
  });

  // Entries for the blocks' own operations, emitted after the staged ones in operation order (R26)
  const addedCreates = new Map<string, Record<string, unknown>>();
  const addedUpdates = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const rowId = String(row.id);
    const origin = stagedOriginOf(patch, rowId);
    const sort = sorts.get(rowId);
    if (isNewRow(row, baseline)) {
      if (!origin) addedCreates.set(rowId, newRowCreate(row, sort, ctx, linkBaselines));
      continue;
    }
    const base = baseline.get(rowId);
    if (!base) continue; // never write a row we hold no snapshot of
    if (!origin) {
      const update = persistedRowUpdate(row, base, sort, ctx, linkBaselines);
      if (update) addedUpdates.set(rowId, update);
    } else if (origin.update.length > 1 && relation.sortField && sort !== undefined) {
      // A block with several entries (R8) is moved by an entry of its own after them
      addedUpdates.set(rowId, { [relation.junctionPrimaryKeyField]: base.id, [relation.sortField]: sort });
    }
  }
  for (const [rowId, kept] of removed) {
    // A removed block keeps the entry its operations added (native remove keeps the update, Codex-5 #3)
    if (kept.added && !shown.has(rowId) && baseline.has(rowId)) addedUpdates.set(rowId, deepClone(kept.added));
  }
  const added: string[] = [];
  for (const rowId of inOperationOrder(addedCreates.keys(), order)) {
    changes.create.push(addedCreates.get(rowId)!);
    added.push(rowId);
  }
  for (const rowId of inOperationOrder(addedUpdates.keys(), order)) {
    const update = addedUpdates.get(rowId)!;
    changes.update.push(update);
    added.push(rowId);
    if (shown.has(rowId)) entriesOf(rowId).added = update;
  }

  changes.delete = deepClone(patch.value.delete);
  const listed = new Set(changes.delete.map(keyString));
  // Blocks removed since the value was applied, in the order they were removed (R26); rows the value
  // removes are listed already
  const removedRows = [...baseline.keys()].filter((key) => !shown.has(key) && patch.virtual.has(key) && !listed.has(key));
  for (const key of inOperationOrder(removedRows, deleted)) changes.delete.push(baseline.get(key)!.id);

  return { changes, entries, added };
}

/** A staged entry with the edits of its block merged in and the block's new sort value */
function patchedEntry(
  entry: Record<string, unknown>,
  row: JunctionRecord,
  patch: StagedPatch,
  input: PatchInput,
  ctx: ChangesContext,
  sort: number | undefined,
): Record<string, unknown> {
  const { relation } = ctx;
  const patched = deepClone(entry);
  const edits = itemEditsOf(row, patch, input, ctx);

  if (Object.keys(edits).length > 0) {
    const related = patched[relation.junctionField];
    const pkField = ctx.getItemPrimaryKeyField(row.collection);
    const base = input.baseline.get(String(row.id));
    if (isItemObject(related)) {
      patched[relation.junctionField] = { ...(related as Record<string, unknown>), ...edits };
    } else if (related !== undefined && related !== null) {
      // A staged bare key becomes the item with the edits (native update)
      patched[relation.junctionField] = { [pkField]: related, ...edits };
    } else if (related === undefined && base) {
      // An entry of junction fields only: the block shows the item it was loaded with
      patched[relation.collectionField] = base.collection;
      patched[relation.junctionField] = { [pkField]: base.item?.[pkField] ?? base.itemKey, ...edits };
    }
    if (isItemObject(patched[relation.junctionField]) && patched[relation.collectionField] === undefined) {
      // Directus rejects an item object without the collection it belongs to (payload service, a2o);
      // the native interface adds it when the editor opens (Codex-5 #5)
      const { collection } = effectiveTargetOf(patch, String(row.id), base, relation, ctx.getItemPrimaryKeyField, () => NO_TARGET);
      if (collection !== null) patched[relation.collectionField] = collection;
    }
  }

  if (relation.sortField && sort !== undefined) patched[relation.sortField] = sort;
  return patched;
}

/**
 * Fields the editor changed in a block's item since the value was applied - none for a block that is
 * not patched (R5, R8, R9, R10) or whose item this user may not update (per item, #8)
 */
function itemEditsOf(row: JunctionRecord, patch: StagedPatch, input: PatchInput, ctx: ChangesContext): Record<string, unknown> {
  const rowId = String(row.id);
  const origin = stagedOriginOf(patch, rowId);
  if (origin?.keepsTarget || input.unloadedTargets.has(rowId)) return {};
  const before = patch.virtual.get(rowId)?.item;
  if (!isItemObject(row.item) || !isItemObject(before)) return {};

  // A new item is created from the block's fields; an existing one - saved or linked - is updated: the
  // item the patched entry writes into, i.e. the one the block points to once saved
  const createsItem = isNewRow(row, input.baseline) && !isExistingLink(row.id);
  if (!createsItem) {
    const target = effectiveTargetOf(patch, rowId, input.baseline.get(rowId), ctx.relation, ctx.getItemPrimaryKeyField, () => NO_TARGET);
    if (!canUpdateItemOf(ctx, target.collection ?? row.collection, target.key)) return {};
  }
  const edits = diffItemFields(before as ItemRecord, row.item as ItemRecord);
  // A key typed into the block's form never points it to another item (C2)
  if (!createsItem) delete edits[ctx.getItemPrimaryKeyField(row.collection)];
  return edits;
}

/** A shown row and the sort value it has once the staged value is saved as patched so far */
interface PlacedRow {
  rowId: string;
  /** Position in the shown list */
  position: number;
  /** Sort value after saving, null for none (the API lists such rows last) */
  sort: number | null;
  /** Position among the loaded rows while the row keeps the sort it was loaded with: ties keep the API's order */
  loadedAt: number | null;
  /** A saved row without staged entries and without a drag: it keeps the sort it was loaded with */
  untouched: boolean;
  /**
   * Its sort comes from the staged value - an explicit null included - or from the last drag: only a
   * move changes it (Codex-5 #8, Codex-7 #7)
   */
  stagedSort: boolean;
  isNew: boolean;
}

/** The sort value the last drag wrote for each row it showed: its position 1..n (see PatchOperations.dragOrder) */
function dragSortsOf(operations: PatchOperations | undefined): Map<string, number> {
  return new Map((operations?.dragOrder ?? []).map((rowId, index) => [rowId, index + SORT_OFFSET]));
}

/**
 * Sort values to write per row id. When the blocks shown differ in order from the order the sort values
 * describe - the last drag's, else the value as applied - or a new block is shown between others, every
 * block gets its position 1..n like native sortItems (blocks already there keep theirs: the same order
 * once saved). A drag writes the position of every block it showed, and those sorts stay written until a
 * later move changes them (Codex-7 #7).
 * An operation that moves nothing never changes a staged sort (Codex-5 #8): saved blocks without
 * staged entries that are no longer in their loaded order - e.g. one whose staged move was discarded
 * where it is shown - are renumbered only when that leaves every staged sort as it is, and otherwise
 * only new blocks without a staged sort get one, where the API would save them elsewhere than shown
 * (e.g. after a block whose staged sort exceeds the sort the API gives a new one).
 */
function planPatchedSorts(patch: StagedPatch, input: PatchInput, sortField: string): Map<string, number> {
  const ids = input.rows.map((row) => String(row.id));
  const shownIds = new Set(ids);
  const dragSorts = dragSortsOf(input.operations);
  const reference = input.operations?.dragOrder ?? [...patch.virtual.keys()];
  const referenced = new Set(reference);
  const referenceOrder = reference.filter((id) => shownIds.has(id));
  const moved = ids.filter((id) => referenced.has(id)).some((id, index) => id !== referenceOrder[index]);
  const lastReferenced = ids.reduce((last, id, index) => (referenced.has(id) ? index : last), -1);
  const insertedBetween = ids.some((id, index) => !referenced.has(id) && index < lastReferenced);

  const placed = placeRows(patch, input, sortField, dragSorts);
  // The sorts the last drag wrote stay written for every block it showed, unless re-planned below
  const dragged = new Map(placed.filter((row) => dragSorts.has(row.rowId)).map((row) => [row.rowId, dragSorts.get(row.rowId)!]));
  const withDragged = (planned: Map<string, number>): Map<string, number> => new Map([...dragged, ...planned]);
  const full = renumbered(placed);
  if (moved || insertedBetween) return withDragged(full);

  const keepsStagedSorts = !placed.some((row) => row.stagedSort && full.has(row.rowId) && full.get(row.rowId) !== row.sort);
  const untouched = placed.filter((row) => row.untouched);
  const untouchedOutOfOrder = untouched.some((row, index) => index > 0 && !savesBefore(untouched[index - 1], row));
  if (untouchedOutOfOrder && keepsStagedSorts) return withDragged(full);

  const fitted = fittedSorts(placed);
  if (fitted.complete) return withDragged(fitted.sorts);
  if (!keepsStagedSorts) {
    logDebug('Staged sort values leave no room for the new blocks shown - the API places them', { rows: placed.length });
    return withDragged(fitted.sorts);
  }
  // Sort values that tie or leave no room between blocks: only a full renumbering saves the order shown
  logDebug('Sort values leave no room for the order shown - renumbering all blocks', { rows: placed.length });
  return withDragged(full);
}

/**
 * The sort value the last entry naming the sort field sets: a number, or null for an explicit null
 * (or a value that is no number; the API lists such rows last). Undefined when no entry names it.
 */
function stagedSortOf(entries: readonly Record<string, unknown>[], sortField: string): number | null | undefined {
  for (let index = entries.length - 1; index >= 0; index--) {
    const sort = entries[index][sortField];
    if (sort !== undefined) return typeof sort === 'number' ? sort : null;
  }
  return undefined;
}

/**
 * The persisted and new rows with the sort values they save with (rows of unknown state are never
 * written): the sort the last drag wrote, else the staged one, else the loaded one or the API's
 * @param dragSorts - The sort values the last drag wrote, by row id (see dragSortsOf)
 */
function placeRows(patch: StagedPatch, input: PatchInput, sortField: string, dragSorts: ReadonlyMap<string, number>): PlacedRow[] {
  const { rows, baseline } = input;
  const loadedAt = new Map([...baseline.keys()].map((key, index) => [key, index]));
  const loadedSorts = [...baseline.values()].map((base) => base.sort).filter((sort): sort is number => typeof sort === 'number');
  // The API gives a create entry without sort the highest sort of the saved rows plus its position + 1
  const highestSort = loadedSorts.length > 0 ? Math.max(...loadedSorts) : 0;

  // Create entries are emitted in this order: the staged ones still shown, then the new blocks in the
  // order they were added (R26, see patchStagedValue)
  const createPosition = new Map<string, number>();
  const stagedCreates = rows
    .map((row) => ({ rowId: String(row.id), create: stagedOriginOf(patch, String(row.id))?.create }))
    .filter((entry): entry is { rowId: string; create: number } => entry.create !== undefined)
    .sort((left, right) => left.create - right.create);
  stagedCreates.forEach(({ rowId }, position) => createPosition.set(rowId, position));
  const addedRows = rows
    .filter((row) => isNewRow(row, baseline) && !stagedOriginOf(patch, String(row.id)))
    .map((row) => String(row.id));
  for (const rowId of inOperationOrder(addedRows, input.operations?.order ?? [])) {
    if (!createPosition.has(rowId)) createPosition.set(rowId, createPosition.size);
  }

  return rows.flatMap((row, position): PlacedRow[] => {
    const rowId = String(row.id);
    const origin = stagedOriginOf(patch, rowId);
    const dragged = dragSorts.get(rowId);
    if (isNewRow(row, baseline)) {
      const staged = dragged ?? (origin?.create !== undefined ? stagedSortOf([patch.value.create[origin.create]], sortField) : undefined);
      const sort = staged !== undefined ? staged : highestSort + (createPosition.get(rowId) ?? 0) + 1;
      return [{ rowId, position, sort, loadedAt: null, untouched: false, stagedSort: staged !== undefined, isNew: true }];
    }
    const base = baseline.get(rowId);
    if (!base || !isPersistedRow(row, baseline)) return [];
    // An explicit null counts: the API saves it and lists the row last (Codex-5 #8)
    const staged = dragged ?? (origin ? stagedSortOf(origin.update.map((index) => patch.value.update[index]), sortField) : undefined);
    const sort = staged !== undefined ? staged : base.sort;
    return [{
      rowId,
      position,
      sort,
      loadedAt: sort === base.sort ? (loadedAt.get(rowId) ?? null) : null,
      untouched: origin === null && dragged === undefined,
      stagedSort: staged !== undefined,
      isNew: false,
    }];
  });
}

/** Every row at its position: new rows always get it, saved rows when their sort differs */
function renumbered(placed: readonly PlacedRow[]): Map<string, number> {
  const sorts = new Map<string, number>();
  for (const row of placed) {
    const target = row.position + SORT_OFFSET;
    if (row.isNew || row.sort !== target) sorts.set(row.rowId, target);
  }
  return sorts;
}

/** Whether the API surely lists `first` before `second` once saved: by sort; ties of loaded rows as loaded */
function savesBefore(first: PlacedRow, second: PlacedRow): boolean {
  const left = first.sort ?? Number.POSITIVE_INFINITY;
  const right = second.sort ?? Number.POSITIVE_INFINITY;
  if (left !== right) return left < right;
  return first.loadedAt !== null && second.loadedAt !== null && first.loadedAt < second.loadedAt;
}

/** A new row the API would give a sort itself: the only one that gets a sort without a move */
function isPlaceable(row: PlacedRow): boolean {
  return row.isNew && !row.stagedSort;
}

/**
 * New sort values for runs of new rows without a staged sort between two rows that keep theirs, where
 * the order would otherwise differ from the one shown. `complete` is false when the sort values around
 * a run leave no room for it (that run keeps the sort the API gives it).
 */
function fittedSorts(placed: readonly PlacedRow[]): { sorts: Map<string, number>; complete: boolean } {
  const sorts = new Map<string, number>();
  let complete = true;
  let start = 0;
  while (start < placed.length) {
    if (!isPlaceable(placed[start])) {
      start++;
      continue;
    }
    let end = start;
    while (end < placed.length && isPlaceable(placed[end])) end++;
    const run = placed.slice(start, end);
    const before = start > 0 ? placed[start - 1] : undefined;
    const after = end < placed.length ? placed[end] : undefined;
    const chain = [...(before ? [before] : []), ...run, ...(after ? [after] : [])];

    if (!chain.every((row, index) => index === 0 || savesBefore(chain[index - 1], row))) {
      const values = valuesBetween(before?.sort, after?.sort, run.length);
      if (values) run.forEach((row, index) => sorts.set(row.rowId, values[index]));
      else complete = false;
    }
    start = end;
  }
  return { sorts, complete };
}

/**
 * `count` ascending sort values above `low` and below `high` (undefined: no row there, null: a row
 * without sort, listed last), or null when there is no room
 */
function valuesBetween(low: number | null | undefined, high: number | null | undefined, count: number): number[] | null {
  if (low === null) return null;
  const upper = high ?? undefined;
  const from = low !== undefined ? low + 1 : upper !== undefined ? upper - count : SORT_OFFSET;
  // Never a sort below the first position: a leading run without room is renumbered instead (R24)
  if (from < SORT_OFFSET) return null;
  const values = Array.from({ length: count }, (_, index) => from + index);
  return upper !== undefined && values[values.length - 1] >= upper ? null : values;
}
