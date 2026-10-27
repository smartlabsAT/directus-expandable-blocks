<template>
  <div class="search-container">
    <!-- Simple Search Input (Default) -->
    <SimpleSearchInput
        v-if="!useTagSearch"
        ref="simpleSearchInputRef"
        class="search-input"
        :model-value="searchQuery"
        :loading="loading"
        :show-help="showHelp"
        :available-fields="availableFields"
        :total-items="totalItems"
        placeholder="Search items..."
        @update:model-value="handleSearchUpdate"
        @toggle-help="$emit('update:show-help', !showHelp)"
    />
    
    <!-- Tag Search Input (Alpha) -->
    <SearchTagInput
        v-else
        ref="searchTagInputRef"
        class="search-input"
        :model-value="searchQuery"
        :loading="loading"
        :show-help="showHelp"
        :available-fields="availableFields"
        :total-items="totalItems"
        placeholder="Search items..."
        @update:model-value="handleSearchUpdate"
        @toggle-help="$emit('update:show-help', !showHelp)"
    />

    <!-- Collapsible Search Help -->
    <transition name="expand">
      <div v-if="showHelp" class="search-help-panel">
        <!-- Tag Search Toggle -->
        <div class="search-mode-toggle">
          <div class="toggle-wrapper">
            <span class="toggle-label">
              Advanced Tag Search
              <v-chip 
                size="x-small" 
                :color="useTagSearch ? 'danger' : 'grey'"
                class="alpha-badge"
                clickable
                @click="useTagSearch = !useTagSearch"
              >
                ALPHA
              </v-chip>
            </span>
            <v-icon
                name="info"
                x-small
                v-tooltip="'Experimental feature: Advanced search with visual tags. May contain bugs.'"
            />
          </div>
        </div>
        
        <div class="search-help-content">
          <!-- Available Fields Section -->
          <div class="search-help-section" v-if="nonTranslatableFields.length > 0 || translationInfo?.translationFields?.length > 0">
            <h4>Available Fields</h4>
            <div class="field-chips">
              <!-- Non-translatable fields -->
              <v-chip
                  v-for="field in nonTranslatableFields"
                  :key="field.field"
                  x-small
                  label
                  clickable
                  class="field-chip"
                  @click="addFieldToSearch(field.field)"
              >
                <v-icon name="text_fields" x-small />
                {{ field.field }}
                <span class="field-type">{{ field.type }}</span>
              </v-chip>
              
              <!-- Translatable fields (shown with translation icon) -->
              <v-chip
                  v-for="field in translationInfo?.translationFields || []"
                  :key="`translations.${field.field}`"
                  x-small
                  label
                  clickable
                  class="field-chip translation-field-chip"
                  @click="addFieldToSearch(`translations.${field.field}`)"
              >
                <v-icon name="translate" x-small />
                {{ field.field }}
                <span class="field-type">{{ field.type }}</span>
              </v-chip>
            </div>
          </div>

          <!-- Search Operators Section -->
          <div class="search-help-section">
            <h4>Search Operators</h4>
            <div class="operators-grid">
              <div 
                  v-for="(op, index) in searchOperators" 
                  :key="index"
                  class="operator-item"
                  @click="addOperatorToSearch(op.symbol)"
              >
                <v-button x-small secondary class="operator-button">
                  {{ op.symbol }}
                </v-button>
                <div class="operator-info">
                  <div class="operator-name">{{ op.name }}</div>
                  <div class="operator-example">{{ op.example }}</div>
                </div>
              </div>
            </div>
          </div>

          <!-- Logical Operators Section -->
          <div class="search-help-section">
            <h4>Logical Operators</h4>
            <div class="logical-operators-grid">
              <button
                  type="button"
                  class="logical-operator-button and-button"
                  :class="{ active: searchTagInputRef?.defaultLogicalOp?.value === 'AND' }"
                  @click="addLogicalOperator('AND')"
              >
                AND
              </button>
              <button
                  type="button"
                  class="logical-operator-button or-button"
                  :class="{ active: searchTagInputRef?.defaultLogicalOp?.value === 'OR' }"
                  @click="addLogicalOperator('OR')"
              >
                OR
              </button>
            </div>
            <!-- <div class="logical-examples">
              <p>Combine multiple search criteria:</p>
              <ul>
                <li><code>title=Book AND status=published</code></li>
                <li><code>category=tech OR category=news</code></li>
                <li>Press <strong>Enter</strong> after a search to create a tag</li>
                <li>Click AND/OR before adding tags to set default combination</li>
                <li>Double-click tags to edit them</li>
                <li v-if="!searchTagInputRef?.defaultLogicalOp?.value" class="info-note">
                  <v-icon name="info" x-small /> Default combination is AND
                </li>
              </ul>
            </div> -->
          </div>

          <!-- <div class="search-help-tips">
            <strong>Tips:</strong> Click a field to start searching • Click an operator to add it • Use AND/OR to combine criteria
          </div> -->
        </div>
      </div>
    </transition>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, type ComponentPublicInstance } from 'vue';
