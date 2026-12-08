<template>
  <div
    class="block-item"
    :class="{
      expanded: isExpanded,
      compact: compactMode,
      disabled: disabled,
      'read-only': canUpdate === false,
      'no-permission': canRead === false,
      'deleted-item': isDeleted
    }"
  >
    <!-- Block Header -->
    <div
      class="block-header"
      :class="{ 'no-permission': canRead === false }"
      @click="!disabled && canRead !== false && $emit('toggle-expand')"
    >
      <slot name="header" />
    </div>

    <!-- Inline Form (Expanded Content) -->
    <transition name="expand">
      <div v-if="isExpanded" class="block-content">
        <div v-if="loading" class="loading-state">
          <v-progress-circular indeterminate />
        </div>

        <template v-else>
          <!-- No Read Permission Notice -->
          <v-notice
            v-if="canRead === false"
            type="danger"
            icon="block"
            class="no-permission-notice"
          >
            No access: You don't have permission to view this item
          </v-notice>

          <template v-else>
            <!-- Deleted Item Notice -->
            <v-notice
              v-if="isDeleted"
              type="danger"
              icon="delete"
              class="deleted-notice"
            >
              This item has been deleted. You can only unlink it from this list.
            </v-notice>

            <!-- Usage Warning -->
            <v-notice
              v-else-if="usageData && usageData.usageCount > 0"
              type="warning"
              icon="warning"
              class="usage-warning"
            >
              <div>
                <template v-if="usageData.externalCount > 0 && usageData.internalCount > 0">
                  Used in {{ atLeast }}{{ usageData.externalCount }} other {{ usageData.externalCount === 1 ? 'place' : 'places' }}
                  and {{ usageData.internalCount }} more {{ usageData.internalCount === 1 ? 'time' : 'times' }} in this page
                </template>
                <template v-else-if="usageData.externalCount > 0">
                  Used in {{ atLeast }}{{ usageData.externalCount }} other {{ usageData.externalCount === 1 ? 'place' : 'places' }}
                </template>
                <template v-else>
                  Used {{ atLeast }}{{ usageData.internalCount }} more {{ usageData.internalCount === 1 ? 'time' : 'times' }} in this page
                </template>
                - changes will affect all references
              </div>
            </v-notice>

            <!-- Read-only Notice (none while the item's permission is still being checked) -->
            <v-notice
              v-if="canUpdate === false && readOnlyNotice"
              type="info"
              icon="visibility"
              class="read-only-notice"
            >
              {{ readOnlyNotice }}
            </v-notice>

            <v-form
              v-if="!isDeleted"
              :initial-values="itemData"
              :fields="formFields"
              :model-value="itemData"
              :primary-key="primaryKey"
              :disabled="disabled || canUpdate === false"
              :badge="null"
              :autofocus="false"
              :validation-errors="validationErrors ?? []"
              :show-validation-errors="false"
              @update:model-value="$emit('update-item', $event)"
            />
          </template>
        </template>

        <!-- Show nested M2A blocks if present -->
        <slot name="nested-blocks" />
      </div>
    </transition>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { DEFAULT_PRIMARY_KEY_FIELD, NEW_ITEM_KEY } from '../utils/m2a-relation';
import { asReadOnlyField } from '../utils/field-permissions';
import { READ_ONLY_NOTICES, type ReadOnlyReason } from '../utils/read-only-reason';
import type { ItemRecord, JunctionRecord } from '../types';
import type { InlineValidationError } from '../composables/useBlockValidation';

interface Props {
  item: JunctionRecord;
  isExpanded: boolean;
  loading: boolean;
  fields: Array<{
    field: string;
    name?: string;
    type?: string;
    meta?: Record<string, unknown>;
    schema?: Record<string, unknown>;
  }>;
  disabled: boolean;
  compactMode?: boolean;
  canRead?: boolean;
  canUpdate?: boolean;
  /** Why the form is read-only when `canUpdate` is false (default: the collection's update permission) */
  readOnlyReason?: ReadOnlyReason;
  isDeleted?: boolean;
  usageData?: {
    usageCount: number;
    externalCount: number;
    internalCount: number;
    usageLocations?: Array<{
      collection: string;
      id: string | number;
      field?: string;
      title?: string;
    }>;
    usageSummary?: Record<string, unknown>;
    /** false: places the role cannot read may be missing (R52) - the counts are shown as "at least" */
    complete?: boolean;
  } | null;
  /** Required-field errors of this block, shown at its fields */
  validationErrors?: InlineValidationError[];
  /** Primary key field of the block's collection (default `id`) */
  primaryKeyField?: string;
  /** The block's item will be created on save, so its key may still be filled in (default: stored item) */
  isNew?: boolean;
}

const props = withDefaults(defineProps<Props>(), { readOnlyReason: 'collection' });

/** What the read-only notice says (null: none, e.g. while the item's permission is being checked) */
const readOnlyNotice = computed(() => READ_ONLY_NOTICES[props.readOnlyReason]);

/** Usage that is not verified is shown as the places found at least (R52) */
const atLeast = computed(() => (props.usageData?.complete === false ? 'at least ' : ''));

// The related item record; while `item` is only a primary key (or empty) the junction row is edited.
const itemData = computed<ItemRecord | JunctionRecord>(() =>
  typeof props.item.item === 'object' && props.item.item !== null ? props.item.item : props.item
);

const keyField = computed(() => props.primaryKeyField ?? DEFAULT_PRIMARY_KEY_FIELD);

/**
 * Primary key the form gets: the edited item's own key, whatever its field is called; for an item that
 * does not exist yet (a new block or a staged copy, also with a typed key) "+", exactly like Directus
 * for new items - native list interfaces write it into the reverse field of a linked item and only
 * recognise such a link when it is set (use-relation-multiple isItemSelected, G2 round 3 #5)
 */
const primaryKey = computed(() =>
  props.isNew ? NEW_ITEM_KEY : (itemData.value as Record<string, unknown>)[keyField.value] as string | number | undefined
);

/**
 * The form's fields. The key of a stored item is read-only: Directus' form locks only generated keys
 * (auto-increment, uuid), and a manual key typed in here could not rename the item - the change set
 * addresses the item by its key, so the edit is never saved (see buildM2AChanges).
 */
const formFields = computed(() =>
  props.isNew ? props.fields : props.fields.map((field) => (field.field === keyField.value ? asReadOnlyField(field) : field))
);

defineEmits<{
  'toggle-expand': [];
  'update-item': [newData: Record<string, unknown>];
}>();
</script>

<style scoped lang="scss">
@use '../styles/tokens' as *;

/*
 * Block card styles (moved from the former global interface.scss). Kept before the
 * component-specific rules below so that equal-specificity ties resolve as before.
 *
 * A collapsed block looks like a native list item (v-list-item "block"): input background,
 * the theme's border width and input border color, 8px apart, hover darkens the border only.
 */
.block-item {
  background: var(--theme--form--field--input--background);
  border: $border-width solid var(--theme--form--field--input--border-color);
  border-radius: var(--theme--border-radius);
  transition: all $transition-normal;
}

/* Directus 11 themes use 2px, Directus 12 themes 1px; the expanded block keeps its stronger border */
.block-item:not(.expanded) {
  border-width: var(--theme--border-width);
}

.block-item + .block-item {
  margin-top: 8px;
}

/* No hover feedback where a click does nothing (disabled list, no read permission) */
.block-item:not(.expanded):not(.disabled):not(.no-permission):hover {
  border-color: var(--theme--form--field--input--border-color-hover);
}

/* Expanded state */
.block-item.expanded {
  border-color: var(--theme--primary);
  box-shadow: 0 4px 12px -4px color-mix(in srgb, transparent, var(--theme--primary) 20%);
}

.block-item.expanded .block-header {
  background: var(--theme--background-accent) !important;
  border-bottom: 1px solid var(--theme--border-color);
}

.block-item.expanded .block-content {
  border-left: $expanded-border-width solid var(--theme--background-accent);
  padding: 15px;
  position: relative;
  overflow: visible;
}

/* :deep() keeps matching nested core forms (e.g. group interfaces) inside the block */
.block-item.expanded :deep(.v-form.grid) {
  gap: 10px var(--theme--form--column-gap);
}

/* Disabled state */
.block-item.disabled {
  opacity: 0.6;
}

.block-item.disabled .block-header {
  cursor: default;
}

.block-item.disabled .block-header:hover {
  background: var(--theme--background);
}

/* Read-only state (no update permission) */
.block-item.read-only .block-header {
  background: var(--theme--background-subdued);
  opacity: 0.9;
}

.block-item.read-only .block-content {
  background: var(--theme--background-normal);
}

/* No permission state (no read permission) */
.block-item.no-permission .block-header {
  background: var(--theme--background-normal);
  opacity: 0.7;
  cursor: not-allowed;
}

.block-item.no-permission .block-header:hover {
  background: var(--theme--background-normal);
}

/* Compact mode */
.block-item.compact .block-header {
  padding: $spacing-xs $spacing-sm;
}

/* Block header */
.block-header {
  display: flex;
  align-items: center;
  padding: $spacing-sm $spacing-md;
  cursor: pointer;
  user-select: none;
  gap: $spacing-sm;
  transition: all $transition-fast;
}

/* Block content (inline form) */
.block-content {
  padding: 20px;
  border-top: 1px solid var(--theme--border-color-subdued);
  background: var(--theme--background-subdued);
  border-radius: 0 0 calc(var(--theme--border-radius) - 2px) calc(var(--theme--border-radius) - 2px);
}

/* Core form-field interfaces rendered inside the inline form */
.block-content :deep(.interface) {
  margin-bottom: 20px;
}

.block-content :deep(.interface:last-child) {
  margin-bottom: 0;
}

.block-item.compact .block-content {
  padding: 12px;
}

/* Expand/collapse animation of .block-content (<transition name="expand">) */
.expand-enter-active,
.expand-leave-active {
  transition: all 0.3s ease;
  overflow: hidden;
}

.expand-enter-from {
  opacity: 0;
  max-height: 0;
  padding-top: 0;
  padding-bottom: 0;
}

.expand-enter-to {
  opacity: 1;
  max-height: 1000px;
}

.expand-leave-from {
  opacity: 1;
  max-height: 1000px;
}

.expand-leave-to {
  opacity: 0;
  max-height: 0;
  padding-top: 0;
  padding-bottom: 0;
}

/* Follows the OS color scheme, as before the move */
@media (prefers-color-scheme: dark) {
  .block-item.expanded {
    box-shadow: 0 4px 12px -4px rgba(0, 0, 0, 0.4);
  }
}

/* Component-specific rules */
.usage-warning {
  margin-bottom: 20px;
}

.read-only-notice {
  margin-bottom: 20px;
}

.no-permission-notice {
  margin-bottom: 20px;
}

.deleted-notice {
  margin-bottom: 20px;
}

.block-header.no-permission {
  cursor: not-allowed;
  opacity: 0.7;
}

.deleted-item {
  opacity: 0.6;
  
  .block-header {
    background: var(--theme--background-normal) !important;
  }
}
</style>
