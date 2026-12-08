/**
 * Public API for other extensions, re-exported by both entries:
 * src/shared/index.ts (`directus-extension-expandable-blocks/shared`, the supported import)
 * and src/index.ts (the interface bundle Directus loads).
 */

// Composable: the generic item selector configured through ItemSelectorConfig
export { useItemSelector } from './shared/composables/useItemSelector';
export type { ItemSelectorReturn } from './shared/composables/useItemSelector';

// Component rendered by consumers
export { default as ItemSelectorDrawer } from './components/ItemSelectorDrawer.vue';

// Types
export type {
  ItemSelectorConfig,
  TranslationInfo,
  FieldWithTranslation,
  LanguageOption,
  IDirectusApiClient,
  SearchOptions,
  CollectionMetadata
} from './shared/types';

export { DEFAULT_ITEM_SELECTOR_CONFIG } from './shared/types';