import SearchTagInput from './SearchTagInput.vue';
import SimpleSearchInput from './SimpleSearchInput.vue';

interface FieldInfo {
  field: string;
  name?: string;
  type: string;
  interface?: string;
  display?: string;
  options?: Record<string, unknown>;
}

interface Props {
  searchQuery: string;
  loading?: boolean;
  showHelp?: boolean;
  availableFields?: FieldInfo[];
  translationInfo?: {
    hasTranslations: boolean;
    translationFields: Array<{ field: string; name?: string; }>;
    translationLanguages?: string[];
  };
  totalItems?: number | null;
}

const props = withDefaults(defineProps<Props>(), {
  loading: false,
  showHelp: false,
  availableFields: () => []
});

const emit = defineEmits<{
  'update:search-query': [value: string];
  'update:show-help': [value: boolean];
  'search': [query: string];
}>();

// Computed: Filter out fields that are translatable (they should only appear in translation section)
const nonTranslatableFields = computed(() => {
  if (!props.translationInfo?.translationFields) {
    return props.availableFields;
  }
  
  const translatableFieldNames = props.translationInfo.translationFields.map(tf => tf.field);
  return props.availableFields.filter(field => !translatableFieldNames.includes(field.field));
});

// Refs
const searchTagInputRef = ref<ComponentPublicInstance>();
const simpleSearchInputRef = ref<ComponentPublicInstance>();

// Toggle state for tag search
const useTagSearch = ref(false);

// Search operators configuration
const searchOperators = [
  { symbol: '=', name: 'Exact match', example: 'status=published' },
  { symbol: '~', name: 'Contains', example: 'title~product' },
  { symbol: '!~', name: 'Not contains', example: 'title!~draft' },
  { symbol: '!=', name: 'Not equals', example: 'status!=archived' },
  { symbol: '>', name: 'Greater than', example: 'sort>10' },
  { symbol: '<', name: 'Less than', example: 'price<100' },
  { symbol: '>=', name: 'Greater or equal', example: 'quantity>=5' },
  { symbol: '<=', name: 'Less or equal', example: 'stock<=20' },
  { symbol: '^', name: 'Starts with', example: 'name^John' },
  { symbol: '$', name: 'Ends with', example: 'email$@gmail.com' },
  // { symbol: '=%', name: 'Contains (alt)', example: 'name=%john%' },
  // { symbol: 'empty', name: 'Is empty', example: 'description=empty' },
  // { symbol: '!empty', name: 'Not empty', example: 'image!empty' },
  // { symbol: 'null', name: 'Is null', example: 'deleted_at=null' },
  // { symbol: '!null', name: 'Not null', example: 'image!null' }
];

// Methods
function handleSearchUpdate(value: string) {
  emit('update:search-query', value);
  emit('search', value);
}

function addFieldToSearch(field: string) {
  if (useTagSearch.value) {
    const searchInput = searchTagInputRef.value as { addFieldToSearch?: (field: string) => void };
    searchInput?.addFieldToSearch?.(field);
  } else {
    (simpleSearchInputRef.value as any)?.addFieldToSearch(field);
  }
}

function addOperatorToSearch(operator: string) {
  if (useTagSearch.value) {
    (searchTagInputRef.value as any)?.addOperatorToSearch(operator);
  } else {
    (simpleSearchInputRef.value as any)?.addOperatorToSearch(operator);
  }
}

function addLogicalOperator(op: 'AND' | 'OR') {
  if (useTagSearch.value) {
    (searchTagInputRef.value as any)?.addLogicalOperator(op);
  } else {
    (simpleSearchInputRef.value as any)?.addLogicalOperator(op);
  }
}
</script>

<style scoped lang="scss">
@use '../styles/tokens' as *;

/*
 * Values of the former global `.drawer-collection-body ...` rules are merged into the
 * rules below (they won the cascade before the move, see the CSS spec mapping table).
 */
.search-container {
  padding: 16px 0;
  background-color: var(--theme--background);
  border-bottom: 1px solid var(--theme--border-color-subdued);
}

.search-input {
  width: 100%;
}

/* Search Help Panel */
.expand-enter-active,
.expand-leave-active {
  transition: all 0.3s ease;
  overflow: hidden;
}

.expand-enter-from,
.expand-leave-to {
  max-height: 0;
  opacity: 0;
}

.expand-enter-to,
.expand-leave-from {
  max-height: 600px;
  opacity: 1;
}

.search-help-panel {
  margin-top: 12px;
  background: var(--theme--background-subdued);
  border-radius: var(--theme--border-radius);
  border: 1px solid var(--theme--border-subdued);
  overflow: hidden;
}

