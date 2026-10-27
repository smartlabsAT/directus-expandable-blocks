# Directus Expandable Blocks Interface

[![npm version](https://img.shields.io/npm/v/directus-extension-expandable-blocks?style=flat-square&color=blue)](https://www.npmjs.com/package/directus-extension-expandable-blocks)
[![npm downloads](https://img.shields.io/npm/dm/directus-extension-expandable-blocks?style=flat-square)](https://www.npmjs.com/package/directus-extension-expandable-blocks)
[![GitHub release](https://img.shields.io/github/release/smartlabsAT/directus-expandable-blocks?style=flat-square)](https://github.com/smartlabsAT/directus-expandable-blocks/releases)
[![license](https://img.shields.io/npm/l/directus-extension-expandable-blocks?style=flat-square)](https://github.com/smartlabsAT/directus-expandable-blocks/blob/master/LICENSE)
[![Directus 11 | 12](https://img.shields.io/badge/Directus-11%20%7C%2012-64f?style=flat-square&logo=directus)](https://directus.io)
[![Tests](https://img.shields.io/badge/tests-1100%20passing-success?style=flat-square)](https://github.com/smartlabsAT/directus-expandable-blocks)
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
- 🔍 **Reference Tracking** - See EVERYWHERE an item is used across your entire system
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
- 🔍 **Advanced Item Selector** - Select and link existing items from any collection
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
- 🔒 **Read-Only Mode** - Automatic for restricted items
- ⚠️ **Permission Indicators** - Visual feedback for restricted actions
- 🛡️ **Security** - Built-in validation and permission checks

#### **Usage Tracking & References** 🚀 *(Requires API Extension)*
- 🔍 **Reference Detection** - Instantly see ALL places where an item is used across your entire Directus instance
- 📍 **Cross-Collection References** - Track usage across different collections and relationships
- 🔗 **Deep Links** - Navigate directly to parent items with one click
- ⚠️ **Usage Warnings** - Get alerts before deleting items that are referenced elsewhere
- 📊 **Usage Paths** - Visual breadcrumbs showing complete relationship chains
- 🎯 **Smart Prevention** - Prevents accidental deletion of referenced content

> **Note:** These features require the optional [API extension](https://www.npmjs.com/package/directus-extension-expandable-blocks-api) to be installed.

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

# Optional: Install the API extension for advanced usage tracking
npm install directus-extension-expandable-blocks-api
```

### Via pnpm

```bash
# Install the interface extension
pnpm add directus-extension-expandable-blocks

# Optional: Install the API extension for advanced usage tracking
pnpm add directus-extension-expandable-blocks-api
```

### Manual Installation

1. Download the latest release from [GitHub Releases](https://github.com/smartlabsAT/directus-expandable-blocks/releases)
2. Extract to your Directus `extensions/` directory
3. Restart Directus
4. **Optional**: Install the [API extension](https://github.com/smartlabsAT/directus-expandable-blocks-api) for usage tracking

### Docker Installation

```dockerfile
# Install the interface extension
RUN npm install directus-extension-expandable-blocks

# Optional: Install the API extension for advanced usage tracking
RUN npm install directus-extension-expandable-blocks-api
```

### 📝 Important Note About the API Extension

**The API extension is now a separate, optional package.** The core Expandable Blocks interface works perfectly without it, using Directus' native API for all standard operations.

#### When to install the API extension:
- ✅ You want to see where items are used before deleting them
- ✅ You need to track references across M2A relationships
- ✅ You want protection against accidentally deleting referenced content

#### The interface works without the API extension:
- ✅ All core features (editing, sorting, adding blocks) work normally
- ✅ Uses native Directus API for all operations
- ⚠️ Cannot verify item usage before deletion (shows warning instead)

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
- **Required fields** - a block with an empty required field blocks the item's Save, as in
  Directus' own forms. Inside versions and drafts Directus does not check these errors when it
  saves or publishes the version (see the known issues in the changelog).
- **Immediate actions** - "Delete permanently" in the delete dialog and saving an item in the
  "Add Existing" edit drawer change the item right away; both say so, and permanent delete is
  disabled (with a note why) while editing a version or draft.

#### Upgrading from 1.3.x

No data migration is needed. If hooks or flows read this field's value, note the new format
(a change set instead of the full list of blocks). New blocks start empty: the form shows the
collection's default values and the database applies them, so only required fields without a
default must be filled in.

## ⚙️ Configuration

### Display Settings

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `enableSorting` | boolean | `true` | Enable drag & drop reordering |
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
| `allowDuplicateExisting` | boolean | `true` | Allow duplicating linked |
| `maxBlocks` | number | `null` | Maximum blocks allowed |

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
- ✅ **Unit tests** - All passing in CI (Node 20 and 22)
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