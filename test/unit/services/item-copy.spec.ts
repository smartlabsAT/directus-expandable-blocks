import { describe, it, expect, vi } from 'vitest';
import { buildItemCopy, buildLocalItemCopy, applyO2MDelta } from '@/services/item-copy';

const fields = [
  { field: 'id', type: 'integer', schema: { is_primary_key: true }, meta: {} },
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
    expect(item).toEqual({
      title: 'Hello (Copy)',
      translations: [{ languages_code: 'de', title: 'Hallo' }, { languages_code: 'en', title: 'Hi' }],
      gallery: [{ directus_files_id: 'f1' }],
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

  it('respects item_duplication_fields and deep-copies expanded junction items', async () => {
    const d = deps({ id: 1, title: 'x', gallery: [{ id: 5, directus_files_id: { id: 'f1', title: 'F' } }] }, ['title', 'gallery.directus_files_id.*']);
    const { item } = await buildItemCopy(d, 'headline', 1, {});
    expect(item).toEqual({ title: 'x (Copy)', gallery: [{ directus_files_id: { title: 'F' } }] });
    expect(d.api.get.mock.calls[0][1].params.fields).toEqual(['title', 'gallery.directus_files_id.*']);
  });

  it('applies unsaved edits, including nested change sets, before clearing keys', async () => {
    const d = deps({ id: 1, title: 'x', translations: [{ tid: 28, languages_code: 'de', title: 'alt' }, { tid: 29, languages_code: 'en', title: 'old' }] });
    const edits = { title: 'edited', translations: { create: [{ languages_code: 'fr', title: 'nouveau' }], update: [{ tid: 28, title: 'neu' }], delete: [29] } };
    expect((await buildItemCopy(d, 'headline', 1, edits)).item).toEqual({
      title: 'edited (Copy)',
      translations: [{ languages_code: 'de', title: 'neu' }, { languages_code: 'fr', title: 'nouveau' }],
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

    expect(item).toEqual({ title: 'x (Copy)', blocks: [{ collection: 'content_text', item: { body: 'Nested' } }] });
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

    expect(item).toEqual({ title: 'x (Copy)', blocks: [{ collection: 'content_text', item: 'u-1' }] });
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
      translations: [{ languages_code: 'en', title: 'Hi' }, { languages_code: 'de', title: 'Hallo' }],
      gallery: [{ directus_files_id: 'f2' }],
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
