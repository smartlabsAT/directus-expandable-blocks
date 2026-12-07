# Changelog

All notable changes to the Directus Expandable Blocks extension are documented here.

## [Unreleased]

## [1.4.0] - 2026-10-27

Data-safety, styling and Directus 12 release. The block list now saves only what was
changed, the way Directus' own Many-to-Any interface does: edits of other editors, blocks
the user cannot see and the content of other pages are no longer touched. Required fields
are checked, duplicates are real copies, deleting is explicit, every style is scoped to the
extension, and the extension runs on Directus 11 and 12. Tested on Directus 11.11.0 and
12.5.1.

### Upgrade notes
- **New field value format**: the interface writes the same `{ create, update, delete }`
  change set as Directus' Many-to-Any interface instead of the full list of blocks. Only new
  blocks, changed fields, moves and removals are sent. Content versions and drafts saved with
  earlier releases are still read with their original meaning - also key lists that only
  removed blocks from the end of the list.
- **Required fields are checked**: a block with an empty required field blocks the item's
  Save and is listed in the form's error list ("Blocks → Block 3: Title → Headline: Value is
  required"), as in Directus' own interfaces. Existing blocks are only checked when they are
  edited. New blocks start empty, like the native item drawer: the form shows the collection's
  default values and the database applies them, so only a required field without default must
  be filled in.
