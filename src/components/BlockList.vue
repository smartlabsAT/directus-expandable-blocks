<template>
  <div class="block-list">
    <draggable
      v-if="modelValue && modelValue.length > 0"
      v-model="itemsModel"
      :disabled="!sortable || disabled"
      item-key="id"
      handle=".drag-handle"
      :animation="200"
      @end="$emit('sort')"
    >
      <template #item="{ element: item, index }">
        <block-item
          :item="item"
          :is-expanded="expandedItems.includes(getItemId(item))"
          :loading="ownValue(loading, getItemId(item)) || false"
          :fields="getFieldsForItem(item)"
          :disabled="disabled"
          :compact-mode="compactMode"
          :can-read="hasAccess(item)"
          :can-update="canEditItem(item)"
          :read-only-reason="readOnlyReason(item)"
          :is-deleted="isDeletedItem(item)"
          :usage-data="getBlockUsageData(item)"
          :validation-errors="getBlockErrors(item)"
          :primary-key-field="getItemPrimaryKeyField(item)"
          :is-new="willBeCreated(item)"
          @toggle-expand="$emit('toggle-expand', getItemId(item))"
          @update-item="$emit('update-item', index, $event)"
        >
          <template #header>
            <block-header
              :sortable="sortable"
              :disabled="disabled"
              :collection-icon="getCollectionIcon(item)"
              :is-new="isNewItem(item)"
              :is-dirty="isBlockDirty(getItemId(item)) || isDeletedItem(item)"
              :is-deleted="isDeletedItem(item)"
              :title="getItemTitle(item)"
              :collection-name="getCollectionName(item)"
              :show-item-id="showItemId"
              :show-collection-name="showCollectionName"
              :item-id="getActualItemId(item)"
              :is-expanded="expandedItems.includes(getItemId(item))"
              :usage-count="getBlockUsageData(item)?.usageCount || 0"
              :usage-data="getBlockUsageData(item)"
              :has-any-usage-indicator="hasAnyUsageIndicator"
              :can-read="hasAccess(item)"
              :has-errors="getBlockErrors(item).length > 0"
              @toggle-expand="$emit('toggle-expand', getItemId(item))"
            >
              <template #status>
                <block-status
                  v-if="hasStatusField(item) || !hasAccess(item)"
                  :has-status="hasStatusField(item) && hasAccess(item)"
                  :compact-mode="compactMode"
                  :current-status="hasAccess(item) ? getItemStatus(item) : 'unknown'"
                  :status-label="hasAccess(item) ? getStatusLabel(getItemStatus(item)) : '—'"
                  :statuses="availableStatuses"
                  :allow-change="allowStatusChange && !disabled && hasAccess(item) && canEditStatus(item)"
                  @update-status="$emit('update-status', item, index, $event)"
                />
              </template>

              <template #actions>
                <block-actions
                  :allow-duplicate="allowDuplicate && hasAccess(item) && canCreateItem(item) && hasClearTarget(item)"
                  :allow-delete="allowDelete && hasAccess(item) && canDeleteItem(item) && hasClearTarget(item)"
                  :is-dirty="(isBlockDirty(getItemId(item)) && hasSavedState(item)) || isDeletedItem(item)"
                  :is-deleted="isDeletedItem(item)"
                  :is-new="isNewItem(item)"
                  :restricted="!hasAccess(item)"
                  :disabled="disabled"
                  @duplicate="$emit('duplicate', item, index)"
                  @discard-changes="$emit('discard-changes', item, index)"
                  @unlink="$emit('unlink', item, index)"
                  @delete="$emit('delete', item, index)"
                />
              </template>
            </block-header>
          </template>

          <template #nested-blocks>
            <template v-if="hasNestedM2A(item)">
              <div v-for="(fieldValue, fieldName) in getM2AFields(item)" :key="fieldName">
                <nested-blocks
                  v-if="fieldValue && fieldValue.length > 0"
                  :blocks="fieldValue"
                  :title="formatFieldName(String(fieldName))"
                  :new-items="willBeCreated(item)"
                />
              </div>
            </template>
          </template>
        </block-item>
      </template>
    </draggable>

    <!-- Empty State -->
    <div v-else-if="!disabled" class="empty-state">
      <p>No blocks yet</p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import draggable from 'vuedraggable';
import BlockItem from './BlockItem.vue';
import BlockHeader from './BlockHeader.vue';
import BlockStatus from './BlockStatus.vue';
import BlockActions from './BlockActions.vue';
import NestedBlocks from './NestedBlocks.vue';
import type { JunctionRecord } from '../types';
import { isExistingLink } from '../utils/validation';
import type { ReadOnlyReason } from '../utils/read-only-reason';
import { ownValue } from '../utils/keyed-records';

interface Props {
  modelValue: JunctionRecord[];
  expandedItems: string[];
  loading: Record<string | number, boolean>;
  sortable: boolean;
  disabled: boolean;
  compactMode: boolean;
  showItemId: boolean;
  showCollectionName: boolean;
  allowDuplicate: boolean;
  allowDelete: boolean;
  allowStatusChange: boolean;
  availableStatuses: Array<{ value: string; label: string }>;
  expandableBlocks: any; // The entire expandableBlocks instance
}

const props = defineProps<Props>();

