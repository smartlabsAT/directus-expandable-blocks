import { ref, shallowRef, computed, type Ref } from 'vue';
import { logger } from '../utils/logger-wrapper';
import { deepClone, deepEqual } from '../utils/helpers';
import { isTemporaryId } from '../utils/validation';
import {
  buildM2AChanges,
  createEmptyChanges,
  diffItemFields,
  isEmptyChanges,
  mergeChanges,
  withoutAutoFields,
  withoutVersionStamps,
  type AppliedValue,
  type M2AChanges,
} from '../utils/m2a-changes';
import type { M2ARelationConfig } from '../utils/m2a-relation';
import type { BaselineRow, ItemRecord, JunctionRecord } from '../types';

/** Value the interface emits: a change set, or undefined when nothing is staged on main */
export type M2AFieldValue = M2AChanges | undefined;

export interface BlockStateOptions {
  emit: (event: 'input', value: M2AFieldValue) => void;
  relation: Ref<M2ARelationConfig | null>;
  /** Editing a content version or draft (Directus 12 passes it; 11.x has only the route query) */
  isVersion: Ref<boolean>;
  canUpdateCollection: (collection: string) => boolean;
  getItemPrimaryKeyField: (collection: string) => string;
  /** Fields Directus fills itself when it saves an item (user / date created or updated) */
  getAutoFields?: () => ReadonlySet<string>;
}

/**
 * Block state of the interface.
 *
 * The baseline is the list of junction rows as last loaded from the API and is never mutated.
 * `items` is what the editor sees and edits. Everything that is staged - the editor's changes as
 * well as changes coming from a content version, a draft or a pasted raw value - is the difference
 * between the two and is emitted as the `{ create, update, delete }` change set Directus applies to
 * o2m/m2a fields (same contract as the native list-m2a interface).
 */
export function useBlockState(options: BlockStateOptions) {
  // Core state
  const items = ref<JunctionRecord[]>([]);
  const expandedItems = ref<string[]>([]);
  const loading = ref<Record<string | number, boolean>>({});
  const isReloading = ref(false);
  /** The last load failed: the list may be stale, so nothing is emitted until a load succeeds */
  const loadFailed = ref(false);

  // Baseline and staged values
  const baseline = shallowRef<Map<string, BaselineRow>>(new Map());
  const linkBaselines = shallowRef<Map<string, ItemRecord>>(new Map());
  const passthrough = shallowRef<M2AChanges>(createEmptyChanges());
  const lastSeenValue = shallowRef<unknown>(undefined);

  function getItemId(item: JunctionRecord): string {
    return String(item.id);
  }

  function isNewItem(item: JunctionRecord): boolean {
    return isTemporaryId(item.id);
  }

  function changesContext() {
    const relation = options.relation.value;
    if (!relation) return null;
    return {
      relation,
      canUpdateCollection: options.canUpdateCollection,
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
    baseline.value = new Map(rows.map((row) => [String(row.id), row]));
    linkBaselines.value = applied?.linkBaselines ?? new Map();
    passthrough.value = applied?.passthrough ?? createEmptyChanges();
    items.value =
      applied?.rows ??
      rows.map((row) => ({
        id: row.id,
        collection: row.collection,
        item: (row.item ? deepClone(row.item) : null) as unknown as ItemRecord,
      }));
    lastSeenValue.value = deepClone(withoutVersionStamps(value));
  }

  /** Remember the item data a newly linked existing item had, so later edits can be diffed */
  function rememberLinkBaseline(rowId: string, item: ItemRecord): void {
    const next = new Map(linkBaselines.value);
    next.set(rowId, deepClone(item));
    linkBaselines.value = next;
  }

  function buildChanges(): M2AChanges {
    const ctx = changesContext();
    if (!ctx) return createEmptyChanges();
    return mergeChanges(
      buildM2AChanges(items.value, baseline.value, ctx, linkBaselines.value),
      passthrough.value,
      ctx.relation.junctionPrimaryKeyField,
    );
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
    const incoming = withoutVersionStamps(value) ?? null;
    const own = lastSeenValue.value ?? null;
    if (deepEqual(incoming, own)) return true;
    const autoFields = options.getAutoFields?.();
    return !!autoFields?.size && deepEqual(withoutAutoFields(incoming, autoFields), withoutAutoFields(own, autoFields));
  }

  function rememberValue(value: unknown): void {
    lastSeenValue.value = deepClone(withoutVersionStamps(value));
  }

  /**
   * Rows by id and the position of each persisted row among the persisted rows - now and in the
   * baseline. Computed once per list change: the list asks isBlockDirty twice per block per render.
   */
  const order = computed(() => {
    const rowsById = new Map(items.value.map((entry) => [getItemId(entry), entry]));
    const persisted = items.value.filter((entry) => !isNewItem(entry)).map(getItemId);
    const persistedSet = new Set(persisted);
    const current = new Map(persisted.map((id, index) => [id, index]));
    const before = new Map([...baseline.value.keys()].filter((key) => persistedSet.has(key)).map((id, index) => [id, index]));
    return { rowsById, current, before };
  });

  /**
   * Whether a block differs from the baseline: new rows, rows with edited item fields and
   * persisted rows that moved relative to the other persisted rows
   */
  function isBlockDirty(blockId: string): boolean {
    const { rowsById, current, before } = order.value;
    const row = rowsById.get(blockId);
    if (!row) return false;
    if (isNewItem(row)) return true;

    const base = baseline.value.get(blockId);
    if (!base || !base.item || !row.item) return false;
    if (Object.keys(diffItemFields(base.item, row.item as ItemRecord)).length > 0) return true;

    return current.get(blockId) !== before.get(blockId);
  }

  /** Restore the baseline item data of one block (its position is kept) */
  /** Restore a block's item data as loaded - or, for a newly linked item, as it was when linked */
  function discardBlock(blockId: string): void {
    const base = baseline.value.get(blockId);
    const linked = linkBaselines.value.get(blockId);
    const index = items.value.findIndex((row) => getItemId(row) === blockId);
    if ((!base && !linked) || index === -1) return;

    const restored = base ? base.item : linked;
    const updated = [...items.value];
    updated[index] = {
      ...updated[index],
      item: (restored ? deepClone(restored) : null) as unknown as ItemRecord,
    };
    items.value = updated;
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
    loadFailed,
    baseline,
    linkBaselines,
    passthrough,

    // Functions
    getItemId,
    isNewItem,
    isBlockDirty,
    discardBlock,
    getBaselineRow,
    getLinkBaseline,
    setBaseline,
    rememberLinkBaseline,
    buildChanges,
    emitCurrentState,
    isOwnValue,
    rememberValue,
  };
}
