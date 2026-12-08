<template>
  <div class="field-display">
    <!-- Boolean Field -->
    <v-chip
        v-if="fieldType === 'boolean'"
        x-small
        :class="value ? 'boolean-true' : 'boolean-false'"
    >
      {{ value ? 'Yes' : 'No' }}
    </v-chip>

    <!-- Select Dropdown Field -->
    <v-chip
        v-else-if="isSelectDropdown && props.value"
        x-small
        class="select-chip"
    >
      <v-icon 
          v-if="selectedChoice?.icon" 
          :name="selectedChoice.icon" 
          x-small 
          class="choice-icon"
      />
      {{ selectedChoice?.text || props.value }}
    </v-chip>

    <!-- Tags Field -->
    <div v-else-if="isTagsField && props.value" class="tags-field">
      <v-chip
          v-for="(tag, index) in tagsArray"
          :key="index"
          x-small
          class="tag-chip"
      >
        {{ tag }}
      </v-chip>
    </div>

    <!-- Color Field -->
    <div v-else-if="isColorField && props.value" class="color-field">
      <div 
          class="color-preview" 
          :style="{ backgroundColor: String(props.value) }"
          v-tooltip.top="props.value"
          @click.stop="showColorCode = !showColorCode"
      ></div>
      <span v-if="showColorCode" class="color-value">{{ props.value }}</span>
    </div>

    <!-- Icon Field -->
    <div v-else-if="isIconField && props.value" class="icon-field">
      <v-icon 
          :name="props.value" 
          small
          class="icon-preview"
          v-tooltip.top="props.value"
      />
    </div>

    <!-- Rating Field -->
    <div v-else-if="isRatingField" class="rating-field">
      <v-icon 
          v-for="star in maxStars"
          :key="star"
          :name="star <= ratingValue ? 'star' : 'star_outline'"
          small
          class="rating-star"
          :class="{ filled: star <= ratingValue }"
      />
      <span class="rating-value">{{ props.value }}/{{ maxStars }}</span>
    </div>

    <!-- Slider/Range Field -->
    <div v-else-if="isSliderField" class="slider-field">
      <div class="slider-container">
        <span class="slider-value-label">{{ props.value }}</span>
        <div class="slider-track">
          <div 
              class="slider-fill" 
              :style="{ width: sliderPercentage + '%' }"
          ></div>
        </div>
      </div>
    </div>

    <!-- User Field -->
    <div v-else-if="isUserField && props.value" class="user-field">
      <div class="user-avatar" :style="{ backgroundColor: getUserColor() }">
        {{ getUserInitials() }}
      </div>
      <span class="user-name">{{ getUserDisplayName() }}</span>
    </div>

    <!-- Relation Fields (M2O, O2M, M2M) -->
    <div v-else-if="isRelationField" class="relation-field">
      <!-- Single relation (M2O) -->
      <div v-if="isSingleRelation && relationValue" class="relation-item">
        <v-icon name="link" x-small class="relation-icon" />
        <span class="relation-text">{{ getRelationDisplay(relationValue) }}</span>
      </div>
      
      <!-- Multiple relations (O2M, M2M) -->
      <div v-else-if="isMultipleRelation && relationArray.length > 0" class="relation-list">
        <div 
            v-for="(item, index) in relationArray.slice(0, 3)"
            :key="index"
            class="relation-item"
        >
          <v-icon name="link" x-small class="relation-icon" />
          <span class="relation-text">{{ getRelationDisplay(item) }}</span>
        </div>
        <v-chip v-if="relationArray.length > 3" x-small class="relation-more">
          +{{ relationArray.length - 3 }} more
        </v-chip>
      </div>
      
      <!-- Empty relation -->
      <span v-else class="field-value empty">—</span>
    </div>

    <!-- WYSIWYG Field -->
    <div v-else-if="isWysiwyg" class="wysiwyg-field">
      <span class="field-value">{{ strippedHtml }}</span>
      <v-menu
          v-if="hasLongContent"
          placement="bottom"
          show-arrow
          full-height
          :close-on-content-click="false"
      >
        <template #activator="{ toggle }">
          <v-button 
              x-small 
              icon 
              secondary
              @click="toggle"
              v-tooltip.top="'Show full content'"
              class="expand-button"
          >
            <v-icon name="expand_more" x-small />
          </v-button>
        </template>
        <div class="wysiwyg-popover eb-field-display-popover">
          <div class="wysiwyg-content" v-html="sanitizedHtml"></div>
        </div>
      </v-menu>
    </div>

    <!-- Date/DateTime Field -->
    <span v-else-if="isDateField" class="field-value">
      {{ formatDate(value) }}
    </span>

    <!-- Image Field -->
    <div v-else-if="isImageField" class="image-field">
      <div 
          class="image-preview"
          v-tooltip.top="imageTooltipContent"
          @click="showImageModal = true"
      >
        <img 
            :src="imageUrl" 
            :alt="getFilename || 'Image'"
            @error="handleImageError"
        />
      </div>
      
      <!-- Full size image modal -->
      <v-dialog
          v-model="showImageModal"
          @esc="showImageModal = false"
      >
        <template #default>
          <div class="image-modal-wrapper eb-image-dialog" @click="showImageModal = false">
            <img 
                :src="fullSizeImageUrl" 
                :alt="getFilename || 'Image'"
                class="full-size-image"
                @click.stop
            />
            <v-button 
                class="modal-close-button"
                icon
                secondary
                @click="showImageModal = false"
            >
              <v-icon name="close" />
            </v-button>
          </div>
        </template>
      </v-dialog>
    </div>
    
    <!-- File Field (non-image) -->
    <div v-else-if="isFileField" class="file-field">
      <v-button
          small
          secondary
          @click="downloadFile"
          v-tooltip.top="`Download ${getFilename}`"
      >
        <v-icon name="file_download" small />
        <span class="file-name">{{ getFilename }}</span>
      </v-button>
    </div>

    <!-- JSON Field -->
    <div v-else-if="isJsonField" class="json-field">
      <v-chip x-small class="json-chip">
        JSON
      </v-chip>
      <v-menu
          placement="bottom"
          show-arrow
          full-height
          :close-on-content-click="false"
      >
        <template #activator="{ toggle }">
          <v-button 
              x-small 
              icon 
              secondary
              @click="toggle"
              v-tooltip.top="'Show JSON content'"
              class="json-button"
          >
            <v-icon name="code" x-small />
          </v-button>
        </template>
        <div class="json-popover eb-field-display-popover">
          <pre>{{ formattedJson }}</pre>
        </div>
      </v-menu>
    </div>

    <!-- Default Text Field -->
    <span
        v-else
        class="field-value"
        v-tooltip="displayValue"
    >
      {{ displayValue }}
    </span>
  </div>
