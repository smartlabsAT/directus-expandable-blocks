import { ref, shallowRef, computed, type Ref } from 'vue';
import { logger } from '../utils/logger-wrapper';
import { deepClone, deepEqual } from '../utils/helpers';
import {
  createEmptyChanges,
  diffItemFields,
  isEmptyChanges,
  isNewRow,
  isPersistedRow,
  relatedKeyOf,
  keyString,
  stampsAtEveryDepth,
  withoutEntryAutoFields,
  withoutStampsAtEveryDepth,
  withoutVersionStamps,
  type AppliedValue,
  type ChangesContext,
  type M2AChanges,
  type RelatedCollectionResolver,
} from '../utils/m2a-changes';
import {
  effectiveTargetOf as patchEffectiveTargetOf,
  createStagedPatch,
  emitM2AChanges,
  isSameTarget,
  itemRefOf,
  loadedTargetOf,
  noOperations,
  patchStagedValue,
  stagedEntriesOf,
  stagedOriginOf,
  withoutStagedEntries,
  type ItemTarget,
  type PatchInput,
  type PatchOperations,
  type RowEntries,
  type StagedPatch,
} from '../utils/m2a-patch';
import type { M2ARelationConfig } from '../utils/m2a-relation';
import type { BaselineRow, ItemRecord, JunctionRecord, PrimaryKey } from '../types';

/** Value the interface emits: a change set, or undefined when nothing is staged on main */
export type M2AFieldValue = M2AChanges | undefined;

export interface BlockStateOptions {
  emit: (event: 'input', value: M2AFieldValue) => void;
  relation: Ref<M2ARelationConfig | null>;
  /** Editing a content version or draft (Directus 12 passes it; 11.x has only the route query) */
  isVersion: Ref<boolean>;
  canUpdateCollection: (collection: string) => boolean;
  /** Whether the user may update an existing item (see ChangesContext.canUpdateItem; absent: per collection) */
  canUpdateItem?: (collection: string, key: PrimaryKey | null) => boolean;
  getItemPrimaryKeyField: (collection: string) => string;
  /** Fields Directus fills itself when it saves an item of a collection (user / date created or updated) */
  getAutoFields?: (collection: string) => ReadonlySet<string>;
  /** Relational fields of the block items: Directus 12 stamps the items along them (see withoutVersionStamps) */
  getRelatedCollection?: RelatedCollectionResolver;
  /**
   * The Directus version of the host (server store info.version), read when needed. Below 12.4.0 - and
   * when unknown - an echo inside a version is compared with stamps stripped at every depth (R29).
   */
  hostVersion?: () => string | null | undefined;
}

/**
 * Block state of the interface.
 *
 * The baseline is the list of junction rows as last loaded from the API and is never mutated.
 * `items` is what the editor sees and edits. Without a staged value, the editor's changes are the
 * difference between the two. A staged value - from a content version, a draft or a pasted raw value -
 * is kept as it came in, and the editor's changes since are patched into it like the native interface
 * does (see m2a-patch.ts). Either way the result is emitted as the `{ create, update, delete }` change
 * set Directus applies to o2m/m2a fields (same contract as the native list-m2a interface).
 */
