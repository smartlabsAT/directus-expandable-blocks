import { describe, it, expect, vi } from 'vitest';
import { get, merge, set } from 'lodash-es';
import { buildItemCopy, buildLocalItemCopy, buildLocalItemCopyResult, applyO2MDelta } from '@/services/item-copy';
import { logWarn } from '@/utils/logger-wrapper';

vi.mock('@/utils/logger-wrapper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/logger-wrapper')>()),
  logWarn: vi.fn(),
}));

const fields = [
  // An integer primary key is auto-increment in Directus: a generated key (native clearPrimaryKey removes it)
  { field: 'id', type: 'integer', schema: { is_primary_key: true, has_auto_increment: true }, meta: {} },
  { field: 'title', type: 'string', meta: {} },
  { field: 'user_created', type: 'uuid', meta: { special: ['user-created'] } },
  { field: 'translations', type: 'alias', meta: { special: ['translations'] } },
  { field: 'gallery', type: 'alias', meta: { special: ['m2m'] } },
];
const relations = [
  { collection: 'headline_translations', field: 'headline_id', related_collection: 'headline', meta: { one_field: 'translations', junction_field: 'languages_code' } },
  { collection: 'headline_files', field: 'headline_id', related_collection: 'headline', meta: { one_field: 'gallery', junction_field: 'directus_files_id' } },
  // second relations of the junctions (junction -> related item), as in the Directus relations store
  { collection: 'headline_translations', field: 'languages_code', related_collection: 'languages', meta: { junction_field: 'headline_id' } },
  { collection: 'headline_files', field: 'directus_files_id', related_collection: 'directus_files', meta: { junction_field: 'headline_id' } },
];
/**
 * R38: the copy stages relational lists as native change sets - native list interfaces read a plain
 * array as "no change" (use-relation-multiple 87-97) and would drop the copied rows on the next edit
 */
const created = (rows: unknown[]) => ({ create: rows, update: [], delete: [] });
/*
 * G2-2 #4/#5: junction rows reference an existing target in the shape native "Add Existing" stages
 * (use-relation-multiple select(), translations create()): `{ pk: key }`, never a bare key, and the
 * reverse field set to "+" (the new item's key) - except translations, which native creates without it
 */

const deps = (item: Record<string, unknown>, duplicationFields: string[] | null = null) => {
  const api = { get: vi.fn().mockResolvedValue({ data: { data: item } }) };
  return {
    api,
    getFields: () => fields,
    getRelationsForCollection: () => relations,
    getPrimaryKeyField: (collection: string) => (collection === 'headline_translations' ? 'tid' : 'id'),
    getDuplicationFields: () => duplicationFields,
    canRead: () => true,
  };
};

describe('buildItemCopy', () => {
  it('copies o2m rows as new rows and never sends their keys (B1)', async () => {
    const d = deps({ id: 223, title: 'Hello', user_created: 'u1',
      translations: [{ tid: 28, headline_id: 223, languages_code: 'de', title: 'Hallo' }, { tid: 29, headline_id: 223, languages_code: 'en', title: 'Hi' }],
      gallery: [{ id: 5, headline_id: 223, directus_files_id: 'f1' }] });
    const { item, skipped } = await buildItemCopy(d, 'headline', 223, {});
    // G2-2 #4/#5: an existing junction target is referenced like native Add Existing ({ pk: key }, reverse field '+' except translations)
    expect(item).toEqual({
      title: 'Hello (Copy)',
      translations: created([{ languages_code: { id: 'de' }, title: 'Hallo' }, { languages_code: { id: 'en' }, title: 'Hi' }]),
      gallery: created([{ headline_id: '+', directus_files_id: { id: 'f1' } }]),
    });
    expect(skipped).toEqual([]);
    expect(d.api.get).toHaveBeenCalledWith('/items/headline/223', { params: {
      fields: ['*', 'translations.*', 'gallery.*'],
      deep: { translations: { _limit: -1 }, gallery: { _limit: -1 } },
    } });
  });

  it('drops alias values that are still bare keys', async () => {
    const d = deps({ id: 1, title: 'x', translations: [28, 29] });
    expect((await buildItemCopy(d, 'headline', 1, {})).item).toEqual({ title: 'x (Copy)' });
  });

  it('respects item_duplication_fields and links expanded junction targets by key (R35: shared items are not duplicated)', async () => {
    const d = deps({ id: 1, title: 'x', gallery: [{ id: 5, directus_files_id: { id: 'f1', title: 'F' } }] }, ['title', 'gallery.directus_files_id.*']);
    const { item } = await buildItemCopy(d, 'headline', 1, {});
    // G2-2 #4/#5: an existing junction target is referenced like native Add Existing ({ pk: key }, reverse field '+' except translations)
    expect(item).toEqual({ title: 'x (Copy)', gallery: created([{ headline_id: '+', directus_files_id: { id: 'f1' } }]) });
    // R36: native loads related rows with their key (findExistingRelatedItems, use-item 404)
    expect(d.api.get.mock.calls[0][1].params.fields).toEqual(['title', 'gallery.directus_files_id.*', 'gallery.id']);
  });

  it('applies unsaved edits, including nested change sets, before clearing keys', async () => {
    const d = deps({ id: 1, title: 'x', translations: [{ tid: 28, languages_code: 'de', title: 'alt' }, { tid: 29, languages_code: 'en', title: 'old' }] });
    const edits = { title: 'edited', translations: { create: [{ languages_code: 'fr', title: 'nouveau' }], update: [{ tid: 28, title: 'neu' }], delete: [29] } };
    expect((await buildItemCopy(d, 'headline', 1, edits)).item).toEqual({
      title: 'edited (Copy)',
      // G2-2 #4/#5: an existing junction target is referenced like native Add Existing ({ pk: key }, reverse field '+' except translations)
      translations: created([{ languages_code: { id: 'de' }, title: 'neu' }, { languages_code: { id: 'fr' }, title: 'nouveau' }]),
    });
  });

  it('leaves out relations the user cannot read and reports them', async () => {
    const d = { ...deps({ id: 1, title: 'x' }), canRead: (c: string) => c !== 'headline_files' };
    const { skipped } = await buildItemCopy(d, 'headline', 1, {});
    expect(skipped).toEqual(['gallery']);
    expect(d.api.get.mock.calls[0][1].params.fields).toEqual(['*', 'translations.*']);
  });
});

describe('buildItemCopy with nested m2a blocks', () => {
  const m2aRelations = [
    { collection: 'headline_blocks', field: 'headline_id', related_collection: 'headline', meta: { one_field: 'blocks', junction_field: 'item' } },
    { collection: 'headline_blocks', field: 'item', related_collection: null, meta: { one_collection_field: 'collection', junction_field: 'headline_id' } },
  ];

  it('deep-copies expanded m2a items with the primary key of their own collection', async () => {
    const api = { get: vi.fn().mockResolvedValue({ data: { data: {
      id: 5, title: 'x',
      blocks: [{ id: 9, headline_id: 5, collection: 'content_text', item: { uuid: 'u-1', body: 'Nested' } }],
    } } }) };
    const { item } = await buildItemCopy({
      api,
      getFields: () => [],
      getRelationsForCollection: () => m2aRelations,
      getPrimaryKeyField: (collection: string) => (collection === 'content_text' ? 'uuid' : 'id'),
      getDuplicationFields: () => ['title', 'blocks.*', 'blocks.item:content_text.*'],
      canRead: () => true,
    }, 'headline', 5, {});

    expect(item).toEqual({ title: 'x (Copy)', blocks: created([{ collection: 'content_text', item: { body: 'Nested' } }]) });
  });

  it('links nested m2a items by key when they are not expanded', async () => {
    const api = { get: vi.fn().mockResolvedValue({ data: { data: {
      id: 5, title: 'x',
      blocks: [{ id: 9, headline_id: 5, collection: 'content_text', item: 'u-1' }],
    } } }) };
    const { item } = await buildItemCopy({
      api,
      getFields: () => [],
      getRelationsForCollection: () => m2aRelations,
      getPrimaryKeyField: () => 'id',
      getDuplicationFields: () => null,
      canRead: () => true,
    }, 'headline', 5, {});

    // G2-2 #4/#5: an existing junction target is referenced like native Add Existing ({ pk: key }, reverse field '+' except translations)
    expect(item).toEqual({ title: 'x (Copy)', blocks: created([{ headline_id: '+', collection: 'content_text', item: { id: 'u-1' } }]) });
  });
});

describe('buildItemCopy with relations of the copied rows (second level)', () => {
  // faq --o2m items--> faq_items --translations--> faq_items_translations;
  // headline --m2a blocks--> content_headline --translations--> content_headline_translations
  const relations = [
    { collection: 'faq_items', field: 'faq_id', related_collection: 'faq', meta: { one_field: 'items' } },
    { collection: 'faq_items_translations', field: 'faq_items_id', related_collection: 'faq_items', meta: { one_field: 'translations', junction_field: 'languages_code' } },
    { collection: 'faq_items_translations', field: 'languages_code', related_collection: 'languages', meta: { junction_field: 'faq_items_id' } },
    { collection: 'headline_blocks', field: 'headline_id', related_collection: 'headline', meta: { one_field: 'blocks', junction_field: 'item' } },
    { collection: 'headline_blocks', field: 'item', related_collection: null, meta: { one_collection_field: 'collection', junction_field: 'headline_id' } },
    { collection: 'content_headline_translations', field: 'content_headline_id', related_collection: 'content_headline', meta: { one_field: 'translations', junction_field: 'languages_code' } },
  ];
  const deps = (item: Record<string, unknown>, duplicationFields: string[] | null = null) => ({
    api: { get: vi.fn().mockResolvedValue({ data: { data: item } }) },
    getFields: () => [],
    getRelationsForCollection: (collection: string) => relations.filter((r) => r.collection === collection || r.related_collection === collection),
    getPrimaryKeyField: () => 'id',
    getDuplicationFields: () => duplicationFields,
    canRead: () => true,
  });

  it('never sends keys of rows related to a copied row (they would be moved, B1)', async () => {
    const { item } = await buildItemCopy(deps({
      id: 1, title: 'FAQ',
      items: [{ id: 10, faq_id: 1, question: 'Q', translations: [71, 72] }],
    }), 'faq', 1, {});

    expect(item).toEqual({ title: 'FAQ (Copy)', items: created([{ question: 'Q' }]) });
  });

  it('copies expanded rows of a copied row as new rows', async () => {
    const { item } = await buildItemCopy(deps({
      id: 1, title: 'FAQ',
      items: [{ id: 10, faq_id: 1, question: 'Q', translations: [{ id: 71, faq_items_id: 10, languages_code: 'de', answer: 'A' }] }],
    }, ['title', 'items.*', 'items.translations.*']), 'faq', 1, {});

    // G2-2 #4/#5: the language is referenced like native Add Existing (no fields store here, so no translations special: reverse field set)
    expect(item).toEqual({ title: 'FAQ (Copy)', items: created([{ question: 'Q', translations: created([{ faq_items_id: '+', languages_code: { id: 'de' }, answer: 'A' }]) }]) });
  });

  it('never sends keys of rows related to an expanded junction item', async () => {
    const { item } = await buildItemCopy(deps({
      id: 5, title: 'x',
      blocks: [{ id: 9, headline_id: 5, collection: 'content_headline', item: { id: 223, headline: 'H', translations: [28, 29] } }],
    }, ['title', 'blocks.*', 'blocks.item:content_headline.*']), 'headline', 5, {});

    expect(item).toEqual({ title: 'x (Copy)', blocks: created([{ collection: 'content_headline', item: { headline: 'H' } }]) });
  });

  it('never keeps such keys in a copy of an unsaved block either', () => {
    const item = buildLocalItemCopy(deps({}), 'faq', {
      title: 'Staged',
      items: { create: [{ question: 'Q', translations: [71] }], update: [], delete: [] },
    });

    expect(item).toEqual({ title: 'Staged (Copy)', items: created([{ question: 'Q' }]) });
  });
});

