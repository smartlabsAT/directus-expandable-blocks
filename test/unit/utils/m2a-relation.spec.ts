import { describe, it, expect } from 'vitest';
import { resolveM2ARelation, toInternalRow, buildJunctionQueryFields, relatedCollectionOf, relatedCollectionResolver } from '@/utils/m2a-relation';

const o2m = {
  collection: 'page_block_links', field: 'page_ref', related_collection: 'pages',
  meta: { one_field: 'blocks', junction_field: 'block_item', sort_field: 'position', one_deselect_action: 'nullify' },
};
const a2o = {
  collection: 'page_block_links', field: 'block_item', related_collection: null,
  meta: { junction_field: 'page_ref', one_collection_field: 'block_type', one_allowed_collections: ['headline', 'text'] },
};
const relationsStore = (rels: unknown[]) => ({ getRelationsForField: () => rels as never[] });
const fieldsStore = { getPrimaryKeyFieldForCollection: (c: string) => ({ field: c === 'page_block_links' ? 'link_id' : 'id' }) };

describe('resolveM2ARelation', () => {
  it('reads every name from the relations instead of guessing', () => {
    expect(resolveM2ARelation(relationsStore([o2m, a2o]), fieldsStore, 'pages', 'blocks')).toEqual({
      junctionCollection: 'page_block_links',
      junctionPrimaryKeyField: 'link_id',
      foreignKeyField: 'page_ref',
      junctionField: 'block_item',
      collectionField: 'block_type',
      sortField: 'position',
      allowedCollections: ['headline', 'text'],
      deselectAction: 'nullify',
    });
  });

  it('leaves singleton collections out of the allowed collections (Codex-8 #2)', () => {
    const store = { getCollection: (c: string) => ({ meta: { singleton: c === 'headline' } }) };
    expect(resolveM2ARelation(relationsStore([o2m, a2o]), fieldsStore, 'pages', 'blocks', store)?.allowedCollections).toEqual(['text']);
  });

  it('returns null when the field is not an m2a relation', () => {
    expect(resolveM2ARelation(relationsStore([]), fieldsStore, 'pages', 'blocks')).toBeNull();
    expect(resolveM2ARelation(relationsStore([o2m]), fieldsStore, 'pages', 'blocks')).toBeNull();
  });

  it('defaults sort to null, deselect to nullify and the primary key to id', () => {
    const plain = { ...o2m, meta: { ...o2m.meta, sort_field: null, one_deselect_action: undefined } };
    const result = resolveM2ARelation(relationsStore([plain, a2o]), {}, 'pages', 'blocks');
    expect(result?.sortField).toBeNull();
    expect(result?.deselectAction).toBe('nullify');
    expect(result?.junctionPrimaryKeyField).toBe('id');
  });
});

describe('relatedCollectionOf (R25: where Directus 12 stamps items)', () => {
  const m2o = { collection: 'headline', field: 'author', related_collection: 'authors', meta: null };
  const translations = { collection: 'headline_translations', field: 'headline_id', related_collection: 'headline', meta: { one_field: 'translations' } };
  const byField = (rels: Record<string, unknown[]>) => ({ getRelationsForField: (collection: string, field: string) => rels[`${collection}.${field}`] as never[] | undefined });
  const store = byField({
    'headline.author': [m2o],
    'headline.translations': [translations],
    'page_block_links.block_item': [a2o],
  });

  it('names the related collection of an m2o, the many side of an o2m and the collection an a2o names', () => {
    expect(relatedCollectionOf(store, 'headline', 'author', {})).toBe('authors');
    expect(relatedCollectionOf(store, 'headline', 'translations', {})).toBe('headline_translations');
    expect(relatedCollectionOf(store, 'page_block_links', 'block_item', { block_type: 'text' })).toBe('text');
  });

  it('names none for a field without a relation and for an a2o whose collection the object does not name', () => {
    expect(relatedCollectionOf(store, 'headline', 'settings', {})).toBeNull();
    expect(relatedCollectionOf(store, 'page_block_links', 'block_item', {})).toBeNull();
    expect(relatedCollectionOf(store, 'page_block_links', 'block_item', { block_type: null })).toBeNull();
  });

  it('gives no resolver for a store that cannot list relations', () => {
    expect(relatedCollectionResolver({})).toBeUndefined();
    expect(relatedCollectionResolver(store)?.('headline', 'author', {})).toBe('authors');
  });
});

describe('toInternalRow', () => {
  const relation = resolveM2ARelation(relationsStore([o2m, a2o]), fieldsStore, 'pages', 'blocks')!;

  it('maps custom junction keys to the internal shape', () => {
    expect(toInternalRow({ link_id: 7, block_type: 'headline', block_item: { id: 3, title: 'A' }, position: 2, page_ref: 1 }, relation))
      .toEqual({ id: 7, collection: 'headline', item: { id: 3, title: 'A' }, sort: 2, itemKey: 3 });
  });

  it('keeps the other fields of the junction row for comparing legacy values (R21)', () => {
    expect(toInternalRow({ link_id: 7, block_type: 'headline', block_item: 3, position: 2, page_ref: 1, hidden: true }, relation).junction)
      .toEqual({ hidden: true });
  });

  it('keeps an unreadable item as null and remembers the raw key', () => {
    expect(toInternalRow({ link_id: 8, block_type: 'text', block_item: '12', position: null }, relation))
      .toEqual({ id: 8, collection: 'text', item: null, sort: null, itemKey: '12' });
  });

  it('reads the item key from the collection primary key field', () => {
    const row = toInternalRow({ link_id: 9, block_type: 'text', block_item: { uuid: 'u-1' }, position: 1 }, relation, () => 'uuid');
    expect(row.itemKey).toBe('u-1');
  });
});

describe('buildJunctionQueryFields', () => {
  it('scopes the related item fields per readable collection like the native interface', () => {
    const relation = resolveM2ARelation(relationsStore([o2m, a2o]), fieldsStore, 'pages', 'blocks')!;
    expect(buildJunctionQueryFields(relation, ['headline'])).toEqual(['link_id', 'block_type', 'block_item', 'position', 'block_item:headline.*', '*']);
  });
});