export function useBlockState(options: BlockStateOptions) {
  // Core state
  const items = ref<JunctionRecord[]>([]);
  const expandedItems = ref<string[]>([]);
  const loading = ref<Record<string | number, boolean>>({});
  const isReloading = ref(false);
  /** Counts the loads that replaced the list; an action that awaited a request compares it (see useBlockActions) */
  const reloadGeneration = ref(0);
  /** The last load failed: the list may be stale, so nothing is emitted until a load succeeds */
  const loadFailed = ref(false);
  /**
   * The last load failed because the key list of the field cannot be matched in the content version
   * edited (R44) - a reload of the page does not change that (see useM2AData.reload)
   */
  const versionLocked = ref(false);
  /**
   * The last load failed because the server returned fewer junction rows than match (QUERY_LIMIT_MAX caps
   * `limit=-1`): a cut list would be taken for the whole one (final review #2)
   */
  const listTruncated = ref(false);

  // Baseline and staged values
  const baseline = shallowRef<Map<string, BaselineRow>>(new Map());
  const linkBaselines = shallowRef<Map<string, ItemRecord>>(new Map());
  /** Rows linked to an item that could not be loaded (see AppliedValue.unloadedTargets) */
  const unloadedTargets = shallowRef<Set<string>>(new Set());
  /** The staged value the rows show and the entries each row originates from (null: none staged) */
  const staged = shallowRef<StagedPatch | null>(null);
  /**
   * What the editor did since the staged value was applied (R26, Codex-5 #3): every operation ends
   * with an emit, so the blocks gone since the last emit were removed by the last operation
   */
  let operations: PatchOperations = noOperations();
  /** The update entries of the saved blocks shown at the last emit of the staged value */
  let lastEntries = new Map<string, RowEntries>();
  /** The blocks shown at the last emit (or when the list was loaded), in their order */
  let lastShown: string[] = [];
  /**
   * The sort the change set emitted last writes for each saved block, by row id, while a staged value is
   * patched: a block it saves with another sort than loaded is dirty (Codex-7 #8: dirty and emit agree).
   * Without a staged value it stays empty: a block that is only renumbered there is not shown as changed -
   * a Discard could not undo its sort (R33).
   */
  const emittedSorts = shallowRef<ReadonlyMap<string, unknown>>(new Map());
  /**
   * Items deleted permanently since the last load (see itemRefOf): blocks pointing to them are shown as
   * deleted references - read-only, nothing to edit (R28, R32). A load shows them as deleted by itself.
   */
  const deletedItems = shallowRef<ReadonlySet<string>>(new Set());
  const lastSeenValue = shallowRef<unknown>(undefined);

  function getItemId(item: JunctionRecord): string {
    return String(item.id);
  }

  function isNewItem(item: JunctionRecord): boolean {
    return isNewRow(item, baseline.value);
  }

  /** The value without the stamps Directus 12 adds to the items of a saved version delta (R25) */
  function withoutStamps(value: unknown): unknown {
    return withoutVersionStamps(value, options.relation.value, options.getRelatedCollection);
  }

  function changesContext(): ChangesContext | null {
    const relation = options.relation.value;
    if (!relation) return null;
    return {
      relation,
      canUpdateCollection: options.canUpdateCollection,
      ...(options.canUpdateItem ? { canUpdateItem: options.canUpdateItem } : {}),
      getItemPrimaryKeyField: options.getItemPrimaryKeyField,
    };
  }

  /**
   * Replace the baseline with freshly loaded rows and show them with the staged value applied
   * @param rows - Junction rows as loaded from the API
   * @param applied - Result of applyM2AValue for the current field value (null: show the baseline)
   * @param value - Field value the rows were derived from (recognised later as "already applied")
   */
  function setBaseline(rows: BaselineRow[], applied: AppliedValue | null, value: unknown = undefined): void {
    reloadGeneration.value += 1;
    baseline.value = new Map(rows.map((row) => [String(row.id), row]));
    linkBaselines.value = applied?.linkBaselines ?? new Map();
    unloadedTargets.value = new Set(applied?.unloadedTargets ?? []);
    // Taken before anything is edited: the rows as shown now are the virtual baseline of the patch
    staged.value = applied ? createStagedPatch(applied) : null;
    operations = noOperations();
    lastEntries = new Map();
    emittedSorts.value = new Map();
    deletedItems.value = new Set();
    items.value =
      applied?.rows ??
      rows.map((row) => ({
        id: row.id,
        collection: row.collection,
        item: (row.item ? deepClone(row.item) : null) as unknown as ItemRecord,
      }));
    lastShown = items.value.map(getItemId);
    lastSeenValue.value = deepClone(withoutStamps(value));
  }

  /** Remember the item data a newly linked existing item had, so later edits can be diffed */
  function rememberLinkBaseline(rowId: string, item: ItemRecord): void {
    const next = new Map(linkBaselines.value);
    next.set(rowId, deepClone(item));
    linkBaselines.value = next;
  }

  /** What the change set is derived from: the rows shown now and the state they were loaded with */
  function patchInput(): PatchInput {
    return { rows: items.value, baseline: baseline.value, linkBaselines: linkBaselines.value, unloadedTargets: unloadedTargets.value };
  }

  /**
   * The operations since the staged value was applied, with the blocks removed since the last emit: a
   * saved block removed since then keeps the entries it had then (Codex-5 #3), and its delete follows
   * those of the blocks removed before (Codex-6 #9)
   */
  function currentOperations(): PatchOperations {
    const shownIds = new Set(items.value.map(getItemId));
    const removed = new Map(operations.removed);
    for (const [rowId, entries] of lastEntries) {
      if (!shownIds.has(rowId) && !removed.has(rowId)) removed.set(rowId, entries);
    }
    const known = new Set(operations.deleted ?? []);
    const deleted = [...(operations.deleted ?? []), ...lastShown.filter((rowId) => !shownIds.has(rowId) && !known.has(rowId))];
    return { ...operations, removed, deleted };
  }

  function buildChanges(): M2AChanges {
    const ctx = changesContext();
    if (!ctx) return createEmptyChanges();
    const input = patchInput();
    if (!staged.value) {
      lastShown = items.value.map(getItemId);
      return emitM2AChanges(null, input, ctx);
    }

    operations = currentOperations();
    const result = patchStagedValue(staged.value, { ...input, operations }, ctx);
    // A block whose operation added an entry for the first time takes the next place (R26)
    const ordered = new Set(operations.order);
    operations = { ...operations, order: [...operations.order, ...result.added.filter((rowId) => !ordered.has(rowId))] };
    lastEntries = result.entries;
    lastShown = items.value.map(getItemId);
    return result.changes;
  }

  /**
   * A drag: native sortItems calls update() for every row in display order, so each row not yet
   * operated on takes its place in the operation order now, whether or not its sort value changes
   * (R26, R30 #2), and every block's position is written (Codex-6 #8, Codex-7 #7). Only an actual
   * order change is a drag: native sortItems never runs for a block dropped where it was (internal
   * review minor 4) - every operation ends with an emit, so the order then is the order before it.
   */
  function recordRowOrder(): void {
    const shownIds = items.value.map(getItemId);
    if (shownIds.length === lastShown.length && shownIds.every((rowId, index) => rowId === lastShown[index])) return;
    const known = new Set(operations.order);
    const recorded = shownIds.filter((rowId) => !known.has(rowId));
    operations = { ...operations, order: [...operations.order, ...recorded], dragOrder: shownIds };
  }

  /** The sort each update entry of a change set writes for a saved block, the last one per block (see emittedSorts) */
  function sortsWrittenBy(changes: M2AChanges): Map<string, unknown> {
    const sorts = new Map<string, unknown>();
    const relation = options.relation.value;
    if (!relation?.sortField) return sorts;
    for (const entry of changes.update) {
      const rowId = keyString(entry[relation.junctionPrimaryKeyField]);
      if (rowId !== null && relation.sortField in entry) sorts.set(rowId, entry[relation.sortField]);
    }
    return sorts;
  }

  /**
   * Emit the staged changes. An empty set emits undefined on main (native parity) and an empty
   * change set inside a version or draft, so the version does not keep an older delta and - unlike
   * a key array - cannot deselect rows other editors added before the version is promoted.
   */
  function emitCurrentState(source: string): void {
    // Fail closed: never emit for an unresolved relation or a list that could not be loaded
    if (!options.relation.value || loadFailed.value) return;

    const changes = buildChanges();
    // An empty map is only assigned when it replaces a filled one: a fresh one on every emit would invalidate
    // everything that reads the map
    if (staged.value) emittedSorts.value = sortsWrittenBy(changes);
    else if (emittedSorts.value.size > 0) emittedSorts.value = new Map();
    const value: M2AFieldValue = isEmptyChanges(changes)
      ? options.isVersion.value
        ? createEmptyChanges()
        : undefined
      : changes;

    lastSeenValue.value = deepClone(value);
    logger.debug(`EMIT - ${source}`, {
      create: changes.create.length,
      update: changes.update.length,
      delete: changes.delete.length,
    });
    options.emit('input', value);
  }

  /**
   * Whether a value equals the last value this instance emitted or applied - also when Directus 12
   * hands it back stamped after a draft autosave, or with the fields it fills on save after it
   * created the draft
   */
  function isOwnValue(value: unknown): boolean {
    return sameFieldValue(value, lastSeenValue.value);
  }

  /**
   * Whether two field values are the same change - also when Directus 12 stamped one of them (a saved draft or
   * version), or added the fields it fills on save after it created the draft
   */
  function sameFieldValue(value: unknown, other: unknown): boolean {
    // Inside a version or draft a Directus 12.0 - 12.3 echo carries stamps at every depth, so the
    // comparison strips them everywhere there - and on a host of unknown version (R29); 12.4.0 and later
    // stamp only items along relational paths, like on main (R25, Codex-6 #7)
    const everyDepth = options.isVersion.value && stampsAtEveryDepth(options.hostVersion?.());
    const strip = everyDepth ? withoutStampsAtEveryDepth : withoutStamps;
    const incoming = strip(value) ?? null;
    const own = strip(other) ?? null;
    if (deepEqual(incoming, own)) return true;
    const getAutoFields = options.getAutoFields;
    const relation = options.relation.value;
    if (!getAutoFields || !relation) return false;
    return deepEqual(withoutEntryAutoFields(incoming, relation, getAutoFields), withoutEntryAutoFields(own, relation, getAutoFields));
  }

  function rememberValue(value: unknown): void {
    lastSeenValue.value = deepClone(withoutStamps(value));
  }

  /**
   * Rows by id and the position of each persisted row among the persisted rows - now and in the
   * baseline. Computed once per list change: the list asks isBlockDirty twice per block per render.
   */
  const order = computed(() => {
    const rowsById = new Map(items.value.map((entry) => [getItemId(entry), entry]));
    const persisted = items.value.filter((entry) => isPersistedRow(entry, baseline.value)).map(getItemId);
    const persistedSet = new Set(persisted);
    const current = new Map(persisted.map((id, index) => [id, index]));
    const before = new Map([...baseline.value.keys()].filter((key) => persistedSet.has(key)).map((id, index) => [id, index]));
    return { rowsById, current, before };
  });

  /**
   * Whether a staged value points the row to a target the block cannot show or edit: several entries,
   * a new item, another collection without an item key or no item (see RowOrigin.keepsTarget)
   */
  function keepsStagedTarget(row: JunctionRecord): boolean {
    return stagedOriginOf(staged.value, getItemId(row))?.keepsTarget === true;
  }

  /**
   * Whether a staged value points a persisted row to another target than it was loaded with, or writes
   * into its item: a target the block cannot show (see keepsStagedTarget), a staged retarget (registered
   * with a link baseline) or a staged entry naming its item or collection. Its item fields may well equal
   * the loaded ones, and a null item it was loaded with is no deleted reference (see
   * useExpandableBlocks.isDeletedItem).
   */
  function changesTarget(row: JunctionRecord): boolean {
    const relation = options.relation.value;
    if (keepsStagedTarget(row) || linkBaselines.value.has(getItemId(row))) return true;
    return relation !== null && stagedEntriesOf(staged.value, getItemId(row))
      .some((entry) => relation.junctionField in entry || relation.collectionField in entry);
  }

  /**
   * The item a block shows: the existing item linked to it (a staged retarget, a link) or else the item
   * its row was loaded with; a new block shows a new item (no key). A key typed into the block's form
   * changes neither (C2).
   */
  function shownTargetOf(row: JunctionRecord): ItemTarget {
    const rowId = getItemId(row);
    const collection = typeof row.collection === 'string' ? row.collection : null;
    const linked = linkBaselines.value.get(rowId);
    if (linked) {
      return { collection, key: collection === null ? null : keyString(relatedKeyOf(linked, options.getItemPrimaryKeyField(collection))) };
    }
    const base = baseline.value.get(rowId);
    return { collection, key: base ? loadedTargetOf(base, options.getItemPrimaryKeyField).key : null };
  }

  /**
   * The item a block points to once saved (R27): the staged entries it still shows applied in order over
   * the row as loaded - for a staged create over nothing, for a block the editor added over what it
   * shows. Never read from the shown item object: a staged value may point the row elsewhere.
   */
  function effectiveTargetOf(row: JunctionRecord): ItemTarget {
    const rowId = getItemId(row);
    return patchEffectiveTargetOf(
      staged.value, rowId, baseline.value.get(rowId), options.relation.value, options.getItemPrimaryKeyField, () => shownTargetOf(row),
    );
  }

  /**
   * Whether a block still has a staged entry that changes something: an entry of its junction key and a
   * sort equal to the loaded one only (e.g. from a version saved by 1.3.x) is no change (R24)
   */
  function hasEffectiveStagedEntry(blockId: string, base: BaselineRow): boolean {
    const relation = options.relation.value;
    return stagedEntriesOf(staged.value, blockId).some((entry) => {
      if (!relation) return true;
      const inert = Object.entries(entry).every(([field, value]) =>
        field === relation.junctionPrimaryKeyField || (field === relation.sortField && value === base.sort));
      return !inert;
    });
  }

  /**
   * Whether a block differs from the baseline: new rows, rows with staged entries (they are emitted),
   * rows pointed to another target, rows with edited item fields, persisted rows that moved relative
   * to the other persisted rows and - while a staged value is patched - rows the emitted change set saves
   * with another sort (Codex-7 #8, R33)
   */
  function isBlockDirty(blockId: string): boolean {
    const { rowsById, current, before } = order.value;
    const row = rowsById.get(blockId);
    if (!row) return false;
    if (isNewItem(row)) return true;

    const base = baseline.value.get(blockId);
    if (!base) return false;
    if (hasEffectiveStagedEntry(blockId, base) || changesTarget(row)) return true;
    // The sort the emit writes (patch path only) is compared before the early return for a block without
    // a readable item: dirty and emit must agree (Codex-8 #6)
    const emittedSort = emittedSorts.value.get(blockId);
    if (emittedSort !== undefined && emittedSort !== base.sort) return true;
    if (!base.item || !row.item) return false;
    // A staged value may point the row to an item of another collection
    if (row.collection !== base.collection) return true;
    // Like the change set: the item's key is no edit (a changed key is never written, see buildM2AChanges)
    const fieldChanges = diffItemFields(base.item, row.item as ItemRecord);
    delete fieldChanges[options.getItemPrimaryKeyField(base.collection)];
    if (Object.keys(fieldChanges).length > 0) return true;

    return current.get(blockId) !== before.get(blockId);
  }

  /**
   * The item data a block's edits are made on - as the change set diffs them: as shown right after a staged
   * value was applied (the virtual baseline of the patch), as linked, or as loaded. Null without one, e.g. for
   * a row whose item the user cannot read.
   */
  function itemBeforeEdits(blockId: string): ItemRecord | null {
    const original = staged.value?.virtual.get(blockId)?.item ?? linkBaselines.value.get(blockId) ?? baseline.value.get(blockId)?.item;
    return original !== null && typeof original === 'object' ? (original as ItemRecord) : null;
  }

  /**
   * Restore a block's item data as loaded - or, for a newly linked item, as it was when linked (its
   * position is kept). The staged entries the block shows are dropped from the staged value.
   */
  function discardBlock(blockId: string): void {
    const base = baseline.value.get(blockId);
    const linked = linkBaselines.value.get(blockId);
    const index = items.value.findIndex((row) => getItemId(row) === blockId);
    if ((!base && !linked) || index === -1) return;

    const restored = base ? base.item : linked;
    if (staged.value) staged.value = withoutStagedEntries(staged.value, blockId);
    // An operation after the discard is the block's first one again (R26)
    operations = { ...operations, order: operations.order.filter((rowId) => rowId !== blockId) };
    const updated = [...items.value];
    const row = updated[index];
    updated[index] = {
      ...row,
      // A persisted row goes back to the item it was loaded with, also when it was pointed to another one
      collection: base ? base.collection : row.collection,
      item: (restored ? deepClone(restored) : null) as unknown as ItemRecord,
    };
    items.value = updated;

    if (base && linked) {
      // The row points to its loaded item again, no longer to a linked one
      const next = new Map(linkBaselines.value);
      next.delete(blockId);
      linkBaselines.value = next;
    }
    if (base && unloadedTargets.value.has(blockId)) {
      const next = new Set(unloadedTargets.value);
      next.delete(blockId);
      unloadedTargets.value = next;
    }
    // A block of an item deleted permanently stays a deleted reference (R28)
    if (showsDeletedItem(items.value[index])) asDeletedReferences();
  }

  /**
   * Whether it is clear which item a block points to once saved: the item it shows (R13). Not so while
   * a staged value points it elsewhere (new item, several entries, target change without an item key)
   * or links an item that could not be loaded. Actions on the item itself - delete it, check its usage,
   * copy it - are only offered for a clear target; unassigning and discarding always are.
   */
  function hasClearTarget(row: JunctionRecord): boolean {
    if (!options.relation.value) return false;
    if (unloadedTargets.value.has(getItemId(row))) return false;
    if (keepsStagedTarget(row)) return false;
    // An item deleted permanently is no item to act on (R28)
    const effective = effectiveTargetOf(row);
    if (isDeletedTarget(effective)) return false;
    // R27: the item it points to once saved is the one it shows
    return isSameTarget(effective, shownTargetOf(row));
  }

  function isDeletedTarget(target: ItemTarget): boolean {
    const ref = itemRefOf(target.collection, target.key);
    return ref !== null && deletedItems.value.has(ref);
  }

  /**
   * Whether a block points to an item deleted permanently since the last load - once saved (R27), never
   * by the item it was loaded with (R31): it is a deleted reference (R28)
   */
  function showsDeletedItem(row: JunctionRecord): boolean {
    return deletedItems.value.size > 0 && isDeletedTarget(effectiveTargetOf(row));
  }

  /** Blocks pointing to an item deleted permanently show no item any more, like a deleted reference (R28, R31) */
  function asDeletedReferences(): void {
    if (!items.value.some((row) => row.item !== null && showsDeletedItem(row))) return;
    items.value = items.value.map((row) => (row.item !== null && showsDeletedItem(row) ? { ...row, item: null as unknown as ItemRecord } : row));
  }

  /**
   * An item was deleted permanently: every other block pointing to it is shown as a deleted reference
   * (R28). Only the display changes - "Delete permanently" runs on a clean field only (R32), so no
   * payload of the field writes the item.
   */
  function dropDeletedItem(collection: string, key: PrimaryKey): void {
    const ref = itemRefOf(collection, key);
    if (ref === null) return;
    deletedItems.value = new Set([...deletedItems.value, ref]);
    asDeletedReferences();
  }

  /**
   * Whether the field holds a staged value: the value applied at the last load still stages entries (a
   * content version or draft, a pasted value, edits made before the interface was mounted). Only live
   * entries count - those of discarded blocks are gone (Codex-7 #9); staged deletes always stay.
   */
  function holdsStagedValue(): boolean {
    const patch = staged.value;
    if (!patch) return false;
    const { value, dropped } = patch;
    // A staged create of a block no longer shown is dropped from the emit (native "created" item), so it is no longer held
    const shownIds = new Set(items.value.map(getItemId));
    const hiddenCreates = new Set<number>();
    for (const [rowId, origin] of patch.origins) {
      if (origin.create !== undefined && !shownIds.has(rowId)) hiddenCreates.add(origin.create);
    }
    return value.delete.length > 0 ||
      value.create.some((_entry, index) => !dropped.create.has(index) && !hiddenCreates.has(index)) ||
      value.update.some((_entry, index) => !dropped.update.has(index));
  }

  /**
   * Whether the field holds anything not saved yet (R32): live staged entries, a block added, removed,
   * moved or edited since the last load - anything the change set carries. "Delete permanently" is only
   * offered on a clean field: the item is gone at once, while a write of the field - also a nested one
   * - could still create it again on save. Fails closed: an unresolved relation is never clean.
   */
  function hasUnsavedChanges(): boolean {
    const ctx = changesContext();
    if (!ctx || holdsStagedValue()) return true;
    const shownIds = new Set(items.value.map(getItemId));
    if ([...baseline.value.keys()].some((key) => !shownIds.has(key))) return true;
    if (items.value.some((row) => isBlockDirty(getItemId(row)))) return true;
    // Without live staged entries the change set holds the editor's own operations only
    const input = patchInput();
    const changes = staged.value
      ? patchStagedValue(staged.value, { ...input, operations: currentOperations() }, ctx).changes
      : emitM2AChanges(null, input, ctx);
    return !isEmptyChanges(changes);
  }

  function getBaselineRow(blockId: string): BaselineRow | undefined {
    return baseline.value.get(blockId);
  }

  /** Item data an existing item had when it was linked (from the selector or a version) */
  function getLinkBaseline(rowId: string): ItemRecord | undefined {
    return linkBaselines.value.get(rowId);
  }

  return {
    // State
    items,
    expandedItems,
    loading,
    isReloading,
    reloadGeneration,
    loadFailed,
    versionLocked,
    listTruncated,
    baseline,
    linkBaselines,

    // Functions
    getItemId,
    isNewItem,
    isBlockDirty,
    changesTarget,
    discardBlock,
    dropDeletedItem,
    showsDeletedItem,
    holdsStagedValue,
    hasUnsavedChanges,
    hasClearTarget,
    effectiveTargetOf,
    getBaselineRow,
    getLinkBaseline,
    itemBeforeEdits,
    setBaseline,
    rememberLinkBaseline,
    buildChanges,
    emitCurrentState,
    recordRowOrder,
    isOwnValue,
    sameFieldValue,
    rememberValue,
  };
}
