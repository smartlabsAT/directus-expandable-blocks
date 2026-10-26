/**
 * TypeScript declarations for shared components
 * Manual definitions for consuming extensions
 */

import type { Component } from 'vue';

// Re-export types from main types
export type {
  ItemSelectorConfig,
  TranslationInfo,
  FieldWithTranslation,
  LanguageOption,
  ExpandableBlocksOptions,
  IDirectusApiClient,
  SearchOptions,
  CollectionMetadata
} from './types';

export { DEFAULT_ITEM_SELECTOR_CONFIG } from './types';

// Composable types
export interface ItemSelectorReturn {
  // Configuration
  config: ItemSelectorConfig;
  
  // State
  isOpen: import('vue').Ref<boolean>;
  selectedCollection: import('vue').Ref<string | null>;
  selectedCollectionName: import('vue').Ref<string | null>;
  selectedCollectionIcon: import('vue').Ref<string | null>;
  searchQuery: import('vue').Ref<string>;
  availableItems: import('vue').Ref<any[]>;
  loading: import('vue').Ref<boolean>;
  loadingDetails: import('vue').Ref<boolean>;
  availableFields: import('vue').Ref<FieldWithTranslation[]>;
  itemRelations: import('vue').Ref<Record<string, any[]>>;
  loadingRelations: import('vue').Ref<boolean>;
  apiError: import('vue').Ref<string | null>;
  
  // Translation state
  translationInfo: import('vue').Ref<TranslationInfo | null>;
  selectedLanguage: import('vue').Ref<string>;
  availableLanguages: import('vue').Ref<LanguageOption[]>;

  // Pagination
  currentPage: import('vue').Ref<number>;
  itemsPerPage: import('vue').Ref<number>;
  totalItems: import('vue').Ref<number>;
  
  // Sorting
  sortField: import('vue').Ref<string | null>;
  sortDirection: import('vue').Ref<'asc' | 'desc'>;

  // Methods
  open: (collection: string, userPrefs?: any) => Promise<void>;
  close: () => void;
  loadItems: () => Promise<void>;
  handleSearch: (query: string) => void;
  handlePageChange: (page: number) => void;
  getTranslatedFieldValue: (item: any, field: string, language?: string) => string;
  isFieldTranslatable: (field: string) => boolean;
  updateSort: (field: string | null, direction: 'asc' | 'desc') => void;
  updateItemsPerPage: (value: number) => void;
}

// Composable function type
export declare function useItemSelector(
  api: any,
  allowedCollections?: string[],
  config?: ItemSelectorConfig
): ItemSelectorReturn;

// Component types
export declare const ItemSelectorDrawer: Component;

// Version
export declare const SHARED_VERSION: string;