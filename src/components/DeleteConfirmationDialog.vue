<template>
  <v-dialog
    :model-value="modelValue"
    @update:model-value="$emit('update:modelValue', $event)"
    @esc="handleCancel"
  >
    <v-card class="eb-delete-dialog">
      <v-card-title>
        <div style="display: flex; align-items: center; gap: 12px;">
          <v-icon 
            :name="loading ? 'hourglass_empty' : 'delete'" 
            :color="loading ? 'subdued' : 'danger'" 
            :style="{ color: loading ? 'inherit' : 'var(--danger)' }"
          />
          <span :style="{ color: loading ? 'inherit' : 'var(--danger)' }">{{ 
            loading ? 'Checking Usage...' : 
            (usageInfo && usageInfo.totalCount > 1 && !usageInfo.canDelete) ? 'Item is used in multiple locations' : 
            'Confirm Deletion' 
          }}</span>
        </div>
      </v-card-title>

      <v-card-text>
        <!-- Always render content to avoid focus-trap error -->
        <!-- Loading State -->
        <div v-if="loading" class="loading-container">
          <v-progress-circular indeterminate />
          <p>Checking where this item is being used...</p>
        </div>

        <!-- Usage Information -->
        <div v-else-if="usageInfo">
          <!-- Block Display (Custom Implementation) - only show if we have an item -->
          <div v-if="item" class="block-display">
            <div class="block-display-header">
              <!-- Icon -->
              <div class="block-icon-wrapper">
                <v-icon 
                  :name="itemIcon || 'box'" 
                  class="block-icon"
                />
                <div 
                  v-if="item && item.item === null"
                  class="status-indicator deleted"
                />
              </div>
              
              <!-- Title and Info -->
              <div class="block-display-info">
                <div class="block-display-main">
                  <span class="block-display-title" :class="{ deleted: item && item.item === null }">
                    {{ item && item.item === null ? 'Deleted Item' : (itemTitle || 'Untitled') }}
                  </span>
                </div>
                <v-chip x-small class="block-collection-chip">
                  {{ collectionName || 'Unknown' }}
                </v-chip>
                
                <!-- Status Display -->
                <div v-if="item && item.item && typeof item.item === 'object' && 'status' in item.item" class="block-status-display">
                  <div 
                    class="status-dot"
                    :class="`status-${item.item.status || 'draft'}`"
                  />
                  <span class="status-text">
                    {{ getStatusLabel(item.item.status || 'draft') }}
                  </span>
                </div>
              </div>
            </div>
          </div>
          
          <!-- If no item, show simple text -->
          <div v-else class="no-item-display">
            <p>{{ itemTitle || 'Untitled' }}</p>
            <p>{{ collectionName || 'Unknown' }}</p>
          </div>

          <!-- The check made on "Delete permanently" did not confirm the usage shown before (R42) -->
          <v-notice
            v-if="recheck === 'changed'"
            type="warning"
            icon="sync_problem"
            class="usage-changed-notice"
          >
            The usage of this item changed since it was checked. Nothing was deleted - check where it is
            used now and confirm again.
          </v-notice>
          <v-notice
            v-else-if="recheck === 'unverified'"
            type="warning"
            icon="sync_problem"
            class="usage-changed-notice"
          >
            The usage of this item could not be checked again before deleting it. Nothing was deleted - try
            again, or delete it at your own risk.
          </v-notice>

          <!-- Cannot verify usage warning (reason-specific, see UNCHECKED_USAGE_MESSAGES) -->
          <v-notice
            v-if="usageInfo.hasUncheckedUsage"
            type="warning"
            icon="warning"
            class="unchecked-usage-notice"
          >
            <div>
              <strong style="display: block; margin-bottom: 8px;">Cannot verify item usage</strong>
              <p style="margin: 0;">{{ uncheckedUsageMessage }}</p>
            </div>
          </v-notice>


          <!-- Deletion Options - Always show if we have usage info -->
          <div v-if="usageInfo" class="deletion-options">
            <v-divider />
            <h4>Choose action:</h4>
            <div class="action-options">
              <label class="action-option" :class="{ selected: !deleteContent }">
                <input
                  type="radio"
                  v-model="deleteContent"
                  :value="false"
                />
                <div class="option-content">
                  <v-icon name="link_off" />
                  <div>
                    <strong>Unassign only</strong>
                    <p>Remove from this page, keep the content (applied when you save)</p>
                  </div>
                </div>
              </label>
              
              <label class="action-option" :class="{ selected: deleteContent, disabled: !canDeletePermanently }">
                <input
                  type="radio"
                  v-model="deleteContent"
                  :value="true"
                  :disabled="!canDeletePermanently"
                />
                <div class="option-content">
                  <v-icon name="delete" color="danger" />
                  <div>
                    <strong>Delete permanently</strong>
                    <p>Deletes the item immediately (not undoable, independent of Save)</p>
                    <p v-if="isVersion || permanentDeleteBlocker === 'version'" class="option-hint">
                      Not available while editing a draft or version: it would delete the item from the live
                      content immediately. Unassign it here instead.
                    </p>
                    <p v-else-if="permanentDeleteBlocker === 'unsaved-changes'" class="option-hint">
                      Not available while this field holds changes that are not saved yet: saving them could
                      create the item again. Save or discard them first, or unassign it here instead.
                    </p>
                    <p v-else-if="permanentDeleteBlocker" class="option-hint">
                      Not available for this block. Unassign it here instead.
                    </p>
                    <p v-else class="option-hint">
                      Save or discard other unsaved changes of this item first - they can recreate the deleted item.
                    </p>
                  </div>
                </div>
              </label>
            </div>
            
            <!-- Usage Details - only show when delete is selected and the item is used anywhere else; usage that is
                 not verified lists every place found (#5) -->
            <div v-if="deleteContent && (usageInfo.locations?.length || usageGroups.length) && (otherUsageCount > 0 || usageInfo.hasUncheckedUsage)">
              <!-- Usage Warning -->
              <v-notice
                v-if="otherUsageCount > 0"
                type="danger"
                icon="warning"
                style="margin-top: 16px;"
              >
                <div>
                  <strong style="display: block;">This item is used in {{ otherUsageCount }} other {{ otherUsageCount === 1 ? 'location' : 'locations' }}</strong>
                  <span style="display: block; margin-top: 4px;">To delete this item permanently, you must acknowledge each usage location below.</span>
                </div>
              </v-notice>

              <div class="usage-summary">
                <v-icon name="link" small />
                <strong>{{ usageInfo.hasUncheckedUsage ? 'Found in' : 'Used in' }} {{ usageInfo.totalCount }} {{ usageInfo.totalCount === 1 ? 'location' : 'locations' }}:</strong>
              </div>

              <!-- Usage locations with acknowledgment checkboxes -->
              <div class="location-list-with-checks">
                <div
                  v-for="(location, index) in usageInfo.locations"
                  :key="getLocationKey(location, index)"
                  class="location-item-with-check"
                  :class="{ 
                    'current-page': isCurrentPage(location),
                    'acknowledged': acknowledgedLocations.has(getLocationKey(location, index))
                  }"
                >
                  <!-- Every usage other than the block being deleted is acknowledged (R46) -->
                  <input
                    v-if="needsAcknowledgement(location, index)"
                    type="checkbox"
                    :checked="acknowledgedLocations.has(getLocationKey(location, index))"
                    @change="toggleLocationAcknowledgment(getLocationKey(location, index))"
                    class="location-checkbox"
                  />
                  <div v-else class="checkbox-spacer"></div>
                  
                  <v-icon
                    :name="getCollectionIcon(location.collection)"
                    class="location-icon"
                    small
                  />
                  <div class="location-info">
                    <span class="location-title">
                      {{ location.title || `${location.collection} #${location.id}` }}
                    </span>
                    <a
                      v-if="getAdminItemUrl(location.collection, location.id)"
                      :href="getAdminItemUrl(location.collection, location.id) ?? undefined"
                      target="_blank"
                      rel="noopener noreferrer"
                      class="location-link"
                      @click.stop
                    >
                      <v-icon
                        name="open_in_new"
                        small
                      />
                    </a>
                    <v-chip
                      v-if="isCurrentPage(location)"
                      x-small
                      outlined
                    >
                      {{ index === usageInfo.deletedRowIndex ? 'This Block' : 'This Page' }}
                    </v-chip>
                  </div>
                </div>

                <!-- References through an M2O shown as an O2M field on the block's collection: one entry and one
                     acknowledgement per relation, however many items it holds (R53b) -->
                <div
                  v-for="(group, groupIndex) in usageGroups"
                  :key="getGroupKey(group, groupIndex)"
                  class="location-item-with-check usage-group"
                  :class="{ 'acknowledged': acknowledgedLocations.has(getGroupKey(group, groupIndex)) }"
                >
                  <input
                    type="checkbox"
                    :checked="acknowledgedLocations.has(getGroupKey(group, groupIndex))"
                    @change="toggleLocationAcknowledgment(getGroupKey(group, groupIndex))"
                    class="location-checkbox"
                  />
                  <v-icon
                    :name="getCollectionIcon(group.collection)"
                    class="location-icon"
                    small
                  />
                  <div class="location-info usage-group-info">
                    <span class="location-title">{{ groupText(group) }}</span>
                    <span v-if="groupTitles(group)" class="usage-group-titles">{{ groupTitles(group) }}</span>
                  </div>
                </div>
              </div>
            </div>
            
            <!-- Risk Acknowledgment Checkbox when usage cannot be verified and delete is selected -->
            <div v-if="usageInfo.hasUncheckedUsage && deleteContent" class="risk-acknowledgment-section">
              <label class="risk-checkbox">
                <input
                  type="checkbox"
                  v-model="acknowledgeRisk"
                />
                <span>I understand the risk and want to delete this item anyway</span>
              </label>
            </div>
          </div>
        </div>

        <!-- Error State -->
        <v-notice
          v-else-if="error"
          type="danger"
          icon="error"
        >
          {{ error }}
        </v-notice>
        
        <!-- Default State (prevent focus-trap error) -->
        <div v-else>
          <p>Preparing to check item usage...</p>
        </div>
      </v-card-text>

      <v-card-actions>
        <v-button
          secondary
          @click="handleCancel"
        >
          Cancel
        </v-button>
        
        <v-button
          v-if="canProceed"
          :kind="deleteContent ? 'danger' : 'warning'"
          @click="handleConfirm"
          :loading="loading"
        >
          {{ confirmButtonText }}
        </v-button>
      </v-card-actions>
    </v-card>
  </v-dialog>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { isSameUsageLocation } from '../services/RelationChecker';
