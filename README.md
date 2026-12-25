# Directus Expandable Blocks Interface

[![npm version](https://img.shields.io/npm/v/directus-extension-expandable-blocks?style=flat-square&color=blue)](https://www.npmjs.com/package/directus-extension-expandable-blocks)
[![npm downloads](https://img.shields.io/npm/dm/directus-extension-expandable-blocks?style=flat-square)](https://www.npmjs.com/package/directus-extension-expandable-blocks)
[![GitHub release](https://img.shields.io/github/release/smartlabsAT/directus-expandable-blocks?style=flat-square)](https://github.com/smartlabsAT/directus-expandable-blocks/releases)
[![license](https://img.shields.io/npm/l/directus-extension-expandable-blocks?style=flat-square)](https://github.com/smartlabsAT/directus-expandable-blocks/blob/master/LICENSE)
[![1.5.x tested on Directus 11.11.0, 12.3.0 and 12.7.0](https://img.shields.io/badge/1.5.x%20tested%20on%20Directus-11.11.0%20%7C%2012.3.0%20%7C%2012.7.0-64f?style=flat-square&logo=directus)](https://directus.io)
[![Tests](https://img.shields.io/badge/tests-2004%20passing-success?style=flat-square)](https://github.com/smartlabsAT/directus-expandable-blocks)
[![TypeScript](https://img.shields.io/badge/TypeScript-strict-blue?style=flat-square&logo=typescript)](https://www.typescriptlang.org/)

A powerful, production-ready M2A (Many-to-Any) interface extension for Directus with inline expandable editing, advanced item selection, comprehensive permissions, and seamless integration with Directus' native save system. **Also provides reusable ItemSelector components for other extensions.**

![Directus Expandable Blocks Extension - Feature Presentation](https://raw.githubusercontent.com/wiki/smartlabsAT/directus-expandable-blocks/assets/demo.gif)

[📚 Documentation](https://github.com/smartlabsAT/directus-expandable-blocks/wiki) • 
[🐛 Report Bug](https://github.com/smartlabsAT/directus-expandable-blocks/issues/new?template=bug_report.md) • 
[✨ Request Feature](https://github.com/smartlabsAT/directus-expandable-blocks/issues/new?template=feature_request.md) • 
[📦 NPM Package](https://www.npmjs.com/package/directus-extension-expandable-blocks)

## 📖 Table of Contents

- [Why Expandable Blocks?](#-why-expandable-blocks)
- [Features](#-features)
- [Installation](#-installation)
- [Usage](#-usage)
- [Configuration](#️-configuration)
- [Shared Components](#-shared-components-for-other-extensions)
- [Testing](#-testing)
- [Development](#-development)
- [Documentation](#-documentation)
- [Contributing](#-contributing)
- [License](#-license)

## 🎯 Why Expandable Blocks?

Unlike other block editors, this extension **works directly with Directus' native form system** and provides **unique killer features**:

### 🚀 Killer Features
- 🔍 **Reference Tracking** - See where an item is used, read through every relation of your data model
- 🔗 **Link or Copy** - Choose to reference existing items or create independent copies
- ⚠️ **Usage Protection** - Never accidentally delete content that's used elsewhere

### ✅ Native Integration
- **Native Save & Stay** - Works perfectly with Directus' save options
- **Global Discard** - Integrates with Directus' "Discard Changes" button
- **Proper Dirty State** - Save button only appears when changes exist
- **No Data Loss** - All changes tracked through Directus' form state
- **Versions & Drafts** - Changes are staged in the content version or draft being edited
- **Enterprise Ready** - Production-tested with comprehensive permissions
- **Unit Tested** - Vitest suite for components, composables and utilities

## ✨ Features

### 🎨 Core Interface Features

#### **Block Management**
- 📝 **Inline Expandable Editing** - Edit content without opening separate forms
- 🎯 **Drag & Drop Sorting** - Intuitive block reordering with visual feedback
- 🆕 **Visual NEW Indicator** - See unsaved blocks at a glance
- 📊 **Status Management** - Quick status changes with color-coded indicators
- 📋 **Duplicate Blocks** - Clone existing blocks with one click
- 🗑️ **Smart Delete** - Unlink or permanently delete with confirmation
- 🔄 **Discard Changes** - Revert individual blocks to original state

#### **Item Selection & Search**
- 🔍 **Advanced Item Selector** - Select and link existing items from any collection, by the collection's own primary key (also slugs and UUIDs), with the selection kept across pages
- 🔗 **Link or Copy Mode** - Choose to reference existing items or create copies
- 📊 **Table View** - Browse items in a sortable, filterable table
- 🏷️ **Tag-Based Search** - Search with AND/OR operators and field-specific queries
- 🎯 **Smart Search** - Simple search mode with optional advanced tag search
- 🔎 **Search Highlighting** - See matching terms highlighted in results
- 📌 **Search History** - Remember and reuse previous searches
- 📈 **Result Count** - See number of matching items instantly

#### **Table Features**
- 📊 **Intelligent Columns** - Auto-sizing based on field types
- 📌 **Sticky Columns** - Keep important columns visible while scrolling
- ↕️ **Sortable Headers** - Sort by any field with 3-click cycle
- 🎨 **Field Display** - Smart rendering for all Directus field types
- 🖼️ **Image Preview** - Hover to see full images
- 📝 **WYSIWYG Support** - Automatic HTML stripping for clean display
- ⚡ **Virtual Scrolling** - Handle thousands of items efficiently

### 🌍 Advanced Features

#### **Translation Support**
- 🌐 **Multi-Language** - Full support for Directus translations
- 🔄 **Language Switching** - Change languages on the fly
- 🔍 **Translation Search** - Search across all language versions
- 🏷️ **Language Indicators** - See which fields are translatable

#### **Permissions & Security**
- 🔐 **Directus Permissions** - Respects all native permissions
- 👥 **Role-Based Control** - Configure per-role access
- 🔒 **Read-Only Mode** - Automatic for restricted items; where an update permission has an item filter, each block's item is checked like Directus does, and the block stays read-only while the check runs or when it fails
- ⚠️ **Permission Indicators** - Visual feedback for restricted actions
- 🛡️ **Security** - Built-in validation and permission checks

#### **Usage Tracking & References** 🚀
- 🔍 **Reference Detection** - See the places where an item is used, read through Directus' own Many-to-Any, Many-to-Many and Many-to-One relations - no companion extension needed
- 📍 **Cross-Collection References** - Track usage across different collections and relationships
- 🔗 **Deep Links** - Navigate directly to parent items with one click
- ⚠️ **Usage Warnings** - Get alerts before deleting items that are referenced elsewhere
- 📊 **Usage Titles** - Places are listed by the title of the item that uses them
- 🎯 **Smart Prevention** - Every other usage must be acknowledged before a permanent delete, and the usage is checked again right before deleting. Items that reference the block through a Many-to-One with a reverse field on the block collection (e.g. the 20 items of a gallery block) are listed grouped per relation and acknowledged once per group

> **Note:** Only administrators can see every place: a client cannot see relations and rows its role may not read. Other roles see the places they can read ("at least N") and always confirm a permanent delete at their own risk. The same applies while a collection that can reach the item through its relations (also over several levels) has a saved content version or draft.
>
> Opening a page sends one usage request per relation that can reference its blocks (for up to 100 blocks each) - for example 12 requests (24 with UUID keys) for a 99-block page in a data model with 12 Many-to-Any fields. The delete dialog sends them for its block, plus one request per Many-to-One with a reverse field on the block collection, one content-version lookup and one title request per collection of the places found. Right before a permanent delete it checks the relations and versions again; when the answer is unchanged, it loads no titles again.

#### **Inline Editing**
- ✏️ **Edit Drawer** - Edit items without leaving the interface
- 💾 **Independent Saves** - Save edits without affecting main form
- 🔄 **Live Updates** - See changes reflected immediately
- 📐 **Adjustable Width** - Resize drawer to your preference

### ⚡ Performance & Quality

#### **Performance**
- 🚀 **Multi-Layer Caching** - Configurable TTLs for optimal speed
- 📊 **Smart Loading** - Load only what's needed
- 🔄 **Debounced Operations** - Prevent excessive API calls
- ⚡ **Optimized Re-renders** - Using Vue 3's advanced features
- 💾 **Persistent Preferences** - Remember user settings

#### **Code Quality**
- ✅ **Unit Tested** - Vitest suite for components, composables and utilities
- 🎯 **TypeScript Strict Mode** - Zero type errors (`vue-tsc`, including Vue SFCs)
- 📏 **ESLint Compliant** - Zero linting errors
- 🏗️ **Modular Architecture** - 15+ reusable components
- 📚 **Comprehensive Docs** - Wiki, API docs, and inline comments

### 🛠️ Developer Features

#### **Extension Architecture**
- 📦 **Interface Extension** - Clean, focused interface implementation
- 🔌 **Composable Architecture** - Reusable Vue composables
- 🎨 **Component Library** - Modular, tested components
- 🔧 **Utility Functions** - Shared helpers and validators
- 📝 **TypeScript Types** - Type declarations for the shared ItemSelector API


## 📦 Installation

### Via NPM (Recommended)

```bash
# Install the interface extension
npm install directus-extension-expandable-blocks
```

### Via pnpm

```bash
# Install the interface extension
pnpm add directus-extension-expandable-blocks
```

### Manual Installation

1. Download the latest release from [GitHub Releases](https://github.com/smartlabsAT/directus-expandable-blocks/releases)
2. Extract to your Directus `extensions/` directory
3. Restart Directus

### Docker Installation

```dockerfile
# Install the interface extension
RUN npm install directus-extension-expandable-blocks
```

### 📝 Important Note About the API Extension

**The API extension is not needed.** Since 1.4.0 the interface checks where an item is used through Directus' own relations - for the delete dialog, the usage badges and the "Add Existing" selector - and does not call [directus-extension-expandable-blocks-api](https://www.npmjs.com/package/directus-extension-expandable-blocks-api) at all. The companion searched only two fixed junction tables, so usage in other fields went unnoticed.

If it is installed, only the exported API client's `loadItemsWithRelations` (shared components) still reads item details from it; without it that method uses the native API. It can stay installed or be removed.

## 🚀 Usage

### Basic Setup

#### 1️⃣ Create an M2A Field

1. Navigate to **Settings → Data Model → [Your Collection]**
2. Click **"Create Field"**
3. Choose **"Many to Any Relationship (M2A)"**
4. Configure the relationship

#### 2️⃣ Select the Expandable Blocks Interface

1. In the field configuration, go to **"Interface"** tab
2. Select **"Expandable Blocks"** from the dropdown
3. Configure your options

#### 3️⃣ Configure Options

The interface provides extensive configuration grouped into logical sections:

- **Display Options** - Visual preferences
- **Permissions & Actions** - What users can do
- **Collections & Relations** - Available collections
- **Advanced Settings** - Caching, translations, etc.

### How Saving Works

- **Staged until Save** - adding, editing, moving, unassigning and removing blocks is saved
  together with the item, like any other field. The interface hands Directus the same
  `{ create, update, delete }` change set as the native Many-to-Any interface, so only what
  you changed is written - edits of other editors and blocks you cannot see are left alone.
- **Content versions and drafts** - changes go into the version or draft you are editing;
  versions and drafts saved with earlier releases are still read with their original meaning.
- **Required fields** - a new or edited block with an empty required field that its inline form
  shows for editing reports errors at the block and blocks the item's Save while the blocks field
  is mounted, as in Directus' own
  forms - also while another editor holds the field. Directus does not check these errors when it
  publishes a draft or version, nor while the blocks field is unmounted (collapsed group, inactive
  tab, field condition) or was never opened. To enforce required block columns on Save and
  Publish, set them to NOT NULL in the data model - see
  [Protecting required block fields](#protecting-required-block-fields).
- **Immediate actions** - "Delete permanently" in the delete dialog and saving an item in the
  "Add Existing" edit drawer change the item right away; both say so. Permanent delete is
  offered only while the field holds no unsaved changes and is disabled (with a note why) while
  editing a version or draft. It checks where the item is used again right before deleting,
  and every other usage must be acknowledged.

#### Protecting required block fields

Expandable Blocks checks the required fields that a block's inline form shows for editing, for
new and edited blocks, in the browser while the blocks field is mounted. Directus 12 does not check the errors of interfaces when a draft or
version is published, and a blocks field in a collapsed group, in an inactive tab, hidden by a
condition or never opened does not report its errors. A NOT NULL constraint in the database,
set up by an administrator, closes this gap on the server: Directus rejects a NULL value of that
column on Save and on Publish, whatever the form shows - no server extension needed, and it also
holds with older releases of this extension.

For each unconditionally required column of your block collections, and of their translation
collections, whose NULL setting you can change:

1. Fill in the field in every existing item - the change fails while a row holds NULL. A hidden
   or read-only required column also needs a default value (or a hook or flow that fills it
   before the item is created), otherwise new blocks can no longer be saved: editors cannot fill
   it in.
2. For a many-to-one field: if its "On Delete" is set to SET NULL, clearing Nullable changes it to
   NO ACTION, so a related item (e.g. a category) can no longer be deleted while blocks refer to
   it. Decide this before the change.
3. Settings → Data Model → the block collection → the field → **Schema** → **Nullable**: clear
   **Allow NULL value** and save the field.

What it covers: Save and Publish of the item, also for unmounted and never-opened fields and
while another editor edits; API writes and imports are checked too. Drafts and versions may still
hold incomplete blocks - the check runs when they are published.

Limits:

- A field whose requirement depends on a condition (required only in some cases, or optional in
  some) cannot be NOT NULL: that would block valid saves.
- Alias and list relations (one-to-many, many-to-many, many-to-any, the translations field
  itself) have no column. A required many-to-one field is a column and can be NOT NULL.
- NOT NULL rejects NULL only: an empty string written to a text column passes, as in Directus'
  own required check (on databases that keep it apart from NULL - Oracle stores an empty string
  as NULL), and a translation that was not added (a missing language) is not a NULL value.
- The app shows the server's error with the field name only (e.g. "headline: Value is
  required"), not the block.
- Unchanged existing blocks are not checked in the browser: an old block whose required field is
  already empty does not block Save; NOT NULL prevents such rows from being written.
- A blocks field made read-only through a condition after a block was added keeps blocking Save
  while that incomplete block is staged and the interface stays mounted, like Directus' own
  required check.

Administrators see a notice in the top-level blocks field that lists unconditionally required
block columns whose NULL setting can still be changed and that allow NULL. "Don't show again"
hides it for that field until a field it has not acknowledged is listed - also a field that was
listed before, once the notice has seen its column protected and it allows NULL again.

#### Upgrading from 1.3.x

No data migration is needed. If hooks or flows read this field's value, note the new format
(a change set instead of the full list of blocks). New blocks start empty: the form shows the
collection's default values and the database applies them, so only required fields without a
default must be filled in.

The API extension is no longer needed for usage checks. Copies ("Duplicate", "Add Existing →
Copy") now link existing Many-to-One-style related items by key like Directus' "Save as Copy" -
also junction targets with a fixed related collection (languages, files, tags) -, so a single
relation expanded by the Duplication Fields (e.g. `author.*`, `seo.*`) is shared by the copy and
the original; a one-to-one link whose field is unique in the database is left out of the copy.
Nested blocks (Many-to-Any items in the Duplication Fields, e.g. `content.item:text.title`) are
copied as new items, like with "Save as Copy" - see the changelog.

## ⚙️ Configuration

### Display Settings

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enableSorting` | boolean | `true` | Enable drag & drop reordering (needs a sort field on the relation) |
| `showItemId` | boolean | `true` | Display item IDs |
| `showCollectionName` | boolean | `true` | Show collection type |
| `accordionMode` | boolean | `false` | One block open at a time |
| `showFieldsFilter` | array | `null` | Only show these fields in the inline editor |

### Permissions

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `isAllowedDelete` | boolean | `true` | Allow deletion |
| `isAllowedDuplicate` | boolean | `true` | Allow duplication |
| `allowLinkExisting` | boolean | `true` | Allow linking existing |
| `allowDuplicateExisting` | boolean | `true` | Allow duplicating linked (needs the create permission on the collection) |
| `maxBlocks` | number | `null` | Maximum blocks allowed (an "Add Existing" selection that exceeds it is refused) |

### Collections

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `allowedCollections` | array | all M2A collections | Collections for new blocks |
| `allowedCollectionsForExisting` | array | Falls back to `allowedCollections` | Collections for existing items |

### Role-based Permissions

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `rolesCanChangeStatus` | array | all roles | Roles that may change a block's status |
| `rolesCanSort` | array | all roles | Roles that may reorder blocks |
| `rolesCanAddBlocks` | array | all roles | Roles that may add blocks |
| `rolesCanDelete` | array | all roles | Roles that may delete blocks |
| `rolesCanDuplicate` | array | all roles | Roles that may duplicate blocks |

## 🔗 Shared Components for Other Extensions

This extension provides **reusable ItemSelector components** that can be used in other Directus extensions, allowing you to avoid code duplication and maintain consistent UX across extensions.

### Quick Start for Extension Developers

```bash
# Add as dependency to your extension (1.4.0 or later)
pnpm add directus-extension-expandable-blocks
```

```typescript
// Import shared components in your extension
import { 
  useItemSelector, 
  ItemSelectorDrawer,
  type ItemSelectorConfig 
} from 'directus-extension-expandable-blocks/shared';

// Configure for your extension
const itemSelector = useItemSelector(api, [], {
  loggerPrefix: '[MyExtension]',
  collectionIcons: {
    'pages': 'description',
    'articles': 'article'
  }
});
```

The shared entry is a bundle of its own: it carries the item selector and its component styles, not the interface or its stylesheet.

### Available Shared Components

- **`useItemSelector`** - Core composable with all functionality
- **`ItemSelectorDrawer`** - Main selector interface; search, item table, field display and usage info are built in
- **`DEFAULT_ITEM_SELECTOR_CONFIG`** - Default configuration the composable merges your config into

### Configuration Options

```typescript
interface ItemSelectorConfig {
  loggerPrefix?: string;                    // Scope in debug log messages
  apiClient?: IDirectusApiClient;           // Custom data access
  defaultItemsPerPage?: number;             // Initial page size
  defaultLanguage?: string;                 // Initial translation language
  collectionIcons?: Record<string, string>; // Icon per collection
  // Deprecated, no effect: allowLink, allowDuplicate (use the drawer's
  // allow-link / allow-duplicate props), fieldMappings, debug
}
```

Debug logging is switched on in the browser with `localStorage.setItem('EXPANDABLE_BLOCKS_DEBUG', 'true')` and a reload.

### Full Documentation

📖 **[Complete Shared Components Documentation](SHARED_COMPONENTS.md)** - Detailed usage guide, examples, and API reference for extension developers.

### Example Usage in LayoutBlocks Extension

```vue
<template>
  <ItemSelectorDrawer
    :open="itemSelector.isOpen.value"
    :collection="itemSelector.selectedCollection.value"
    :items="itemSelector.availableItems.value"
    :loading="itemSelector.loading.value"
    :allow-duplicate="false"
    @close="itemSelector.close"
    @confirm="handleItemsSelected"
  />
</template>

<script setup>
import { useApi } from '@directus/extensions-sdk';
import { useItemSelector, ItemSelectorDrawer } from 'directus-extension-expandable-blocks/shared';

const api = useApi();
const itemSelector = useItemSelector(api, [], {
  loggerPrefix: '[LayoutBlocks]'
});
</script>
```

## 🧪 Testing

```bash
# Run all tests once
pnpm test --run

# Test with UI
pnpm run test:ui

# Coverage report
pnpm run test:coverage

# Type checking (vue-tsc: TypeScript, Vue SFCs, shared API declarations)
pnpm run type-check

# Linting
pnpm run lint
```

### Quality Gates
- ✅ **Unit tests** - All passing in CI (Node 22 and 24)
- ✅ **0 type errors** - `vue-tsc` in strict mode
- ✅ **0 ESLint errors** - Clean code

## 📝 Development

```bash
# Install dependencies (we use pnpm)
pnpm install

# Development mode
pnpm dev

# Production build (cleans dist/, builds and verifies both bundles)
pnpm build

# Type checking
pnpm run type-check

# Create demo videos
pnpm run demo:product
pnpm run demo:highlights
```

### Releasing (maintainers)

Releases are packed from a pristine checkout of the release tag, never from a working copy:

```bash
# 1. Bump the version (package.json only), update CHANGELOG.md, commit and tag - nothing is pushed
pnpm run release:patch            # or release:minor / release:major
git add package.json CHANGELOG.md
git commit -m "chore: release vX.Y.Z"
git tag vX.Y.Z

# 2. Check, build and pack the tag in a fresh worktree
RELEASE_DIR="$(mktemp -d)"
git worktree add "$RELEASE_DIR" vX.Y.Z
cd "$RELEASE_DIR"
pnpm install --frozen-lockfile
pnpm run release:check            # type-check, lint, tests, clean build, package contents
PACK_DIR="$(mktemp -d)"           # outside the worktree, so it can be removed cleanly
pnpm pack --pack-destination "$PACK_DIR"
tar -tzf "$PACK_DIR/directus-extension-expandable-blocks-X.Y.Z.tgz"
# expect exactly: package/LICENSE, package/README.md, package/package.json,
# package/dist/index.js, package/dist/shared/index.js, package/dist/shared/index.d.ts

# 3. Publish that tarball, clean up, then push
pnpm publish "$PACK_DIR/directus-extension-expandable-blocks-X.Y.Z.tgz" --no-git-checks
cd - && git worktree remove "$RELEASE_DIR"
git push origin HEAD vX.Y.Z          # the release branch and its tag
```

`--no-git-checks` is needed because the release worktree is a detached checkout of the tag; it is clean by construction.

### Project Structure

```
expandable-blocks/
├── config/           # Configuration files
│   ├── scripts/      # Build scripts
│   └── *.config.*    # Various configs
├── src/
│   ├── components/   # Vue components
│   ├── composables/  # Vue composables
│   ├── types/        # TypeScript types
│   └── utils/        # Utilities
├── test/             # Test files
└── wiki/             # Documentation
```

## 📚 Documentation

### Wiki Documentation

Visit our **[GitHub Wiki](https://github.com/smartlabsAT/directus-expandable-blocks/wiki)** for:

- 🏠 [Getting Started](https://github.com/smartlabsAT/directus-expandable-blocks/wiki)
- 📦 [Installation Guide](https://github.com/smartlabsAT/directus-expandable-blocks/wiki/Installation)
- ⚙️ [Configuration](https://github.com/smartlabsAT/directus-expandable-blocks/wiki/Configuration)
- 🏗️ [Architecture](https://github.com/smartlabsAT/directus-expandable-blocks/wiki/Architecture-Overview)
- 🔐 [Security](https://github.com/smartlabsAT/directus-expandable-blocks/wiki/Security)
- 🚀 [Advanced Features](https://github.com/smartlabsAT/directus-expandable-blocks/wiki/Advanced-Features)
- 🎬 [Demo Videos](https://github.com/smartlabsAT/directus-expandable-blocks/wiki/Demo-Video-Recording)
- ⚡ [Cache Configuration](https://github.com/smartlabsAT/directus-expandable-blocks/wiki/Cache-Configuration)

## 🤝 Contributing

We welcome contributions! Please see our [Contributing Guide](https://github.com/smartlabsAT/directus-expandable-blocks/wiki/Contributing) for details.

## 📄 License

MIT License - see [LICENSE](LICENSE) file for details

## 🙏 Acknowledgments

Made with ❤️ for the Directus community

## 🏆 Stats

- **200+ commits** of continuous improvement
- **15+ components** for modular architecture
- **500+ unit tests** ensuring reliability
- **0 errors** in TypeScript (`vue-tsc`) and ESLint

---

**Ready for production use!** 🚀