</template>

<script setup lang="ts">
import { computed, watch, ref } from 'vue';
import { createScopedLogger } from '../utils/logger-wrapper';
import { htmlToPlainText, sanitizeRichTextHtml } from '../utils/html-sanitizer';
import { isSameOriginUrl, NAVIGATION_PROTOCOLS, openUrlInNewTab, resolveAllowedUrl } from '../utils/url-safety';
import { isItemObject } from '../utils/validation';

const logger = createScopedLogger('FieldDisplay');

/** Directus file primary keys are UUIDs. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Modal state
const showImageModal = ref(false);
const showColorCode = ref(false);

interface Props {
  value: string | number | boolean | null | Record<string, unknown> | unknown[];
  field: string;
  fieldInfo?: {
    field: string;
    name?: string;
    type: string;
    interface?: string;
    display?: string;
    options?: Record<string, unknown>;
  };
  maxLength?: number;
}

const props = withDefaults(defineProps<Props>(), {
  maxLength: 100
});

/** Fallbacks for rating / slider interface options that are missing or not numeric. */
const DEFAULT_MAX_STARS = 5;
const DEFAULT_SLIDER_MIN = 0;
const DEFAULT_SLIDER_MAX = 100;

/**
 * Returns the value as a plain object (file, user or relation record), or null for
 * primitives and arrays, so record properties can be read without widening the prop type.
 */
function toRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** Reads a numeric interface option; missing, zero or non-numeric values use the fallback. */
function numericOption(key: string, fallback: number): number {
  return Number(props.fieldInfo?.options?.[key]) || fallback;
}

// Debug logging
watch(() => props.fieldInfo, (info) => {
  // Log all fields for debugging
  logger.debug('FieldInfo for field', {
    field: props.field,
    fieldInfo: info,
    interface: info?.interface,
    type: info?.type,
    display: info?.display,
    value: props.value
  });
}, { immediate: true });