import type { ItemUsageGroup, ItemUsageInfo, ItemUsageLocation, UsageRecheck, UsageUncheckedReason } from '../services/RelationChecker';
import type { JunctionRecord } from '../types';
import type { PermanentDeleteBlocker } from '../composables/useBlockActions';
import { getAdminItemUrl } from '../utils/url-safety';
import { ownValue } from '../utils/keyed-records';

/** Consequence shown with every "cannot verify usage" explanation. */
const UNCHECKED_USAGE_CONSEQUENCE =
  'Unassigning is safe; deleting it permanently may break other places that still use it.';

/** Why usage could not be verified (#72) */
const UNCHECKED_USAGE_MESSAGES: Record<UsageUncheckedReason, string> = {
  'partial-access':
    'Only administrators can see every place that uses an item: the places you can read are listed, others may exist.',
  versions:
    'A saved content version may still use it: it is not checked whether its changes contain this item.',
  'no-permission':
    'You are not allowed to read every place that can use this item, so its usage could not be checked completely.',
  'check-failed':
    'The usage check failed (for example a network or server error). Try again later to verify it.',
  'missing-reference':
    'This block does not reference a stored item whose usage could be checked.'
};

/** Fallback for results without a reason. */
const UNCHECKED_USAGE_DEFAULT_MESSAGE = 'The usage of this item could not be checked.';

