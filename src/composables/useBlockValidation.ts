import { computed, getCurrentInstance, inject, onUnmounted, watch, type Ref } from 'vue';
import { validateBlockItem, type BlockValidationError, type ValidatableField } from '../utils/block-validation';
import { diffItemFields } from '../utils/m2a-changes';
import { isItemObject } from '../utils/validation';
import type { ItemRecord, JunctionRecord } from '../types';

/** Provided by Directus' item form (use-item, use-versions, overlay-item); nested errors block its save */
const NESTED_VALIDATION_KEY = 'nestedValidation';

/** Error as the parent form lists it: "Blocks › Block 3: Title › Headline: Value is required" */
export interface NestedValidationError extends BlockValidationError {
  nestedNames: Record<string, string>;
  hidden?: boolean | null;
  group?: string | null;
}

/** Error as a block's inline form shows it at the field */
export interface InlineValidationError extends BlockValidationError {
  collection: string;
}

export interface NestedValidation {
  updateNestedValidationErrors: (field: string, errors: NestedValidationError[]) => void;
}

const NO_NESTED_VALIDATION: NestedValidation = { updateNestedValidationErrors: () => {} };

export interface BlockValidationDeps {
  /** The interface's field in the parent item */
  field: string;
  items: Ref<JunctionRecord[]>;
  getItemId: (row: JunctionRecord) => string;
  /** The block's item will be created (not an existing item) */
  isNewItem: (row: JunctionRecord) => boolean;
  /** Item data as loaded or linked, to tell edited blocks from untouched ones */
  getOriginalItem: (rowId: string) => ItemRecord | Record<string, unknown> | null | undefined;
  /** Fields the inline form shows: only those can be fixed here */
  getFieldsForItem: (row: JunctionRecord) => ValidatableField[];
  getItemTitle: (row: JunctionRecord) => string;
  /**
   * Whether this instance reports. Read-only renderings that must not report are comparison and
   * revision views (`comparisonMode`, `nonEditable`) and, on hosts without `comparisonMode`, any
   * disabled form; a collaboration lock keeps reporting (see useValidationScope).
   */
  isEnabled?: () => boolean;
  /** Whether the user may fill in the block's fields (create/update permission); others are not validated */
  canEditRow?: (row: JunctionRecord) => boolean;
  /** Field defaults of a block collection: a new block starts empty, its defaults count as filled in */
  getDefaultValues?: (row: JunctionRecord) => Record<string, unknown>;
  /** Defaults to the nested validation Directus' item form provides */
  nestedValidation?: NestedValidation;
}

/**
 * Validates the blocks like the native list-m2a drawer does before it accepts an item: new blocks
 * and blocks whose fields were edited (a reorder alone does not count). The errors are reported to
 * Directus' nested validation, which blocks the parent's save and lists them, and are exposed per
 * block for its inline form.
 */
export function useBlockValidation(deps: BlockValidationDeps) {
  const instance = getCurrentInstance();
  const hasInstance = instance !== null;
  const nestedValidation =
    deps.nestedValidation ?? (hasInstance ? inject<NestedValidation>(NESTED_VALIDATION_KEY, NO_NESTED_VALIDATION) : NO_NESTED_VALIDATION);

  /**
   * Key this instance reports under. Directus only uses it to keep reports apart (a map that is
   * flattened before saving); with the field name alone, an instance inside another block - a nested
   * field of the same name - would overwrite or clear this instance's errors. Known limit: a nested
   * instance unmounts with its collapsed parent block, and its errors go with it.
   */
  const reportKey = instance ? `${deps.field}:${instance.uid}` : deps.field;

  const blockErrors = computed(() => {
    const errorsByRow = new Map<string, { errors: BlockValidationError[]; fields: ValidatableField[] }>();

    for (const row of deps.items.value) {
      if (!row || !isItemObject(row.item)) continue;
      // Fields the user cannot fill in must not block a save they cannot fix
      if (deps.canEditRow && !deps.canEditRow(row)) continue;
      const item = row.item as Record<string, unknown>;
      const isNew = deps.isNewItem(row);

      if (!isNew) {
        const original = deps.getOriginalItem(deps.getItemId(row));
        if (!original || Object.keys(diffItemFields(original as ItemRecord, item as ItemRecord)).length === 0) continue;
      }

      // Read-only fields (no write permission) cannot be filled in here
      const fields = deps.getFieldsForItem(row).filter((field) => field.meta?.readonly !== true);
      // Like the app's form: a new item's defaults count as values, also for field conditions
      const values = isNew ? { ...(deps.getDefaultValues?.(row) ?? {}), ...item } : item;
      const errors = validateBlockItem(values, fields, isNew);
      if (errors.length > 0) errorsByRow.set(deps.getItemId(row), { errors, fields });
    }

    return errorsByRow;
  });

  /** Errors of one block for its inline v-form, which matches errors by collection and field */
  function getBlockErrors(row: JunctionRecord): InlineValidationError[] {
    const errors = blockErrors.value.get(deps.getItemId(row))?.errors ?? [];
    return errors.map((error) => ({ ...error, collection: row.collection }));
  }

  function toNestedErrors(): NestedValidationError[] {
    return deps.items.value.flatMap((row, index) => {
      const entry = blockErrors.value.get(deps.getItemId(row));
      if (!entry) return [];

      const rowKey = `block-${index + 1}`;
      const title = deps.getItemTitle(row);
      return entry.errors.map((error) => {
        const field = entry.fields.find((candidate) => candidate.field === error.field);
        return {
          ...error,
          field: `${deps.field}.${rowKey}.${error.field}`,
          nestedNames: {
            [rowKey]: title ? `Block ${index + 1}: ${title}` : `Block ${index + 1}`,
            [error.field]: field?.name ?? error.field,
          },
          hidden: field?.meta?.hidden,
          group: field?.meta?.group,
        };
      });
    });
  }

  const isEnabled = computed(() => deps.isEnabled?.() ?? true);
  /** Whether the field's error slot currently holds this instance's report */
  let reported = false;

  const stop = watch(
    [blockErrors, isEnabled],
    () => {
      if (isEnabled.value) {
        nestedValidation.updateNestedValidationErrors(reportKey, toNestedErrors());
        reported = true;
      } else if (reported) {
        nestedValidation.updateNestedValidationErrors(reportKey, []);
        reported = false;
      }
    },
    { immediate: true },
  );

  if (hasInstance) {
    onUnmounted(() => {
      stop();
      if (reported) nestedValidation.updateNestedValidationErrors(reportKey, []);
    });
  }

  return { blockErrors, getBlockErrors };
}