describe('buildLocalItemCopy', () => {
  it('never keeps keys of existing related rows in a copy of an unsaved block (B1)', () => {
    const item = buildLocalItemCopy(deps({}), 'headline', {
      id: 223,
      title: 'Staged',
      user_created: 'u1',
      translations: [28, { tid: 29, headline_id: 223, languages_code: 'en', title: 'Hi' }, { languages_code: 'de', title: 'Hallo' }],
      gallery: { create: [{ directus_files_id: 'f2' }], update: [{ id: 5, sort: 2 }], delete: [6] },
    });

    expect(item).toEqual({
      title: 'Staged (Copy)',
      // G2-2 #4/#5: an existing junction target is referenced like native Add Existing ({ pk: key }, reverse field '+' except translations)
      translations: created([{ languages_code: { id: 'en' }, title: 'Hi' }, { languages_code: { id: 'de' }, title: 'Hallo' }]),
      gallery: created([{ headline_id: '+', directus_files_id: { id: 'f2' } }]),
    });
  });

  it('keeps plain fields and drops relations that hold no new rows', () => {
    const item = buildLocalItemCopy(deps({}), 'headline', { title: 'Local', translations: [28, 29] });

    expect(item).toEqual({ title: 'Local (Copy)' });
  });
});

describe('applyO2MDelta', () => {
  it('applies update/delete by key and appends creates', () => {
    expect(applyO2MDelta([{ k: 1, v: 'a' }, { k: 2, v: 'b' }], { create: [{ v: 'c' }], update: [{ k: 1, v: 'A' }], delete: [2] }, 'k'))
      .toEqual([{ k: 1, v: 'A' }, { v: 'c' }]);
  });
});

describe('M2O relations of a copy are linked by key (#2)', () => {
  const m2oRelations = [
    ...relations,
    { collection: 'headline', field: 'author', related_collection: 'authors', meta: {} },
    { collection: 'headline_translations', field: 'editor', related_collection: 'authors', meta: {} },
    { collection: 'headline', field: 'item', related_collection: null, meta: { one_collection_field: 'collection' } },
  ];
  const withM2o = (item: Record<string, unknown>, duplicationFields: string[] | null = null) => ({
    ...deps(item, duplicationFields),
    getRelationsForCollection: () => m2oRelations,
    getPrimaryKeyField: (collection: string) => (collection === 'headline_translations' ? 'tid' : collection === 'authors' ? 'aid' : 'id'),
  });

  it('links an expanded m2o object by key instead of staging a nested update of the shared row', async () => {
    const d = withM2o({ id: 10, title: 'T', author: { aid: 4, name: 'alt' } }, ['title', 'author.*']);
    const { item } = await buildItemCopy(d, 'headline', 10, {});
    // Like native Save as Copy - linked by key (user decision 2026-12-08, replaces R37's duplicate)
    expect(item).toEqual({ title: 'T (Copy)', author: 4 });
  });

  it('keeps a bare m2o key and leaves out a loaded object whose key was not loaded', async () => {
    expect((await buildItemCopy(withM2o({ id: 1, author: 4 }), 'headline', 1, {})).item.author).toBe(4);
    // Loaded fields are never written: without its key the author cannot be linked, so it is left out (fail closed, like R39)
    expect((await buildItemCopy(withM2o({ id: 1, author: { name: 'new' } }), 'headline', 1, {})).item).not.toHaveProperty('author');
  });

  it('reports a loaded m2o left out because its key was not loaded (skipped and log), unless the edits set it', async () => {
    const { item, skipped } = await buildItemCopy(withM2o({ id: 1, title: 'x', author: { name: 'Alice' } }, ['title', 'author.name']), 'headline', 1, {});

    // The user is told why the copy has no author ("Copied without some relations"); the log names field and collection
    expect(item).toEqual({ title: 'x (Copy)' });
    expect(skipped).toEqual(['author']);
    expect(logWarn).toHaveBeenCalledWith(expect.any(String), { collection: 'headline', fields: ['author'] });
    // An author set by the unsaved edits replaces the loaded one: nothing is left out
    const edited = await buildItemCopy(withM2o({ id: 1, title: 'x', author: { name: 'Alice' } }, ['title', 'author.name']), 'headline', 1, { author: 9 });
    expect(edited).toEqual({ item: { title: 'x (Copy)', author: 9 }, skipped: [] });
  });

  it('reduces m2o objects inside copied o2m rows, and still copies the o2m rows as new rows', async () => {
    const d = withM2o({ id: 1, title: 'x', translations: [{ tid: 28, headline_id: 1, languages_code: 'de', editor: { aid: 7, name: 'E' } }] });
    // G2-2 #4/#5: an existing junction target is referenced like native Add Existing ({ pk: key }, reverse field '+' except translations)
    expect((await buildItemCopy(d, 'headline', 1, {})).item.translations).toEqual(created([{ languages_code: { id: 'de' }, editor: 7 }]));
  });

  it('links a keyed m2o object of a copy of an unsaved block by key', () => {
    // A keyed object of the edits is an existing item: linked, its edits stay with the original
    expect(buildLocalItemCopy(withM2o({}), 'headline', { id: 'new_1', title: 'L', author: { aid: 4, name: 'alt' } })).toEqual({ title: 'L (Copy)', author: 4 });
  });

  it('links a keyed m2o object of the unsaved edits by key', async () => {
    const d = withM2o({ id: 1, title: 'x', author: 4 });
    // A keyed object of the edits is an existing item: linked, the copy never carries its edits
    expect((await buildItemCopy(d, 'headline', 1, { author: { aid: 9, name: 'n' } })).item.author).toBe(9);
  });
});

describe('a unique m2o - a real one-to-one link - is left out of copies (final review #5)', () => {
  /** headline.seo_id is unique (a 1:1 SEO row), headline.author is not; nested blocks hold their own unique seo_id */
  const uniqueFields: Record<string, unknown[]> = {
    headline: [
      ...fields,
      { field: 'seo_id', type: 'integer', schema: { is_unique: true }, meta: { special: ['m2o'] } },
      { field: 'author', type: 'integer', schema: { is_unique: false }, meta: { special: ['m2o'] } },
    ],
    content_text: [
      { field: 'id', type: 'integer', schema: { is_primary_key: true, has_auto_increment: true }, meta: {} },
      { field: 'seo_id', type: 'integer', schema: { is_unique: true }, meta: { special: ['m2o'] } },
    ],
  };
  const uniqueRelations = [
    ...relations,
    { collection: 'headline', field: 'seo_id', related_collection: 'seo', meta: {} },
    { collection: 'headline', field: 'author', related_collection: 'authors', meta: {} },
    { collection: 'content_text', field: 'seo_id', related_collection: 'seo', meta: {} },
    { collection: 'headline_blocks', field: 'headline_id', related_collection: 'headline', meta: { one_field: 'blocks', junction_field: 'item' } },
    { collection: 'headline_blocks', field: 'item', related_collection: null, meta: { one_collection_field: 'collection', junction_field: 'headline_id' } },
  ];
  const withUnique = (item: Record<string, unknown>, duplicationFields: string[] | null = null) => ({
    ...deps(item, duplicationFields),
    getFields: (collection: string) => uniqueFields[collection] ?? [],
    getRelationsForCollection: () => uniqueRelations,
  });

  it('leaves out a loaded unique m2o - an expanded object or a bare key - and reports it; a plain m2o stays linked', async () => {
    const expanded = await buildItemCopy(withUnique({ id: 1, title: 'x', seo_id: { id: 3, title: 'SEO' }, author: 4 }, ['title', 'seo_id.*', 'author']), 'headline', 1, {});
    const bare = await buildItemCopy(withUnique({ id: 1, title: 'x', seo_id: 3, author: 4 }), 'headline', 1, {});

    // Linking the same SEO row would make the save fail on the unique column
    for (const copy of [expanded, bare]) expect(copy).toEqual({ item: { title: 'x (Copy)', author: 4 }, skipped: ['seo_id'] });
  });

  it('leaves out an existing item the unsaved edits link there, but creates a new one they hold', async () => {
    const linked = await buildItemCopy(withUnique({ id: 1, title: 'x' }), 'headline', 1, { seo_id: { id: 7, title: 'Other' } });
    const created = await buildItemCopy(withUnique({ id: 1, title: 'x' }), 'headline', 1, { seo_id: { title: 'New SEO' } });

    expect(linked).toEqual({ item: { title: 'x (Copy)' }, skipped: ['seo_id'] });
    expect(created).toEqual({ item: { title: 'x (Copy)', seo_id: { title: 'New SEO' } }, skipped: [] });
  });

  it('leaves it out of a nested block copied with the item, and reports it', async () => {
    const d = withUnique({ id: 1, title: 'x', blocks: [{ id: 9, headline_id: 1, collection: 'content_text', item: { id: 5, seo_id: 3 } }] },
      ['title', 'blocks.*', 'blocks.item:content_text.*']);

    const { item, skipped } = await buildItemCopy(d, 'headline', 1, {});

    expect(item).toEqual({ title: 'x (Copy)', blocks: created([{ collection: 'content_text', item: {} }]) });
    expect(skipped).toEqual(['seo_id']);
  });

  it('leaves it out of a copy of an unsaved block, and reports it', () => {
    const source = { id: 'new_1', title: 'L', seo_id: 3, author: 4 };

    expect(buildLocalItemCopyResult(withUnique({}), 'headline', source)).toEqual({ item: { title: 'L (Copy)', author: 4 }, skipped: ['seo_id'] });
    expect(buildLocalItemCopy(withUnique({}), 'headline', source)).toEqual({ title: 'L (Copy)', author: 4 });
  });
});

describe('o2m arrays and partial change sets in the unsaved edits (#10)', () => {
  const saved = () => deps({ id: 10, title: 'T', translations: [{ tid: 28, headline_id: 10, languages_code: 'de', title: 'Hallo' }, { tid: 29, headline_id: 10, languages_code: 'en', title: 'Hi' }] });

  it('an empty array removes every loaded row from the copy', async () => {
    expect((await buildItemCopy(saved(), 'headline', 10, { translations: [] })).item.translations).toBeUndefined();
  });

  it('an array of keys keeps only the listed rows', async () => {
    // G2-2 #4/#5: an existing junction target is referenced like native Add Existing ({ pk: key }, reverse field '+' except translations)
    expect((await buildItemCopy(saved(), 'headline', 10, { translations: [29] })).item.translations).toEqual(created([{ languages_code: { id: 'en' }, title: 'Hi' }]));
    expect((await buildItemCopy(saved(), 'headline', 10, { translations: [{ tid: 28 }] })).item.translations).toEqual(created([{ languages_code: { id: 'de' }, title: 'Hallo' }]));
  });

  it('objects without a key in the array are appended as new rows', async () => {
    const edits = { translations: [28, { languages_code: 'fr', title: 'Salut' }] };
    // G2-2 #4/#5: an existing junction target is referenced like native Add Existing ({ pk: key }, reverse field '+' except translations)
    expect((await buildItemCopy(saved(), 'headline', 10, edits)).item.translations).toEqual(created([
      { languages_code: { id: 'de' }, title: 'Hallo' },
      { languages_code: { id: 'fr' }, title: 'Salut' },
    ]));
  });

  it('a partial change set no longer throws', async () => {
    const edits = { translations: { update: [{ tid: 28, title: 'T' }] } };
    // G2-2 #4/#5: an existing junction target is referenced like native Add Existing ({ pk: key }, reverse field '+' except translations)
    expect((await buildItemCopy(saved(), 'headline', 10, edits)).item.translations).toEqual(created([
      { languages_code: { id: 'de' }, title: 'T' },
      { languages_code: { id: 'en' }, title: 'Hi' },
    ]));
  });

  it('applyO2MDelta treats missing lists as empty', () => {
    expect(applyO2MDelta([{ k: 1 }], { delete: [1] }, 'k')).toEqual([]);
    expect(applyO2MDelta([{ k: 1 }], { create: [{ v: 1 }] }, 'k')).toEqual([{ k: 1 }, { v: 1 }]);
  });
});

