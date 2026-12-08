/**
 * Public type declarations of `directus-extension-expandable-blocks/shared`.
 *
 * Written by hand and shipped as dist/shared/index.d.ts (copied by build-types.js), so this
 * file must stay self-contained: no relative imports. `pnpm type-check` verifies every
 * declaration against the real exports in test/types/shared-api.check.ts - when an export
 * changes, update this file and the check together.
 */

import type { Component, Ref } from 'vue';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/** Configuration of useItemSelector; omitted options fall back to DEFAULT_ITEM_SELECTOR_CONFIG. */
export interface ItemSelectorConfig {
  /** Scope shown in debug log messages. @default '[ItemSelector]' */
  loggerPrefix?: string;
  /** Custom API client for all data operations. Defaults to a client around `api`. */
  apiClient?: IDirectusApiClient;
  /**
   * @deprecated Has no effect; the composable never reads it. Control the link action
   * with the `allow-link` prop of ItemSelectorDrawer.
   */
  allowLink?: boolean;
  /**
   * @deprecated Has no effect; the composable never reads it. Control the duplicate action
   * with the `allow-duplicate` prop of ItemSelectorDrawer.
   */
  allowDuplicate?: boolean;
  /** Initial page size of the item list. @default 100 */
  defaultItemsPerPage?: number;
  /** Language used for translated fields until the user picks another one. @default 'en-US' */
  defaultLanguage?: string;
  /** @deprecated Has no effect; the composable never reads it. */
  fieldMappings?: Record<string, string>;
  /** Icon per collection name, overriding the collection's own icon. */
  collectionIcons?: Record<string, string>;
  /**
   * @deprecated Has no effect. Debug logging is switched on globally with
   * `localStorage.setItem('EXPANDABLE_BLOCKS_DEBUG', 'true')` and a page reload.
   */
  debug?: boolean;
}

/** Defaults merged under every config passed to useItemSelector. */
export declare const DEFAULT_ITEM_SELECTOR_CONFIG: Required<ItemSelectorConfig>;

// ---------------------------------------------------------------------------
// Translations and fields
// ---------------------------------------------------------------------------

/** A translatable field of a collection. */
export interface TranslationField {
  field: string;
  type: string;
  name: string;
  translatable: boolean;
  translationMethod?: 'combined' | 'table';
  isContentField?: boolean;
  coversFields?: string[];
}

/** Translation setup of the selected collection. */
export interface TranslationInfo {
  hasTranslations: boolean;
  translationType: 'combined' | 'table' | 'none';
  translationTable?: string;
  translationsCollection?: string;
  linkField?: string;
  languageField?: string;
  translationFields: TranslationField[] | string[];
  isCombinedTranslation?: boolean;
  message?: string;
  availableLanguages?: LanguageOption[];
}

/** A field of the selected collection as shown in the item table. */
export interface FieldWithTranslation {
  field: string;
  name?: string;
  display_name?: string;
  type: string;
  interface?: string;
  translatable?: boolean;
  translation_type?: 'combined' | 'table' | 'none';
  display_priority?: number;
  required?: boolean;
  readonly?: boolean;
  hidden?: boolean;
  searchable?: boolean;
  weight?: number;
  display?: string;
  options?: any;
}

/** A language the user can switch the item table to. */
export interface LanguageOption {
  code: string;
  name: string;
  icon?: string;
}

// ---------------------------------------------------------------------------
// API client (only needed to pass a custom `apiClient`)
// ---------------------------------------------------------------------------

/** Response shape of the Directus app's `useApi()` instance. */
export interface ApiResponse<T = any> {
  data: T;
  status: number;
  statusText: string;
  headers?: Record<string, any>;
}