interface Props {
  modelValue: boolean;
  item: JunctionRecord | null;
  itemTitle?: string;
  itemIcon?: string;
  collectionName?: string;
  usageInfo?: ItemUsageInfo | null;
  loading?: boolean;
  error?: string | null;
  currentPageId?: string | number | null;
  /** Collection of the item being edited; locations must match collection AND id. */
  currentPageCollection?: string | null;
  allowForceDelete?: boolean;
  /** Editing a content version or draft: permanent delete would bypass it and is not offered */
  isVersion?: boolean;
  /**
   * Why permanent delete is not available for the block - the answer the delete handler checks
   * (R32, see useBlockActions.permanentDeleteBlocker); null when it is
   */
  permanentDeleteBlocker?: PermanentDeleteBlocker | null;
  /**
   * The usage shown is the answer of the check made when "Delete permanently" was confirmed, and why it
   * stopped the delete (R42): the usage changed or could not be checked again; null otherwise
   */
  recheck?: UsageRecheck | null;
}

const props = withDefaults(defineProps<Props>(), {
  itemTitle: 'Untitled',
  itemIcon: 'box',
  collectionName: 'Unknown',
  usageInfo: null,
  loading: false,
  error: null,
  currentPageId: null,
  currentPageCollection: null,
  allowForceDelete: false,
  isVersion: false,
  permanentDeleteBlocker: null,
  recheck: null
});