/* Search Mode Toggle */
.search-mode-toggle {
  padding: 12px 16px;
  background-color: var(--theme--background);
  border-bottom: 1px solid var(--theme--border-color-subdued);
  
  .toggle-wrapper {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
    
    .toggle-label {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 13px;
      font-weight: 500;
      color: var(--theme--foreground);
      
      .alpha-badge {
        margin-left: 4px;
        font-size: 10px;
        font-weight: 700;
        padding: 0 6px;
        height: 16px;
        cursor: pointer;
        transition: all 0.2s ease;
        
        &:hover {
          transform: scale(1.1);
          box-shadow: 0 2px 4px rgba(0, 0, 0, 0.2);
        }
      }
    }
    
    .v-icon {
      color: var(--theme--foreground-subdued);
      cursor: help;
      
      &:hover {
        color: var(--theme--foreground);
      }
    }
  }
}

.search-help-content {
  display: flex;
  flex-direction: column;
  gap: 20px;
  padding: 16px;
}

.search-help-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.search-help-section:not(:last-child) {
  margin-bottom: $spacing-lg;
}

.search-help-section h4 {
  margin: 0 0 12px 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--theme--foreground-subdued);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

/* Field Chips */
.field-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.field-chip {
  background: var(--theme--background);
  border: 1px solid var(--theme--border-color);
  cursor: pointer;
  transition: all 0.2s ease;
}

.field-chip:hover {
  background: var(--theme--primary-background);
  border-color: var(--theme--primary);
  transform: translateY(-1px);
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.1);
}

.field-chip .v-icon {
  margin-right: 4px;
  color: var(--theme--primary);
}

.field-chip .field-type {
  margin-left: 4px;
  font-size: 11px;
  color: var(--theme--foreground-subdued);
  opacity: 0.7;
}

.translation-field-chip {
  background-color: var(--primary-10) !important;
  border-color: var(--primary-25) !important;
}

.translation-field-chip:hover {
  background-color: var(--primary-25) !important;
  border-color: var(--primary) !important;
}

/* Operators Grid */
.operators-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(180px, 1fr));
  gap: 8px;
}

.operator-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px;
  background: var(--theme--background);
  border: 1px solid var(--theme--border-color);
  border-radius: var(--theme--border-radius);
  cursor: pointer;
  transition: all 0.2s ease;
}

.operator-item:hover {
  background: var(--theme--primary-background);
  border-color: var(--theme--primary);
}

.operator-item .operator-button {
  min-width: 40px;
  font-family: monospace;
  font-weight: 600;
}

.operator-info {
  flex: 1;
  min-width: 0;
}

.operator-name {
  font-size: 12px;
  font-weight: 500;
  color: var(--theme--foreground);
}

.operator-example {
  font-size: 11px;
  color: var(--theme--foreground-subdued);
  font-family: monospace;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Logical Operators */
.logical-operators-grid {
  display: flex;
  gap: 8px;
  margin-bottom: 12px;
}

.logical-operator-button {
  min-width: 60px;
  padding: 4px 12px;
  font-weight: 600;
  font-size: 12px;
  border: 1px solid;
  border-radius: var(--theme--border-radius);
  cursor: pointer;
  transition: all 0.2s;
  background: none;
  text-transform: uppercase;
}

.logical-operator-button.and-button {
  background-color: var(--theme--success-background);
  color: var(--theme--success);
  border-color: var(--theme--success);
}

.logical-operator-button.and-button:hover,
.logical-operator-button.and-button.active {
  background-color: var(--theme--success);
  color: var(--white);
}

.logical-operator-button.or-button {
  background-color: var(--theme--info-background);
  color: var(--theme--info);
  border-color: var(--theme--info);
}

.logical-operator-button.or-button:hover,
.logical-operator-button.or-button.active {
  background-color: var(--theme--info);
  color: var(--white);
}

/* Out-specifies the .or-button border color above (kept as before the move) */
.logical-operator-button.or-button.active {
  border-color: var(--warning);
}

.logical-examples {
  padding: 12px;
  background: var(--theme--background);
  border-radius: var(--theme--border-radius);
  font-size: 13px;
}

.logical-examples p {
  margin: 0 0 8px 0;
  font-weight: 500;
}

.logical-examples ul {
  margin: 0;
  padding-left: 20px;
}

.logical-examples li {
  margin-bottom: 4px;
}

.logical-examples code {
  background: var(--theme--background-subdued);
  padding: 2px 6px;
  border-radius: 3px;
  font-size: 12px;
}

.info-note {
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--theme--foreground-subdued);
  font-style: italic;
}

.search-help-tips {
  padding: 8px 12px;
  background: var(--background-normal-alt);
  border-radius: var(--theme--border-radius);
  font-size: 12px;
  color: var(--theme--foreground-subdued);
  text-align: center;
}
</style>