/** The subset of the Directus app's `useApi()` instance the client uses. */
export interface DirectusApiInstance {
  get<T = any>(url: string, config?: any): Promise<ApiResponse<T>>;
  post<T = any>(url: string, data?: any, config?: any): Promise<ApiResponse<T>>;
  patch<T = any>(url: string, data?: any, config?: any): Promise<ApiResponse<T>>;
  delete<T = any>(url: string, config?: any): Promise<ApiResponse<T>>;
  request<T = any>(config: any): Promise<ApiResponse<T>>;
}

/** Query options of IDirectusApiClient.searchItems. */
export interface SearchOptions {
  search?: string;
  filter?: Record<string, any>;
  limit?: number;
  offset?: number;
  page?: number;
  sort?: string | string[];
  fields?: string[];
  deep?: Record<string, any>;
}

/** Result of IDirectusApiClient.searchItems. */
export interface SearchResult<T = any> {
  data: T[];
  meta?: {
    filter_count?: number;
    total_count?: number;
  };
}

/** Field definition as returned by the Directus fields endpoint. */
export interface FieldInfo {
  field: string;
  type: string;
  schema?: {
    data_type: string;
    is_nullable: boolean;
    is_primary_key: boolean;
    has_auto_increment: boolean;
    default_value?: any;
  };
  meta?: {
    id: number;
    collection: string;
    field: string;
    special?: string[];
    interface?: string;
    display?: string;
    options?: any;
    display_options?: any;
    translations?: any[];
    required?: boolean;
    hidden?: boolean;
    sort?: number;
    width?: string;
    group?: number;
    note?: string;
  };
}

/** Relation definition as returned by the Directus relations endpoint. */
export interface RelationInfo {
  collection: string;
  field: string;
  related_collection: string | null;
  schema?: {
    constraint_name?: string;
    table: string;
    column: string;
    foreign_key_table?: string;
    foreign_key_column?: string;
  };
  meta?: {
    id: number;
    many_collection: string;
    many_field: string;
    one_collection?: string;
    one_field?: string;
    one_collection_field?: string;
    one_allowed_collections?: string[];
    junction_field?: string;
    sort_field?: string;
    one_deselect_action?: string;
  };
}

/** Translation setup as detected by the API client (differs from TranslationInfo). */
export interface CollectionTranslations {
  translationsCollection: string;
  languageField: string;
  translatableFields: string[];
  languageCodeField: string;
}

/** Collection metadata as returned by IDirectusApiClient.getCollectionMetadata. */
export interface CollectionMetadata {
  collection: string;
  fields: FieldInfo[];
  relations: RelationInfo[];
  primaryKeyField?: string;
  displayTemplate?: string;
  translations?: CollectionTranslations;
}

/** Usage of an item, read through the relations of the data model (null from getItemUsage: not verified). */
export interface ItemUsageResult {
  locations?: any[];
  total_count?: number;
  can_delete?: boolean;
  usage_locations?: any[];
  usage_summary?: any;
}

/** Result of IDirectusApiClient.checkPermissions. */
export interface PermissionResult {
  collection: string;
  action: 'create' | 'read' | 'update' | 'delete';
  allowed: boolean;
  fields?: string[];
}

/** Features available on the connected Directus instance. */
export interface FeatureSet {
  basicCRUD: boolean;
  search: boolean;
  filtering: boolean;
  sorting: boolean;
  pagination: boolean;
  /**
   * Where items are used. Since 1.4.0 read natively through the Directus relations - available with the native
   * API, independent of the expandable-blocks-api extension (likewise usageTracking, deleteProtection and
   * usageSummary). For a user without admin access the usage found is never reported as complete.
   */
  relationChecking: boolean;
  /** Usage of items across collections (native, see relationChecking) */
  usageTracking: boolean;
  /** Acknowledging other usages before a permanent delete (native, see relationChecking) */
  deleteProtection: boolean;
  /** Requires the expandable-blocks-api extension */
  cascadeDelete: boolean;
  /** Usage counts (native, see relationChecking) */
  usageSummary: boolean;
  /** The expandable-blocks-api extension answers (item details); not needed for usage */
  hasCustomApi: boolean;
  hasNativeApi: boolean;
}

