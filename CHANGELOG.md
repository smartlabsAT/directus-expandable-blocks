# Changelog

All notable changes to the Directus Expandable Blocks extension are documented here.

## [Unreleased]

## [1.5.1] - 2026-12-25

This maintenance release updates DOMPurify to 3.5.2 and refreshes the development toolchain. We
tested the rich-text popover on Directus 11.11.0 with stored HTML containing links, forms, event
handlers, iframes, SVG and `position:fixed` overlays.

### Changed

- **dompurify** 3.5.1 → 3.5.2, the sanitizer of the rich-text full-content popover. It adds
  hardening and fixes a `SAFE_FOR_TEMPLATES` bypass; the extension does not use that option,
  nor `ADD_TAGS`/`ADD_ATTR` functions, whose behaviour changed. DOMPurify is the only runtime
  change from 1.5.0.
- **Development dependencies** (build and test toolchain only; none of them is shipped in the
  published bundle):
  - @directus/extensions-sdk 18.1.2 → 18.1.3 (updates the SDK's vite from 8.1.6 to 8.1.7 and
    semver from 7.7.3 to 7.8.6), @directus/types 19.0.0 → 20.0.0
  - vite 8.4.2 → 8.4.6, vue 3.5.47 → 3.5.48, vue-tsc 3.4.1 → 3.4.4,
    @vitejs/plugin-vue 6.1.1 → 6.1.2, @typescript-eslint/eslint-plugin and parser
    8.75.0 → 8.77.0, eslint-plugin-vue 10.13.0 → 10.14.0, @playwright/test 1.66.0 → 1.66.1
  - Held back deliberately:
    - **sass** stays on 1.x: the Directus extensions SDK compiles styles through
      rollup-plugin-styler, which calls `sass.renderSync` - removed in sass 2.
    - **TypeScript 7** still breaks the toolchain: typescript-eslint 8.77 supports
      TypeScript below 6.1 only. Stays on 6.0.3.
    - **vue-router** stays on 4.x, see 1.5.0.

### Removed

- The unused AI option types (`enableAI`, `aiProvider`, `aiApiKey`, `aiModel`, `aiTemperature`,
  `aiMaxTokens`, `aiCustomUrl`) in `src/types/options.ts`, left over from an experimental AI
  assistant removed before 1.0.0. No release offered these options.

### Security

- `pnpm audit --prod` reports no advisories. The critical vite advisory in the development
  toolchain (network-exposed dev server, vite below 8.1.7 through the extensions SDK) is fixed
  by the SDK update. Fourteen advisories remain in development dependencies only: axios (pinned
  to 1.20.0 by `@directus/composables`), domutils and css-what (css-select, through
  rollup-plugin-styler in the extensions SDK), glob and minimatch (js-beautify, through
  `@vue/test-utils`) - their parents' version ranges do not allow the patched releases. None of
  them is contained in the published `dist/` bundle; forcing them with overrides stays rejected
  as the greater risk.

## [1.5.0] - 2026-12-15

To enforce required block columns on Save and Publish on stock Directus, set them to NOT NULL
in the data model: Directus then checks them on the server, whatever the form shows - no server
extension needed, and it also holds with older releases. The interface keeps reporting while
another editor holds the field and tells administrators which required block columns still
allow NULL.

### Fixed

- **Required fields while another editor holds the field**: on hosts with Directus' collaborative
  editing field lock, block errors kept blocking Save only while nobody else edited the field;
  they now keep blocking while another editor holds it. Comparison and revision views still do
  not report errors.

### Added

- **Notice about unprotected required block fields** (administrators only, in the top-level
  blocks field): lists unconditionally required columns of the field's block collections and of
  their translation collections that still allow NULL and whose NULL setting can be changed, with
  a link to the new README section "Protecting required block fields". "Don't show again" hides
  it per field until a field it has not acknowledged is listed.

### Changed

- **Documentation**: the README explains how to protect required block fields with NOT NULL and
  where that stops (conditional requirements, list relations, empty strings, missing
  translations, the "On Delete" change of many-to-one fields); the known issue "Required fields
  in content versions and drafts" of 1.4.0 points there.