const emit = defineEmits<{
  'update:modelValue': [value: boolean];
  /** otherUsages: places other than the current item that still use the block's item */
  'confirm': [options: { deleteContent: boolean; otherUsages: number }];
  'cancel': [];
}>();

/** "Delete permanently" is offered exactly when the delete handler would run it (R32) */
const canDeletePermanently = computed(() => !props.isVersion && !props.permanentDeleteBlocker);

// Local state
const deleteContent = ref(false);
const acknowledgeRisk = ref(false);
const acknowledgedLocations = ref<Set<string>>(new Set());

// A change of the field (or a version) while the dialog is open can take "Delete permanently" away: the
// choice goes back to "Unassign", so the button never names an action that would not run (R32)
watch(canDeletePermanently, (allowed) => {
  if (!allowed) deleteContent.value = false;
});

/** Back to "Unassign" with nothing acknowledged */
function resetChoices() {
  deleteContent.value = false;
  acknowledgeRisk.value = false;
  acknowledgedLocations.value = new Set();
}

// The choices belong to the usage shown: they start over whenever the dialog opens or closes, its block
// changes or a usage check starts or answers - never carried over to another check's usage (#3)
watch([() => props.modelValue, () => props.item, () => props.usageInfo, () => props.loading], resetChoices);

/**
 * Usages of the block's item other than the block being deleted (R46). A result that names no row counts
 * one usage on the item being edited as the block's own (previous rule).
 */
const otherUsageCount = computed(() => {
  if (!props.usageInfo) return 0;
  const { totalCount, currentPageUsage, deletedRowIndex } = props.usageInfo;
  const ownUsages = deletedRowIndex === undefined ? (currentPageUsage ? 1 : 0) : (deletedRowIndex === null ? 0 : 1);
  return Math.max(0, totalCount - ownUsages);
});

/** The references grouped per relation (R53b): each one needs its acknowledgement */
const usageGroups = computed<ItemUsageGroup[]>(() => props.usageInfo?.groups ?? []);

/** The usages "Delete permanently" needs acknowledged, with their index in the usage locations */
const locationsToAcknowledge = computed(() =>
  (props.usageInfo?.locations ?? [])
    .map((location, index) => ({ location, index }))
    .filter(({ location, index }) => needsAcknowledgement(location, index))
);

/**
 * Whether "Delete permanently" waits for acknowledgements: other usages exist. A result that names the row
 * being deleted is also checked location by location (R46, fail closed: either answer suffices); a grouped
 * reference always needs its acknowledgement (R53b).
 */
const requiresAcknowledgement = computed(() => {
  if (!props.usageInfo) return false;
  if (!props.usageInfo.canDelete || usageGroups.value.length > 0) return true;
  return props.usageInfo.deletedRowIndex !== undefined && locationsToAcknowledge.value.length > 0;
});