// Field type detection
const fieldType = computed(() => props.fieldInfo?.type || typeof props.value);
const fieldInterface = computed(() => props.fieldInfo?.interface);
const fieldDisplay = computed(() => props.fieldInfo?.display);

const isSelectDropdown = computed(() => 
  fieldInterface.value === 'select-dropdown'
);

// New field type detections
const isTagsField = computed(() => 
  fieldInterface.value === 'tags' || 
  fieldInterface.value === 'select-multiple'
);

const isColorField = computed(() => 
  fieldInterface.value === 'select-color' ||
  fieldInterface.value === 'interface-color'
);

const isIconField = computed(() => 
  fieldInterface.value === 'select-icon' ||
  fieldInterface.value === 'interface-icon' ||
  fieldInterface.value === 'icon'
);

const isRatingField = computed(() => 
  fieldInterface.value === 'rating' ||
  fieldInterface.value === 'interface-rating'
);

const isSliderField = computed(() => 
  fieldInterface.value === 'slider' ||
  fieldInterface.value === 'interface-slider' ||
  fieldInterface.value === 'input-range'
);

const isUserField = computed(() => 
  fieldInterface.value === 'select-dropdown-m2o' && 
  (props.field === 'user_created' || 
   props.field === 'user_updated' || 
   props.field.includes('user'))
);

const isRelationField = computed(() => {
  const relationType = props.fieldInfo?.type;
  return relationType === 'm2o' || 
         relationType === 'o2m' || 
         relationType === 'm2m' ||
         relationType === 'alias' ||
         (fieldInterface.value && fieldInterface.value.includes('m2o'));
});

const isSingleRelation = computed(() => {
  const relationType = props.fieldInfo?.type;
  return relationType === 'm2o' || 
         fieldInterface.value === 'select-dropdown-m2o';
});

const isMultipleRelation = computed(() => {
  const relationType = props.fieldInfo?.type;
  return relationType === 'o2m' || 
         relationType === 'm2m' ||
         relationType === 'alias';
});

// Check if value contains HTML tags
const containsHtml = computed(() => {
  if (!props.value || typeof props.value !== 'string') return false;
  // Simple check for HTML tags
  return /<[^>]+>/.test(props.value);
});

const isWysiwyg = computed(() => {
  const result = fieldInterface.value === 'input-rich-text-html' || 
    fieldInterface.value === 'input-rich-text-md' ||
    fieldDisplay.value === 'formatted-value' ||
    containsHtml.value; // Fallback: treat as WYSIWYG if it contains HTML
  
  if (props.field === 'description') {
    logger.debug('isWysiwyg check for description', {
      fieldInterface: fieldInterface.value,
      fieldDisplay: fieldDisplay.value,
      containsHtml: containsHtml.value,
      result
    });
  }
  
  return result;
});

const isDateField = computed(() => 
  fieldType.value === 'date' || 
  fieldType.value === 'dateTime' || 
  fieldType.value === 'timestamp'
);

const isJsonField = computed(() => 
  fieldType.value === 'json' || 
  (typeof props.value === 'object' && props.value !== null && !Array.isArray(props.value))
);

const isImageField = computed(() => {
  if (fieldInterface.value === 'file-image') return true;
  if (fieldInterface.value === 'file' && isImageExtension(props.value)) return true;
  if (fieldType.value === 'uuid' && props.field.includes('image')) return true;
  if (typeof props.value === 'string' && isImageExtension(props.value)) return true;
  return false;
});

const isFileField = computed(() => {
  if (fieldInterface.value === 'file' && !isImageExtension(props.value)) return true;
  if (fieldInterface.value === 'file-image' && !isImageExtension(props.value)) return true;
  return false;
});

function isImageExtension(value: unknown): boolean {
  // If it's an object, check the filename_download
  const file = toRecord(value);
  if (file) {
    if (file.filename_download && typeof file.filename_download === 'string') {
      return /\.(jpg|jpeg|png|gif|webp|svg|bmp|ico)$/i.test(file.filename_download);
    }
    // If it has a type field that indicates it's an image
    if (file.type && typeof file.type === 'string') {
      return file.type.startsWith('image/');
    }
  }
  
  // String value check
  if (typeof value === 'string') {
    return /\.(jpg|jpeg|png|gif|webp|svg|bmp|ico)$/i.test(value);
  }
  
  return false;
}

