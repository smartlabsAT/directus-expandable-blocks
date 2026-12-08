# Shared ItemSelector Components

This document describes how to use the shared ItemSelector API from the `directus-extension-expandable-blocks` package in other Directus extensions.

## Overview

The `expandable-blocks` extension provides a reusable item selector - a composable plus a drawer component - that other extensions like LayoutBlocks can use. This allows for consistent UX and avoids code duplication.

`directus-extension-expandable-blocks/shared` is a bundle of its own. It contains the item selector and the styles of the components it renders, but not the Expandable Blocks interface or its stylesheet, so importing it neither registers a second interface nor injects the interface styles a second time.

## Installation

Add the expandable-blocks package as a dependency of your extension. The Directus extensions SDK bundles the shared entry into your extension:

```json
{
  "dependencies": {
    "directus-extension-expandable-blocks": "^1.4.0"
  }
}
```

1.4.0 is the first version with a standalone shared bundle and complete type declarations. Earlier versions re-exported the whole interface bundle, including its global stylesheet.

## Basic Usage

### 1. Import Components and Composables

```typescript
import {
  useItemSelector,
  ItemSelectorDrawer,
  type ItemSelectorConfig
} from 'directus-extension-expandable-blocks/shared';
```

### 2. Configure the ItemSelector

```typescript
import { useApi } from '@directus/extensions-sdk';

const api = useApi();

const itemSelector = useItemSelector(api, [], {
  loggerPrefix: '[MyExtension]',
  defaultItemsPerPage: 50,
  defaultLanguage: 'en-US',
  collectionIcons: {
    'pages': 'description',
    'articles': 'article'
  }
});
```

### 3. Use the ItemSelectorDrawer Component

Whether items can be linked or duplicated is decided by the drawer's `allow-link` and `allow-duplicate` props (both default to `true`).

```vue
<template>
  <div>
    <!-- Your extension UI -->
    <v-button @click="openSelector">Select Items</v-button>

    <!-- ItemSelector Drawer -->
    <ItemSelectorDrawer
      :open="itemSelector.isOpen.value"
      :collection="itemSelector.selectedCollection.value"
      :collection-name="itemSelector.selectedCollectionName.value ?? undefined"
      :collection-icon="itemSelector.selectedCollectionIcon.value ?? undefined"
      :items="itemSelector.availableItems.value"
      :loading="itemSelector.loading.value"
      :loading-details="itemSelector.loadingDetails.value"
      :current-page="itemSelector.currentPage.value"
      :items-per-page="itemSelector.itemsPerPage.value"
      :total-items="itemSelector.totalItems.value"
      :available-fields="itemSelector.availableFields.value"
      :item-relations="itemSelector.itemRelations.value"
      :api-error="itemSelector.apiError.value"
      :translation-info="itemSelector.translationInfo.value"
      :selected-language="itemSelector.selectedLanguage.value"
      :available-languages="itemSelector.availableLanguages.value"
      :get-translated-field-value="itemSelector.getTranslatedFieldValue"
      :is-field-translatable="itemSelector.isFieldTranslatable"
      :allow-link="true"
      :allow-duplicate="false"
      :sort-field="itemSelector.sortField.value"
      :sort-direction="itemSelector.sortDirection.value"
      @close="itemSelector.close"
      @confirm="handleItemsSelected"
      @confirm-copy="handleItemsDuplicated"
      @search="itemSelector.handleSearch"
      @update:current-page="itemSelector.handlePageChange"
      @update:selected-language="updateLanguage"
      @update:sort="itemSelector.updateSort"
      @update:items-per-page="itemSelector.updateItemsPerPage"
    />
  </div>
</template>

<script setup lang="ts">
import { useApi } from '@directus/extensions-sdk';
import { useItemSelector, ItemSelectorDrawer } from 'directus-extension-expandable-blocks/shared';

const api = useApi();
const itemSelector = useItemSelector(api, [], { loggerPrefix: '[MyExtension]' });

function openSelector() {
  itemSelector.open('pages');
}

function handleItemsSelected(items: any[]) {
  console.log('Selected items:', items);
  itemSelector.close();
}

function handleItemsDuplicated(items: any[]) {
  console.log('Duplicated items:', items);
  itemSelector.close();
}

function updateLanguage(language: string) {
  itemSelector.selectedLanguage.value = language;
}
</script>
```

`itemSelector.itemRelations.value` (the usage of the listed items by primary key) is an object without a
prototype (`Object.create(null)`), so keys such as `constructor` or `__proto__` are entries of their own. Pass it
to the drawer as shown, or read entries by key or with `Object.prototype.hasOwnProperty.call(map, key)` - it has no
`hasOwnProperty`, `toString` or other inherited methods.

## Configuration Options

### ItemSelectorConfig

All options are optional; omitted ones fall back to `DEFAULT_ITEM_SELECTOR_CONFIG`.

| Option | Type | Default | Effect |
|--------|------|---------|--------|
| `loggerPrefix` | `string` | `'[ItemSelector]'` | Scope shown in debug log messages |
| `apiClient` | `IDirectusApiClient` | client around `api` | Custom data access (see below) |
| `defaultItemsPerPage` | `number` | `100` | Initial page size of the item list |
| `defaultLanguage` | `string` | `'en-US'` | Language of translated fields until the user picks another one |
| `collectionIcons` | `Record<string, string>` | `{}` | Icon per collection, overrides the collection's own icon |

Deprecated options - accepted for compatibility, but they have no effect:

| Option | Use instead |
|--------|-------------|
| `allowLink` | `allow-link` prop of `ItemSelectorDrawer` |
| `allowDuplicate` | `allow-duplicate` prop of `ItemSelectorDrawer` |
| `fieldMappings` | - |
| `debug` | see [Logging and Debugging](#logging-and-debugging) |

## Available Components

- `ItemSelectorDrawer` - Main selector drawer component

Search, the item table, field display, column settings, usage info and inline editing are
built into the drawer. They are not exported individually.

## Available Composables

### useItemSelector

The main composable that provides all ItemSelector functionality:

```typescript
const itemSelector = useItemSelector(api, [], config);

// Access reactive state
itemSelector.isOpen.value
itemSelector.selectedCollection.value
itemSelector.availableItems.value
itemSelector.loading.value

// Call methods
itemSelector.open('collection_name')
itemSelector.close()
itemSelector.handleSearch('search query')
```

The second parameter (`allowedCollections`) is currently unused and only kept for compatibility; the collection is chosen per `open(collection)` call.

## Advanced Usage Examples

### 1. Custom API Client

The built-in client is not exported. To replace it, pass your own implementation of the `IDirectusApiClient` interface:

```typescript
import { useItemSelector, type IDirectusApiClient } from 'directus-extension-expandable-blocks/shared';

// Your implementation of every IDirectusApiClient method
const apiClient: IDirectusApiClient = createMyApiClient(api);

const itemSelector = useItemSelector(api, [], {
  apiClient,
  loggerPrefix: '[CustomExtension]'
});
```

### 2. Multi-language Support

```typescript
const itemSelector = useItemSelector(api, [], {
  defaultLanguage: 'de-DE',
  loggerPrefix: '[MultiLangExtension]'
});

// Language will be automatically detected from available languages
// or you can set it manually
itemSelector.selectedLanguage.value = 'fr-FR';
```

### 3. Custom Collection Icons

```typescript
const itemSelector = useItemSelector(api, [], {
  collectionIcons: {
    'blog_posts': 'article',
    'products': 'inventory',
    'categories': 'folder'
  }
});
```

## Event Handling

The ItemSelectorDrawer emits several events:

```typescript
// Required events
@close - Drawer close request
@confirm - Items selected for linking (receives array of items; every selected item, also those selected on another page or before a search)
@confirm-copy - Items selected for duplication (receives array of items, like @confirm)

// Optional events
@search - Search query changed
@update:current-page - Page changed
@update:selected-language - Language changed
@update:sort - Sorting changed
@update:items-per-page - Items per page changed
@item-saved - An item was saved in the drawer's edit drawer (receives { collection, key }); e.g. check its permissions again
```

## Logging and Debugging

Debug logging is switched on per browser, not per extension. Run this in the browser console of the Directus app and reload the page:

```javascript
localStorage.setItem('EXPANDABLE_BLOCKS_DEBUG', 'true');
```

Messages are prefixed with `[ExpandableBlocks]` and carry your `loggerPrefix` as scope. Remove the key (`localStorage.removeItem('EXPANDABLE_BLOCKS_DEBUG')`) and reload to switch logging off again. The same switch controls the logging of the Expandable Blocks interface.

## TypeScript Support

The package ships type declarations for the shared entry (`dist/shared/index.d.ts`). `useItemSelector`, its configuration and return value, `DEFAULT_ITEM_SELECTOR_CONFIG`, `IDirectusApiClient` and the field and translation types are fully typed. `ItemSelectorDrawer` is declared as a generic Vue `Component`, so its props and events are not type-checked.

```typescript
import type {
  ItemSelectorConfig,
  ItemSelectorReturn,
  TranslationInfo,
  FieldWithTranslation,
  LanguageOption,
  IDirectusApiClient
} from 'directus-extension-expandable-blocks/shared';
```

The declarations resolve with `moduleResolution` `bundler`, `node16`/`nodenext` (via `exports`) and `node` (via `typesVersions`).

## Backward Compatibility

The original `expandable-blocks` interface continues to work unchanged; it uses the same composable internally with its own configuration.

Since 1.4.0 the shared `useItemSelector` is the generic composable configured through `ItemSelectorConfig` (default `loggerPrefix` `'[ItemSelector]'`). Calls that pass `ItemSelectorConfig` options behave as before.

## Version Compatibility

- `expandable-blocks` 1.4.0+: standalone shared bundle with type declarations
- Directus 11.x or 12.x
- Vue 3.5 (provided by the Directus app)

## Troubleshooting

### Common Issues

1. **Import errors**: Make sure `directus-extension-expandable-blocks` is installed as a dependency
2. **Type errors**: Make sure you are on 1.4.0 or later; earlier versions shipped incomplete declarations
3. **Build errors**: Ensure your build system can handle the shared component dependencies
4. **Runtime errors**: Enable debug logging (see [Logging and Debugging](#logging-and-debugging)) to see detailed error information

### Getting Help

- Check the GitHub issues: https://github.com/smartlabsAT/directus-expandable-blocks/issues
- Review the main extension documentation
- Enable debug logging for detailed error information

## Examples Repository

For complete working examples of consuming extensions, see:
- [Example LayoutBlocks Extension] (coming soon)
- [Example ContentBuilder Extension] (coming soon)

## Contributing

If you find issues with the shared components or want to suggest improvements, please:
1. Open an issue on GitHub
2. Submit a pull request with your changes
3. Update the documentation for new features

## License

The shared components inherit the same MIT license as the main expandable-blocks extension.