- **Development dependencies** (build and test toolchain only; none of them is shipped in the
  published bundle):
  - vitest, @vitest/ui, @vitest/coverage-v8 4.1.12 → 5.1.2, happy-dom 20.14.6 → 21.0.4,
    jsdom 29.1.1 → 31.3.0, @testing-library/jest-dom 7.0.1 → 8.0.0 and its new peer
    **@testing-library/dom** 10.4
  - @directus/types 16.2.0 → 19.0.0, dotenv 17.4.2 → 18.0.10
  - vite 8.4.1 → 8.4.2, vue-tsc 3.4.0 → 3.4.1, eslint 10.16.0 → 10.17.0,
    @typescript-eslint/eslint-plugin and parser 8.74.0 → 8.75.0, sass 1.108.2 → 1.109.0,
    postcss 8.5.34 → 8.5.35, @playwright/test 1.65.2 → 1.66.0, @types/node 26.6.11 → 26.6.12
  - Development and CI now need Node 22.22.2+ or 24.15.0+ (vitest 5, jsdom 31); the CI tests
    on Node 22 and 24 instead of the end-of-life Node 20. Installing the published package is
    unaffected.
  - Held back deliberately:
    - **vue-router** stays on 4.x: at runtime the extension uses the Vue Router 4 instance
      provided by Directus; the development dependency mirrors that API.
    - **TypeScript 7.0.2** still breaks the toolchain - vue-tsc cannot load it
      (`typescript/lib/tsc` is no longer exported), typescript-eslint reports "does not
      support TS 7.0" and `@vue/compiler-sfc` fails with "Failed to resolve extends base
      type". Stays on 6.0.3.

### Security

- `pnpm audit --prod` reports no advisories. The high advisories in the development toolchain
  (happy-dom, zod through `@directus/types`) are fixed by the updates above. Seven moderate
  advisories remain in development dependencies only - css-what through the Directus
  extensions SDK (svgo), glob and minimatch through `@vue/test-utils` (js-beautify): even
  their latest versions do not allow the patched releases yet, and forcing them with
  overrides was rejected as the greater risk. None of them is contained in the published
  `dist/` bundle.

## [1.4.0] - 2026-12-08

Data-safety, styling and Directus 12 release. The block list now saves only what was
changed, the way Directus' own Many-to-Any interface does: edits of other editors, blocks
the user cannot see and the content of other pages are no longer touched. Required fields
are checked, copies are built like Directus' "Save as Copy", deleting is explicit and finds
where an item is used through Directus' own relations, item permission rules are respected,
every style is scoped to the extension, and the extension runs on Directus 11 and 12.
Tested on Directus 11.11.0, 11.17.4 and 12.7.0.

### Upgrade notes
- **New field value format**: the interface writes the same `{ create, update, delete }`
  change set as Directus' Many-to-Any interface instead of the full list of blocks. Only new
  blocks, changed fields, moves and removals are sent. Content versions and drafts saved with
  earlier releases are still read with their original meaning - also key lists that only
  removed blocks from the end of the list; a key list that cannot be matched with the version
  locks the list instead (see Known issues).
- **Required fields are checked**: a block with an empty required field blocks the item's
  Save and is listed in the form's error list ("Blocks → Block 3: Title → Headline: Value is
  required"), as in Directus' own interfaces. Existing blocks are only checked when they are
  edited. New blocks start empty, like the native item drawer: the form shows the collection's
  default values and the database applies them, so only a required field without default must
  be filled in.