// Value processing
const displayValue = computed(() => {
  if (props.value === null || props.value === undefined) return '';
  if (typeof props.value === 'object') return JSON.stringify(props.value);
  return String(props.value);
});

// Removed truncatedValue - not used

// Tags array processing
const tagsArray = computed(() => {
  if (!props.value) return [];
  if (Array.isArray(props.value)) return props.value;
  if (typeof props.value === 'string') {
    // Try to parse as JSON first
    try {
      const parsed = JSON.parse(props.value);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // Ignore parsing errors
    }
    // Otherwise split by comma
    return props.value.split(',').map(tag => tag.trim()).filter(Boolean);
  }
  return [];
});

// Rating configuration
const maxStars = computed(() => numericOption('max_stars', DEFAULT_MAX_STARS));
const ratingValue = computed(() => Number(props.value) || 0);

// Slider configuration
const sliderMin = computed(() => numericOption('min', DEFAULT_SLIDER_MIN));
const sliderMax = computed(() => numericOption('max', DEFAULT_SLIDER_MAX));

const sliderPercentage = computed(() => {
  const min = sliderMin.value;
  const max = sliderMax.value;
  const value = Number(props.value) || 0;
  return ((value - min) / (max - min)) * 100;
});

// Relation value processing
const relationValue = computed(() => {
  if (!props.value) return null;
  // For M2O, value might be an ID or an object
  if (typeof props.value === 'object' && !Array.isArray(props.value)) {
    return props.value;
  }
  // If it's just an ID, return it wrapped
  if (typeof props.value === 'string' || typeof props.value === 'number') {
    return { id: props.value };
  }
  return null;
});

const relationArray = computed(() => {
  if (!props.value) return [];
  if (Array.isArray(props.value)) return props.value;
  return [];
});

// Select dropdown choice
const selectedChoice = computed(() => {
  if (!isSelectDropdown.value) return null;
  
  // Check different locations for choices
  const choices = props.fieldInfo?.options?.choices;
  
  if (!choices) {
    return null;
  }
  
  if (Array.isArray(choices)) {
    // Handle array format [{ text: 'Label', value: 'value' }]
    const found = choices.find(choice => choice.value === props.value);
    return found || null;
  }

  // Handle object format { value: { text, icon } } or { value: 'Label' }
  const choiceMap = toRecord(choices);
  if (choiceMap) {
    const choice = choiceMap[String(props.value)];
    if (!choice) {
      return null;
    }
    if (typeof choice === 'string') {
      return { text: choice, value: props.value };
    }
    return choice;
  }
  
  return null;
});

// WYSIWYG processing
// Visible text of the HTML value, parsed into an inert document (never via innerHTML of a
// live element, which would load resources and fire inline event handlers).
const plainText = computed(() => (isWysiwyg.value ? htmlToPlainText(displayValue.value) : ''));

const strippedHtml = computed(() => {
  if (!isWysiwyg.value) return displayValue.value;

  // Truncate if needed
  if (plainText.value.length > props.maxLength) {
    return plainText.value.substring(0, props.maxLength) + '...';
  }
  return plainText.value;
});

// Allow-list sanitized markup for the full-content popover (rendered with v-html)
const sanitizedHtml = computed(() => (isWysiwyg.value ? sanitizeRichTextHtml(displayValue.value) : ''));

const hasLongContent = computed(() => isWysiwyg.value && plainText.value.length > props.maxLength);

// JSON formatting
const formattedJson = computed(() => {
  if (!isJsonField.value) return '';
  try {
    return JSON.stringify(props.value, null, 2);
  } catch {
    return String(props.value);
  }
});

// Date formatting
function formatDate(value: Props['value']): string {
  if (!value) return '';
  if (typeof value !== 'string' && typeof value !== 'number') return String(value);
  
  try {
    const date = new Date(value);
    if (isNaN(date.getTime())) return String(value);
    
    // Format based on field type
    if (fieldType.value === 'date') {
      return date.toLocaleDateString();
    } else {
      return date.toLocaleString();
    }
  } catch {
    return String(value);
  }
}