describe('junction targets and nested m2o objects (R35)', () => {
  const rels = [
    ...relations,
    { collection: 'authors', field: 'country', related_collection: 'countries', meta: {} },
    { collection: 'headline', field: 'author', related_collection: 'authors', meta: {} },
  ];
  const pks: Record<string, string> = { headline_translations: 'tid', languages: 'code', authors: 'aid', countries: 'cid' };
  const withRels = (item: Record<string, unknown>) => ({
    ...deps(item),
    getRelationsForCollection: () => rels,
    getPrimaryKeyField: (collection: string) => pks[collection] ?? 'id',
  });

  it('links an expanded languages_code of a translation by its key', async () => {
    const d = withRels({ id: 1, translations: [{ tid: 28, headline_id: 1, languages_code: { code: 'de', name: 'German' }, title: 'Hallo' }] });
    // G2-2 #4/#5: an existing junction target is referenced like native Add Existing ({ pk: key }, reverse field '+' except translations)
    expect((await buildItemCopy(d, 'headline', 1, {})).item.translations).toEqual(created([{ languages_code: { code: 'de' }, title: 'Hallo' }]));
  });

  it('creates a new m2o object of the edits and links the m2o objects inside it', async () => {
    const d = withRels({ id: 1, author: { name: 'loaded', country: { cid: 3, name: 'AT' } } });
    // Loaded fields are never written: the loaded author without its key is left out (not duplicated as under R37)
    expect((await buildItemCopy(d, 'headline', 1, {})).item).not.toHaveProperty('author');
    // A new author of the edits is created with the copy; the country inside it is a shared row, linked by key
    expect((await buildItemCopy(d, 'headline', 1, { author: { name: 'new', country: { cid: 3, name: 'AT' } } })).item.author).toEqual({ name: 'new', country: 3 });
  });

  it('an object with a key in an o2m array updates its loaded row; unloaded keys are ignored', async () => {
    const d = withRels({ id: 1, translations: [{ tid: 28, headline_id: 1, languages_code: 'de', title: 'Hallo' }] });
    const edits = { translations: [{ tid: 28, title: 'X' }, { tid: 99, title: 'ghost' }] };
    // G2-2 #4/#5: an existing junction target is referenced like native Add Existing ({ pk: key }, reverse field '+' except translations)
    expect((await buildItemCopy(d, 'headline', 1, edits)).item.translations).toEqual(created([{ languages_code: { code: 'de' }, title: 'X' }]));
  });
});

