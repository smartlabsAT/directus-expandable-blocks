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
        :disabled="!hasEdits || saving || !canSave"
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
        <!-- Read-only Notice (none while the item's permission is still being checked) -->
        <v-notice v-if="readOnlyNotice" type="info" icon="visibility" class="read-only-notice">
          {{ readOnlyNotice }}
        </v-notice>
        <v-form
          v-model="edits"
          :fields="fields"
          :loading="loading"
          :initial-values="item"
          :primary-key="shownItem?.key"
          :validation-errors="validationErrors"
          :disabled="!canSave || saving"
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
import { ref, shallowRef, computed, watch } from 'vue';
import { useApi, useStores } from '@directus/extensions-sdk';
import { createScopedLogger } from '../utils/logger-wrapper';
import { notifyError, notifySuccess } from '../utils/notifications';
import { createApiClient } from '../services/api-client';
import { validateBlockItem } from '../utils/block-validation';
import { canReadField, resolveFieldPermissions, withWriteAccess } from '../utils/field-permissions';
import { hasItemUpdateRules } from '../utils/collection-access';
import { READ_ONLY_NOTICES, itemReadOnlyReason } from '../utils/read-only-reason';
import { createItemPermissions } from '../services/item-permissions';
import { isSameKey } from '../utils/m2a-changes';
import type { IDirectusApiClient } from '../services/api-client.types';

const logger = createScopedLogger('ItemEditDrawer');

interface Props {
  modelValue: boolean;
  collection: string;
  primaryKey: string | number;
  circular?: boolean;
}

/** An item of a collection, by its primary key */
interface ItemIdentity {
  collection: string;
  key: string | number;
}

/** A load of the drawer: the item it was sent for and its place in the sequence of loads (G4 #1) */
interface DrawerRequest extends ItemIdentity {
  sequence: number;
}

const props = defineProps<Props>();
const emit = defineEmits<{
  'update:model-value': [value: boolean];
  'refresh': [];
  /** The item was saved (after 'refresh'): what the user may update of it can have changed */
  'saved': [item: ItemIdentity];
}>();

// Stores
const api = useApi();
const { useFieldsStore, useCollectionsStore, usePermissionsStore, useUserStore } = useStores();
const fieldsStore = useFieldsStore();
const collectionsStore = useCollectionsStore();
const permissionStores = { permissionsStore: usePermissionsStore?.(), userStore: useUserStore?.() };

// Create API client instance
const apiClient: IDirectusApiClient = createApiClient(api);
// The update permission of this item, where the collection's has an item filter (#8)
const itemPermissions = createItemPermissions(api);

// State
const loading = ref(false);
const error = ref<string | null>(null);
const item = ref<Record<string, any> | null>(null);
const edits = ref<Record<string, any>>({});
const validationErrors = ref<any[]>([]);
const confirmDialog = ref(false);
/**
 * The item whose data the form shows (null while none is shown). Saving writes to this item - never to
 * one requested after it - and only while it is still the requested one (G4 #1).
 */
const shownItem = shallowRef<ItemIdentity | null>(null);
/** The shown item (see shownItem) whose save runs: only its form is read-only meanwhile (G4 fix 2 #5) */
const savingItem = shallowRef<ItemIdentity | null>(null);
/**
 * A save of the item shown runs: its form is read-only, like the Directus app's item drawer, so nothing typed
 * meanwhile is lost. A save that still runs for an item shown before neither blocks nor ends it.
 */
const saving = computed(() => savingItem.value !== null && savingItem.value === shownItem.value);
/** Counts the loads: only the answer of the latest one, for the item still requested, is shown */
let requestSequence = 0;

/** A key is given when it is not null or undefined - 0 and '' are keys (G4 #3) */
function hasKey(key: unknown): key is string | number {
  return key !== null && key !== undefined;
}

/** Whether the drawer is open for this item now */
function isRequestedItem(target: ItemIdentity): boolean {
  return props.modelValue && target.collection === props.collection && isSameKey(target.key, props.primaryKey);
}

function startRequest(): DrawerRequest {
  requestSequence += 1;
  return { collection: props.collection, key: props.primaryKey, sequence: requestSequence };
}

/** Whether a load is the latest one and its item is still the requested one */
function isCurrentRequest(request: DrawerRequest): boolean {
  return request.sequence === requestSequence && isRequestedItem(request);
}

/** Loads still running belong to an item no longer requested: none of their answers is shown */
function invalidateRequests(): void {
  requestSequence += 1;
  loading.value = false;
  item.value = null;
  shownItem.value = null;
}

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

/** The update permission of the collection has an item filter: only the API knows whether this item may be saved */
const hasItemRules = computed(() => !!props.collection && hasItemUpdateRules(permissionStores, props.collection));

/**
 * Whether the item shown may be saved: only while it is the requested one, and under an item filter only
 * with the API's answer for it, like the Directus app's item drawer: read-only until it arrives and when
 * it could not be checked (fail closed). Fields outside the collection's update permission are read-only
 * anyway (see fields).
 */
const canSave = computed(() => {
  const shown = shownItem.value;
  if (!shown || !isRequestedItem(shown)) return false;
  return !hasItemRules.value || itemPermissions.canUpdate(shown.collection, shown.key) === true;
});

/** Why the item filter keeps the form of the item shown read-only (none while the answer is still loading) */
const readOnlyNotice = computed(() => {
  const shown = shownItem.value;
  if (canSave.value || !shown || !hasItemRules.value) return null;
  return READ_ONLY_NOTICES[itemReadOnlyReason(itemPermissions.answerOf(shown.collection, shown.key))];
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
  if (!props.collection || !hasKey(props.primaryKey)) return;
  const request = startRequest();

  // Nothing of the item requested before stays: neither its data nor edits made to it
  loading.value = true;
  error.value = null;
  item.value = null;
  shownItem.value = null;
  edits.value = {};
  validationErrors.value = [];

  try {
    logger.debug('Loading item', { collection: request.collection, primaryKey: request.key });

    const loaded = await apiClient.loadItemWithRelations(request.collection, request.key, ['*']);
    if (!isCurrentRequest(request)) {
      logger.debug('Ignoring the item of an older request', { collection: request.collection, primaryKey: request.key });
      return;
    }
    item.value = loaded;
    shownItem.value = { collection: request.collection, key: request.key };
    logger.debug('Item loaded', { item: item.value });
  } catch (err: any) {
    if (!isCurrentRequest(request)) return;
    logger.error('Failed to load item', err);
    error.value = err.message || 'Failed to load item';
  } finally {
    // An older load leaves the flag to the current one
    if (request.sequence === requestSequence) loading.value = false;
  }
}

/**
 * Asks the API whether the requested item may be updated, where the update permission has an item filter
 * (not awaited). The reset makes the answers to requests made before - of another item - not count.
 */
function loadItemPermission(): void {
  if (!hasItemRules.value) return;
  // Every opening asks anew, like the Directus app does for an item drawer
  itemPermissions.reset();
  void itemPermissions.load(props.collection, [props.primaryKey]);
}

/**
 * Asks again whether the item shown may be updated, read-only until the answer arrives: a save of it that
 * started in an earlier opening of the drawer can have changed that (G4 fix 2 #4)
 */
function recheckShownItemPermission(shown: ItemIdentity): void {
  if (!hasItemRules.value) return;
  itemPermissions.forget(shown.collection, shown.key);
  void itemPermissions.load(shown.collection, [shown.key]);
}

async function handleSave() {
  const shown = shownItem.value;
  if (!shown || !hasEdits.value || saving.value) return;
  // The data shown belongs to another item than the one requested now: saving it there is refused
  if (!isRequestedItem(shown)) {
    logger.warn('Not saving: the item shown is not the requested one', { shown, requested: { collection: props.collection, key: props.primaryKey } });
    return;
  }
  if (!canSave.value) return;

  // The API does not enforce required fields (#89): validate like the app before saving
  const editable = fields.value.filter((field: any) => !field.meta?.readonly);
  const errors = validateBlockItem({ ...(item.value ?? {}), ...edits.value }, editable, false);
  if (errors.length > 0) {
    validationErrors.value = errors.map((error) => ({ ...error, collection: shown.collection }));
    return;
  }

  savingItem.value = shown;
  validationErrors.value = [];
  
  try {
    logger.debug('Saving item', { collection: shown.collection, primaryKey: shown.key, edits: edits.value });
    
    await apiClient.updateItem(shown.collection, shown.key, edits.value);
    
    notifySuccess('Item updated successfully');
    emit('refresh');
    emit('saved', { collection: shown.collection, key: shown.key });
    
    // The drawer shows another opening meanwhile (closed and opened again): its edits and its drawer stay -
    // of the same item it is read-only until its permission is checked again
    const current = shownItem.value;
    if (current !== shown) {
      if (current && current.collection === shown.collection && isSameKey(current.key, shown.key)) recheckShownItemPermission(current);
      return;
    }
    // Reset edits before closing to avoid unsaved changes warning
    edits.value = {};
    emit('update:model-value', false);
  } catch (err: any) {
    logger.error('Failed to save item', err);
    
    // Errors of the item saved are never shown on another item's form
    if (err.response?.data?.errors && shownItem.value === shown) {
      validationErrors.value = err.response.data.errors;
    }
    
    notifyError(err.message || 'Failed to save item');
  } finally {
    // Only the save the flag belongs to ends it
    if (savingItem.value === shown) savingItem.value = null;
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

// Reset when drawer closes: answers still on their way belong to the closed drawer
watch(() => props.modelValue, (isOpen) => {
  if (!isOpen) {
    invalidateRequests();
    itemPermissions.reset();
    edits.value = {};
    error.value = null;
    validationErrors.value = [];
  }
});

// Load item when drawer opens or primary key changes
watch(
  () => [props.modelValue, props.primaryKey, props.collection],
  ([isOpen]) => {
    if (isOpen && props.collection && hasKey(props.primaryKey)) {
      loadItem();
      loadItemPermission();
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