// Image handling
const imageUrl = computed(() => {
  if (!props.value) return '';
  
  // Check if value is an object with file information; use the ID if available
  const file = toRecord(props.value);
  if (file?.id) {
    return `/assets/${file.id}?fit=cover&width=300&height=300&quality=80`;
  }
  
  // If it's a UUID (Directus file), construct the URL
  if (typeof props.value === 'string') {
    if (UUID_PATTERN.test(props.value)) {
      return `/assets/${props.value}?fit=cover&width=300&height=300&quality=80`;
    }
    
    // If it's already a URL
    if (props.value.startsWith('http') || props.value.startsWith('/')) {
      return props.value;
    }
  }
  
  return '';
});

const getFilename = computed(() => {
  if (!props.value) return '';
  
  // Check if value is an object with file information (Directus file object structure)
  const file = toRecord(props.value);
  if (file) {
    if (file.filename_download) {
      return String(file.filename_download);
    }
    if (file.title) {
      return String(file.title);
    }
    if (file.filename_disk) {
      return String(file.filename_disk);
    }
  }
  
  // Check if we have file metadata in field options
  const optionsFile = toRecord(props.fieldInfo?.options?.file);
  if (optionsFile?.filename_download) {
    return String(optionsFile.filename_download);
  }
  
  // If it's a string value
  if (typeof props.value === 'string') {
    // Check if it's a UUID
    if (UUID_PATTERN.test(props.value)) {
      // Return null to indicate no filename available
      return null;
    }
    
    // Remove query parameters
    const cleanUrl = props.value.split('?')[0];
    const parts = cleanUrl.split('/');
    const filename = parts[parts.length - 1] || props.value;
    
    // Decode URL encoded names
    try {
      return decodeURIComponent(filename);
    } catch {
      return filename;
    }
  }
  
  return String(props.value);
});

const imageTooltipContent = computed(() => {
  if (!imageUrl.value) return '';
  
  const filename = getFilename.value;
  
  // If no filename available (UUID), show simple tooltip
  if (!filename) {
    return 'Click to view full size';
  }
  
  // Build informative tooltip
  let tooltipLines = [`Filename: ${filename}`];
  
  // Add more metadata if available
  const metadata = toRecord(props.fieldInfo?.options?.metadata);
  if (metadata) {
    if (metadata.width && metadata.height) {
      tooltipLines.push(`Dimensions: ${metadata.width}×${metadata.height}px`);
    }
    if (metadata.filesize) {
      tooltipLines.push(`Size: ${formatFileSize(Number(metadata.filesize))}`);
    }
  }
  
  return tooltipLines.join('\n');
});

