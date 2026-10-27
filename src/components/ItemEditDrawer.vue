<template>
  <v-drawer
    :model-value="modelValue"
    :title="drawerTitle"
    :icon="collectionIcon"
    @update:model-value="handleClose"
    @cancel="handleCancel"
  >
    <!-- Title Icon -->
    <template #title-outer:prepend>
      <v-button class="header-icon" icon secondary disabled>
        <v-icon :name="collectionIcon" />
      </v-button>
    </template>

    <!-- Actions Slot -->
    <template #actions>
      <v-button
        v-tooltip.bottom="'Save item now'"
        icon
        :loading="saving"
        :disabled="!hasEdits || saving"
        @click="handleSave"
      >
        <v-icon name="check" />
      </v-button>
    </template>

    <!-- Main Content -->
    <div class="drawer-content eb-item-edit-drawer">
      <!-- Loading State -->
      <v-progress-circular v-if="loading" indeterminate />

      <!-- Error State -->
      <v-notice v-else-if="error" type="danger" icon="error">
        {{ error }}
      </v-notice>

      <!-- Form: an item that is not linked yet cannot be staged in the field, so saving is immediate -->
      <template v-else-if="item && fields">
        <v-notice type="warning" icon="warning" class="immediate-save-notice">
          Saving here updates this item immediately everywhere it is used – independent of this page's Save and drafts.
        </v-notice>
        <v-form
          v-model="edits"
          :fields="fields"
          :loading="loading"
          :initial-values="item"
          :primary-key="primaryKey"
          :validation-errors="validationErrors"
        />
      </template>
    </div>
  </v-drawer>

  <!-- Unsaved Changes Dialog -->
  <v-dialog v-model="confirmDialog" @esc="confirmDialog = false">
    <v-sheet class="eb-item-edit-confirm-dialog">
      <v-notice type="warning" icon="warning">
        You have unsaved changes
      </v-notice>
      
      <div class="dialog-content">
        <p>Are you sure you want to close without saving your changes?</p>
      </div>
      
      <div class="dialog-actions">
        <v-button secondary @click="confirmDialog = false">
          Cancel
        </v-button>
        <v-button kind="danger" @click="forceClose">
          Discard Changes
        </v-button>
      </div>
    </v-sheet>
  </v-dialog>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { useApi, useStores } from '@directus/extensions-sdk';
import { createScopedLogger } from '../utils/logger-wrapper';
import { notifyError, notifySuccess } from '../utils/notifications';
import { createApiClient } from '../services/api-client';
import { validateBlockItem } from '../utils/block-validation';
import { canReadField, resolveFieldPermissions, withWriteAccess } from '../utils/field-permissions';
import type { IDirectusApiClient } from '../services/api-client.types';

const logger = createScopedLogger('ItemEditDrawer');

interface Props {
  modelValue: boolean;
  collection: string;
  primaryKey: string | number;
  circular?: boolean;
}

const props = defineProps<Props>();
const emit = defineEmits<{
  'update:model-value': [value: boolean];
  'refresh': [];
}>();

// Stores
const api = useApi();
const { useFieldsStore, useCollectionsStore, usePermissionsStore, useUserStore } = useStores();
const fieldsStore = useFieldsStore();
const collectionsStore = useCollectionsStore();
const permissionStores = { permissionsStore: usePermissionsStore?.(), userStore: useUserStore?.() };

// Create API client instance
const apiClient: IDirectusApiClient = createApiClient(api);

// State
const loading = ref(false);
const saving = ref(false);
const error = ref<string | null>(null);
const item = ref<Record<string, any> | null>(null);
const edits = ref<Record<string, any>>({});
const validationErrors = ref<any[]>([]);
const confirmDialog = ref(false);

// Collection info
const collectionInfo = computed(() => {
  if (!props.collection) return null;
  return collectionsStore.getCollection(props.collection);
});
const collectionIcon = computed(() => collectionInfo.value?.icon || 'box');

// Computed
// The collection name used to be rendered in the drawer's #subtitle slot via
// <v-breadcrumb>. Both are deprecated in Directus 12, so it is part of the title now.
const drawerTitle = computed(() => {
  const collectionLabel = collectionInfo.value?.name || collectionInfo.value?.collection || props.collection || '';
  const prefix = collectionLabel ? `${collectionLabel}: ` : '';

  if (!item.value || !collectionInfo.value) return `${prefix}Edit Item`;

  // Try to get display template
  const displayTemplate = collectionInfo.value.meta?.display_template;
  if (displayTemplate) {
    // Simple template replacement (you might want to use Directus' template renderer)
    return prefix + displayTemplate.replace(/{{(\w+)}}/g, (match: string, field: string) => {
      return item.value?.[field] || '';
    });
  }

  // Fallback to primary key
  return `${prefix}Edit Item #${props.primaryKey}`;
});

