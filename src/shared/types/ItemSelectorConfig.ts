import type { IDirectusApiClient } from '../../services/api-client.types';

/**
 * Configuration interface for ItemSelector components
 * Allows consuming extensions to customize behavior
 */
export interface ItemSelectorConfig {
  /**
   * Logger prefix for debugging messages
   * @default '[ItemSelector]'
   */
  loggerPrefix?: string;
  
  /**
   * Custom API client for data operations
   * If not provided, will use the default Directus API
   */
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
  
  /**
   * Default items per page for pagination
   * @default 100
   */
  defaultItemsPerPage?: number;
  
  /**
   * Default language for translations
   * @default 'en-US'
   */
  defaultLanguage?: string;
  
  /**
   * @deprecated Has no effect; the composable never reads it.
   */
  fieldMappings?: Record<string, string>;
  
  /**
   * Custom collection icons mapping
   * Allows overriding default collection icons
   */
  collectionIcons?: Record<string, string>;
  
  /**
   * @deprecated Has no effect. Debug logging is switched on globally with
   * `localStorage.setItem('EXPANDABLE_BLOCKS_DEBUG', 'true')` and a page reload.
   */
  debug?: boolean;
}

/**
 * Default configuration for ItemSelector
 */
export const DEFAULT_ITEM_SELECTOR_CONFIG: Required<ItemSelectorConfig> = {
  loggerPrefix: '[ItemSelector]',
  apiClient: null as any, // Will be set at runtime
  allowLink: true,
  allowDuplicate: true,
  defaultItemsPerPage: 100,
  defaultLanguage: 'en-US',
  fieldMappings: {},
  collectionIcons: {},
  debug: false
};