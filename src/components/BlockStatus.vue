<template>
  <div v-if="!compactMode">
    <!-- Placeholder for no permission blocks -->
    <div
      v-if="!hasStatus"
      class="status-display status-readonly status-placeholder"
    >
      <span class="status-dot status-unknown" />
      <span class="status-text">{{ statusLabel }}</span>
    </div>
    
    <!-- Status display only (no dropdown) when change not allowed -->
    <div
      v-else-if="!allowChange"
      class="status-display status-readonly"
      v-tooltip.top="'You do not have permission to change status'"
    >
      <span class="status-dot" :class="`status-${currentStatus}`" />
      <span class="status-text">{{ statusLabel }}</span>
    </div>
    
    <!-- Status dropdown menu when change is allowed -->
    <v-menu
      v-else
      placement="bottom"
      show-arrow
      full-height
    >
      <template #activator="{ toggle }">
        <div
          class="status-display"
          @click.stop="toggle"
        >
          <span class="status-dot" :class="`status-${currentStatus}`" />
          <span class="status-text">{{ statusLabel }}</span>
        </div>
      </template>

      <v-list class="eb-status-menu">
        <v-list-item
          v-for="status in statuses"
          :key="status.value"
          :active="currentStatus === status.value"
          clickable
          @click="$emit('update-status', status.value)"
        >
          <v-list-item-icon>
            <span class="status-dot" :class="`status-${status.value}`" />
          </v-list-item-icon>
          <v-list-item-content>{{ status.label }}</v-list-item-content>
        </v-list-item>
      </v-list>
    </v-menu>
  </div>
</template>

<script setup lang="ts">
interface Props {
  hasStatus: boolean;
  compactMode: boolean;
  currentStatus: string;
  statusLabel: string;
  statuses: Array<{ value: string; label: string }>;
  allowChange?: boolean;
}

withDefaults(defineProps<Props>(), {
  allowChange: true
});

defineEmits<{
  'update-status': [status: string];
}>();
</script>


<style scoped lang="scss">
@use '../styles/tokens' as *;

/* Status display (activator) */
.status-display {
  width: 80px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 2px $spacing-xs;
  border-radius: var(--theme--border-radius);
  font-size: 12px;
  transition: background-color $transition-fast;
}

.status-display.status-readonly {
  opacity: 0.7;
  cursor: not-allowed;
}

.status-display.status-readonly:hover {
  background-color: transparent;
}

.status-display.status-placeholder {
  opacity: 0.5;
}

/*
 * Status dot - used by the activator and by the teleported .eb-status-menu list. The
 * dots in the menu are our own slot content, so they carry this component's scope id.
 */
.status-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--theme--foreground-subdued);
  flex-shrink: 0;
}

.status-dot.status-published {
  background: var(--theme--primary);
}

.status-dot.status-draft {
  background: var(--theme--foreground);
}

.status-dot.status-archived {
  background: var(--theme--warning);
}

.status-dot.status-unknown {
  background: var(--theme--border-color);
  opacity: 0.5;
}

.status-text {
  color: var(--theme--foreground-subdued);
  text-transform: capitalize;
  font-size: 12px;
}
</style>