- **"Delete permanently" happens immediately**: it deletes the item right away (it cannot be
  part of the item's Save), so it is offered only on a field without unsaved changes. In
  content versions and drafts, and while the field holds changes that are not saved yet, it
  is disabled with a note why (saving those changes could create the item again).
  "Unassign" and "Remove All Deleted References" are applied when the item is saved.
- **Usage is checked through Directus' relations**: "Delete Everywhere", the usage badges and
  the "Add Existing" selector find where an item is used through every Many-to-Any,
  Many-to-Many and Many-to-One relation of the data model that can reference it. The
  companion extension expandable-blocks-api is no longer needed for this, and the interface
  no longer calls it: it searched only two fixed junction tables, so a block used in any other
  field (e.g. `articles.blocks`) was reported as not used and could be deleted permanently.
- **Usage is verified only for administrators**: a client cannot see relations and rows its
  role may not read. Every other role sees the places it can read ("at least N", badge "N+")
  and always confirms "Delete permanently" at its own risk ("Delete at Own Risk"). The same
  applies to every role while a collection that can reach the block through its relations - also
  over several levels, e.g. a campaign whose section holds the block - has a saved content
  version or Directus 12 draft: their changes are not searched.
- **Copies link existing related items**: "Duplicate" and "Add Existing → Copy" link existing
  related items by their key, like Directus' "Save as Copy". This applies to Many-to-One-style
  related items - a single relation that the collection's Duplication Fields expand
  (`author.*`, `author.name`, `seo.*`) is shared by the copy and the original, a one-to-one
  record such as an SEO row included - and to the targets of junctions with a fixed related
  collection (languages, files, tags). A copy never writes the loaded fields back into a linked
  item, so it needs no update permission on it. Nested blocks - the items of Many-to-Any rows
  in the Duplication Fields, e.g. `content.item:text.title` - are copied as new items, like with
  "Save as Copy"; so are the rows of related lists (translations, child rows) and a related item
  that the unsaved edits create. A one-to-one link whose field is unique in the database (a
  real 1:1 `seo_id`) cannot be shared: it is left out of the copy and reported.
- **Blocks stay read-only while item permissions are checked**: where a role's update
  permission has an item filter (e.g. "own items only"), each block's item is checked the way
  Directus checks items. Until the answer arrives, and when it cannot be read, the block is
  read-only (see "Fixed – permissions").

### Fixed – block list and unsaved changes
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
- **Saved blocks were taken for new ones**: a block whose junction key looked temporary
  (starting with `new_`, `temp_`, `dup_` or `existing_`, or `0`) was saved as a new block plus
  a removal, so its junction row was created again and lost its own fields. A block counts as
  saved when it belongs to the loaded list, whatever its key, and the ids given to new blocks
  never collide with saved keys.
- **Primary keys of saved blocks**: the primary key of a saved item is read-only in the block
  form - Directus cannot rename an item through the parent's save, so a changed key would
  write the block into another item. The key of a new block stays editable when it is not
  generated.
- **Pasted values were saved immediately**: a pasted raw value created junction rows through
  the API before the item was saved. It is now staged like any other change.
- **Lists longer than the server's query limit**: Directus answers `limit=-1` with at most
  `QUERY_LIMIT_MAX` rows, so the blocks loaded for a longer list were taken for the whole list -
  a removal a 1.3.x content version stored for a block past the limit was lost. The rows are
  now compared with the number of matching rows, and a cut list is locked with a notice ("This
  field holds more blocks than the server returns at once (QUERY_LIMIT_MAX) - it cannot be
  edited safely here.").
- **Editing during a reload, or after a failed load**: an action confirmed while the blocks
  reloaded was lost, and after a failed load the next edit saved the stale list over the field
  value (e.g. over a version's staged changes). Editing is locked while the list reloads and,
  with a notice, after a failed load.
- **Actions that finish late**: a copy, a link or a permanent delete that finishes after the
  item, its content version or the block list changed meanwhile, or after its block was
  pointed to another item, is dropped with a notice ("Blocks were reloaded", "Block changed")
  instead of landing in the other item or version - repeat it.
- **Drag & drop without a sort field**: blocks could be dragged although the relation has no
  sort field, and the new order was never saved. Dragging is now offered only with a sort
  field, like in Directus' own interface.
- **Status of new blocks**: changing the status in the header did nothing for a new block or a
  collection whose primary key is not called `id`.
- **Allowed collections**: without `allowedCollections` in the field options the add menu
  stayed empty; the collections the relation allows are now offered. Collections the field
  options name but the relation no longer allows, and singletons, are no longer offered, and
  existing blocks of such a collection are read-only.
- **Discard Changes** did nothing for blocks linked with "Add Existing"; it now returns them to
  the item as it was linked. New blocks have no saved state, so it is no longer offered there.
- **Blocks that can contain themselves** (e.g. a section block with blocks of its own,
  sections included) made the interface analyse the block structure endlessly until the
  browser gave up.

### Fixed – copies (Duplicate, Add Existing → Copy)
- **Duplicate moved content of the original**: "Duplicate" and "Add Existing → Copy" sent the
  keys of the original's related rows (translations, files) with the copy, so the API moved
  them to the copy and the original - often used on many pages - lost them. Copies are now
  built like Directus' "Save as Copy": rows of related lists and nested blocks are created anew
  and existing Many-to-One-style related items are linked by key (see Upgrade notes), also for
  blocks that were just linked from the selector or come from a content version. A copy never
  moves rows of the original - also not rows its unsaved edits reference by key - and links
  languages, files, tags and records of `directus_*` collections instead of duplicating them.
- **Unsaved edits in copies**: a copy takes the block's unsaved edits like "Save as Copy":
  edits of its own fields and of its related lists are merged, edits of existing related items
  stay with the original, and a related item the edits create is created with the copy.
- **Copied lists can be edited before saving**: copied translations and other related lists
  are staged in the form Directus' own interfaces read, so the translations or Many-to-Many
  interface inside the unsaved copy shows the copied rows and edits them, and a second
  translation of the same language is not created.
- **What a copy contains**: the collection's Duplication Fields decide what is copied;
  Many-to-Any rows are limited to the collections they name, generated primary keys are
  cleared and manually entered ones kept, and the copy suffix is never added to relational or
  key fields. Fields whose relation the role cannot read, related items whose key could not be
  loaded, and links of a unique Many-to-One (a one-to-one record the copy cannot share; the save
  would fail on the unique column) are left out and reported ("Copied without some relations").
- **Nested interfaces in unsaved blocks**: a block that is not saved yet hands `+` as its key
  to nested native interfaces, like Directus does for new items, so they recognise items
  already selected there; its primary key field is hidden only when the key is generated, so a
  manual key can be entered.

### Fixed – delete dialog and usage
- **Deleting**: "Unassign" in the delete dialog deleted the junction row right away. "Delete
  permanently" deleted the junction first, ignored a failing item delete and reported
  success. "Remove All Deleted References" deleted rows immediately, also rows the user merely
  could not see. Unassigning and removing references are now staged; a permanent delete
  deletes the item first and changes nothing else when that fails (the API's message is
  shown), and says how many other places now show a deleted reference.
- **The delete dialog showed the usage of another block**: the usage check ran before the
  dialog opened; when a second check overlapped, the dialog showed one block with the usage of
  another and allowed "Delete permanently" without acknowledging the usages of the block
  shown. "Delete Everywhere" now opens the dialog at once ("Checking Usage...") and only the
  answer of the latest check counts.
- **Usage is checked again before deleting**: "Delete permanently" checks the usage again
  right before the delete. When the answer changed or could not be checked, nothing is
  deleted and the dialog shows the new answer.
- **Every other usage needs its acknowledgement**: further blocks of the same item on this
  page or in another field were not asked for. Every usage except the block being deleted
  ("This Block") now needs its own checkbox before a permanent delete; references grouped per
  relation (see below) need one checkbox per group.
- **Writes were repeated automatically**: a delete, a create or a save of the edit drawer that
  failed with a server error was sent again - a delete without a new usage check. Each is now
  sent once.
- **Usage was found in two tables only**: usage is read per relation that can reference the
  item - every Many-to-Any junction (whatever collections it allows today), Many-to-Many and
  translations junctions, and Many-to-One fields. A failed, forbidden or cut-off request, or a
  place the role cannot see, makes the usage "unverified" - never "not used" - and an
  unverified result still lists every place found. Places are named by their item's title
  where its collection has a simple display template or a title field, and collections whose
  primary key is not `id` are checked like any other. A block's own child rows (e.g. the images
  of a gallery block) and other Many-to-One fields that have a reverse field on the block
  collection (e.g. `articles.hero`) do not count in the usage badges; deleting the block clears
  or deletes them, so the delete dialog lists them grouped per relation ("20 items of
  gallery_items reference this block in gallery") with their titles and one acknowledgement
  per group.
- **Delete dialog when usage cannot be verified**: the dialog stayed blocked without
  explanation when the usage check failed or the block had no stored item, and told users to
  install expandable-blocks-api even when it was installed. It now names the actual reason
  (only administrators see every place, the role cannot read every place, a saved content
  version may use the item, the check failed, or the block has no stored item) and lets the
  user confirm the risk; unverified usage is never reported as "not used"
  ([#72](https://github.com/smartlabsAT/directus-expandable-blocks/issues/72)).
- **Usage counted other items**: usage locations were matched by id only, so an item of
  another collection with the same id counted as "this page".

### Fixed – content versions and drafts
- **Content versions and drafts**: their staged blocks were not shown and the next edit
  replaced them. The interface shows a version's or draft's changes, keeps the parts it does
  not display (e.g. edits of blocks the user cannot read) and saves into the version. Switching
  versions in the item header on Directus 11 is recognised, and a Directus 12 draft autosave -
  also the first one, which creates the draft - no longer reloads the list (the cursor stays in
  the field and new blocks stay open).
- **Staged changes are patched like Directus does**: the changes a version or draft holds - or
  a pasted raw value, or a value written by the API or a flow - are kept as they are and in
  their order. Edits are merged into the block's own entry or added in the order they were
  made, and removing a block keeps its staged edit and adds the removal, as in Directus'
  Many-to-Any interface. Staged edits of a linked item are kept also for roles without update
  permission on its collection.
- **Blocks pointed elsewhere by a staged change**: a block that a staged change points to
  another item, or to a collection the relation does not allow, a singleton or none, is passed
  on unchanged and shown read-only with only "Unassign" and Discard - edits never reach the
  item loaded before.
- **Switching versions** reloads the blocks when the field holds a pre-1.4 key list that the
  version has to explain, so a removal stored in one version is never applied in another and a
  failed load in one version does not lock the others. Directus 12's switch of an edited
  published item to its draft keeps the blocks as they are: no reload, and the cursor stays.
- **Key lists in versions**: a version saved with 1.3.x can hold a plain list of block keys.
  It is matched against Directus' version record, and a list that cannot be matched or read
  locks the field with a notice instead of saving a wrong removal. A nested field never reads
  the version record of its parent item.
- **Reordering in versions and drafts** writes the position of every block, like Directus' own
  interface, so the saved order matches the list.

### Fixed – permissions
- **Field permissions**: inline forms showed every field as editable. Fields the user may not
  read are hidden, fields outside the create or update permission are read-only, and a role
  that may create but not update blocks can fill in its new blocks. The header changes the
  status only where the status field is writable, and "Duplicate" needs the create permission.
- **Item rules of update permissions**: where an update permission has an item filter (e.g.
  only own items, or only drafts), every readable block counted as editable, and editing a
  block the rule excludes made the whole save fail with 403. Each block's item is now checked
  through Directus' item permissions: the block stays read-only until the answer arrives and,
  with one warning per load ("Some blocks are read-only"), when it cannot be read; its notice
  says why, and edits of items the user may not update are never sent. The "Add Existing" edit
  drawer checks the item it shows the same way; an item saved there is checked again, and when
  the user may no longer update it, the unsaved inline edits of that item are taken back with
  a warning.
- **Add Existing → Copy without create permission**: "Copy" was offered for collections the
  role may not create items in, and the staged copy made the save fail with 403. It is now
  offered only with the create permission.
- **Admin role**: role-based options (status change, sorting, adding, deleting, duplicating)
  did not recognise admins on Directus 11 and 12 (admin rights come from policies).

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
- **Collapsed blocks**: with the variables fixed, a grey strip showed under every collapsed
  block header and the blocks touched each other. Collapsed blocks now look like Directus'
  own list items - input background, the theme's border width and colour, 8px apart, and
  hover only darkens the border. The expanded block keeps its look.

### Fixed – item selector and primary keys
- **Column-width reset in the item selector**: "Reset all column widths" threw a
  `TypeError` because `ItemSelectorTable` wrapped `resetAllColumnWidths` in a bare object
  literal instead of `defineExpose`, so the method was never exposed
  ([#71](https://github.com/smartlabsAT/directus-expandable-blocks/issues/71)).
- **Primary keys other than `id`**: in collections keyed by a slug or another field, "Link"
  and "Copy" looked items up by `id`, added nothing and closed the drawer without a word. The
  selector now selects, links, copies and loads items by the collection's own primary key;
  row keys, ID badges and sorting by ID use it too.
- **`maxBlocks` with "Add Existing"**: the limit was checked only when the selector opened, so
  linking or copying several selected items could exceed it. A selection larger than the blocks
  the field still takes is refused ("You can add N more block(s).") and nothing is added.
- **Selection across pages**: only the items selected on the current page were linked or
  copied, while the counter counted every page. The selection is now kept by key across
  pages, like in Directus' own selection drawer.
- **Slow searches**: switching the collection or searching again while a search was still
  loading could show - and link - the results of the previous one. Older answers are ignored.
- **Item edit drawer**: editing an item from the "Add Existing" selector saves it immediately
  and everywhere it is used; the drawer now says so ("Save item now"), checks required fields
  before saving and applies the field permissions like the inline forms. Opening it for one
  item and then another could show the first item's data and save it into the second, and an
  item with the key `0` opened an empty drawer.
- **Unusual keys**: item keys such as `0` or `constructor` are handled like any other key in
  ID badges, titles and usage counts.
- **Selector settings of other users**: the selector read the first settings preset it found
  - possibly another user's - and saved changes into it. It now reads and writes only the
  current user's own preset.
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
  block. Usage is now read in batches - one request per relation that can reference the
  page's blocks, for up to 100 items and 4,000 query characters each, at most three at a
  time - shared and cached across the session and reloaded only when the set of linked items
  changes; a rate limit makes the usage "unverified" instead of "not used". A 99-block page in
  a data model with 12 Many-to-Any fields sends 12 usage requests (24 with UUID keys) and no
  availability check; every Many-to-Many or Many-to-One relation to a block collection adds
  one, and each Expandable Blocks field on the page sends its own. The delete dialog sends the
  same requests for its block, plus one per Many-to-One with a reverse field on the block
  collection, one content-version lookup and one title request per collection of the places
  found. Right before "Delete permanently" it checks the relations and versions again; an
  unchanged answer loads no titles again. The check typically takes well under a second (0.1 -
  0.25 s measured on a page with a few Many-to-Any junctions).
- **Item permissions** with an item filter are read with one request per block item, at most
  four at a time per field, and kept until the blocks are loaded again.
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
- **Usage without the companion in the shared API**: `useItemSelector` and
  `getItemUsage()` read usage through the native check (the selector needs the Directus
  app's relations store and shows no usage without it). `FeatureSet.relationChecking`,
  `usageTracking`, `deleteProtection` and `usageSummary` report the native check;
  `cascadeDelete` and `hasCustomApi` still report the companion.
- **`loadItemsWithRelations`** takes an optional `primaryKeyField` (default `'id'`); items
  of collections with another key are read through the native API.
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

Sorted by how likely they are to be met: normal editing first, then specific
configurations, rare combinations, and finally pasted raw values and API use.

#### Normal editing
- **Required fields in content versions and drafts**: inside a version (Directus 11) or a
  draft (Directus 12) the errors are shown at the block and its fields, but Directus does not
  check them when it saves or publishes the version or draft - it checks nested validation
  only when the item itself is saved. Directus' own translations interface behaves the same.
  Since 1.5.0 the README section "Protecting required block fields" shows how a NOT NULL
  constraint makes Directus check them on the server.
- **One permanent delete per save**: "Delete permanently" needs a field without unsaved
  changes, so after unassigning, editing or permanently deleting a block, save or discard
  before deleting the next item permanently.
- **Discard in content versions and drafts**: Discard on a block returns it to the main
  item's state, so the changes the version or draft holds for that block - junction fields
  such as a visibility toggle included - are removed as well.
- **Directus 12: "Delete permanently" creates a draft**: the first "Delete permanently" (or any
  block change) on a published item of a versioned collection creates a draft, like any edit.
  While a draft exists, later "Delete permanently" checks ask administrators to confirm on
  their own risk too ("A saved content version may still use it").
- **Directus 12: sort of a first new block**: a new block created as the very first edit of a
  published item (the edit that creates the draft) is stored in the draft without a sort value.
  It appears at the end of the list, where new blocks are added anyway, and any reorder writes
  all sort values.
- **Places without a title**: the usage lists show a place's title only when its collection
  has a simple display template or a title-like field; otherwise they show "collection #key".
- **"Select all" in the item selector** counts items selected on other pages too, like
  Directus' own table.

#### Specific configurations
- **Nested Expandable Blocks fields**: the required-field errors of an Expandable Blocks field
  inside a block count only while that block is expanded.
- **Roles need read access to every block collection of the field**: Directus hides a
  Many-to-Any relation from a role that cannot read all of the collections it allows, so the
  field cannot be edited by that role - Directus' own Many-to-Any interface fails the same way.
  The notice now names missing permissions as a cause; before it claimed that the field was
  not a Many-to-Any relation.
- **The same item in two fields**: "Delete permanently" in one field cannot see unsaved
  changes of the same item in another field of the form; saving them afterwards creates the
  deleted item again. The dialog asks to save or discard other changes first.
- **Shared one-to-one records in copies**: a one-to-one record expanded by the Duplication
  Fields (for example an SEO row) is shared by the copy and the original, as with Directus'
  "Save as Copy" - editing it in the copy changes it for the original too. Only when its field
  is unique in the database is it left out of the copy instead (reported).
- **Field-level create permissions in copies**: a copy includes the fields the role may read
  but not create (field-level create permissions); Directus then refuses the whole save. Keep
  such fields out of the collection's Duplication Fields for those roles.
- **More blocks than the server's query limit**: a field holding more blocks than the server's
  `QUERY_LIMIT_MAX` (no limit by default) is locked with a notice and cannot be edited in the
  interface.
- **New related items with a manual key in copies**: a related item with a manually entered
  key that was created in the same unsaved session is linked by the copy, not created. If the
  original no longer creates it when the item is saved, the save fails or Directus creates the
  item holding only its key.
- **Copied rows with a manual key**: a copied related row whose primary key was entered
  manually keeps that key, as with "Save as Copy", so saving the copy fails on the duplicate
  key.
- **Manual key of an existing item in a new block**: a new block whose manually entered
  primary key belongs to an existing item updates that item on save instead of creating one,
  as in Directus' own interface.
- **Item rules of delete and field permissions**: item filters of the delete permission and
  item-specific field rules are not checked per block. "Delete permanently" follows the
  collection's delete permission and shows the API's error when an item rule denies it; inline
  forms use the collection's field permissions, and the server enforces the rest on save.
- **Items saved in the edit drawer**: after an item is saved in the "Add Existing" edit
  drawer, a block on the page that shows the same item keeps showing its previous data until
  the page is reloaded.
- **Reverse field of a Many-to-One in the usage badges**: a Many-to-One from another
  collection to a block collection that has a reverse (One-to-Many) field on the block
  collection is taken for the block's own child rows: the usage badges and the "Add Existing"
  selector do not count it. The delete dialog does check it and lists its items grouped per
  relation, with one acknowledgement each ("at least N items" when the server cut the answer
  off).
- **Content versions of block collections**: if content versions are enabled for a block
  collection, a saved version of any of its blocks - also through the block's own translations
  or child items - makes "Delete permanently" in that collection ask to confirm on your own
  risk.

#### Rare combinations
- **Links made during a permanent delete**: a link to the item created after the last usage
  check and before the server deletes the item is not seen.
- **Field changes during a permanent delete**: when the field value changes while "Delete
  permanently" runs, the block's removal is not staged - the blocks are reloaded with a
  warning, and the block has to be unassigned (or "Remove All Deleted References" used)
  before saving. A value arriving then that still holds the deleted item's data can create it
  again on save.
- **New links to a deleted item**: linking an item that was deleted permanently in the same
  session shows a deleted reference, but saving adds the link; remove it with "Remove
  Reference".
- **Items deleted before the save**: a related item that is deleted elsewhere between
  "Duplicate" or "Add Existing" and the save is created again without content, as with
  Directus' own "Add Existing".
- **Nested edits in a related row before copying**: rows added to or removed from a list
  inside a related row's drawer are not part of a copy made before saving, as with "Save as
  Copy".
- **Duplication Fields the role cannot read**: a Duplication Field - or the key of a related
  item - that the role cannot read behind a relation it can read makes the copy's request fail
  with 403, and no copy is made. Inside copied rows, a related item loaded without its key is
  created anew, as with "Save as Copy".
- **Copy skips unloadable items**: "Add Existing → Copy" skips an item that cannot be loaded
  for any reason; the warning names missing read permission as the likely cause.
- **Editing right after a version switch**: an edit made before the item of the new version
  has loaded can carry the previous version's block changes into it - wait until the item has
  loaded.
- **Locked lists in content versions**: a list whose stored blocks cannot be matched in the
  version is locked with a notice - a 1.3.x key list the version record does not explain, a
  nested Expandable Blocks field whose key list differs from its loaded rows (e.g. more nested
  blocks than the query limit), or such a key list for a role that cannot read content
  versions. Directus 11.11 - 11.14 hand no version to interfaces, so the version record is
  always read through the API there.
- **Changed version records**: when another editor replaces the stored changes of a version
  while its id, key and the field value stay the same, the blocks pick this up only with the
  next change, version switch or page reload. A lock that exists while a Directus 12 draft is
  not saved yet (a failed load or a locked list) also ends that way, not with the draft's
  first save.
- **Reloads while working**: when the blocks reload (a version switch, a value changed
  elsewhere), the list is read-only for one round trip - a focused input can lose focus - and
  an open dialog or drawer refuses its action ("Blocks were reloaded"); repeat it.
- **Duplicate during the first edit**: a Duplicate or "Add Existing → Copy" that is still being
  prepared when the first edit moves the item to its draft is refused with "Blocks were
  reloaded" - repeat it.
- **Failed writes are not repeated**: a delete, copy or drawer save that fails - also one
  whose answer was lost - is not sent again automatically; start it again (a delete with a new
  usage check).
- **Permission re-checks after a save in the selector**: when an item is denied after a save
  in the edit drawer, only its inline edits are taken back - changes a draft or version holds
  for it stay. When that check fails, the edits stay, the block is read-only until the next
  load and the server decides on save.
- **Saves in layout-blocks**: an item saved in the selector drawer of the layout-blocks
  extension does not make Expandable Blocks fields on the page check its permission again
  (the two extensions are separate bundles).
- **Usage that cannot be read in one request**: when a batch matches more usage rows than the
  server's `QUERY_LIMIT_MAX`, or a system collection endpoint returns no row count, the usage
  is shown as unverified with the places found; in the first case the delete dialog's
  single-item check usually gives the full answer.
- **Cached usage answers**: with Directus' HTTP cache on, without automatic purging, behind a
  proxy that strips the app's referer, a usage answer can be stale.
- **Version check on very large data models**: the check for saved versions sends one long
  list of collections; if a proxy limits the URL length, the check fails and "Delete
  permanently" asks to confirm on your own risk.

#### Pasted raw values and API
- **Staged values the interface cannot show**: a block that a pasted raw value or an
  API-written version points to another item, an item that cannot be loaded, several updates
  or no valid collection is read-only until saved. It shows the item loaded before and offers
  only "Unassign" and Discard.
- **Several blocks editing the same item**: when a staged value holds a later edit of the
  same item through another block, that edit wins over an inline edit, as in Directus' own
  interface.
- **Pasted key lists on the main item**: a pasted list of block keys does not remove the
  blocks it leaves out, as with Directus' own Many-to-Any interface - the loaded list can be
  cut at the query limit, so a missing key is no removal.
- **`getItemUsage()` of the exported API client** returns `null` before an interface or
  selector has registered the data model, and for every role but administrators (usage not
  verified).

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