- **"Delete permanently" happens immediately**: it deletes the item right away (it cannot be
  part of the item's Save) and is disabled, with a note why, in content versions and drafts.
  "Unassign" and "Remove All Deleted References" are applied when the item is saved.

### Fixed – data safety
- **Duplicate moved content of the original**: "Duplicate" and "Add Existing → Copy" sent the
  keys of the original's related rows (translations, files) with the copy, so the API moved
  them to the copy and the original - often used on many pages - lost them. Copies are now
  built like Directus' "Save as Copy": related rows are created anew, also for blocks that
  were just linked from the selector or come from a content version.
- **Blocks hidden by permissions were detached**: for editors with filtered read access a
  block they could not see was saved without its item and lost from the page. Such blocks are
  now shown as "No access", are never written and are not counted as deleted.
- **Blocks added by other editors were detached**: saving sent the full list loaded when the
  page was opened, so blocks another editor had added meanwhile were removed. Only the changes
  are sent now.
- **Saving sent every field of every block**: this failed with 403 for roles that may update
  only some fields, overwrote other editors' changes with stale values and cut relational
  lists at the API's query limit. Only changed fields are sent.
- **Junction names were guessed**: the junction collection, its fields and the sort field are
  read from the relation; a field whose relation cannot be read shows a notice instead of
  writing to a guessed collection.
- **Content versions and drafts**: their staged blocks were not shown and the next edit
  replaced them. The interface shows a version's or draft's changes, keeps the parts it does
  not display (e.g. edits of blocks the user cannot read) and saves into the version. Switching
  versions in the item header on Directus 11 is recognised, and a Directus 12 draft autosave -
  also the first one, which creates the draft - no longer reloads the list (the cursor stays in
  the field and new blocks stay open).
- **Pasted values were saved immediately**: a pasted raw value created junction rows through
  the API before the item was saved. It is now staged like any other change.
- **Deleting**: "Unassign" in the delete dialog deleted the junction row right away. "Delete
  permanently" deleted the junction first, ignored a failing item delete and reported
  success. "Remove All Deleted References" deleted rows immediately, also rows the user merely
  could not see. Unassigning and removing references are now staged; a permanent delete
  deletes the item first and changes nothing else when that fails (the API's message is
  shown), and says how many other places now show a deleted reference.
- **Editing during a reload, or after a failed load**: an action confirmed while the blocks
  reloaded was lost, and after a failed load the next edit saved the stale list over the field
  value (e.g. over a version's staged changes). Editing is locked while the list reloads and,
  with a notice, after a failed load.
- **Field permissions**: inline forms showed every field as editable. Fields the user may not
  read are hidden, fields outside the create or update permission are read-only, and a role
  that may create but not update blocks can fill in its new blocks. The header changes the
  status only where the status field is writable, and "Duplicate" needs the create permission.
- **Status of new blocks**: changing the status in the header did nothing for a new block or a
  collection whose primary key is not called `id`.
- **Allowed collections**: without `allowedCollections` in the field options the add menu
  stayed empty; the collections the relation allows are now offered.
- **Item edit drawer**: editing an item from the "Add Existing" selector saves it immediately
  and everywhere it is used; the drawer now says so ("Save item now"), checks required fields
  before saving and applies the field permissions like the inline forms.
- **Discard Changes** did nothing for blocks linked with "Add Existing"; it now returns them to
  the item as it was linked. New blocks have no saved state, so it is no longer offered there.
- **Blocks that can contain themselves** (e.g. a section block with blocks of its own,
  sections included) made the interface analyse the block structure endlessly until the
  browser gave up.

### Fixed – required fields
- **Required block fields were saved empty** ([#89](https://github.com/smartlabsAT/directus-expandable-blocks/issues/89)):
  new blocks were pre-filled with empty values for every field, so even Directus' own rules
  passed. Blocks are validated like Directus' `validateItem` (field conditions included) and
  report through Directus' nested validation, which blocks the item's Save; the block shows an
  error badge and the errors at its fields. Fields the inline form does not show (hidden,
  read-only, filtered by `showFieldsFilter`, inside a group that is not shown) never block a
  save; default values count as filled in.

### Fixed – styling
- **Missing interface styles**: The main stylesheet (`src/interface.scss`) was dropped from
  the published bundle since 1.3.4, leaving the interface completely unstyled ([#85](https://github.com/smartlabsAT/directus-expandable-blocks/issues/85)).
  The SDK update in 1.3.4 (extensions-sdk 11 → 17, Rollup 3 → 4) made
  `rollup-plugin-styler` parse the `@use`-only style block of `interface.vue` as valid
  JavaScript, so it skipped the block as "already processed". Affects 1.3.4, 1.3.5 and
  1.3.6 on every Directus version; 1.3.3 and earlier are unaffected.
- **Dead CSS variables**: Legacy Directus custom properties (`--background-page`,
  `--border-normal`, `--foreground-subdued`, `--border-radius`, `--primary-rgb` and others)
  resolve to nothing in Directus 11 and 12, so every declaration using them was silently
  discarded by the browser. All of them now use variables that resolve in Directus 11.11 and
  12.5.1, and the project colour is used instead of a fixed blue.
- **Uncompiled SCSS in the bundle**: style blocks declared plain CSS while using SCSS
  nesting. Sass never ran on them, so raw nested rules ended up in the bundle and the
  scoping attribute was placed on the wrong selector, which silently disabled some rules.
  Every style block now declares `lang="scss"`.
- **Directus 12**: the marker of the expanded block was invisible and the sticky search bar
  and table header of the "Add Existing" drawer sat at wrong offsets.

### Fixed – item selector and usage
- **Column-width reset in the item selector**: "Reset all column widths" threw a
  `TypeError` because `ItemSelectorTable` wrapped `resetAllColumnWidths` in a bare object
  literal instead of `defineExpose`, so the method was never exposed
  ([#71](https://github.com/smartlabsAT/directus-expandable-blocks/issues/71)).
- **Delete dialog when usage cannot be verified**: the dialog stayed blocked without
  explanation when the usage check failed or the block had no stored item, and told users to
  install expandable-blocks-api even when it was installed. It now names the actual reason
  and lets the user confirm the risk; unverified usage is never reported as "not used"
  ([#72](https://github.com/smartlabsAT/directus-expandable-blocks/issues/72)).
- **Usage counted other items**: usage locations were matched by id only, so an item of
  another collection with the same id counted as "this page".
- **Selector settings of other users**: the selector read the first settings preset it found
  - possibly another user's - and saved changes into it. It now reads and writes only the
  current user's own preset.
- **Admin role**: role-based options (status change, sorting, adding, deleting, duplicating)
  did not recognise admins on Directus 11 and 12 (admin rights come from policies).
- **Errors of the shared selector** never reached the console in consuming extensions, and a
  missing `loggerPrefix` crashed `useItemSelector`.
- **Drawer width** was applied to whichever drawer the page showed first.
- **Noise requests**: the selector probed endpoints that answer 404/403 on every open.
- **Shared entry point**: `directus-extension-expandable-blocks/shared` re-exported six
  components the bundle never exported (they resolved to `undefined`), `SHARED_VERSION` was
  stuck at `1.3.2`, and the entry re-exported the whole interface bundle, so every consuming
  extension bundled the interface and injected its stylesheet a second time. The shared entry
  is now a bundle of its own (`dist/shared/index.js`) that carries the item selector and its
  component styles only - the LayoutBlocks bundle shrinks from 672 KB to 505 KB. It exports
  `useItemSelector`, `ItemSelectorDrawer`, `DEFAULT_ITEM_SELECTOR_CONFIG` and
  `SHARED_VERSION` (the package version) ([#74](https://github.com/smartlabsAT/directus-expandable-blocks/issues/74)).
- **Shared type declarations**: `dist/shared/index.d.ts` re-exported its types from a
  `./types` module that is not published, so every shared type resolved to `any`, and
  `exports["."].types` pointed to a file that does not exist. The declarations are now
  self-contained and checked against the code on every type-check.
- **Type errors in Vue components**: the type-check never looked at `.vue` files. It now
  runs `vue-tsc`; 85 errors were fixed, among them the AND/OR buttons of the tag search,
  which never highlighted the active operator.
- **Stale files in the package**: the build did not clean `dist/`, so 1.3.6 shipped 34
  leftover files. The build now starts from an empty `dist/`, `files` lists the three bundle
  files explicitly and `pnpm run verify:pack` checks the package contents.

### Performance
- **Usage request flood**: opening a page sent two usage requests per block (198 for 99
  blocks), which ran into the API's rate limit (429) and fell back to one heavy request per
  block. Usage is now loaded with one request per block collection, shared and cached across
  the session, reloaded only when the set of linked items changes, and a rate limit makes the
  usage "unverified" instead of "not used". A 99-block page with three block collections now
  sends three usage requests and one availability check.
- **Large lists**: the unsaved-changes markers recomputed the block order for every block on
  every keystroke; opening an item loaded the blocks twice on Directus 11.

### Changed
- **Directus 12 compatibility**: removed the `rounded` prop from `v-button` (removed in
  Directus 12) and replaced the deprecated `v-drawer` `#subtitle` slot and `v-breadcrumb`
  component. The collection name is now part of the drawer title
  (`Block Text: Select Item(s)`), and usage paths render as a plain path display.
- **Extension host range**: `directus:extension.host` widened to `^11.0.0 || ^12.0.0`.
- **Scoped styles only**: every rule of the extension is scoped to its own elements,
  including the menus and dialogs it opens; nothing it ships applies to the rest of the
  Directus app, and the build fails on an unscoped rule.
- **`useItemSelector` from `/shared`** is the generic composable configured through
  `ItemSelectorConfig` (default `loggerPrefix` `'[ItemSelector]'`); before, it was the
  interface's wrapper typed with the interface options. Calls passing `ItemSelectorConfig`
  options behave as before.
- **Shared composable logging**: `useItemSelector` from `/shared` now logs through the
  extension's logger, so its output follows the `EXPANDABLE_BLOCKS_DEBUG` switch instead of
  always writing debug messages to the console.
- **Release tooling**: scripts use pnpm; the `version` / `postversion` hooks (they staged the
  git-ignored `dist/` and pushed automatically) are gone. Releases are packed from a clean
  worktree of the tag - see "Releasing" in the README.
- **Dependencies**: major and minor updates across the toolchain
  - @directus/extensions-sdk 17.1.4 → 18.1.2, @directus/types 15.0.3 → 16.2.0
  - @testing-library/jest-dom 6.9.1 → 7.0.1, @types/node 22.19.15 → 26.6.11
  - vite 8.0.14 → 8.4.1, vitest / @vitest/coverage-v8 / @vitest/ui 4.1.7 → 4.1.12
  - vue 3.5.35 → 3.5.47 (clears the `pnpm audit --prod` advisories, see Security),
    @vitejs/plugin-vue 6.0.7 → 6.1.1, @vue/test-utils 2.4.10 → 2.6.0
  - sass 1.100.0 → 1.108.2, happy-dom 20.9.0 → 20.14.6, postcss 8.5.25 → 8.5.34
  - eslint 10.4.0 → 10.16.0, eslint-plugin-vue 10.9.1 → 10.13.0,
    vue-eslint-parser 10.4.0 → 10.5.1
  - @typescript-eslint/eslint-plugin, @typescript-eslint/parser 8.60.0 → 8.74.0
  - @playwright/test 1.60.0 → 1.65.2
  - New runtime dependency **dompurify** 3.5.1 (rich-text sanitizing, see Security)
  - New devDependencies: **jsdom** 29.1.1 (DOMPurify does not support happy-dom, so the
    sanitizer tests run under jsdom), **vue-tsc** 3.4.0, **postcss** 8.5 (style scope check)
    and **vue-router** 4.6 (types and tests only - at runtime the extension uses the router
    Directus shares with extensions)
  - Held back deliberately:
    - **Major updates of the test and build toolchain** (vitest 5, happy-dom 21, jsdom 31,
      @directus/types 19, @testing-library/jest-dom 8, dotenv 18, vue-router 5) are left
      for a release of their own; none of them is part of the published bundle.
    - **TypeScript 7.0.2** breaks the toolchain - `@vue/compiler-sfc` fails with
      "Failed to resolve extends base type", ESLint fails to load and one test file
      fails. Stays on 6.0.3 until the Vue tooling catches up.
    - **vuedraggable** stays on 4.1.0. Its npm `latest` tag points at 2.24.3, which is
      the Vue 2 line - "updating" would be a downgrade that breaks the extension.

### Added
- **Build verification**: `pnpm run build` fails when a bundle is missing, contains
  uncompiled SCSS or an unscoped style rule (`config/scripts/verify-build-output.mjs`), and
  `pnpm run release:check` runs type-check, lint, tests, build and the package check.

### Deprecated
- `ItemSelectorConfig.allowLink`, `allowDuplicate`, `fieldMappings` and `debug` never had an
  effect. Use the drawer's `allow-link` / `allow-duplicate` props and the
  `EXPANDABLE_BLOCKS_DEBUG` localStorage switch instead.

### Removed
- Orphaned `src/components/FieldSettingsMenu.scss` (not referenced anywhere) and a
  comment-only `<style>` block in `ItemSelectorDrawer.vue`.
- Dead `src/shared/components/` tree (seven unbundled copies of `src/components/*`), the
  stale declaration file `src/shared/types.d.ts` and the third logger copy
  `src/shared/utils/logger.ts` ([#74](https://github.com/smartlabsAT/directus-expandable-blocks/issues/74)).
- The global stylesheet `src/interface.scss`; its rules live in the components that render
  the markup.

### Security
- **Rich-text previews are sanitized with DOMPurify**: the full-content popover of rich-text
  cells in the item selector ("Add Existing") used a block-list filter that let
  `javascript:` links, `<iframe srcdoc>`, forms with password inputs and `position:fixed`
  overlays through, and any editor can store such HTML for an administrator to open. The
  popover now uses DOMPurify - the sanitizer the Directus app itself uses - in version 3.5.1
  (Directus 12.5.1 ships 3.4.17; 3.5.1 also fixes two `SAFE_FOR_TEMPLATES` advisories, an
  option this sanitizer does not use) with a strict allow-list: no forms, embeds, SVG or MathML, no
  `style`, `class`, `id` or event attributes, only http(s), mailto and relative URLs, and
  every link opens in a new tab with `rel="noopener noreferrer"`. Adds about 30 KB (12 KB
  gzipped) to the bundle.
- **Field HTML is no longer parsed in the live document**: the cell text of rich-text fields
  was extracted by assigning the value to `innerHTML` of a detached element, which starts
  image loads and runs inline event handlers (only Directus' default CSP stopped them). The
  text now comes from an inert `DOMParser` document.
- **Request paths are encoded**: collection names and primary keys were put into API paths
  unencoded, although some come from item data - Directus does not validate a junction row's
  `collection` unless the item is nested in the same payload. A crafted value such as
  `../users` could send a request, including the delete of "Delete permanently", to another
  endpoint. Every dynamic path segment is now percent-encoded, and `.`, `..` and empty
  segments are refused before any request is sent.
- **Links opened from the extension**: "Open in new tab" in the usage popover and external
  file downloads open with `noopener,noreferrer` and only for http(s) URLs; a usage
  `edit_url` must be on the Directus origin, and external file URLs no longer navigate the
  editor away from unsaved changes.
- **`__proto__` keys in item data**: the state snapshots (`deepClone`) turned a `__proto__`
  key of a JSON field into the clone's prototype and dropped it on save; it is now kept as
  a regular property.
- `.npmrc` is now git-ignored. It holds the npm publish token and was previously only
  uncommitted by luck.
- `pnpm audit --prod` reports no advisories. The remaining `pnpm audit` findings are all in
  devDependencies (happy-dom, zod through `@directus/types`, glob and minimatch through
  `@vue/test-utils`) and need major updates: they are part of the build and test toolchain
  and are never contained in the published `dist/` bundle, so installations of this
  extension are not exposed. Forcing versions via overrides was considered and rejected as
  the greater risk.

### Known issues
- **Required fields in content versions and drafts**: inside a version (Directus 11) or a
  draft (Directus 12) the errors are shown at the block and its fields, but Directus does not
  check them when it saves or publishes the version or draft - it checks nested validation
  only when the item itself is saved. Directus' own translations interface behaves the same.
- **Nested Expandable Blocks fields**: the required-field errors of an Expandable Blocks field
  inside a block count only while that block is expanded.
- **Roles need read access to every block collection of the field**: Directus hides a
  Many-to-Any relation from a role that cannot read all of the collections it allows, so the
  field cannot be edited by that role - Directus' own Many-to-Any interface fails the same way.
  The notice now names missing permissions as a cause; before it claimed that the field was
  not a Many-to-Any relation.

## [1.3.6] - 2026-05-27

### Fixed
- **Add Existing fallback**: Empty `allowedCollectionsForExisting` now falls back to `allowedCollections` as documented ([#65](https://github.com/smartlabsAT/directus-expandable-blocks/issues/65))
- **Link mutation**: Linking existing items no longer writes back to the source item on save
- **Duplicate links**: Same item can no longer be linked multiple times into one record

### Changed
- **Type safety**: `allowedCollections` / `allowedCollectionsForExisting` refs typed as `CollectionInfo[]` instead of `any[]`
- **Dependencies**: Patch/minor updates for vite, vitest, vue, eslint, @typescript-eslint, sass, @vitejs/plugin-vue

## [1.3.5] - 2026-05-12

### Changed
- **Dependencies**: Patch/minor updates across the toolchain
  - vite 8.0.3 → 8.0.12 (fixes 2 HIGH CVEs: dev server WebSocket file read, server.fs.deny bypass)
  - @directus/extensions-sdk 17.1.1 → 17.1.4, @directus/types 15.0.1 → 15.0.3
  - vue 3.5.32 → 3.5.34, @vitejs/plugin-vue 6.0.5 → 6.0.6, @vue/test-utils 2.4.6 → 2.4.10
  - vitest, @vitest/coverage-v8, @vitest/ui 4.1.2 → 4.1.6
  - @playwright/test 1.59.1 → 1.60.0, happy-dom 20.8.9 → 20.9.0
  - typescript 6.0.2 → 6.0.3, eslint 10.1.0 → 10.3.0, eslint-plugin-vue 10.8.0 → 10.9.1
  - @typescript-eslint/eslint-plugin, @typescript-eslint/parser 8.58.0 → 8.59.3
  - dotenv 17.4.0 → 17.4.2

### Fixed
- **E2E configuration**: `DIRECTUS_URL` is now scheme-aware, accepting full URLs
  (`http://localhost:8058`) while bare hostnames continue to default to `https://`
  (backwards-compatible). Playwright configs now load `.env` from project root
  instead of a non-existent `../.env`.
- **E2E UI tests**: Replaced Bearer-header auth (which the Directus Vue admin SPA
  cannot consume) with a new `loginAdminUI` helper that performs API login in
  cookie mode and attaches the `directus_session_token` to the browser context.
- **E2E `/server/info` assertion**: Modernized for Directus 11, which only exposes
  `data.project.*` on this endpoint (previously asserted on `data.directus.version`).
- **E2E selector bug**: Fixed a latent CSS+text-engine mix in the content
  navigation locator by switching to Playwright's `.or()` combinator.
- **E2E fixture handling**: Split the ExpandableBlocks-interface test so the
  admin-shell check always runs while the fixture-dependent part skips with a
  clear reason when the test collection is absent.

### Notes
- Remaining `pnpm audit` findings stem from transitive dependencies of @directus/extensions-sdk
  (axios, lodash-es subdep, fast-xml-parser, unhead, postcss, follow-redirects) and require an
  upstream Directus SDK release to resolve.

## [1.3.4] - 2026-04-04

### Changed
- **Dependencies**: Updated all 23 outdated packages across 6 phases
  - ESLint 9 → 10, TypeScript 5 → 6, Vitest 1 → 4, Vite (new) → 8
  - @directus/extensions-sdk 11 → 17, @directus/types 13 → 15
  - happy-dom 12 → 20, @vitejs/plugin-vue 4 → 6
  - lodash-es 4.18.1, vue 3.5.32, sass 1.99.0, @types/node 22.x
  - All minor/patch linting, testing, and framework packages
- **tsconfig.json**: `moduleResolution` changed from `"node"` to `"bundler"`, removed unused `baseUrl`/`paths`
- **CI**: Updated to Node 20/22 and pnpm 10

### Fixed
- Fixed 3 `no-useless-assignment` lint errors detected by ESLint 10 (FieldDisplay.vue, useBlockWatchers.ts)
- Fixed 2 pre-existing unused import lint errors (build-types.js, useItemSelector.test.ts)
- Fixed `vi.fn()` constructor mock for Vitest 4 compatibility (useM2AData.spec.ts)
- Added workaround for TypeScript 6.0.2 compiler crash with SDK v17 types (src/index.ts)
- Updated `vue-shim.d.ts` to use `import type` for DefineComponent

## [1.1.1] - 2025-08-23

### Fixed
- **Issue #23**: Fixed sticky table header in item selector component not staying in place when scrolling
  - Restructured template with separate header and body containers for proper sticky behavior
  - Header container now sticks at `top: 125px` below Directus navigation
  - Implemented horizontal scroll synchronization between header and body
  - Fixed column alignment issues with sort icons and spacers
  - Preserved all design elements (zebra striping, hover states, selection)
  - Maintained sticky checkbox and actions columns functionality

## [1.1.0] - 2025-08-05

> **Major Release, 30+ new features, and Usage References & Tracking system!**

### 🔗 NEW FEATURE: Usage References & Tracking
- **Deep Links**: Direct links to pages/items using the block
- **Pre-Delete Warnings**: See ALL usages BEFORE deleting
- **Usage Count**: Number of references at a glance
- **Circular Reference Detection**: Identify circular dependencies

### Added
- **Bundle Extension Architecture**: Converted to bundle extension with interface and API endpoint
- **Add Existing Items**: Select and link existing items from other collections
  - Advanced search with field-specific queries and tag-based filtering
  - Configurable field display in item selector
  - Pagination and bulk selection support
  - Inline item editing without leaving the interface
- **Translation Support**: Full support for Directus translation fields
  - Language selector in item selector
  - Translation field indicators
  - Proper loading and display of translated values
- **Role-Based Permissions**: Granular permission control based on user roles
  - Configure create, read, update, delete permissions per role
  - Respect Directus collection permissions
  - Visual indicators for read-only blocks
- **Usage Tracking**: See where items are used across collections
  - Usage warnings with intelligent filtering
  - Breadcrumbs and deeplinks to usage locations
- **Enhanced Search**: Advanced search capabilities
  - Field-specific search with AND/OR operators
  - Tag-based search interface with drag & drop
  - Search result count display
  - Remember last search functionality
  - Case-insensitive search with `_icontains` operator
- **Improved UI/UX**:
  - Adjustable drawer width with persistent settings
  - Table view in item selector with sticky headers
  - Items per page selector with persistent preferences
  - Server-side sorting with persistent settings
  - Hide empty fields option
  - Redesigned settings menu with two-column layout
  - Visual NEW indicator for unsaved blocks
- **API Endpoints**: New backend API for enhanced functionality
  - `/expandable-blocks-api/:collection/search` - Search items with relations
  - `/expandable-blocks-api/:collection/items` - Get items with full relation data
  - Efficient data loading with caching
  - Permission-based filtering
- **Frontend Title Field Validation**: Prevents invalid sort requests by validating title fields against available collection fields
- **Backend Sort Field Validation**: Automatic fallback to 'id' field when invalid sort fields are requested

### Changed
- **Development**: Enhanced development workflow
  - Use pnpm for package management
  - Automatic rebuild watcher for development
  - Comprehensive unit test coverage
  - Improved logging system (never use console.log directly)
- **Build System**: Updated to bundle extension type
  - Interface and API endpoint in single package
  - Shared code between frontend and backend
  - Optimized build output
- **npm Package Optimization**: Reduced package size from ~14MB to ~1MB by moving demo.gif to external hosting
- **Cache TTL Standardization**: All cache TTL values standardized to 30 seconds for improved data freshness
- **TypeScript Configuration**: Removed explicit `@vue/runtime-core` type reference for better CI/CD compatibility

### Fixed
- **TypeScript Errors**: Resolved all TypeScript type errors across the codebase
- **Save Flow**: Improved save flow and unsaved changes handling
- **Permission Checks**: Proper permission validation for all operations
- **Translation Fields**: Correctly handle translation field metadata
- **Search Performance**: Resolved search input lag in item selector
- **Memory Leaks**: Fixed potential memory leaks in watchers
- **403 INVALID_PAYLOAD Errors**: Fixed errors when sorting by non-existent fields (broken since commit 09d2be3)
- **Translation Field Sorting**: Restored functionality by allowing Directus to handle `translation.*` fields natively
- **Delete Button Visibility**: Hide delete button for unsaved items without IDs
- **GitHub Actions TypeScript Error**: Resolved TS2688 error by removing redundant type definitions

### Technical Improvements
- Migrated to @directus/types for better type safety
- Added comprehensive logging system with scoped loggers
- Improved error handling and user feedback
- Enhanced performance with singleton cache
- Better code reuse with extracted helper functions
- Comprehensive documentation in GitHub Wiki

### Security
- **XSS Prevention**: Implemented native DOM-based HTML sanitization
  - Custom sanitization without external dependencies
  - Removes dangerous HTML elements (script, link, meta, style)
  - Strips event handlers and javascript: URLs
  - Secure WYSIWYG content rendering in FieldDisplay component
- **TypeScript Safety**: Eliminated all `any` types in critical paths
- **Input Validation**: Enhanced validation for all user inputs

### Testing
- **100% Test Pass Rate**: 533 tests passing, 5 skipped (timeout issues)
- **API Test Coverage**: Complete test suite for all API services
  - ServiceFactory tests with mocked Knex database
  - ItemLoader tests with proper chain method mocking
  - RelationAnalyzer and TranslationFieldAnalyzer coverage
- **Code Quality**: Reduced Qodana issues from 238 to 99
  - Fixed all TypeScript import errors
  - Added Vue 3 compiler macro support
  - Configured proper linting for Vue 3 projects

## [1.0.8] - 2025-07-17

### Fixed
- **Deep Equality Checking**: Implemented deepEqual function for proper object comparison in dirty state detection
- **isDirty State Persistence**: Fixed bug where isDirty state persisted after reverting changes
- **Paste Detection**: Fixed incorrect paste detection when adding new blocks
- **Sorting State After Save**: Blocks no longer incorrectly remain dirty after saving when only positions changed
- **Deleted Blocks Position**: Removed deleted blocks from originalItemOrder to prevent false position change detections
- **TypeError Prevention**: Added type check before using 'in' operator in extractItemTitle helper
- **Internal Update Handling**: Added isInternalUpdate flag to all functions that emit changes to prevent watch conflicts
- **Paste Raw Value**: Fixed UI not updating immediately when using Directus' "paste raw value" functionality
  - Improved detection of paste events to handle all three data types (IDs only, objects with ID, objects without ID)
  - Correctly process mixed data arrays containing both IDs and full objects
  - Properly mark pasted blocks as dirty/new to ensure correct save behavior
  - Preserve original states for existing blocks during paste operations

### Added
- **Visual NEW Indicator**: New unsaved blocks now display a green pulsing dot instead of the blue dirty indicator
- **Disabled State for Discard**: "Discard Changes" option now appears disabled when no changes are present
- **processPasteData Function**: New dedicated handler for paste operations with support for all data types
- **Enhanced Logging**: Added detailed paste event logging with 📋 emoji for better debugging

### Changed
- **Add Block Button Style**: Updated button design to match Directus M2A interface style
- **Status Dropdown Behavior**: Fixed immediate API save on status changes (Issue #6) - changes now wait for global save

## [1.0.7] - 2025-07-16

### Fixed
- **Issue #7**: Removed confusing "No collections configured" warning when creating new M2A fields
  - The "Allowed Collections" field is now hidden for new M2A fields until after saving
  - Collections are automatically detected from the M2A configuration
  - Improved user experience when setting up new fields
- **Issue #9**: Fixed empty "Allowed Collections" selection preventing all collections
  - Empty selection now correctly means "no restrictions" (all collections allowed)
  - When no specific collections are selected, the interface detects available collections from the junction table
  - Resolves issue where users couldn't add any blocks when "Allowed Collections" was empty

### Changed
- Temporarily disabled "Start Expanded" and "Compact Mode" options in the interface configuration
  - These options are commented out pending future UI improvements
  - Functionality remains in the codebase for future re-enabling

## [1.0.6] - 2025-07-16

### Fixed
- Removed unnecessary preview property from interface definition
  - The preview property was causing display issues
  - Interface now relies on default Directus preview generation

## [1.0.5] - 2025-07-15

### Fixed
- Changed interface icon from `view_stream` to `dashboard_customize` for better visibility
  - Previous icon was not displaying correctly in Directus interface
  - Updated to match the layout-blocks interface for consistency

## [1.0.4] - 2025-07-15

### Added
- Type definitions for toggle and activator components
- Comprehensive test documentation
- Improved CI/CD test infrastructure

### Fixed
- TypeScript TS2339 errors in composables  
- Missing component type definitions

### Changed
- Updated GitHub Actions from v3 to v4
- Enhanced debugging capabilities

## [1.0.3] - 2025-07-14

### Fixed
- Sorting persistence issues - blocks now maintain order correctly
- "Save and Stay" functionality - proper state management after save
- Global discard functionality - correctly reverts all changes
- Position-based dirty state tracking - accurate change detection

### Added
- Enhanced debugging with detailed console logging
- Improved position change detection

## [1.0.2] - 2025-07-13

### Fixed
- Foreign key default values for PostgreSQL compatibility
- Error handling for content block creation
- Type consistency issues with foreign keys

### Changed
- Improved error messages for better debugging

## [1.0.1] - 2025-07-12

### Fixed
- Props watcher for primaryKey changes
- Foreign key type consistency between string and number
- Data persistence issues when switching between items

### Added
- Better type checking for junction records

## [1.0.0] - 2025-07-11

### Added
- Initial release of Directus Expandable Blocks
- Inline expandable editing for M2A relationships
- Drag & drop sorting with visual feedback
- Native Directus save integration
- Smart dirty state detection
- Status management with visual indicators
- Compact and full view modes
- Accordion mode for single block editing
- Maximum block limits configuration
- Custom field filtering
- Comprehensive TypeScript support
- Full test coverage (Unit + E2E)

### Features
- No custom API calls - uses Directus native save
- Proper dirty state - save button only shows when needed
- Global discard support
- Permission controls
- Nested M2A display support
- Template system ready
- Keyboard navigation
- Mobile responsive

---

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

For the complete development history and additional details, see the [Wiki Changelog](https://github.com/smartlabsAT/directus-expandable-blocks/wiki/Changelog).