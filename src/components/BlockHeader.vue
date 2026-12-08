<template>
  <!-- Drag Handle or Spacer -->
  <v-icon
    v-if="sortable && !disabled"
    name="drag_indicator"
    class="drag-handle"
    @click.stop
  />
  <div
    v-else-if="sortable"
    class="drag-handle-spacer"
  />

  <!-- Collection Icon with Dirty/New Indicator -->
  <div class="icon-wrapper">
    <v-icon
      :name="collectionIcon || 'box'"
      class="collection-icon"
    />
    <div
      v-if="isNew"
      class="new-indicator"
      v-tooltip="'New block'"
    />
    <div
      v-else-if="isDeleted"
      class="deleted-indicator"
      v-tooltip="'Deleted item'"
    />
    <div
      v-else-if="isDirty"
      class="dirty-indicator"
      v-tooltip="'Unsaved changes'"
    />
  </div>

  <!-- Main Info Section -->
  <div class="block-info">
    <div class="block-main">
      <span class="block-title" :class="{ 'deleted-title': isDeleted }">
        <template v-if="canRead === false">
          <v-icon name="block" x-small /> No access
        </template>
        <template v-else-if="isDeleted">
          Deleted Item
        </template>
        <template v-else>{{ title }}</template>
      </span>

      <v-icon
        v-if="hasErrors"
        v-tooltip="'Required fields missing'"
        name="error"
        x-small
        class="eb-error-badge"
      />

      <span v-if="showItemId && !isNew && canRead !== false" class="item-id">
        ID: {{ itemId }}
      </span>
    </div>

    <v-chip v-if="showCollectionName" x-small outline class="collection-chip">
      {{ collectionName }}
    </v-chip>
    <!-- Usage Indicator or Placeholder -->
    <v-chip
      v-if="canRead === false"
      x-small
      class="usage-indicator usage-placeholder-chip"
      disabled
    >
      <v-icon name="link" x-small />
      —
    </v-chip>
    <v-chip
      v-else-if="(usageData?.externalCount ?? 0) > 0 || (usageData?.internalCount ?? 0) > 0 || (usageCount ?? 0) > 0"
      x-small
      class="usage-indicator"
      v-tooltip="usageTooltip"
    >
      <v-icon name="link" x-small />
      {{ usageData ? (usageData.externalCount + usageData.internalCount) : usageCount }}{{ usageData?.complete === false ? '+' : '' }}
    </v-chip>
    <div
      v-else-if="hasAnyUsageIndicator"
      class="usage-placeholder"
    />

    <!-- Status Display -->
    <slot name="status" />
  </div>

  <!-- Expand/Collapse Icon or Placeholder -->

  <!-- Right Section -->
  <div class="block-actions">



    <!-- More Options Menu -->
    <slot name="actions" />
    <div class="expand-icon-container">
      <v-icon
          v-if="isExpanded"
          name="unfold_less"
          class="expand-indicator"
          @click.stop="$emit('toggle-expand')"
      />
    </div>
  </div>


</template>

<script setup lang="ts">
import { computed } from 'vue';

interface Props {
  sortable: boolean;
  disabled: boolean;
  collectionIcon: string | null;
  isNew: boolean;
  isDirty: boolean;
  isDeleted?: boolean;
  title: string;
  collectionName: string;
  showItemId: boolean;
  showCollectionName: boolean;
  itemId: string | number;
  isExpanded: boolean;
  usageCount?: number;
  usageData?: {
    usageCount: number;
    externalCount: number;
    internalCount: number;
    /** false: places the role cannot read may be missing (R52) - the count is shown as "at least" */
    complete?: boolean;
  };
  hasAnyUsageIndicator?: boolean;
  canRead?: boolean;
  /** The block has validation errors (required fields missing) */
  hasErrors?: boolean;
}

const props = defineProps<Props>();

defineEmits<{
  'toggle-expand': [];
}>();

