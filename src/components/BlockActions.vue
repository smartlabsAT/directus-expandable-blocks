<template>
  <v-menu
    placement="bottom-end"
    show-arrow
    full-height
  >
    <template #activator="{ toggle }">
      <v-button
        v-tooltip="'More options'"
        x-small
        icon
        secondary
        :disabled="disabled"
        @click.stop="toggle"
      >
        <v-icon name="more_vert" />
      </v-button>
    </template>

    <v-list class="eb-block-actions-menu">
      <v-list-item
        v-if="allowDuplicate && !isDeleted && !restricted"
        clickable
        @click="$emit('duplicate')"
      >
        <v-list-item-icon>
          <v-icon name="content_copy" />
        </v-list-item-icon>
        <v-list-item-content>
          <div>Duplicate</div>
          <div class="action-description">Create a copy of this block</div>
        </v-list-item-content>
      </v-list-item>

      <!-- A block the user cannot see can still carry a staged change to discard (G1-3 #8) -->
      <v-list-item
        v-if="!isDeleted && (!restricted || isDirty)"
        clickable
        :disabled="!isDirty"
        @click="$emit('discard-changes')"
      >
        <v-list-item-icon>
          <v-icon name="undo" />
        </v-list-item-icon>
        <v-list-item-content>
          <div>Discard Changes</div>
          <div class="action-description">Revert to last saved state</div>
        </v-list-item-content>
      </v-list-item>

      <v-list-item
        clickable
        @click="$emit('unlink')"
      >
        <v-list-item-icon>
          <v-icon name="link_off" />
        </v-list-item-icon>
        <v-list-item-content>
          <div>{{ isDeleted ? 'Remove Reference' : 'Unassign' }}</div>
          <div class="action-description">{{ isDeleted ? 'Remove this deleted reference' : 'Remove from this page only' }}</div>
        </v-list-item-content>
      </v-list-item>

      <v-divider v-if="allowDelete && !isDeleted && !isNew && !restricted" />

      <v-list-item
        v-if="allowDelete && !isDeleted && !isNew && !restricted"
        clickable
        class="danger"
        @click="$emit('delete')"
      >
        <v-list-item-icon>
          <v-icon name="delete" />
        </v-list-item-icon>
        <v-list-item-content>
          <div>Delete Everywhere</div>
          <div class="action-description">Delete item and all references</div>
        </v-list-item-content>
      </v-list-item>
    </v-list>
  </v-menu>
</template>

<script setup lang="ts">
interface Props {
  allowDuplicate: boolean;
  allowDelete: boolean;
  isDirty: boolean;
  isDeleted?: boolean;
  isNew?: boolean;
  /** The user cannot see the block's item: only unassigning it - and discarding a staged change - is offered */
  restricted?: boolean;
  /** The list is disabled (read-only field or reloading) */
  disabled?: boolean;
}

defineProps<Props>();

defineEmits<{
  'duplicate': [];
  'discard-changes': [];
  'unlink': [];
  'delete': [];
}>();
</script>

<style scoped lang="scss">
/*
 * Menu item states (moved from the former global interface.scss). A clickable
 * v-list-item renders as <button>, so `disabled` is a real attribute there.
 */
.eb-block-actions-menu .v-list-item[disabled] {
  pointer-events: none;
  background-color: var(--theme--background-subdued);
}

.eb-block-actions-menu .v-list-item.danger {
  --v-list-item-color: var(--danger);
  --v-list-item-color-hover: var(--danger);
  --v-list-item-background-color-hover: var(--danger-10);
}

.action-description {
  font-size: 12px;
  color: var(--theme--foreground-subdued);
  margin-top: 2px;
}

.danger .action-description {
  color: var(--danger-75);
}

/* Fix padding for disabled items specifically in this menu */
:deep(.v-list-item[disabled]) {
  .v-list-item-content {
    /* Override the default padding to match enabled items */
    padding: 0 !important;
    opacity: 0.5;
  }
}
</style>