// Computed properties
const allAcknowledged = computed(() => {
  if (locationsToAcknowledge.value.length === 0 && usageGroups.value.length === 0) return false;
  return locationsToAcknowledge.value.every(({ location, index }) =>
    acknowledgedLocations.value.has(getLocationKey(location, index))) &&
    usageGroups.value.every((group, index) => acknowledgedLocations.value.has(getGroupKey(group, index)));
});

const canProceed = computed(() => {
  if (!props.usageInfo) return false;
  if (props.loading) return false;
  
  // If usage couldn't be verified and user wants to delete permanently, they must acknowledge the risk -
  // and every other usage that was found all the same (#5)
  if (props.usageInfo.hasUncheckedUsage && deleteContent.value) {
    return acknowledgeRisk.value && (!requiresAcknowledgement.value || allAcknowledged.value);
  }
  
  // If there are other usages and user wants to delete permanently,
  // all of them must be acknowledged
  if (requiresAcknowledgement.value && deleteContent.value) {
    return allAcknowledged.value;
  }
  
  // Can proceed if no usage or only current page
  if (props.usageInfo.canDelete) return true;
  
  // Can proceed with unassign (not delete)
  if (!deleteContent.value) return true;
  
  return false;
});

const uncheckedUsageMessage = computed(() => {
  const reason = props.usageInfo?.uncheckedReason;
  const explanation = reason ? UNCHECKED_USAGE_MESSAGES[reason] : UNCHECKED_USAGE_DEFAULT_MESSAGE;
  return `${explanation} ${UNCHECKED_USAGE_CONSEQUENCE}`;
});

const confirmButtonText = computed(() => {
  if (!props.usageInfo) return 'Confirm';
  
  if (deleteContent.value) {
    // Show special text when deleting with unchecked usage
    if (props.usageInfo.hasUncheckedUsage) {
      return 'Delete at Own Risk';
    }
    // Show special text when forced deletion with acknowledged locations
    if (requiresAcknowledgement.value && allAcknowledged.value) {
      return 'Force Delete';
    }
    return 'Delete Permanently';
  }
  
  return 'Unassign';
});

// Methods
function isCurrentPage(location: Pick<ItemUsageLocation, 'collection' | 'id'>): boolean {
  return isSameUsageLocation(location, { collection: props.currentPageCollection, id: props.currentPageId });
}

/**
 * Every usage other than the block being deleted - other blocks of the item on this page included (R46). A
 * result that names no row (deletedRowIndex undefined) keeps the previous rule: usages on this page need none.
 */
function needsAcknowledgement(location: Pick<ItemUsageLocation, 'collection' | 'id'>, index: number): boolean {
  const deletedRowIndex = props.usageInfo?.deletedRowIndex;
  return deletedRowIndex === undefined ? !isCurrentPage(location) : index !== deletedRowIndex;
}

/**
 * Key of a listed usage: every one needs its own acknowledgement (G3 fix 2 #5). Two usages may share their
 * junction key (two fields, two junction collections), so the position in the list always counts; the
 * choices start over with every usage answer (see resetChoices).
 */
function getLocationKey(location: Pick<ItemUsageLocation, 'collection' | 'id' | 'field' | 'junction_id'>, index: number): string {
  return JSON.stringify([index, location.collection, String(location.id), location.field ?? null, location.junction_id ?? null]);
}

/** Key of a grouped reference's acknowledgement, apart from every usage location's (see getLocationKey) */
function getGroupKey(group: Pick<ItemUsageGroup, 'collection' | 'field'>, index: number): string {
  return JSON.stringify(['group', index, group.collection, group.field]);
}

/** "N items of <collection> reference this block in <field>" - "at least N" when the server cut the answer off */
function groupText(group: ItemUsageGroup): string {
  const count = group.locations.length;
  const atLeast = group.complete === false ? 'at least ' : '';
  return count === 1
    ? `${atLeast}1 item of ${group.collection} references this block in ${group.field}`
    : `${atLeast}${count} items of ${group.collection} reference this block in ${group.field}`;
}

/** The titles of the group's items that were loaded, or nothing */
function groupTitles(group: ItemUsageGroup): string {
  return group.locations.map((location) => location.title).filter((title): title is string => !!title).join(', ');
}