const hasEdits = computed(() => {
  return Object.keys(edits.value).length > 0;
});

const fields = computed(() => {
  if (!props.collection) return [];
  
  const allFields = fieldsStore.getFieldsForCollection(props.collection);
  // Saving updates the item, so the update permission decides which fields are writable
  const permissions = resolveFieldPermissions(permissionStores, props.collection, 'update');
  
  // Filter fields based on visibility
  return allFields
    .filter((field: any) => {
      // Skip system fields
      if (field.meta?.system) return false;

      // Skip hidden fields and fields the user may not read
      if (field.meta?.hidden || !canReadField(permissions, field.field)) return false;

      return true;
    })
    .map((field: any) => withWriteAccess(field, permissions));
});

// Methods
async function loadItem() {
  if (!props.collection || !props.primaryKey) return;
  
  loading.value = true;
  error.value = null;
  
  try {
    logger.debug('Loading item', { collection: props.collection, primaryKey: props.primaryKey });
    
    item.value = await apiClient.loadItemWithRelations(
      props.collection,
      props.primaryKey,
      ['*']
    );
    logger.debug('Item loaded', { item: item.value });
  } catch (err: any) {
    logger.error('Failed to load item', err);
    error.value = err.message || 'Failed to load item';
  } finally {
    loading.value = false;
  }
}

async function handleSave() {
  if (!props.collection || !props.primaryKey || !hasEdits.value) return;

  // The API does not enforce required fields (#89): validate like the app before saving
  const editable = fields.value.filter((field: any) => !field.meta?.readonly);
  const errors = validateBlockItem({ ...(item.value ?? {}), ...edits.value }, editable, false);
  if (errors.length > 0) {
    validationErrors.value = errors.map((error) => ({ ...error, collection: props.collection }));
    return;
  }

  saving.value = true;
  validationErrors.value = [];
  
  try {
    logger.debug('Saving item', { collection: props.collection, primaryKey: props.primaryKey, edits: edits.value });
    
    await apiClient.updateItem(props.collection, props.primaryKey, edits.value);
    
    notifySuccess('Item updated successfully');
    emit('refresh');
    
    // Reset edits before closing to avoid unsaved changes warning
    edits.value = {};
    emit('update:model-value', false);
  } catch (err: any) {
    logger.error('Failed to save item', err);
    
    if (err.response?.data?.errors) {
      validationErrors.value = err.response.data.errors;
    }
    
    notifyError(err.message || 'Failed to save item');
  } finally {
    saving.value = false;
  }
}

function handleClose() {
  if (hasEdits.value) {
    // Show confirmation dialog
    confirmDialog.value = true;
  } else {
    emit('update:model-value', false);
  }
}

function forceClose() {
  confirmDialog.value = false;
  emit('update:model-value', false);
}

function handleCancel() {
  handleClose();
}

// Reset when drawer closes
watch(() => props.modelValue, (isOpen) => {
  if (!isOpen) {
    item.value = null;
    edits.value = {};
    error.value = null;
    validationErrors.value = [];
  }
});

// Load item when drawer opens or primary key changes
watch(
  () => [props.modelValue, props.primaryKey, props.collection],
  ([isOpen]) => {
    if (isOpen && props.collection && props.primaryKey) {
      loadItem();
    }
  },
  { immediate: true }
);
</script>

<style scoped lang="scss">
@use '../styles/tokens' as *;

.drawer-content {
  padding: var(--content-padding);
  padding-top: 0;
}

.header-icon {
  --v-button-background-color: var(--theme--primary-background);
  --v-button-color: var(--theme--primary);
  --v-button-background-color-hover: #{$primary-tint-25};
  --v-button-color-hover: var(--theme--primary);
}

.v-progress-circular {
  margin: 48px auto;
  display: block;
}

/* Saving in this drawer is immediate (not staged) - said above the form */
.immediate-save-notice {
  margin-bottom: var(--theme--form--row-gap, 32px);
}

.dialog-content {
  padding: var(--content-padding);
  text-align: center;
  color: var(--theme--foreground);
}

.dialog-actions {
  display: flex;
  gap: 12px;
  justify-content: center;
  padding: var(--content-padding);
  padding-top: 0;
}
</style>