// v-model support for items
const itemsModel = computed({
  get: () => props.modelValue,
  set: (val) => emit('update:modelValue', val)
});

const emit = defineEmits<{
  'update:modelValue': [items: JunctionRecord[]];
  'toggle-expand': [itemId: string];
  'update-item': [index: number, data: any];
  'update-status': [item: JunctionRecord, index: number, status: string];
  'duplicate': [item: JunctionRecord, index: number];
  'discard-changes': [item: JunctionRecord, index: number];
  'unlink': [item: JunctionRecord, index: number];
  'delete': [item: JunctionRecord, index: number];
  'sort': [];
}>();

// Extract helper functions from expandableBlocks
const getItemId = (item: JunctionRecord) => props.expandableBlocks.getItemId(item);
const getActualItemId = (item: JunctionRecord) => props.expandableBlocks.getActualItemId(item);
const isNewItem = (item: JunctionRecord) => props.expandableBlocks.isNewItem(item);
/** The block's item does not exist yet: it is created on save (linked existing items do exist) */
const willBeCreated = (item: JunctionRecord) => isNewItem(item) && !isExistingLink(item.id);
/** Discard returns to the loaded state, or to the state of an item when it was linked */
const hasSavedState = (item: JunctionRecord) => !willBeCreated(item);
/** Primary key field of the block's collection (older instances without it: BlockItem's default) */
const getItemPrimaryKeyField = (item: JunctionRecord): string | undefined =>
  props.expandableBlocks.getItemPrimaryKeyField?.(item.collection);
/**
 * Whether a block differs from its saved state. A block the user cannot see only does so through a
 * staged change of what it points to (G1-3 #8): it shows the marker and offers Discard as well.
 */
const isBlockDirty = (itemId: string) => props.expandableBlocks.isBlockDirty(itemId);
const getItemTitle = (item: JunctionRecord) => props.expandableBlocks.getItemTitle(item);
const getCollectionName = (item: JunctionRecord) => props.expandableBlocks.getCollectionName(item);
const getCollectionIcon = (item: JunctionRecord) => props.expandableBlocks.getCollectionIcon(item);
const getFieldsForItem = (item: JunctionRecord) => props.expandableBlocks.getFieldsForItem(item);
const hasStatusField = (item: JunctionRecord) => props.expandableBlocks.hasStatusField(item);
const getItemStatus = (item: JunctionRecord) => props.expandableBlocks.getItemStatus(item);
const getStatusLabel = (status: string) => props.expandableBlocks.getStatusLabel(status);
const hasNestedM2A = (item: JunctionRecord) => props.expandableBlocks.hasNestedM2A(item);
const getM2AFields = (item: JunctionRecord) => props.expandableBlocks.getM2AFields(item);
const formatFieldName = (fieldName: string) => props.expandableBlocks.formatFieldName(fieldName);
const getBlockUsageData = (item: JunctionRecord) => props.expandableBlocks.getBlockUsageData(item);
const canReadItem = (item: JunctionRecord) => props.expandableBlocks.canReadItem(item);
/** Duplicating creates a new item in the block's collection */
const canCreateItem = (item: JunctionRecord) => props.expandableBlocks.canCreateItem(item);
/** New blocks follow the create permission, existing ones the update permission */
const canEditItem = (item: JunctionRecord) => props.expandableBlocks.canEditItem(item);
/** Why a block is read-only (older instances without it: the collection's update permission) */
const readOnlyReason = (item: JunctionRecord): ReadOnlyReason => props.expandableBlocks.readOnlyReason?.(item) ?? 'collection';
/** The status field must be writable and not read-only or hidden */
const canEditStatus = (item: JunctionRecord) => props.expandableBlocks.canEditStatus(item);
const canDeleteItem = (item: JunctionRecord) => props.expandableBlocks.canDeleteItem(item);
/** Copy and delete act on the item: only offered while it is clear which item the block points to */
const hasClearTarget = (item: JunctionRecord) => props.expandableBlocks.hasClearTarget(item);
const isDeletedItem = (item: JunctionRecord) => props.expandableBlocks.isDeletedItem(item);
const isRestrictedItem = (item: JunctionRecord) => props.expandableBlocks.isRestrictedItem(item);
const getBlockErrors = (item: JunctionRecord) => props.expandableBlocks.getBlockErrors(item);

/**
 * Whether the user may see the block's item: blocks of unreadable collections and blocks whose
 * item is hidden by a filtered read permission (or an inactive collection) render as "No access"
 */
const hasAccess = (item: JunctionRecord) => canReadItem(item) !== false && !isRestrictedItem(item);

// Check if any block has usage indicators
const hasAnyUsageIndicator = computed(() => {
  if (!props.modelValue || props.modelValue.length === 0) return false;
  
  return props.modelValue.some(item => {
    const usageData = getBlockUsageData(item);
    return usageData && usageData.usageCount > 0;
  });
});
</script>


<style scoped lang="scss">
/* Empty list placeholder */
.empty-state {
  text-align: center;
  padding: 40px;
  color: var(--theme--foreground-subdued);
}

/*
 * SortableJS (vuedraggable) classes. They are set on the dragged BlockItem root, which
 * carries this component's scope id because BlockItem is rendered in our #item slot.
 */
.sortable-ghost {
  opacity: 0.5;
}

.sortable-drag {
  opacity: 0;
}
</style>