function toggleLocationAcknowledgment(locationKey: string) {
  const newSet = new Set(acknowledgedLocations.value);
  if (newSet.has(locationKey)) {
    newSet.delete(locationKey);
  } else {
    newSet.add(locationKey);
  }
  acknowledgedLocations.value = newSet;
}

// Removed acknowledgeAll function - users must manually check each item

function getStatusLabel(status: string): string {
  const statusLabels: Record<string, string> = {
    'published': 'Published',
    'draft': 'Draft',
    'archived': 'Archived'
  };
  return ownValue(statusLabels, status) || status;
}

// Removed unused function toggleSelectAll - was for multi-location selection feature

function getCollectionIcon(collection: string): string {
  // Map collection names to icons
  const iconMap: Record<string, string> = {
    'pages': 'article',
    'posts': 'post_add',
    'products': 'inventory_2',
    'content_text': 'text_fields',
    'content_image': 'image',
    'content_video': 'videocam',
    // Add more mappings as needed
  };
  
  return ownValue(iconMap, collection) || 'folder';
}

function handleCancel() {
  emit('cancel');
  emit('update:modelValue', false);
}

function handleConfirm() {
  emit('confirm', {
    deleteContent: deleteContent.value && canDeletePermanently.value,
    otherUsages: otherUsageCount.value
  });
}
</script>

<style scoped lang="scss">
/* Dialog Content Scrolling */
:deep(.v-card) {
  max-height: 90vh;
  display: flex;
  flex-direction: column;
}

:deep(.v-card-title) {
  flex-shrink: 0;
}

:deep(.v-card-text) {
  flex: 1;
  overflow-y: auto;
  max-height: calc(90vh - 200px); /* Account for header and footer */
}

:deep(.v-card-actions) {
  flex-shrink: 0;
  border-top: 1px solid var(--theme--border-color-subdued);
}

.loading-container {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
  padding: 40px;
  color: var(--theme--foreground-subdued);
}

/* Custom Block Display Styles */
.block-display {
  margin: 20px 0;
  background: var(--background-normal-alt);
  border: 2px solid var(--theme--border-color);
  border-radius: var(--theme--border-radius);
  overflow: hidden;
}

.block-display-header {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  background: var(--theme--background-subdued);
}

.block-icon-wrapper {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}

.block-icon {
  color: var(--theme--foreground);
  font-size: 20px;
}

.status-indicator {
  position: absolute;
  top: -4px;
  right: -4px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  border: 2px solid var(--theme--background);
}

.status-indicator.deleted {
  background: var(--danger);
  box-shadow: 0 0 0 1px var(--danger);
}

.block-display-info {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.block-display-main {
  display: flex;
  align-items: center;
  gap: 12px;
  flex: 1;
  min-width: 0;
}

.block-display-title {
  font-weight: 600;
  font-size: 14px;
  color: var(--theme--foreground);
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.block-display-title.deleted {
  color: var(--theme--foreground-subdued);
  text-decoration: line-through;
  opacity: 0.7;
}

.block-collection-chip {
  font-size: 11px !important;
  flex-shrink: 0;
}

/* Status Display */
.block-status-display {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 2px 8px;
  border-radius: var(--theme--border-radius);
  font-size: 12px;
  margin-left: auto;
}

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
  background: var(--warning);
}

.status-text {
  color: var(--theme--foreground-subdued);
  text-transform: capitalize;
  font-size: 12px;
}

.v-divider {
  margin: 20px 0;
}

.usage-summary {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 16px 0 8px 0;
}

.usage-summary strong {
  font-size: 13px;
  font-weight: 600;
  color: var(--theme--foreground-subdued);
  text-transform: uppercase;
}

.usage-summary .v-icon {
  color: var(--theme--foreground-subdued);
}


.location-list-with-checks {
  max-height: 400px; /* Increased from 300px for better visibility */
  overflow-y: auto;
  overflow-x: hidden;
  border: 2px solid var(--danger-25);
  border-radius: var(--theme--border-radius);
  background: var(--theme--background-normal);
  scroll-behavior: smooth;
}

/* Custom scrollbar styling for better UX */
.location-list-with-checks::-webkit-scrollbar {
  width: 8px;
}

.location-list-with-checks::-webkit-scrollbar-track {
  background: var(--theme--background-subdued);
  border-radius: var(--theme--border-radius);
}

.location-list-with-checks::-webkit-scrollbar-thumb {
  background: var(--theme--border-color);
  border-radius: var(--theme--border-radius);
}

.location-list-with-checks::-webkit-scrollbar-thumb:hover {
  background: var(--theme--border-color-accent);
}

.location-item-with-check {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--theme--border-color-subdued);
  transition: all 0.2s;
}