const usageTooltip = computed(() => {
  if (!props.usageData || typeof props.usageData !== 'object') {
    return props.usageCount ? `This item is used in ${props.usageCount} ${props.usageCount === 1 ? 'place' : 'places'}` : '';
  }
  
  const externalCount = props.usageData?.externalCount || 0;
  const internalCount = props.usageData?.internalCount || 0;
  const atLeast = props.usageData.complete === false ? 'at least ' : '';
  
  if (externalCount > 0 && internalCount > 0) {
    return `Used in ${atLeast}${externalCount} other ${externalCount === 1 ? 'place' : 'places'} and ${internalCount} more ${internalCount === 1 ? 'time' : 'times'} in this page`;
  } else if (externalCount > 0) {
    return `Used in ${atLeast}${externalCount} other ${externalCount === 1 ? 'place' : 'places'}`;
  } else {
    return `Used ${atLeast}${internalCount} more ${internalCount === 1 ? 'time' : 'times'} in this page`;
  }
});
</script>

<style scoped lang="scss">
@use '../styles/tokens' as *;

/*
 * Header content styles (moved from the former global interface.scss). Kept before the
 * component-specific rules below so that equal-specificity ties resolve as before.
 */
.block-item.no-permission .block-header .block-title {
  color: var(--theme--foreground-subdued);
  font-style: italic;
}

/*
 * Drag handle and expand indicator are core <v-icon> roots: their `color` comes from
 * v-icon's own rule, which out-specified the former global rule. Only the declarations
 * that applied before the move are kept, so the icons look exactly as before.
 */
.drag-handle {
  cursor: move;
  transition: color $transition-fast;
}

.drag-handle:hover {
  color: var(--theme--foreground);
}

.icon-wrapper {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}

.collection-icon {
  flex-shrink: 0;
}

.dirty-indicator {
  position: absolute;
  top: -4px;
  right: -4px;
  width: 8px;
  height: 8px;
  background: var(--theme--primary);
  border-radius: 50%;
  border: 2px solid var(--theme--background);
  box-shadow: 0 0 0 1px var(--theme--primary);
  animation: pulse 2s ease-in-out infinite;
}

.deleted-indicator {
  position: absolute;
  top: -4px;
  right: -4px;
  width: 8px;
  height: 8px;
  background: var(--danger);
  border-radius: 50%;
  border: 2px solid var(--theme--background);
  box-shadow: 0 0 0 1px var(--danger);
  animation: pulse 2s ease-in-out infinite;
}

/* Scoped keyframes: Vue renames them to pulse-<scope id> */
@keyframes pulse {
  0%, 100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.8;
    transform: scale(1.1);
  }
}

.new-indicator {
  position: absolute;
  top: -4px;
  right: -4px;
  width: 8px;
  height: 8px;
  background: var(--success);
  border-radius: 50%;
  border: 2px solid var(--theme--background);
  box-shadow: 0 0 0 1px var(--success);
  animation: pulse 2s ease-in-out infinite;
}

.block-info {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.block-main {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1;
  min-width: 0;
}

.block-title {
  font-weight: 600;
  font-size: 14px;
  color: var(--theme--foreground);
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.block-title.deleted-title {
  color: var(--theme--foreground-subdued);
  text-decoration: line-through;
  opacity: 0.7;
}

.item-id {
  font-size: 12px;
  color: var(--theme--foreground-subdued);
  white-space: nowrap;
}

/* Required fields missing in this block */
.eb-error-badge {
  --v-icon-color: var(--theme--danger);
  flex-shrink: 0;
}

.collection-chip {
  font-size: 11px !important;
}

.expand-indicator {
  transition: color 0.2s;
  cursor: pointer;
  margin-left: 8px;
}

.expand-indicator:hover {
  color: var(--theme--foreground);
}

.expand-icon-container {
  width: 24px;
  height: 24px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  position: absolute;
  left: 50px;
}

.block-actions {
  position: relative;
  display: flex;
  gap: 4px;
  align-items: center;
  flex-shrink: 0;
}

/* Component-specific rules */
.usage-indicator {
  background-color: var(--warning-10);
  color: var(--warning);
  border-color: var(--warning-25);
  margin-left: 8px;
  
  :deep(.v-icon) {
    margin-right: 4px;
    color: var(--warning);
  }
}

.usage-placeholder {
  display: inline-block;
  width: 45px; /* Adjust based on typical usage indicator width */
  height: 24px; /* Same height as v-chip x-small */
  margin-left: 0px;
}

.usage-placeholder-chip {
  opacity: 0.5;
  
  :deep(.v-icon) {
    opacity: 0.7;
  }
}

.drag-handle-spacer {
  width: 24px; /* Same width as the drag handle icon */
  display: inline-block;
}
</style>