// Helper function to format file size
function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 Bytes';
  const k = 1024;
  const sizes = ['Bytes', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

// Full size image URL for modal
const fullSizeImageUrl = computed(() => {
  if (!props.value) return '';
  
  // Check if value is an object with file information
  const file = toRecord(props.value);
  if (file?.id) {
    return `/assets/${file.id}`;
  }
  
  // If it's a UUID (Directus file), construct the full size URL
  if (typeof props.value === 'string' && UUID_PATTERN.test(props.value)) {
    return `/assets/${props.value}`;
  }
  
  // For other URLs, remove any size parameters
  if (typeof props.value === 'string' && (props.value.startsWith('http') || props.value.startsWith('/'))) {
    return props.value.split('?')[0];
  }
  
  return imageUrl.value;
});

function handleImageError(event: Event) {
  const img = event.target as HTMLImageElement;
  img.src = 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="50" height="50" viewBox="0 0 24 24"%3E%3Cpath fill="%23999" d="M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z"/%3E%3C/svg%3E';
}

/**
 * Download URL of the file value: the Directus asset for a file id, an http(s) URL for a
 * URL value, otherwise null.
 */
function getDownloadUrl(): string | null {
  const value = props.value;
  const fileId = isItemObject(value) && !Array.isArray(value) ? value.id : value;
  if (typeof fileId === 'string' && UUID_PATTERN.test(fileId)) {
    return `/assets/${fileId}?download`;
  }

  if (typeof props.value === 'string' && (props.value.startsWith('http') || props.value.startsWith('/'))) {
    return resolveAllowedUrl(props.value, NAVIGATION_PROTOCOLS)?.href ?? null;
  }

  return null;
}

// Download file function
function downloadFile() {
  const downloadUrl = getDownloadUrl();
  if (!downloadUrl) return;

  // Browsers ignore the download attribute for other origins and would navigate the editor
  // away from unsaved changes, so external files open in a new tab without window.opener.
  if (!isSameOriginUrl(downloadUrl)) {
    openUrlInNewTab(downloadUrl);
    return;
  }

  // Create a temporary link and trigger download
  const link = document.createElement('a');
  link.href = downloadUrl;
  link.download = getFilename.value || 'download';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// User field helpers
function getUserDisplayName(): string {
  if (!props.value) return '';
  
  // If value is an object with user data
  const user = toRecord(props.value);
  if (user) {
    if (user.first_name || user.last_name) {
      return `${user.first_name || ''} ${user.last_name || ''}`.trim();
    }
    if (user.email) {
      return String(user.email);
    }
    if (user.name) {
      return String(user.name);
    }
  }
  
  // If it's just an ID or email
  return String(props.value);
}

function getUserInitials(): string {
  const name = getUserDisplayName();
  if (!name) return '?';
  
  // If it's an email, use first letter
  if (name.includes('@')) {
    return name.charAt(0).toUpperCase();
  }
  
  // Otherwise get initials from name
  const parts = name.split(' ').filter(Boolean);
  if (parts.length >= 2) {
    return parts[0].charAt(0).toUpperCase() + parts[parts.length - 1].charAt(0).toUpperCase();
  }
  return name.charAt(0).toUpperCase();
}

function getUserColor(): string {
  // Generate a consistent color based on the user value
  const str = getUserDisplayName();
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
  }
  
  const hue = Math.abs(hash) % 360;
  return `hsl(${hue}, 65%, 50%)`;
}

// Relation display helper
function getRelationDisplay(item: unknown): string {
  if (!item) return '';
  
  // If it's just an ID
  if (typeof item === 'string' || typeof item === 'number') {
    return `#${item}`;
  }
  
  // If it's an object, try to find a display field
  const record = toRecord(item);
  if (record) {
    // Common display fields in order of preference
    const displayFields = ['title', 'name', 'label', 'email', 'username', 'id'];
    
    for (const field of displayFields) {
      if (record[field]) {
        return String(record[field]);
      }
    }
    
    // If no common field found, use the first string field
    for (const key in record) {
      const fieldValue = record[key];
      if (typeof fieldValue === 'string' && key !== 'id') {
        return fieldValue;
      }
    }
    
    // Fallback to ID
    if (record.id) {
      return `#${record.id}`;
    }
  }
  
  return String(item);
}
</script>

<style scoped lang="scss">
@use '../styles/tokens' as *;

.field-display {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  min-width: 0;
}

.field-value {
  color: var(--theme--foreground);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

/* Boolean chips */
.boolean-true {
  background-color: var(--success-25);
  color: var(--success);
}

.boolean-false {
  background-color: var(--danger-25);
  color: var(--danger);
}

/* Select chip */
.select-chip {
  background-color: var(--theme--background-accent);
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.choice-icon {
  margin-right: 2px;
}

/* WYSIWYG field */
.wysiwyg-field {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  min-width: 0;
}

.wysiwyg-field .field-value {
  flex: 1;
}

.expand-button {
  opacity: 0.7;
}

.expand-button:hover {
  opacity: 1;
}

.wysiwyg-popover {
  max-width: 500px;
  max-height: 400px;
  overflow: auto;
  padding: 16px;
  background: var(--theme--background);
}

.wysiwyg-content {
  font-size: 14px;
  line-height: 1.6;
}

.wysiwyg-content :deep(p) {
  margin: 0 0 8px 0;
}

.wysiwyg-content :deep(p:last-child) {
  margin-bottom: 0;
}

/* JSON field */
.json-field {
  display: flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  min-width: 0;
}

.json-chip {
  background-color: var(--theme--background-normal);
  color: var(--theme--foreground-subdued);
  font-family: monospace;
  font-size: 10px;
}

.json-button {
  opacity: 0.7;
}

.json-button:hover {
  opacity: 1;
}

.json-popover {
  max-width: 600px;
  max-height: 400px;
  overflow: auto;
  padding: 16px;
  background: var(--theme--background);
}

.json-popover pre {
  margin: 0;
  font-family: monospace;
  font-size: 12px;
  white-space: pre-wrap;
  word-break: break-word;
}

/* Image field */
.image-field {
  display: flex;
  align-items: center;
  width: 100%;
  min-width: 0;
}

.image-preview {
  width: 100%;
  max-height: 120px;
  border-radius: 4px;
  overflow: hidden;
  border: 1px solid var(--theme--border-color);
  cursor: pointer;
  transition: all 0.2s;
  position: relative;
  background: var(--theme--background-subdued);
}

.image-preview:hover {
  border-color: var(--theme--primary);
  box-shadow: 0 0 0 2px $primary-tint-25;
}

.image-preview img {
  width: 100%;
  height: auto;
  max-height: 120px;
  object-fit: contain;
  display: block;
}

/* Image modal */
.image-modal-wrapper {
  position: relative;
  width: 100vw;
  height: 100vh;
  display: flex;
  justify-content: center;
  align-items: center;
  background: rgba(0, 0, 0, 0.9);
  cursor: pointer;
}

.full-size-image {
  max-width: 90vw;
  max-height: 90vh;
  width: auto;
  height: auto;
  object-fit: contain; /* Scale to fit while maintaining aspect ratio */
  display: block;
  cursor: default;
  box-shadow: 0 5px 30px 0 rgba(0, 0, 0, 0.3);
}

.modal-close-button {
  position: absolute;
  top: 20px;
  right: 20px;
  background: var(--theme--background) !important;
  z-index: 10;
  
  &:hover {
    background: var(--theme--background-normal) !important;
  }
}

/* File field */
.file-field {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
}

.file-field .v-button {
  flex-shrink: 0;
}

.file-name {
  margin-left: 8px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}

/* Tags field */
.tags-field {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
  width: 100%;
}

.tag-chip {
  background-color: var(--theme--background-normal);
  color: var(--theme--foreground);
}

/* Color field */
.color-field {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  width: 100%;
}

.color-preview {
  width: 20px;
  height: 20px;
  border-radius: 4px;
  border: 1px solid var(--theme--border-color);
  flex-shrink: 0;
  cursor: pointer;
  transition: all 0.2s;
}

.color-preview:hover {
  transform: scale(1.1);
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.2);
}

.color-value {
  font-family: monospace;
  font-size: 12px;
  color: var(--theme--foreground-subdued);
  animation: fadeIn 0.2s ease-in-out;
}

@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

/* Icon field */
.icon-field {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
}

.icon-preview {
  color: var(--theme--foreground);
}

/* Rating field */
.rating-field {
  display: flex;
  align-items: center;
  gap: 4px;
}

.rating-star {
  color: var(--theme--border-color);
}

.rating-star.filled {
  color: var(--warning);
}

.rating-value {
  margin-left: 8px;
  color: var(--theme--foreground-subdued);
  font-size: 12px;
}

/* Slider field */
.slider-field {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-width: 0;
}

.slider-container {
  flex: 1;
  position: relative;
  padding-top: 20px;
  max-width: 150px;
}

.slider-value-label {
  position: absolute;
  top: 0;
  left: 50%;
  transform: translateX(-50%);
  font-size: 11px;
  color: var(--theme--foreground);
  font-weight: 600;
  background: var(--theme--background);
  padding: 0 4px;
}

.slider-track {
  height: 4px;
  background-color: var(--theme--background-normal);
  border-radius: 2px;
  position: relative;
  width: 100%;
}

.slider-fill {
  height: 100%;
  background-color: var(--theme--primary);
  border-radius: 2px;
  transition: width 0.2s ease;
}

/* User field */
.user-field {
  display: flex;
  align-items: center;
  gap: 8px;
}

.user-avatar {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: white;
  font-size: 10px;
  font-weight: 600;
  flex-shrink: 0;
}

.user-name {
  color: var(--theme--foreground);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Relation field */
.relation-field {
  width: 100%;
}

.relation-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.relation-item {
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--theme--primary);
  cursor: pointer;
  transition: opacity 0.2s;
}

.relation-item:hover {
  opacity: 0.8;
}

.relation-icon {
  color: var(--theme--primary);
  flex-shrink: 0;
}

.relation-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.relation-more {
  background-color: var(--theme--background-normal);
  color: var(--theme--foreground-subdued);
  margin-top: 4px;
}

.field-value.empty {
  color: var(--theme--foreground-subdued);
}
</style>