.location-item-with-check:last-of-type {
  border-bottom: none;
}

.location-item-with-check:hover {
  background: var(--background-highlight);
}

.location-item-with-check.current-page {
  opacity: 0.7;
}

.location-item-with-check.acknowledged .location-title {
  text-decoration: line-through;
  opacity: 0.7;
  color: var(--theme--foreground-subdued);
}

.location-checkbox {
  width: 18px;
  height: 18px;
  cursor: pointer;
  flex-shrink: 0;
}

.checkbox-spacer {
  width: 18px;
  height: 18px;
  flex-shrink: 0;
}

/* Removed .acknowledge-all styles - button was removed */

.location-icon {
  color: var(--theme--foreground-subdued);
}

.location-info {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
}

.location-title {
  font-size: 13px;
}

.usage-group-info {
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
}

.usage-group-titles {
  font-size: 12px;
  color: var(--theme--foreground-subdued);
}

.location-link {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  color: var(--theme--primary);
  text-decoration: none;
  transition: opacity 0.2s;
}

.location-link:hover {
  opacity: 0.7;
}

.deletion-options {
  margin-top: 20px;
}

.deletion-options h4 {
  margin: 16px 0 12px 0;
  font-size: 13px;
  font-weight: 600;
  text-transform: uppercase;
  color: var(--theme--foreground-subdued);
}

.action-options {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.action-option {
  display: flex;
  align-items: flex-start;
  padding: 12px;
  border: 2px solid var(--theme--border-color);
  border-radius: var(--theme--border-radius);
  cursor: pointer;
  transition: all 0.2s;
  background: var(--theme--background);
}

.action-option:hover {
  border-color: var(--theme--primary);
  background: var(--theme--background-normal);
}

.action-option.selected {
  border-color: var(--theme--primary);
  background: var(--theme--primary-background);
}

/* Option that is not available (permanent delete inside a version or draft) */
.action-option.disabled {
  cursor: not-allowed;
  opacity: 0.6;
}

.action-option.disabled:hover {
  border-color: var(--theme--border-color);
  background: var(--theme--background);
}

.option-content .option-hint {
  margin-top: 4px;
  color: var(--theme--warning);
}

.action-option input[type="radio"] {
  margin-right: 12px;
  margin-top: 4px;
}

.option-content {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  flex: 1;
}

.option-content .v-icon {
  margin-top: 2px;
}

.option-content strong {
  display: block;
  margin-bottom: 4px;
}

.option-content p {
  margin: 0;
  font-size: 12px;
  color: var(--theme--foreground-subdued);
}

.v-notice {
  margin: 20px 0;
}

.v-notice p {
  margin-top: 8px;
  margin-bottom: 0;
  font-size: 13px;
}

.risk-acknowledgment-section {
  margin-top: 12px;
}

.risk-checkbox {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  padding: 12px;
  margin-top: 12px;
  background: var(--warning-10);
  border: 2px solid var(--warning-25);
  border-radius: var(--theme--border-radius);
  cursor: pointer;
  transition: all 0.2s;
}

.risk-checkbox:hover {
  background: color-mix(in srgb, transparent, var(--theme--warning) 15%);
  border-color: var(--warning);
}

.risk-checkbox input[type="checkbox"] {
  margin-top: 2px;
  cursor: pointer;
}

.risk-checkbox span {
  flex: 1;
  font-size: 14px;
  font-weight: 500;
  color: var(--warning);
}

.acknowledgment-warning {
  margin-top: 12px;
}

.acknowledgment-warning .v-notice {
  margin: 0;
}
</style>