/** Data access used by useItemSelector; implement it to pass a custom `apiClient`. */
export interface IDirectusApiClient {
  searchItems<T = any>(collection: string, options?: SearchOptions): Promise<SearchResult<T>>;
  loadItemsWithRelations<T = any>(collection: string, ids: (string | number)[], fields?: string[], primaryKeyField?: string): Promise<T[]>;
  loadItemWithRelations<T = any>(collection: string, id: string | number, fields?: string[]): Promise<T>;
  getCollectionMetadata(collection: string): Promise<CollectionMetadata>;
  getFieldsInfo(collection: string): Promise<FieldInfo[]>;
  getRelationsInfo(collection: string): Promise<RelationInfo[]>;
  checkPermissions(collection: string, action: 'create' | 'read' | 'update' | 'delete'): Promise<PermissionResult>;
  getItemUsage(collection: string, id: string | number): Promise<ItemUsageResult | null>;
  getApi(): DirectusApiInstance;
  getAvailableFeatures(): Promise<FeatureSet>;
  isFeatureAvailable(feature: keyof FeatureSet): Promise<boolean>;
  createItem<T = any>(collection: string, data: Partial<T>): Promise<T>;
  updateItem<T = any>(collection: string, id: string | number, data: Partial<T>): Promise<T>;
  deleteItem(collection: string, id: string | number): Promise<void>;
  getCurrentUser<T = any>(): Promise<T>;
  getPresets(filter?: Record<string, any>): Promise<any[]>;
  createPreset(data: any): Promise<any>;
  updatePreset(id: string | number, data: any): Promise<any>;
}

// ---------------------------------------------------------------------------
// Composable and component
// ---------------------------------------------------------------------------

/** State and methods returned by useItemSelector. */
export interface ItemSelectorReturn {
  /** The effective configuration (your config merged over the defaults). */
  config: Required<ItemSelectorConfig>;

  isOpen: Ref<boolean>;
  selectedCollection: Ref<string | null>;
  selectedCollectionName: Ref<string | null>;
  selectedCollectionIcon: Ref<string | null>;
  searchQuery: Ref<string>;
  availableItems: Ref<any[]>;
  loading: Ref<boolean>;
  loadingDetails: Ref<boolean>;
  availableFields: Ref<FieldWithTranslation[]>;
  /**
   * Usage of the listed items, keyed by primary key. The object has no prototype (Object.create(null)), so a
   * key such as "constructor" or "__proto__" is an entry of its own: read entries by key or with
   * Object.prototype.hasOwnProperty.call(map, key), never with map.hasOwnProperty(key) or other inherited
   * methods.
   */
  itemRelations: Ref<Record<string, any[]>>;
  loadingRelations: Ref<boolean>;
  apiError: Ref<string | null>;

  translationInfo: Ref<TranslationInfo | null>;
  selectedLanguage: Ref<string>;
  availableLanguages: Ref<LanguageOption[]>;

  currentPage: Ref<number>;
  itemsPerPage: Ref<number>;
  totalItems: Ref<number>;

  sortField: Ref<string | null>;
  sortDirection: Ref<'asc' | 'desc'>;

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

/**
 * Item selector state for ItemSelectorDrawer.
 *
 * @param api The Directus app's `useApi()` instance.
 * @param allowedCollections Currently unused; the collection is chosen per `open(collection)` call.
 * @param config Optional configuration, merged over DEFAULT_ITEM_SELECTOR_CONFIG.
 */
export declare function useItemSelector(
  api: any,
  allowedCollections?: string[],
  config?: ItemSelectorConfig
): ItemSelectorReturn;

/**
 * Drawer listing the items of a collection for linking or duplicating. Its props are not
 * type-checked through this declaration (typed as a generic Vue component).
 */
export declare const ItemSelectorDrawer: Component;

/** Version of the package the shared bundle was built from. */
export declare const SHARED_VERSION: string;