// =============================================================================================
// R36: copies follow Directus' native "Save as Copy" (use-item/index.ts saveAsCopy, v12.7.0
// 227-458); acceptance tests from Codex G2 round 1 (#1-#11)
// =============================================================================================
describe('native Save as Copy (R36)', () => {
  // blocks --m2o author--> authors --o2m articles--> articles
  // blocks --m2o name--> colors (string key)
  // blocks --o2m children--> block_children
  // blocks --m2a content--> blocks_content --a2o item--> text
  // blocks is itself the junction of an M2A on pages: a2o subject (+ subject_collection)
  const nativeRelations = [
    { collection: 'blocks', field: 'author', related_collection: 'authors', meta: { one_field: null } },
    { collection: 'articles', field: 'author_id', related_collection: 'authors', meta: { one_field: 'articles' } },
    { collection: 'blocks', field: 'name', related_collection: 'colors', meta: {} },
    { collection: 'block_children', field: 'block_id', related_collection: 'blocks', meta: { one_field: 'children' } },
    { collection: 'blocks_content', field: 'block_id', related_collection: 'blocks', meta: { one_field: 'content', junction_field: 'item' } },
    { collection: 'blocks_content', field: 'item', related_collection: null, meta: { one_collection_field: 'collection', junction_field: 'block_id' } },
    { collection: 'blocks', field: 'subject', related_collection: null, meta: { one_collection_field: 'subject_collection', junction_field: 'page_id' } },
    { collection: 'blocks', field: 'page_id', related_collection: 'pages', meta: { one_field: 'sections', junction_field: 'subject' } },
    { collection: 'blocks', field: 'image', related_collection: 'directus_files', meta: {} },
    { collection: 'blocks', field: 'owner', related_collection: 'directus_users', meta: {} },
    { collection: 'block_children', field: 'image', related_collection: 'directus_files', meta: {} },
  ];

  type Data = Record<string, unknown>;
  const isObj = (value: unknown): value is Data => typeof value === 'object' && value !== null && !Array.isArray(value);
  const keyOf = (value: unknown): unknown => (Array.isArray(value) ? value.map(keyOf) : isObj(value) ? value.id : value);
  const mergeProjection = (a: unknown, b: unknown): unknown => {
    if (isObj(a) && isObj(b)) {
      const out: Data = { ...a };
      for (const [key, value] of Object.entries(b)) out[key] = key in out ? mergeProjection(out[key], value) : value;
      return out;
    }
    if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) return a.map((entry, index) => mergeProjection(entry, b[index]));
    return isObj(b) || Array.isArray(b) ? b : a ?? b;
  };
  /** What the REST API returns for `fields` (every key is "id"): relations without sub fields are keys */
  const project = (node: unknown, paths: string[]): unknown => {
    if (Array.isArray(node)) return node.map((entry) => project(entry, paths));
    if (!isObj(node)) return node;
    let out: Data = {};
    for (const path of paths) {
      const [head, ...rest] = path.split('.');
      if (head === '*') {
        for (const [key, value] of Object.entries(node)) if (!(key in out)) out[key] = keyOf(value);
        continue;
      }
      const field = head.split(':')[0];
      if (!(field in node)) continue;
      const value = rest.length === 0 ? keyOf(node[field]) : project(node[field], [rest.join('.')]);
      out = mergeProjection(out, { [field]: value }) as Data;
    }
    return out;
  };
  /** The REST API's `deep[<list>][_filter]` with `{ field: { _in } }` conditions on (nested) lists */
  const applyDeep = (node: unknown, deep: unknown): unknown => {
    if (!isObj(node) || !isObj(deep)) return node;
    const out: Data = { ...node };
    for (const [field, query] of Object.entries(deep)) {
      if (field.startsWith('_') || !isObj(query) || !Array.isArray(out[field])) continue;
      const conditions = isObj(query._filter) ? Object.entries(query._filter) : [];
      out[field] = (out[field] as unknown[])
        .filter((row) => conditions.every(([key, condition]) => isObj(row) && ((condition as { _in: unknown[] })._in).includes(row[key])))
        .map((row) => applyDeep(row, query));
    }
    return out;
  };
  const restApi = (stored: Data) => ({
    get: vi.fn(async (_url: string, config: { params: Record<string, unknown> }) => ({
      data: { data: project(applyDeep(stored, config.params.deep), config.params.fields as string[]) as Data },
    })),
  });
  const nativeDeps = (stored: Data, duplicationFields: string[] | null) => ({
    api: restApi(stored),
    getFields: () => [],
    getRelationsForCollection: (collection: string) => nativeRelations.filter((r) => r.collection === collection || r.related_collection === collection),
    getPrimaryKeyField: () => 'id',
    getDuplicationFields: () => duplicationFields,
    canRead: () => true,
  });

  const author = () => ({ id: 3, name: 'Alice', articles: [{ id: 7, author_id: 3, title: 'Art' }] });

  it('#1 links an expanded m2o by key, without moving the rows it references', async () => {
    const d = nativeDeps({ id: 5, title: 'B', author: author() }, ['title', 'author.name', 'author.articles.id']);

    const { item } = await buildItemCopy(d, 'blocks', 5, {});

    // Rule 1: loaded related items are linked by key (deviation from native, which loads no key here and creates a new item; user decision):
    // Alice is shared, article 7 stays with her (was R37: Alice duplicated)
    expect(item).toEqual({ title: 'B (Copy)', author: 3 });
    expect(d.api.get.mock.calls[0][1].params.fields).toContain('author.id');
  });

  it('#1 links an m2o expanded with its key (author.*) and a bare key reference', async () => {
    const expanded = await buildItemCopy(nativeDeps({ id: 5, author: author() }, ['author.*']), 'blocks', 5, {});
    // Like native Save as Copy - linked by key (was R37: duplicated)
    expect(expanded.item).toEqual({ author: 3 });

    const reference = await buildItemCopy(nativeDeps({ id: 5, author: author() }, ['author.id']), 'blocks', 5, {});
    expect(reference.item).toEqual({ author: 3 });
  });

  it('#1 copies no rows behind a linked m2o (author.articles.title)', async () => {
    const { item } = await buildItemCopy(nativeDeps({ id: 5, author: author() }, ['author.name', 'author.articles.title']), 'blocks', 5, {});

    // Rule 1: loaded related items are linked by key (deviation from native, which loads no key here and creates a new item; user decision):
    // the shared author keeps its articles (was R37: duplicated with new article rows)
    expect(item).toEqual({ author: 3 });
  });

  it('#2 links the a2o subject of a junction block by key (no stale write into the shared item)', async () => {
    const stored = { id: 1, page_id: 4, subject_collection: 'articles', subject: { id: 7, title: 'Alt', body: 'x' } };
    const d = nativeDeps(stored, ['subject_collection', 'subject:articles.id', 'subject:articles.title']);

    const { item } = await buildItemCopy(d, 'blocks', 1, {});

    expect(item).toEqual({ subject_collection: 'articles', subject: 7 });
  });

  it('#2 loads the key of the a2o subject when it is no Duplication Field and links it', async () => {
    const stored = { id: 1, page_id: 4, subject_collection: 'articles', subject: { id: 7, title: 'Alt', body: 'x' } };
    const d = nativeDeps(stored, ['subject_collection', 'subject:articles.title']);

    const { item } = await buildItemCopy(d, 'blocks', 1, {});

    // Rule 1: loaded related items are linked by key (deviation from native, which loads no key here and creates a new item; user decision) (was R37: duplicated without its key)
    expect(item).toEqual({ subject_collection: 'articles', subject: 7 });
    expect(d.api.get.mock.calls[0][1].params.fields).toContain('subject:articles.id');
  });

  it('#3 keeps the plain key reference of a nested m2a item picked with Add Existing', async () => {
    const stored = { id: 5, title: 'B', content: [{ id: 90, block_id: 5, collection: 'text', item: { id: 11, body: 'Own' } }] };
    const edits = { content: { create: [{ block_id: 5, collection: 'text', item: { id: 14 } }], update: [], delete: [] } };

    const { item } = await buildItemCopy(nativeDeps(stored, null), 'blocks', 5, edits);

    // G2-2 #4/#5: an existing junction target is referenced like native Add Existing ({ pk: key }, reverse field '+' except translations)
    expect(item.content).toEqual(created([{ block_id: '+', collection: 'text', item: { id: 11 } }, { block_id: '+', collection: 'text', item: { id: 14 } }]));
    expect(buildLocalItemCopy(nativeDeps({}, null), 'blocks', { title: 'L', ...edits }).content).toEqual(created([{ block_id: '+', collection: 'text', item: { id: 14 } }]));
  });

  it('#3 keeps a loaded m2a item that holds only its key as a key reference (native 449-454)', async () => {
    const stored = { id: 5, content: [{ id: 90, block_id: 5, collection: 'text', item: { id: 14, body: 'Own' } }] };

    const { item } = await buildItemCopy(nativeDeps(stored, ['content.collection', 'content.item:text.id']), 'blocks', 5, {});

    // G2-2 #4/#5: an existing junction target is referenced like native Add Existing ({ pk: key }, reverse field '+' except translations)
    expect(item.content).toEqual(created([{ block_id: '+', collection: 'text', item: { id: 14 } }]));
  });

  it('#4 merges an edited m2a item into the loaded item instead of replacing it', async () => {
    const stored = { id: 5, title: 'B', content: [{ id: 90, block_id: 5, collection: 'text', item: { id: 14, title: 'Alt', body: 'Text' } }] };
    const edits = { content: { create: [], update: [{ id: 90, item: { id: 14, title: 'Neu' } }], delete: [] } };

    const { item } = await buildItemCopy(nativeDeps(stored, ['title', 'content.*', 'content.item:text.*']), 'blocks', 5, edits);

    expect(item.content).toEqual(created([{ collection: 'text', item: { title: 'Neu', body: 'Text' } }]));
  });

  it('#5 takes over rows created in the form even if the relation is no Duplication Field', async () => {
    const stored = { id: 5, title: 'B', children: [{ id: 7, block_id: 5, title: 'A' }] };
    const edits = { children: { create: [{ title: 'X' }], update: [], delete: [] } };

    const { item } = await buildItemCopy(nativeDeps(stored, ['title']), 'blocks', 5, edits);

    expect(item).toEqual({ title: 'B (Copy)', children: created([{ title: 'X' }]) });
  });

  it('#6 copies the rows of an o2m Duplication Field without sub fields', async () => {
    const stored = { id: 5, title: 'B', children: [{ id: 7, block_id: 5, title: 'A' }, { id: 8, block_id: 5, title: 'B' }] };
    const d = nativeDeps(stored, ['title', 'children']);

    const { item } = await buildItemCopy(d, 'blocks', 5, {});

    expect(item.children).toEqual(created([{ title: 'A' }, { title: 'B' }]));
    expect(d.api.get.mock.calls[0][1].params.fields).toContain('children.*');
  });

  it('#6 matches edits and removals with rows loaded through sub fields only (their key is loaded too)', async () => {
    const stored = { id: 5, title: 'B', children: [{ id: 7, block_id: 5, title: 'A' }, { id: 8, block_id: 5, title: 'B' }, { id: 9, block_id: 5, title: 'C' }] };
    const edits = { children: { create: [], update: [{ id: 7, title: 'Neu' }], delete: [8] } };
    const d = nativeDeps(stored, ['title', 'children.title']);

    const { item } = await buildItemCopy(d, 'blocks', 5, edits);

    expect(item.children).toEqual(created([{ title: 'Neu' }, { title: 'C' }]));
    expect(d.api.get.mock.calls[0][1].params.fields).toContain('children.id');
  });

  it('#7 takes over an o2m row picked with Add Existing (update entry of a row not loaded) as a new row', async () => {
    const stored = { id: 22, title: 'B', children: [{ id: 7, block_id: 22, title: 'A' }] };
    const edits = { children: { create: [], update: [{ id: 9, block_id: 22, title: 'Neu' }], delete: [] } };

    const { item } = await buildItemCopy(nativeDeps(stored, null), 'blocks', 22, edits);

    expect(item.children).toEqual(created([{ title: 'A' }, { title: 'Neu' }]));
  });

  it('#8 never appends the copy suffix to a relational field or a key', async () => {
    const { item } = await buildItemCopy(nativeDeps({ id: 5, name: { id: 'blue', label: 'Blue' } }, ['name.id']), 'blocks', 5, {});
    expect(item).toEqual({ name: 'blue' });

    const local = buildLocalItemCopy(nativeDeps({}, null), 'blocks', { name: 'blue', headline: 'H' });
    expect(local).toEqual({ name: 'blue', headline: 'H (Copy)' });
  });

  /** Authors with a manually entered string key: 'ada' is typed in for a new author (R36 #9 scenario) */
  const manualAuthors = (stored: Data) => ({
    ...nativeDeps(stored, null),
    getFields: (collection: string) => (collection === 'authors' ? [{ field: 'id', type: 'string', schema: { is_primary_key: true, has_auto_increment: false }, meta: {} }] : []),
  });

  it('#9 keeps a keyless new related item of the edits as staged', () => {
    const local = buildLocalItemCopy(manualAuthors({}), 'blocks', { id: 'new_1', title: 'L', author: { name: 'Ada' } });

    expect(local).toEqual({ title: 'L (Copy)', author: { name: 'Ada' } });
  });

  it('#9 links a new related item with a manually entered key by key (known issue)', async () => {
    const local = buildLocalItemCopy(manualAuthors({}), 'blocks', { id: 'new_1', title: 'L', author: { id: 'ada', name: 'Ada' } });
    const { item } = await buildItemCopy(manualAuthors({ id: 5, title: 'B', author: 3 }), 'blocks', 5, { author: { id: 'ada', name: 'Ada' } });

    // Rule 5: a keyed object of the edits is linked by key, also a new manual-key item (deviation from native, which creates it; user decision, known issue):
    // saving fails when the original that creates 'ada' is removed before saving (was R47: kept as staged)
    expect(local.author).toBe('ada');
    expect(item.author).toBe('ada');
  });

  it('#10 handles partial change sets on every path', async () => {
    expect(buildLocalItemCopy(nativeDeps({}, null), 'blocks', { title: 'L', children: { delete: [] } })).toEqual({ title: 'L (Copy)' });
    expect(buildLocalItemCopy(nativeDeps({}, null), 'blocks', { title: 'L', children: { update: [{ id: 7, title: 'x' }] } })).toEqual({ title: 'L (Copy)', children: created([{ title: 'x' }]) });

    const stored = { id: 5, title: 'B', children: [{ id: 7, block_id: 5, title: 'A' }] };
    expect((await buildItemCopy(nativeDeps(stored, ['title']), 'blocks', 5, { children: { delete: [7] } })).item).toEqual({ title: 'B (Copy)' });
  });

  it('#11 applies every update entry of a row in staged order', async () => {
    const stored = { id: 5, title: 'B', children: [{ id: 7, block_id: 5, title: 'Alt', sort: 1 }] };
    const edits = { children: { update: [{ id: 7, title: 'Neu' }, { id: 7, sort: 2 }] } };

    const { item } = await buildItemCopy(nativeDeps(stored, null), 'blocks', 5, edits);

    expect(item.children).toEqual(created([{ title: 'Neu', sort: 2 }]));
  });

  it('never brings back a removed row that still has staged update entries (R20 shape)', async () => {
    const stored = { id: 5, title: 'B', children: [{ id: 7, block_id: 5, title: 'A' }, { id: 8, block_id: 5, title: 'B' }] };
    const edits = { children: { update: [{ id: 7, title: 'Neu' }], delete: [7] } };

    const { item } = await buildItemCopy(nativeDeps(stored, null), 'blocks', 5, edits);

    expect(item.children).toEqual(created([{ title: 'B' }]));
  });

  it('leaves out update entries of junction rows that were not loaded and name no item (orphan link rows)', async () => {
    const stored = { id: 5, title: 'B' };
    const edits = { content: { update: [{ id: 90, sort: 3 }, { id: 91, item: { id: 14, title: 'Neu' } }, { id: 92, collection: 'text', item: { id: 15 } }] } };

    const { item } = await buildItemCopy(nativeDeps(stored, ['title']), 'blocks', 5, edits);

    // G2-2 #4/#5: an existing junction target is referenced like native Add Existing ({ pk: key }, reverse field '+' except translations)
    expect(item.content).toEqual(created([{ block_id: '+', collection: 'text', item: { id: 15 } }]));
  });

  it('requests the collection field of a scoped a2o so the copied item can be saved', async () => {
    const d = nativeDeps({ id: 5, content: [] }, ['content.item:text.title']);

    await buildItemCopy(d, 'blocks', 5, {});

    // The m2a item's key is loaded like every relational prefix, so edits of the same item are merged into its
    // copy; the item carries content and is still copied like native (use-item 449-456)
    expect(d.api.get.mock.calls[0][1].params.fields).toEqual(['content.item:text.title', 'content.id', 'content.collection', 'content.item:text.id']);
  });

  describe('records of Directus system collections are linked by key, never duplicated (R39)', () => {
    const file = () => ({ id: 'f1', title: 'F', filename_disk: 'f1.jpg', storage: 'local' });

    it('links an image expanded with every field (image.*)', async () => {
      const { item } = await buildItemCopy(nativeDeps({ id: 5, image: file() }, ['image.*']), 'blocks', 5, {});
      expect(item).toEqual({ image: 'f1' });
    });

    it('links an image expanded with some fields only (image.title): its key is loaded', async () => {
      const d = nativeDeps({ id: 5, image: file() }, ['image.title']);
      const { item } = await buildItemCopy(d, 'blocks', 5, {});
      expect(item).toEqual({ image: 'f1' });
      expect(d.api.get.mock.calls[0][1].params.fields).toContain('image.id');
    });

    it('links a user of an m2o to directus_users (like user_created)', async () => {
      const d = nativeDeps({ id: 5, owner: { id: 'u1', first_name: 'Ada', email: 'ada@example.com' } }, ['owner.first_name']);
      const { item } = await buildItemCopy(d, 'blocks', 5, {});
      expect(item).toEqual({ owner: 'u1' });
      expect(d.api.get.mock.calls[0][1].params.fields).toContain('owner.id');
    });

    it('links system records inside copied rows and duplicated objects as well', async () => {
      const stored = { id: 5, children: [{ id: 7, block_id: 5, title: 'A', image: file() }] };
      const d = nativeDeps(stored, ['children.title', 'children.image.title']);
      const { item } = await buildItemCopy(d, 'blocks', 5, {});
      expect(item).toEqual({ children: created([{ title: 'A', image: 'f1' }]) });
      expect(d.api.get.mock.calls[0][1].params.fields).toContain('children.image.id');
    });

    it('leaves out a system record whose key could not be loaded instead of creating a second record', async () => {
      const d = { ...nativeDeps({}, ['image.title']), api: { get: vi.fn().mockResolvedValue({ data: { data: { id: 5, image: { title: 'F' } } } }) } };
      expect((await buildItemCopy(d, 'blocks', 5, {})).item).toEqual({});
    });
  });

  // ===========================================================================================
  // G2 round 2 (Codex conv fe35e10bda9f + internal review of cb5cab4)
  // ===========================================================================================
  // blocks --m2m tags--> blocks_tags --m2o tag--> tags
  // blocks --translations--> blocks_translations --m2o languages_code--> languages (key "code")
  // authors --m2m tags--> authors_tags; block_children --o2m parts--> child_parts, --m2o category--> categories
  // blocks --m2o seo--> seo --translations--> seo_translations
  const g2Relations = [
    ...nativeRelations,
    { collection: 'blocks_tags', field: 'block_id', related_collection: 'blocks', meta: { one_field: 'tags', junction_field: 'tag' } },
    { collection: 'blocks_tags', field: 'tag', related_collection: 'tags', meta: { junction_field: 'block_id' } },
    { collection: 'blocks_translations', field: 'block_id', related_collection: 'blocks', meta: { one_field: 'translations', junction_field: 'languages_code' } },
    { collection: 'blocks_translations', field: 'languages_code', related_collection: 'languages', meta: { junction_field: 'block_id' } },
    { collection: 'authors_tags', field: 'author_id', related_collection: 'authors', meta: { one_field: 'tags', junction_field: 'tag' } },
    { collection: 'authors_tags', field: 'tag', related_collection: 'tags', meta: { junction_field: 'author_id' } },
    { collection: 'child_parts', field: 'child_id', related_collection: 'block_children', meta: { one_field: 'parts' } },
    { collection: 'block_children', field: 'category', related_collection: 'categories', meta: {} },
    { collection: 'blocks', field: 'seo', related_collection: 'seo', meta: {} },
    { collection: 'seo_translations', field: 'seo_id', related_collection: 'seo', meta: { one_field: 'translations', junction_field: 'languages_code' } },
    { collection: 'seo_translations', field: 'languages_code', related_collection: 'languages', meta: { junction_field: 'seo_id' } },
    // m2o fields into directus_files inside related items (R39 inside kept objects)
    { collection: 'authors', field: 'avatar', related_collection: 'directus_files', meta: {} },
    { collection: 'categories', field: 'icon', related_collection: 'directus_files', meta: {} },
    { collection: 'text', field: 'image', related_collection: 'directus_files', meta: {} },
  ];
  const translationsField = { field: 'translations', type: 'alias', meta: { special: ['translations'] } };
  const g2Fields: Record<string, unknown[]> = {
    blocks: [translationsField, { field: 'tags', type: 'alias', meta: { special: ['m2m'] } }, { field: 'content', type: 'alias', meta: { special: ['m2a'] } }],
    seo: [translationsField],
  };
  const g2Deps = (stored: Data, duplicationFields: string[] | null) => ({
    ...nativeDeps(stored, duplicationFields),
    getRelationsForCollection: (collection: string) => g2Relations.filter((r) => r.collection === collection || r.related_collection === collection),
    getPrimaryKeyField: (collection: string) => (collection === 'languages' ? 'code' : 'id'),
    getFields: (collection: string) => g2Fields[collection] ?? [],
  });

  describe('junction rows reference existing targets like native Add Existing (G2-2 #4, #5)', () => {
    /** Native list-m2m / list-m2a: a created row links an existing item when its reverse field is set (use-relation-multiple isItemSelected) */
    const isItemSelected = (row: Data) => row.block_id !== undefined;

    it('#4 stages a copied translation so the native translations editor finds its language', async () => {
      const stored = { id: 5, translations: [{ id: 28, block_id: 5, languages_code: 'de', title: 'Hallo' }] };

      const { item } = await buildItemCopy(g2Deps(stored, null), 'blocks', 5, {});

      // Native translations create(): the language as { code }, no reverse field (translations.vue updateValue)
      expect(item.translations).toEqual(created([{ languages_code: { code: 'de' }, title: 'Hallo' }]));
      // createdItems keeps rows without a reverse field; getItemWithLang matches languages_code.code, so the
      // first edit updates this row instead of creating a second 'de' row (unique constraint)
      const displayItems = (item.translations as { create: Data[] }).create.filter((row) => row.block_id === undefined);
      expect(displayItems.find((row) => get(row, ['languages_code', 'code']) === 'de')).toBeDefined();
    });

    it('#5 stages a copied m2m row as a linked existing target (list-m2m drawer and bulk edit keep the tag)', async () => {
      const stored = { id: 5, tags: [{ id: 90, block_id: 5, tag: 27 }] };

      const { item } = await buildItemCopy(g2Deps(stored, null), 'blocks', 5, {});

      expect(item.tags).toEqual(created([{ block_id: '+', tag: { id: 27 } }]));
      const row = (item.tags as { create: Data[] }).create[0];
      // list-m2m editItem: a selected row opens the existing tag, not an empty "+" drawer
      expect(isItemSelected(row)).toBe(true);
      expect(get(row, ['tag', 'id'], null)).toBe(27);
      // list-m2m stageBatchEdits: the edits are merged into the target and its key is set again
      const changes = merge({ ...row }, { tag: { title: 'Neu' } });
      set(changes, ['tag', 'id'], get(row, ['tag', 'id'], null));
      expect(changes.tag).toEqual({ id: 27, title: 'Neu' });
    });

    it('#5 stages a copied m2a row whose item is a bare key as a linked existing item', async () => {
      const stored = { id: 5, content: [{ id: 90, block_id: 5, collection: 'text', item: 14 }] };

      const { item } = await buildItemCopy(g2Deps(stored, null), 'blocks', 5, {});

      expect(item.content).toEqual(created([{ block_id: '+', collection: 'text', item: { id: 14 } }]));
      const row = (item.content as { create: Data[] }).create[0];
      // list-m2a editItem: the drawer opens item 14 instead of an empty new item
      expect(isItemSelected(row)).toBe(true);
      expect(get(row, ['item', 'id'], null)).toBe(14);
    });

    it('#5 references the existing targets of rows created in the form the same way; new targets stay creates', () => {
      const local = buildLocalItemCopy(g2Deps({}, null), 'blocks', {
        title: 'L',
        tags: { create: [{ block_id: 5, tag: { id: 27 } }, { tag: 28 }, { tag: { name: 'neu' } }], update: [], delete: [] },
        translations: { create: [{ languages_code: 'fr', title: 'Salut' }], update: [], delete: [] },
      });

      expect(local.tags).toEqual(created([{ block_id: '+', tag: { id: 27 } }, { block_id: '+', tag: { id: 28 } }, { tag: { name: 'neu' } }]));
      expect(local.translations).toEqual(created([{ languages_code: { code: 'fr' }, title: 'Salut' }]));
    });
  });

  describe('a copy never re-assigns existing rows, also from unsaved edits (G2-2 #2, R37)', () => {
    const newAuthor = () => ({ name: 'Alice', articles: { create: [{ title: 'Neu' }], update: [{ id: 7, author_id: '+' }], delete: [] } });

    it('#2 drops the rows a new related item of the unsaved edits picked with Add Existing', async () => {
      const { item } = await buildItemCopy(g2Deps({ id: 5, title: 'B', author: 3 }, null), 'blocks', 5, { author: newAuthor() });

      // Article 7 stays with whoever the original assigns it to; the article created with Alice is copied
      expect(item.author).toEqual({ name: 'Alice', articles: created([{ title: 'Neu' }]) });
      expect(buildLocalItemCopy(g2Deps({}, null), 'blocks', { title: 'L', author: newAuthor() }).author).toEqual({ name: 'Alice', articles: created([{ title: 'Neu' }]) });
    });

    it('#2 drops bare keys and keyed objects from the lists of a new related item', () => {
      const local = buildLocalItemCopy(g2Deps({}, null), 'blocks', { author: { name: 'Alice', articles: [7, { id: 8, title: 'Moved' }, { title: 'Neu' }] } });

      expect(local.author).toEqual({ name: 'Alice', articles: created([{ title: 'Neu' }]) });
    });

    it('#2 drops rows picked by key inside rows created with the copy', () => {
      const local = buildLocalItemCopy(g2Deps({}, null), 'blocks', {
        title: 'L',
        children: { create: [{ title: 'C', parts: { create: [{ name: 'P' }], update: [{ id: 10, child_id: '+' }], delete: [] } }], update: [], delete: [] },
      });

      expect(local.children).toEqual(created([{ title: 'C', parts: created([{ name: 'P' }]) }]));
    });

    it('drops a plain o2m Add Existing pick without edits instead of creating an empty row (safety deviation)', async () => {
      const stored = { id: 22, title: 'B', children: [{ id: 7, block_id: 22, title: 'A' }] };
      const edits = { children: { create: [], update: [{ id: 9, block_id: 22 }], delete: [] } };

      const { item } = await buildItemCopy(nativeDeps(stored, null), 'blocks', 22, edits);

      // The pick holds only the key and the parent foreign key: copied it would be an empty row (required fields block the save)
      expect(item.children).toEqual(created([{ title: 'A' }]));
    });
  });

  describe('a copy never carries edits of shared records (G2-2 #3)', () => {
    it('#3 links a system record again after laying the unsaved edits over the copy (R39)', async () => {
      const stored = { id: 5, owner: { id: 'u1', first_name: 'Ada' }, image: { id: 'f1', title: 'F' } };
      const edits = { owner: { id: 'u1', first_name: 'A' }, image: { id: 'f1', title: 'Neu' } };

      const { item } = await buildItemCopy(g2Deps(stored, ['owner.first_name', 'image.title']), 'blocks', 5, edits);

      expect(item).toEqual({ owner: 'u1', image: 'f1' });
      expect(buildLocalItemCopy(g2Deps({}, null), 'blocks', { title: 'L', owner: { id: 'u1', first_name: 'A' } })).toEqual({ title: 'L (Copy)', owner: 'u1' });
    });

    it('#3 references junction targets edited in the m2m drawer by key (R35)', async () => {
      const stored = { id: 5, tags: [{ id: 90, block_id: 5, tag: 27 }] };
      const edits = { tags: { create: [{ block_id: 5, tag: { id: 28, name: 'gruen' } }], update: [{ id: 90, tag: { id: 27, name: 'rot2' } }], delete: [] } };

      const { item } = await buildItemCopy(g2Deps(stored, null), 'blocks', 5, edits);

      expect(item.tags).toEqual(created([{ block_id: '+', tag: { id: 27 } }, { block_id: '+', tag: { id: 28 } }]));
    });

    it('#3 links keyed m2o objects of edited and created rows by key', async () => {
      const stored = { id: 5, children: [{ id: 7, block_id: 5, title: 'A', category: 3 }] };
      const edits = { children: { create: [{ title: 'N', category: { id: 4, name: 'edited' } }], update: [{ id: 7, category: { id: 3, name: 'edited' } }], delete: [] } };

      const { item } = await buildItemCopy(g2Deps(stored, null), 'blocks', 5, edits);

      expect(item.children).toEqual(created([{ title: 'A', category: 3 }, { title: 'N', category: 4 }]));
    });

    it('#3 references an m2a item picked with Add Existing and edited in the form by key', () => {
      const local = buildLocalItemCopy(g2Deps({}, null), 'blocks', {
        title: 'L',
        content: { create: [{ block_id: 5, collection: 'text', item: { id: 14, title: 'edited' } }], update: [], delete: [] },
      });

      expect(local.content).toEqual(created([{ block_id: '+', collection: 'text', item: { id: 14 } }]));
    });
  });

  describe('inside new related items the rules of the copied item apply (G2-2 #8)', () => {
    it('#8 links an expanded m2o with junction rows by key; a new item of the edits references its junction targets by key (R35)', async () => {
      const stored = { id: 5, author: { id: 3, name: 'Alice', tags: [{ id: 50, author_id: 3, tag: { id: 27, name: 'rot' } }] } };
      const d = g2Deps(stored, ['author.name', 'author.tags.tag.name']);

      const { item } = await buildItemCopy(d, 'blocks', 5, {});

      // Rule 1: loaded related items are linked by key (deviation from native, which loads no key here and creates a new item; user decision):
      // author 3 keeps its tags (was R37: duplicated with its tag rows)
      expect(item.author).toBe(3);
      expect(d.api.get.mock.calls[0][1].params.fields).toContain('author.id');
      // Never { tag: { name: 'rot' } } in a new author: that would create a second tag 'rot' (or fail on a unique name)
      const newAuthor = { name: 'Neu', tags: { create: [{ tag: { id: 27, name: 'rot' } }], update: [], delete: [] } };
      expect((await buildItemCopy(g2Deps(stored, null), 'blocks', 5, { author: newAuthor })).item.author)
        .toEqual({ name: 'Neu', tags: created([{ author_id: '+', tag: { id: 27 } }]) });
    });

    it('#8 links a one-to-one m2o (seo.*) by key: copy and original share it (known issue)', async () => {
      const stored = { id: 5, seo: { id: 2, title: 'S', translations: [{ id: 61, seo_id: 2, languages_code: 'de', title: 'SEO' }, { id: 62, seo_id: 2 }] } };

      const { item } = await buildItemCopy(g2Deps(stored, ['seo.title', 'seo.translations.*']), 'blocks', 5, {});

      // Rule 1: loaded related items are linked by key (deviation from native, which loads no key here and creates a new item; user decision) (was R37: duplicated with its translations as new rows)
      expect(item.seo).toBe(2);
    });
  });

  describe('existing related items of a copy are linked by key, like native Save as Copy (user decision 2026-12-08)', () => {
    const alice = () => ({ id: 3, name: 'Alice', bio: 'B', articles: [{ id: 7, author_id: 3, title: 'Art' }] });

    it('Duplicate with author.* links author 3: no new author and no update of author 3', async () => {
      const d = g2Deps({ id: 5, title: 'B', author: alice() }, ['title', 'author.*']);

      const { item } = await buildItemCopy(d, 'blocks', 5, {});

      // A bare key: the API neither creates an author nor writes the loaded fields into author 3
      expect(item).toEqual({ title: 'B (Copy)', author: 3 });
    });

    it('loads the key of an m2o the Duplication Fields expand without it (author.name) and links the author', async () => {
      const d = g2Deps({ id: 5, title: 'B', author: alice() }, ['title', 'author.name', 'author.articles.title']);

      const { item } = await buildItemCopy(d, 'blocks', 5, {});

      // Rule 1: loaded related items are linked by key (deviation from native, which loads no key here and creates a new item; user decision)
      expect(item).toEqual({ title: 'B (Copy)', author: 3 });
      expect(d.api.get.mock.calls[0][1].params.fields).toEqual(['title', 'author.name', 'author.articles.title', 'author.id']);
    });

    it('creates a keyless new author from the drawer with the copy', async () => {
      const edits = { author: { name: 'Neu', avatar: { id: 'f1', title: 'x' } } };

      const { item } = await buildItemCopy(g2Deps({ id: 5, title: 'B', author: alice() }, ['title', 'author.*']), 'blocks', 5, edits);

      // A new related item of the unsaved edits stays a nested create; the file inside it is linked (R39)
      expect(item.author).toEqual({ name: 'Neu', avatar: 'f1' });
      expect(buildLocalItemCopy(g2Deps({}, null), 'blocks', { title: 'L', ...edits }).author).toEqual({ name: 'Neu', avatar: 'f1' });
    });

    it('links a keyed edited author without the edit: the original carries it', async () => {
      const d = () => g2Deps({ id: 5, title: 'B', author: alice() }, ['title', 'author.*']);

      expect((await buildItemCopy(d(), 'blocks', 5, { author: { id: 3, name: 'Changed' } })).item.author).toBe(3);
      // Another existing author picked (and edited) in the drawer is linked as well, also with a manually entered key
      expect((await buildItemCopy(d(), 'blocks', 5, { author: { id: 4, name: 'Picked' } })).item.author).toBe(4);
      expect((await buildItemCopy(d(), 'blocks', 5, { author: { id: 'ada', name: 'Ada' } })).item.author).toBe('ada');
    });
  });

  describe('unedited copies of blocks without an expanded m2o make the same request and output as before (byte-identical)', () => {
    const stored = () => ({
      id: 5, title: 'B', author: 3, image: 'f1',
      children: [{ id: 7, block_id: 5, title: 'A', category: 4, image: 'f2', parts: [{ id: 10, child_id: 7, name: 'P' }] }],
      tags: [{ id: 90, block_id: 5, tag: 27 }],
      translations: [{ id: 28, block_id: 5, languages_code: 'de', title: 'Hallo' }],
      content: [{ id: 91, block_id: 5, collection: 'text', item: 14 }],
    });
    const deep = { children: { _limit: -1 }, content: { _limit: -1 }, tags: { _limit: -1 }, translations: { _limit: -1 } };
    // Request and copy as built before the change (e54f0a2), in key order
    const cases: [string, string[] | null, Data][] = [
      ['no Duplication Fields', null, {
        params: { fields: ['*', 'children.*', 'content.*', 'tags.*', 'translations.*'], deep },
        item: {
          title: 'B (Copy)', author: 3, image: 'f1',
          children: created([{ title: 'A', category: 4, image: 'f2' }]),
          tags: created([{ tag: { id: 27 }, block_id: '+' }]),
          translations: created([{ languages_code: { code: 'de' }, title: 'Hallo' }]),
          content: created([{ collection: 'text', item: { id: 14 }, block_id: '+' }]),
        },
        skipped: [],
      }],
      ['lists, junction targets and system records', ['title', 'children.title', 'children.parts.name', 'children.image.title', 'tags.tag.name', 'translations.title', 'translations.languages_code.name'], {
        params: {
          fields: [
            'title', 'children.title', 'children.parts.name', 'children.image.title', 'tags.tag.name', 'translations.title', 'translations.languages_code.name',
            'children.id', 'children.parts.id', 'children.image.id', 'tags.id', 'tags.tag.id', 'translations.id', 'translations.languages_code.code',
          ],
          deep,
        },
        item: {
          title: 'B (Copy)',
          children: created([{ title: 'A', parts: created([{ name: 'P' }]), image: 'f2' }]),
          tags: created([{ tag: { id: 27 }, block_id: '+' }]),
          translations: created([{ title: 'Hallo', languages_code: { code: 'de' } }]),
        },
        skipped: [],
      }],
      ['a bare m2o and lists without sub fields', ['title', 'author', 'children', 'content.collection', 'content.item'], {
        params: { fields: ['title', 'author', 'children', 'content.collection', 'content.item', 'children.*', 'content.id'], deep },
        item: {
          title: 'B (Copy)', author: 3,
          children: created([{ title: 'A', category: 4, image: 'f2' }]),
          content: created([{ collection: 'text', item: { id: 14 }, block_id: '+' }]),
        },
        skipped: [],
      }],
    ];

    it.each(cases)('%s', async (_name, duplicationFields, expected) => {
      const d = g2Deps(stored(), duplicationFields);

      const { item, skipped } = await buildItemCopy(d, 'blocks', 5, {});

      expect(JSON.stringify({ params: d.api.get.mock.calls[0][1].params, item, skipped })).toBe(JSON.stringify(expected));
    });
  });

  describe('m2a rows of collections the Duplication Fields do not name are not copied (G2-2 #9)', () => {
    const stored = () => ({ id: 5, content: [
      { id: 90, block_id: 5, collection: 'text', item: { id: 14, title: 'T' } },
      { id: 91, block_id: 5, collection: 'image', item: { id: 24, title: 'I' } },
    ] });

    it('#9 loads only the junction rows of the named collections, like native (get-graphql-query-fields 190-205)', async () => {
      const d = nativeDeps(stored(), ['content.item:text.title']);

      const { item } = await buildItemCopy(d, 'blocks', 5, {});

      expect(item.content).toEqual(created([{ collection: 'text', item: { title: 'T' } }]));
      expect(d.api.get.mock.calls[0][1].params.deep.content).toEqual({ _limit: -1, _filter: { collection: { _in: ['text'] } } });
    });

    it('#9 names every collection of the scoped paths and leaves unscoped paths unfiltered', async () => {
      const both = nativeDeps(stored(), ['content.item:text.title', 'content.item:image.title']);
      await buildItemCopy(both, 'blocks', 5, {});
      expect(both.api.get.mock.calls[0][1].params.deep.content).toEqual({ _limit: -1, _filter: { collection: { _in: ['text', 'image'] } } });

      const unscoped = nativeDeps(stored(), ['content.*']);
      await buildItemCopy(unscoped, 'blocks', 5, {});
      expect(unscoped.api.get.mock.calls[0][1].params.deep.content).toEqual({ _limit: -1 });
    });
  });

  describe('a nested change set of an update entry is not merged into loaded rows (G2-2 #6, native; known issue)', () => {
    const stored = () => ({ id: 5, children: [{ id: 7, block_id: 5, title: 'A', parts: [{ id: 10, child_id: 7, name: 'Alt' }] }] });
    // Part 10 removed and part "Neu" created in the drawer of child 7
    const edits = { children: { create: [], update: [{ id: 7, parts: { create: [{ name: 'Neu' }], update: [], delete: [10] } }], delete: [] } };

    it('#6 keeps the loaded rows: native merges update entries with mergeWith and keeps loaded arrays (use-item 325-328)', async () => {
      const { item } = await buildItemCopy(g2Deps(stored(), ['children.title', 'children.parts.name']), 'blocks', 5, edits);

      expect(item.children).toEqual(created([{ title: 'A', parts: created([{ name: 'Alt' }]) }]));
    });

    it('#6 never moves a loaded row that holds only its key (native would move part 10 to the copy)', async () => {
      const { item } = await buildItemCopy(g2Deps(stored(), ['children.title', 'children.parts.id']), 'blocks', 5, edits);

      expect(item.children).toEqual(created([{ title: 'A' }]));
    });
  });

  describe('keyed related objects of the edits are linked by key, with a generated or a manual key (was R47)', () => {
    const generatedKey = { field: 'id', type: 'integer', schema: { is_primary_key: true, has_auto_increment: true }, meta: {} };
    const manualKey = { field: 'id', type: 'string', schema: { is_primary_key: true, has_auto_increment: false }, meta: {} };
    /** g2Deps whose authors, categories and text items have a generated or a manually entered key */
    const keyedDeps = (stored: Data, key: typeof generatedKey | typeof manualKey, duplicationFields: string[] | null = null) => ({
      ...g2Deps(stored, duplicationFields),
      getFields: (collection: string) => (['authors', 'categories', 'text', 'tags'].includes(collection) ? [key] : g2Fields[collection] ?? []),
    });

    it('a direct m2o edited in the drawer with a generated key is linked; the original carries the edit', async () => {
      const d = keyedDeps({ id: 5, title: 'B', author: 3 }, generatedKey);

      expect((await buildItemCopy(d, 'blocks', 5, { author: { id: 3, name: 'Changed' } })).item.author).toBe(3);
      // A picked (and edited) existing author is linked as well, also in a copy of an unsaved block
      expect((await buildItemCopy(d, 'blocks', 5, { author: { id: 4, name: 'Picked' } })).item.author).toBe(4);
      expect(buildLocalItemCopy(d, 'blocks', { title: 'L', author: { id: 4, name: 'Picked' } }).author).toBe(4);
    });

    it('a direct m2o with a manual key is linked, also a new manual-key item (known issue)', async () => {
      const d = keyedDeps({ id: 5, title: 'B', author: 'ada' }, manualKey);

      expect((await buildItemCopy(d, 'blocks', 5, { author: { id: 'ada', name: 'Changed' } })).item.author).toBe('ada');
      // Rule 5: a keyed object of the edits is linked by key, also a new manual-key item (deviation from native, which creates it; user decision, known issue) (was R47: a new manual key kept as staged)
      expect((await buildItemCopy(d, 'blocks', 5, { author: { id: 'bob', name: 'Bob' } })).item.author).toBe('bob');
      expect(buildLocalItemCopy(d, 'blocks', { title: 'L', author: { id: 'bob', name: 'Bob' } }).author).toBe('bob');
    });

    it('keyed objects inside copied and new rows: generated keys are linked', async () => {
      const stored = { id: 5, children: [{ id: 7, block_id: 5, title: 'A', category: 3 }] };
      const edits = { children: { create: [{ title: 'N', category: { id: 4, name: 'edited' } }], update: [{ id: 7, category: { id: 3, name: 'edited' } }], delete: [] } };

      const { item } = await buildItemCopy(keyedDeps(stored, generatedKey), 'blocks', 5, edits);

      expect(item.children).toEqual(created([{ title: 'A', category: 3 }, { title: 'N', category: 4 }]));
    });

    it('keyed objects inside copied and new rows: a manual key is linked as well', async () => {
      const stored = { id: 5, children: [{ id: 7, block_id: 5, title: 'A', category: 'red' }, { id: 8, block_id: 5, title: 'B', category: 'red' }] };
      const edits = { children: {
        create: [{ title: 'N', category: { id: 'new-cat', name: 'New' } }],
        update: [{ id: 7, category: { id: 'red', name: 'edited' } }, { id: 8, category: { id: 'blue', name: 'Blue' } }],
        delete: [],
      } };

      const { item } = await buildItemCopy(keyedDeps(stored, manualKey), 'blocks', 5, edits);

      // Rule 5: a keyed object of the edits is linked by key, also a new manual-key item (deviation from native, which creates it; user decision, known issue) (was R47: 'blue' and 'new-cat' kept as objects)
      expect(item.children).toEqual(created([
        { title: 'A', category: 'red' },
        { title: 'B', category: 'blue' },
        { title: 'N', category: 'new-cat' },
      ]));
    });

    it('an m2a item of a row created in the form is referenced by key, with a generated or a manual key', () => {
      const content = { create: [{ block_id: 5, collection: 'text', item: { id: 'intro', title: 'New' } }], update: [], delete: [] };

      // Rule 5: a keyed object of the edits is linked by key, also a new manual-key item (deviation from native, which creates it; user decision, known issue) (was R47: the manual-key item kept as a create)
      expect(buildLocalItemCopy(keyedDeps({}, manualKey), 'blocks', { title: 'L', content }).content).toEqual(created([{ block_id: '+', collection: 'text', item: { id: 'intro' } }]));
      const generated = { create: [{ block_id: 5, collection: 'text', item: { id: 14, title: 'edited' } }], update: [], delete: [] };
      expect(buildLocalItemCopy(keyedDeps({}, generatedKey), 'blocks', { title: 'L', content: generated }).content).toEqual(created([{ block_id: '+', collection: 'text', item: { id: 14 } }]));
    });
  });

  describe('review fix round 1: new related items are cleaned, keyed items in junctions and of the edits are linked', () => {
    const generatedKey = { field: 'id', type: 'integer', schema: { is_primary_key: true, has_auto_increment: true }, meta: {} };
    const manualKey = { field: 'id', type: 'string', schema: { is_primary_key: true, has_auto_increment: false }, meta: {} };
    const keyedDeps = (stored: Data, key: typeof generatedKey | typeof manualKey, duplicationFields: string[] | null = null) => ({
      ...g2Deps(stored, duplicationFields),
      getFields: (collection: string) => (['authors', 'categories', 'text', 'tags'].includes(collection) ? [key] : g2Fields[collection] ?? []),
    });

    it('(a) a new m2o of the edits is cleaned like a created object; a manual-key one is linked', async () => {
      const bob = { name: 'Bob', avatar: { id: 'f1', title: 'x' }, articles: { create: [{ title: 'N' }], update: [{ id: 7, author_id: '+' }], delete: [] } };

      const { item } = await buildItemCopy(keyedDeps({ id: 5, author: 'ada' }, manualKey), 'blocks', 5, { author: bob });

      // R39: the file record is linked, never written; ruling #2: article 7 is not re-assigned
      expect(item.author).toEqual({ name: 'Bob', avatar: 'f1', articles: created([{ title: 'N' }]) });
      expect(buildLocalItemCopy(keyedDeps({}, manualKey), 'blocks', { author: bob }).author).toEqual({ name: 'Bob', avatar: 'f1', articles: created([{ title: 'N' }]) });
      // Rule 5: a keyed object of the edits is linked by key, also a new manual-key item (deviation from native, which creates it; user decision, known issue) (was R47: a new manual-key item kept and cleaned)
      expect(buildLocalItemCopy(keyedDeps({}, manualKey), 'blocks', { author: { id: 'bob', ...bob } }).author).toBe('bob');
    });

    it('(b) a new m2o inside a row is cleaned as well; a manual-key one is linked', () => {
      const category = { name: 'New', icon: { id: 'f2', title: 'edited' } };
      const children = (value: Data) => ({ create: [{ title: 'N', category: value }], update: [], delete: [] });

      expect(buildLocalItemCopy(keyedDeps({}, manualKey), 'blocks', { children: children(category) }).children).toEqual(created([{ title: 'N', category: { name: 'New', icon: 'f2' } }]));
      // Rule 5: a keyed object of the edits is linked by key, also a new manual-key item (deviation from native, which creates it; user decision, known issue) (was R47: kept and cleaned)
      expect(buildLocalItemCopy(keyedDeps({}, manualKey), 'blocks', { children: children({ id: 'new-cat', ...category }) }).children).toEqual(created([{ title: 'N', category: 'new-cat' }]));
    });

    it('(c) a junction target with a manual key is referenced by key, loaded or picked (known issue)', async () => {
      const stored = { id: 5, tags: [{ id: 90, block_id: 5, tag: 'rot' }] };
      const edits = { tags: { create: [{ tag: { id: 'neu', name: 'Neu' } }], update: [{ id: 90, tag: { id: 'rot', name: 'rot2' } }], delete: [] } };

      const { item } = await buildItemCopy(keyedDeps(stored, manualKey), 'blocks', 5, edits);

      // Rule 5: a keyed object of the edits is linked by key, also a new manual-key item (deviation from native, which creates it; user decision, known issue) (was R47: 'neu' kept as a new tag)
      expect(item.tags).toEqual(created([{ block_id: '+', tag: { id: 'rot' } }, { block_id: '+', tag: { id: 'neu' } }]));
    });

    it('(c) a new m2a item of the edits is cleaned; a manual-key one is referenced by key', () => {
      const text = { title: 'New', image: { id: 'f1', title: 'x' } };
      const content = (item: Data) => ({ create: [{ collection: 'text', item }], update: [], delete: [] });

      expect(buildLocalItemCopy(keyedDeps({}, manualKey), 'blocks', { content: content(text) }).content).toEqual(created([{ collection: 'text', item: { title: 'New', image: 'f1' } }]));
      // Rule 5: a keyed object of the edits is linked by key, also a new manual-key item (deviation from native, which creates it; user decision, known issue) (was R47: kept and cleaned)
      expect(buildLocalItemCopy(keyedDeps({}, manualKey), 'blocks', { content: content({ id: 'intro', ...text }) }).content)
        .toEqual(created([{ block_id: '+', collection: 'text', item: { id: 'intro' } }]));
    });

    it('(d) an expanded m2o is linked by key with or without edits of the same item', async () => {
      const stored = { id: 5, author: { id: 3, name: 'Alice', bio: 'B' } };
      const d = keyedDeps(stored, generatedKey, ['author.name', 'author.bio']);

      // Rule 1: loaded related items are linked by key (deviation from native, which loads no key here and creates a new item; user decision):
      // the edit stays with the original (was R47 d: merged into a duplicate)
      expect((await buildItemCopy(d, 'blocks', 5, { author: { id: 3, name: 'Changed' } })).item.author).toBe(3);
      expect(d.api.get.mock.calls[0][1].params.fields).toContain('author.id');
      const plain = keyedDeps(stored, generatedKey, ['author.name', 'author.bio']);
      expect((await buildItemCopy(plain, 'blocks', 5, {})).item.author).toBe(3);
      expect(plain.api.get.mock.calls[0][1].params.fields).toContain('author.id');
      expect((await buildItemCopy(keyedDeps(stored, generatedKey, ['author.*']), 'blocks', 5, { author: { id: 4, name: 'X' } })).item.author).toBe(4);
      expect((await buildItemCopy(keyedDeps(stored, generatedKey, ['author.*']), 'blocks', 5, { author: 3 })).item.author).toBe(3);
    });

    it('looks up the key and the fields of a collection once per copy, not per row (review minor)', async () => {
      const stored = { id: 5, children: [1, 2, 3, 4].map((id) => ({ id, block_id: 5, title: `C${id}`, category: id })) };
      const d = { ...keyedDeps(stored, generatedKey), getFields: vi.fn(() => []) };

      await buildItemCopy(d, 'blocks', 5, {});

      expect(d.getFields.mock.calls.filter(([collection]) => collection === 'block_children').length).toBeLessThanOrEqual(2);
    });
  });

  describe('G2 round 3: an m2o edit replaces the loaded value unless it names the same item (R48a)', () => {
    const generatedKey = { field: 'id', type: 'integer', schema: { is_primary_key: true, has_auto_increment: true }, meta: {} };
    const manualKey = { field: 'id', type: 'string', schema: { is_primary_key: true, has_auto_increment: false }, meta: {} };
    const keyedDeps = (stored: Data, key: typeof generatedKey | typeof manualKey, duplicationFields: string[] | null = null) => ({
      ...g2Deps(stored, duplicationFields),
      getFields: (collection: string) => (['authors', 'categories', 'text', 'tags'].includes(collection) ? [key] : g2Fields[collection] ?? []),
    });
    const child = (category: unknown) => ({ id: 5, children: [{ id: 7, block_id: 5, title: 'A', category }] });
    const update = (entry: Data) => ({ children: { create: [], update: [{ id: 7, ...entry }], delete: [] } });

    it('#1 another existing item picked and edited in a row never takes fields of the loaded item', async () => {
      const d = keyedDeps(child({ id: 'red', notes: 'Nur rot' }), manualKey, ['children.title', 'children.category.*']);

      const { item } = await buildItemCopy(d, 'blocks', 5, update({ category: { id: 'blue', name: 'Blau korrigiert' } }));

      // Rule 2: linked by key like native, but neither red's notes nor the edit are written into blue - native would
      // write both (user decision; was R47: the edited object kept)
      expect(item.children).toEqual(created([{ title: 'A', category: 'blue' }]));
    });

    it('#3 a new item created in the row drawer replaces the loaded item instead of being merged into it', async () => {
      const d = keyedDeps(child({ id: 23, name: 'Alt' }), generatedKey, ['children.title', 'children.category.*']);

      const { item } = await buildItemCopy(d, 'blocks', 5, update({ category: { name: 'Neu' } }));

      expect(item.children).toEqual(created([{ title: 'A', category: { name: 'Neu' } }]));
    });

    it('#4 an m2o expanded inside a row is linked by key with or without edits; its key is always loaded', async () => {
      const stored = () => child({ id: 3, name: 'Rot', notes: 'N' });
      const fields = ['children.title', 'children.category.name', 'children.category.notes'];

      // Rule 1: loaded related items are linked by key (deviation from native, which loads no key here and creates a new item; user decision)
      // (was R37 / R47 d: duplicated, edits of the same item merged into the duplicate)
      const plain = keyedDeps(stored(), generatedKey, fields);
      expect((await buildItemCopy(plain, 'blocks', 5, {})).item.children).toEqual(created([{ title: 'A', category: 3 }]));
      expect(plain.api.get.mock.calls[0][1].params.fields).toContain('children.category.id');

      expect((await buildItemCopy(keyedDeps(stored(), generatedKey, fields), 'blocks', 5, update({ category: { id: 3, name: 'Rot2' } }))).item.children)
        .toEqual(created([{ title: 'A', category: 3 }]));
      expect((await buildItemCopy(keyedDeps(stored(), generatedKey, fields), 'blocks', 5, update({ category: { id: 4, name: 'X' } }))).item.children)
        .toEqual(created([{ title: 'A', category: 4 }]));
      expect((await buildItemCopy(keyedDeps(stored(), generatedKey, fields), 'blocks', 5, update({ category: 3 }))).item.children)
        .toEqual(created([{ title: 'A', category: 3 }]));
    });

    it('fix round 1 (probe A): edits of an m2a item expanded without its key are merged into its copy', async () => {
      const stored = { id: 5, content: [{ id: 90, block_id: 5, collection: 'text', item: { id: 14, title: 'Alt', body: 'Text' } }] };
      // Native list-m2a / overlay-item stage the drawer edit of item 14 like this
      const edits = { content: { create: [], update: [{ id: 90, item: { title: 'Neu', id: 14 } }], delete: [] } };
      const d = nativeDeps(stored, ['content.item:text.title', 'content.item:text.body']);

      const { item } = await buildItemCopy(d, 'blocks', 5, edits);

      expect(item.content).toEqual(created([{ collection: 'text', item: { title: 'Neu', body: 'Text' } }]));
      // The item's key is loaded like every relational prefix (scoped to text rows); the copied item does not keep it
      expect(d.api.get.mock.calls[0][1].params.fields).toContain('content.item:text.id');
    });

    it('fix round 1 (probe B): an expanded m2o with a nested item is linked by key, also when the nested item was edited', async () => {
      const stored = { id: 5, title: 'B', author: { id: 3, name: 'Alice', country: { id: 8, name: 'AT' } } };
      const countryDeps = (duplicationFields: string[]) => {
        const relationsWithCountry = [...g2Relations, { collection: 'authors', field: 'country', related_collection: 'countries', meta: {} }];
        return {
          ...g2Deps(stored, duplicationFields),
          getRelationsForCollection: (collection: string) => relationsWithCountry.filter((r) => r.collection === collection || r.related_collection === collection),
        };
      };
      const fields = ['title', 'author.name', 'author.country.name'];

      // Rule 1: loaded related items are linked by key (deviation from native, which loads no key here and creates a new item; user decision):
      // author 3 keeps its country, the edit stays with the original (was R37 / R47 d: duplicated)
      expect((await buildItemCopy(countryDeps(fields), 'blocks', 5, {})).item.author).toBe(3);
      expect((await buildItemCopy(countryDeps(fields), 'blocks', 5, { author: { id: 3, country: { id: 8, name: 'AT2' } } })).item.author).toBe(3);
    });

    it('R48a: another m2a item picked for a loaded row replaces the loaded item instead of taking its content', async () => {
      const stored = { id: 5, content: [{ id: 90, block_id: 5, collection: 'text', item: { id: 14, title: 'Alt', body: 'Text' } }] };
      const edits = { content: { create: [], update: [{ id: 90, item: { id: 15 } }], delete: [] } };

      const { item } = await buildItemCopy(nativeDeps(stored, ['content.*', 'content.item:text.*']), 'blocks', 5, edits);

      expect(item.content).toEqual(created([{ block_id: '+', collection: 'text', item: { id: 15 } }]));
    });
  });

  describe('relational fields whose relation the role cannot resolve are never copied (R41, G2-2 #1)', () => {
    /** The role cannot read the many side's foreign key: Directus leaves the relation out of the store (relations.ts filterForbidden) */
    const withoutRelation = (stored: Data, duplicationFields: string[] | null, hidden: (relation: { collection: string; field: string }) => boolean) => ({
      ...nativeDeps(stored, duplicationFields),
      getRelationsForCollection: (collection: string) =>
        nativeRelations.filter((r) => !hidden(r) && (r.collection === collection || r.related_collection === collection)),
      getFields: (collection: string) => (collection === 'blocks'
        ? [
          { field: 'title', type: 'string', meta: {} },
          { field: 'children', type: 'alias', meta: { special: ['o2m'] } },
          { field: 'author', type: 'integer', meta: { special: ['m2o'] } },
        ]
        : []),
    });
    const children = () => ({ id: 5, title: 'B', children: [{ id: 7, block_id: 5, title: 'A' }, { id: 8, block_id: 5, title: 'B' }] });

    it('drops an o2m field the REST API returns as a key list (the keys would move both rows)', async () => {
      const d = withoutRelation(children(), ['title', 'children'], (r) => r.collection === 'block_children' && r.field === 'block_id');

      const { item, skipped } = await buildItemCopy(d, 'blocks', 5, {});

      expect(item).toEqual({ title: 'B (Copy)' });
      expect(skipped).toEqual(['children']);
      expect(d.api.get.mock.calls[0][1].params.fields).toEqual(['title']);
      expect(logWarn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ collection: 'blocks', fields: ['children'] }));
    });

    it('drops such a field from the unsaved edits and from a copy of an unsaved block', async () => {
      const d = withoutRelation(children(), null, (r) => r.collection === 'block_children' && r.field === 'block_id');

      expect((await buildItemCopy(d, 'blocks', 5, { children: { create: [], update: [{ id: 8, title: 'X' }], delete: [] } })).item).toEqual({ title: 'B (Copy)' });
      expect(buildLocalItemCopy(d, 'blocks', { title: 'L', children: [7, 8] })).toEqual({ title: 'L (Copy)' });
    });

    it('drops an m2o field whose back reference is hidden (no stale write into the shared row)', async () => {
      const stored = { id: 5, title: 'B', author: { id: 3, name: 'Alt' } };
      const d = withoutRelation(stored, ['title', 'author.*'], (r) => r.collection === 'blocks' && r.field === 'author');

      const { item, skipped } = await buildItemCopy(d, 'blocks', 5, { author: { id: 3, name: 'Alt' } });

      expect(item).toEqual({ title: 'B (Copy)' });
      expect(skipped).toEqual(['author']);
    });

    it('keeps the bare key of an m2o whose relation is hidden: a key links, it never moves rows (R41 refined)', async () => {
      const d = withoutRelation({ id: 5, title: 'B', author: 3 }, null, (r) => r.collection === 'blocks' && r.field === 'author');

      const { item, skipped } = await buildItemCopy(d, 'blocks', 5, {});

      expect(item).toEqual({ title: 'B (Copy)', author: 3 });
      expect(skipped).toEqual([]);
      expect(buildLocalItemCopy(d, 'blocks', { title: 'L', author: 3 })).toEqual({ title: 'L (Copy)', author: 3 });
      // A bare Duplication Field is still loaded; a path through the field is not
      const configured = withoutRelation({ id: 5, title: 'B', author: 3 }, ['title', 'author', 'author.name'], (r) => r.collection === 'blocks' && r.field === 'author');
      await buildItemCopy(configured, 'blocks', 5, {});
      expect(configured.api.get.mock.calls[0][1].params.fields).toEqual(['title', 'author']);
    });

    it('drops an m2m field whose junction lost its item relation (blocks_tags.tag hidden)', async () => {
      const d = {
        ...g2Deps({ id: 5, title: 'B', tags: [{ id: 90, block_id: 5, tag: 27 }] }, null),
        getRelationsForCollection: (collection: string) =>
          g2Relations.filter((r) => !(r.collection === 'blocks_tags' && r.field === 'tag') && (r.collection === collection || r.related_collection === collection)),
      };

      const { item, skipped } = await buildItemCopy(d, 'blocks', 5, {});

      expect(item).toEqual({ title: 'B (Copy)' });
      expect(skipped).toEqual(['tags']);
    });

    it('leaves scoped paths through such a field out of the request (subject:articles.title)', async () => {
      // An a2o field the fields store marks relational, whose relation the role cannot resolve
      const d = {
        ...withoutRelation({ id: 1, subject_collection: 'articles', subject: { id: 7, title: 'Alt' } }, ['subject_collection', 'subject:articles.title'], (r) => r.collection === 'blocks' && r.field === 'subject'),
        getFields: () => [{ field: 'subject', type: 'string', meta: { special: ['m2o'] } }],
      };

      const { item } = await buildItemCopy(d, 'blocks', 1, {});

      expect(d.api.get.mock.calls[0][1].params.fields).toEqual(['subject_collection']);
      expect(item).toEqual({ subject_collection: 'articles' });
    });

    it('loads nothing when no Duplication Field is left to request (G2 round 3 #7)', async () => {
      // Only children.title is configured and children cannot be resolved: fields [] would make the API return every field
      const d = withoutRelation(children(), ['children.title'], (r) => r.collection === 'block_children' && r.field === 'block_id');

      const { item, skipped } = await buildItemCopy(d, 'blocks', 5, { title: 'Edited' });

      expect(d.api.get).not.toHaveBeenCalled();
      expect(item).toEqual({ title: 'Edited (Copy)' });
      expect(skipped).toEqual(['children']);
    });

    it('never requests a path through a deeper relation the role cannot resolve (G2 round 3 #8)', async () => {
      const d = {
        ...withoutRelation({ id: 5, children: [{ id: 7, block_id: 5, title: 'A', category: 3 }] }, ['children.title', 'children.category.name'], (r) => r.collection === 'block_children' && r.field === 'category'),
        getFields: (collection: string) => (collection === 'block_children' ? [{ field: 'category', type: 'integer', meta: { special: ['m2o'] } }] : []),
      };

      const { item } = await buildItemCopy(d, 'blocks', 5, {});

      // A 403 on children.category.name would end the whole copy
      expect(d.api.get.mock.calls[0][1].params.fields).toEqual(['children.title', 'children.id']);
      expect(item.children).toEqual(created([{ title: 'A' }]));
    });

    it('never requests a path through an unresolved list in the middle of the path (fix round 1)', async () => {
      // block_children.parts (o2m to child_parts) cannot be resolved: the role cannot read child_parts.child_id
      const d = {
        ...g2Deps({ id: 5, children: [{ id: 7, block_id: 5, title: 'A', parts: [10] }] }, ['children.title', 'children.parts.title']),
        getRelationsForCollection: (collection: string) =>
          g2Relations.filter((r) => !(r.collection === 'child_parts' && r.field === 'child_id') && (r.collection === collection || r.related_collection === collection)),
        getFields: (collection: string) => (collection === 'block_children' ? [{ field: 'parts', type: 'alias', meta: { special: ['o2m'] } }] : g2Fields[collection] ?? []),
      };

      const { item } = await buildItemCopy(d, 'blocks', 5, {});

      expect(d.api.get.mock.calls[0][1].params.fields).toEqual(['children.title', 'children.id']);
      expect(item.children).toEqual(created([{ title: 'A' }]));
    });

    it('never appends the copy suffix to such a field, even when its bare key is kept (G2 round 3 #9)', async () => {
      // name is an m2o to colors with a string key; the role cannot resolve the relation, R41 keeps the key 'red'
      const d = {
        ...withoutRelation({ id: 5, name: 'red' }, null, (r) => r.collection === 'blocks' && r.field === 'name'),
        getFields: (collection: string) => (collection === 'blocks' ? [{ field: 'name', type: 'string', meta: { special: ['m2o'] } }] : []),
      };

      expect((await buildItemCopy(d, 'blocks', 5, {})).item).toEqual({ name: 'red' });
      expect(buildLocalItemCopy(d, 'blocks', { name: 'red' })).toEqual({ name: 'red' });
    });

    it('drops such fields inside copied rows as well', () => {
      const d = {
        ...withoutRelation({}, null, (r) => r.collection === 'block_children' && r.field === 'image'),
        getFields: (collection: string) => (collection === 'block_children' ? [{ field: 'image', type: 'uuid', meta: { special: ['file'] } }] : []),
      };

      const local = buildLocalItemCopy(d, 'blocks', { title: 'L', children: { create: [{ title: 'C', image: { id: 'f1', title: 'F' } }], update: [], delete: [] } });

      expect(local.children).toEqual(created([{ title: 'C' }]));
    });
  });

  describe('only the primary key itself is removed, and only when it is generated (G2-2 #7, #10)', () => {
    const autoKey = { field: 'id', type: 'integer', schema: { is_primary_key: true, has_auto_increment: true }, meta: {} };
    const manualKey = { field: 'slug', type: 'string', schema: { is_primary_key: true, has_auto_increment: false }, meta: {} };

    it('#7 keeps a manually entered key of a copied row like native clearPrimaryKey (use-item 423-427)', async () => {
      const d = {
        ...nativeDeps({ id: 5, title: 'B', children: [{ slug: 'alt', block_id: 5, title: 'A' }] }, null),
        getPrimaryKeyField: (collection: string) => (collection === 'block_children' ? 'slug' : 'id'),
        getFields: (collection: string) => (collection === 'block_children' ? [manualKey] : [autoKey]),
      };

      const local = buildLocalItemCopy(d, 'blocks', { title: 'L', children: { create: [{ slug: 'mo', title: 'Neu' }], update: [], delete: [] } });
      expect(local.children).toEqual(created([{ slug: 'mo', title: 'Neu' }]));

      // A copied existing row keeps its manual key too: the create conflicts on save, as natively (known issue)
      const { item } = await buildItemCopy(d, 'blocks', 5, {});
      expect(item.children).toEqual(created([{ slug: 'alt', title: 'A' }]));
    });

    it('#7 removes generated keys (auto-increment, uuid) of copied rows', () => {
      const uuidKey = { field: 'id', type: 'uuid', schema: { is_primary_key: true }, meta: { special: ['uuid'] } };
      const d = { ...nativeDeps({}, null), getFields: (collection: string) => (collection === 'block_children' ? [uuidKey] : [autoKey]) };

      const local = buildLocalItemCopy(d, 'blocks', { title: 'L', children: [{ id: 'u-1', title: 'A' }], content: { create: [{ id: 90, collection: 'text', item: { title: 'T' } }], update: [], delete: [] } });

      expect(local.children).toEqual(created([{ title: 'A' }]));
      expect((local.content as { create: Data[] }).create[0]).not.toHaveProperty('id');
    });

    it('#10 keeps a regular field named id when the primary key is another field', async () => {
      const fieldsOfPrints = [
        manualKey,
        { field: 'id', type: 'string', meta: {} },
        { field: 'title', type: 'string', meta: {} },
        { field: 'date_created', type: 'timestamp', meta: { special: ['date-created'] } },
      ];
      const d = { ...nativeDeps({ slug: 'print-1', id: 'print-R1', title: 'P', date_created: '2026-12-01' }, null), getPrimaryKeyField: () => 'slug', getFields: () => fieldsOfPrints };

      expect((await buildItemCopy(d, 'prints', 'print-1', {})).item).toEqual({ id: 'print-R1', title: 'P (Copy)' });
      expect(buildLocalItemCopy(d, 'prints', { slug: 'new-1', id: 'print-R2', title: 'Q' })).toEqual({ id: 'print-R2', title: 'Q (Copy)' });
    });
  });

  it('stages copied rows so a native list interface keeps them on the next edit (R38)', async () => {
    const stored = { id: 5, title: 'B', children: [{ id: 7, block_id: 5, title: 'A' }] };
    const { item } = await buildItemCopy(nativeDeps(stored, null), 'blocks', 5, {});
    // Native list interfaces read their value through toChanges and push new rows into create (use-relation-multiple 87-97, 332-338)
    const nativeAddRow = (value: unknown, row: Record<string, unknown>) => {
      const changes = !value || Array.isArray(value) ? { create: [], update: [], delete: [] } : (value as { create: unknown[]; update: unknown[]; delete: unknown[] });
      return { ...changes, create: [...changes.create, row] };
    };

    expect(item.children).toEqual({ create: [{ title: 'A' }], update: [], delete: [] });
    expect(nativeAddRow(item.children, { title: 'Z' }).create).toEqual([{ title: 'A' }, { title: 'Z' }]);
    // A plain array would count as "no change" there: the copied row would be gone
    expect(nativeAddRow([{ title: 'A' }], { title: 'Z' }).create).toEqual([{ title: 'Z' }]);
  });
});
