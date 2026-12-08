import { describe, it, expect } from 'vitest';
import {
  chunkUsageItems,
  collectionsReaching,
  createUsageSchema,
  findO2MReferences,
  findUsageReferences,
  itemsPath,
  readUsageRow,
  usageQueryLength,
  usageRequest,
  type UsageReference
} from '@/services/usage-relations';
import type { ItemRef } from '@/services/usage-service';
import type { RelationLike } from '@/utils/m2a-relation';

const BLOCK = 'content_text';
const OTHER_BLOCK = 'content_image';
const byId = () => 'id';

/** The two relations Directus stores for an M2A field: junction -> parent (o2m) and junction -> items (a2o) */
function m2a(parent: string, field: string, allowed: string[], junction = `${parent}_${field}`): RelationLike[] {
  return [
    {
      collection: junction,
      field: `${parent}_id`,
      related_collection: parent,
      meta: { one_field: field, junction_field: 'item', sort_field: 'sort' }
    },
    {
      collection: junction,
      field: 'item',
      related_collection: null,
      meta: { junction_field: `${parent}_id`, one_collection_field: 'collection', one_allowed_collections: allowed }
    }
  ];
}

/** The two relations of an M2M field (or a translations field): junction -> parent and junction -> related */
function m2m(parent: string, field: string | null, related: string, junction: string, reverseField: string | null = null): RelationLike[] {
  return [
    {
      collection: junction,
      field: `${parent}_id`,
      related_collection: parent,
      meta: { one_field: field, junction_field: `${related}_id`, sort_field: 'sort' }
    },
    {
      collection: junction,
      field: `${related}_id`,
      related_collection: related,
      meta: { one_field: reverseField, junction_field: `${parent}_id` }
    }
  ];
}

function m2o(collection: string, field: string, related: string, oneField: string | null = null): RelationLike {
  return { collection, field, related_collection: related, meta: { one_field: oneField, junction_field: null } };
}

describe('usage relations', () => {
  describe('findUsageReferences', () => {
    it('finds every M2A field that allows the collection, with the parent and the field that shows the item (Codex counterexample)', () => {
      const relations = [...m2a('pages', 'content', [BLOCK]), ...m2a('articles', 'blocks', [BLOCK])];

      expect(findUsageReferences(relations, [BLOCK], byId)).toEqual<UsageReference[]>([
        {
          collection: 'pages_content',
          primaryKeyField: 'id',
          itemField: 'item',
          collectionField: 'collection',
          targets: [BLOCK],
          sortField: 'sort',
          parent: { collection: 'pages', keyField: 'pages_id', field: 'content' }
        },
        {
          collection: 'articles_blocks',
          primaryKeyField: 'id',
          itemField: 'item',
          collectionField: 'collection',
          targets: [BLOCK],
          sortField: 'sort',
          parent: { collection: 'articles', keyField: 'articles_id', field: 'blocks' }
        }
      ]);
    });

    it('checks all requested collections with one reference per M2A junction (one request, not one per collection)', () => {
      const references = findUsageReferences(m2a('pages', 'content', [BLOCK, OTHER_BLOCK, 'content_video']), [BLOCK, OTHER_BLOCK], byId);

      expect(references).toHaveLength(1);
      expect(references[0].targets).toEqual([BLOCK, OTHER_BLOCK]);
    });

    it('asks every M2A junction, whatever collections it allows today: rows stay when the allowed collections change (#3)', () => {
      const references = findUsageReferences(m2a('pages', 'content', [OTHER_BLOCK]), [BLOCK], byId);

      expect(references).toEqual([expect.objectContaining({ collection: 'pages_content', targets: [BLOCK] })]);
    });

    it('reads the primary key of the junction from the data model', () => {
      const [reference] = findUsageReferences(m2a('pages', 'content', [BLOCK]), [BLOCK], () => 'uuid');

      expect(reference.primaryKeyField).toBe('uuid');
    });

    it('finds an M2M field through the junction\'s other relation', () => {
      const relations = m2m('pages', 'related_blocks', BLOCK, 'pages_related_blocks');

      expect(findUsageReferences(relations, [BLOCK], byId)).toEqual<UsageReference[]>([{
        collection: 'pages_related_blocks',
        primaryKeyField: 'id',
        itemField: `${BLOCK}_id`,
        collectionField: null,
        targets: [BLOCK],
        sortField: 'sort',
        parent: { collection: 'pages', keyField: 'pages_id', field: 'related_blocks' }
      }]);
    });

    it('finds a plain M2O: the referencing item itself uses the item, in its m2o field', () => {
      expect(findUsageReferences([m2o('articles', 'featured_block', BLOCK)], [BLOCK], byId)).toEqual<UsageReference[]>([{
        collection: 'articles',
        primaryKeyField: 'id',
        itemField: 'featured_block',
        collectionField: null,
        targets: [BLOCK],
        sortField: null,
        parent: { collection: 'articles', keyField: null, field: 'featured_block' }
      }]);
    });

    it('does not count the item\'s own fields as usages: the parent side of its M2A field, its translations or M2M without a field on the other side', () => {
      const relations = [
        ...m2a('expandable', 'children', [BLOCK]),
        ...m2m('expandable', 'translations', 'languages', 'expandable_translations'),
        ...m2m('expandable', 'tags', 'tags', 'expandable_tags')
      ];

      // Only the item side of the M2A junction: another expandable may hold this one nested (#3)
      expect(findUsageReferences(relations, ['expandable'], byId)).toEqual([
        expect.objectContaining({ collection: 'expandable_children', itemField: 'item', parent: expect.objectContaining({ field: 'children' }) })
      ]);
    });

    it('does not count the rows of the item\'s own O2M field as usages: gallery items, slides, a tree of children (R53)', () => {
      const relations = [m2o('gallery_items', 'gallery_id', 'gallery', 'items'), m2o('gallery', 'parent', 'gallery', 'children')];

      expect(findUsageReferences(relations, ['gallery'], byId)).toEqual([]);
    });

    it('finds the M2O fields R53 leaves out - for the delete check only: child rows and an M2O with a reverse alias (R53b)', () => {
      const relations = [
        m2o('gallery_items', 'gallery_id', 'gallery', 'items'),
        m2o('articles', 'hero', 'gallery', 'articles'),
        m2o('articles', 'teaser', 'gallery'),
        ...m2a('pages', 'content', ['gallery'])
      ];

      expect(findO2MReferences(relations, ['gallery'], byId)).toEqual<UsageReference[]>([
        {
          collection: 'gallery_items',
          primaryKeyField: 'id',
          itemField: 'gallery_id',
          collectionField: null,
          targets: ['gallery'],
          sortField: null,
          parent: { collection: 'gallery_items', keyField: null, field: 'gallery_id' }
        },
        expect.objectContaining({ collection: 'articles', itemField: 'hero', parent: { collection: 'articles', keyField: null, field: 'hero' } })
      ]);
      // The usage (badges) keeps leaving them out
      expect(findUsageReferences(relations, ['gallery'], byId).map((reference) => reference.itemField)).toEqual(['teaser', 'item']);
    });

    it('still counts a bidirectional M2M as a usage on both sides', () => {
      const relations = m2m('pages', 'related_blocks', BLOCK, 'pages_related_blocks', 'pages');

      expect(findUsageReferences(relations, [BLOCK], byId).map((reference) => reference.parent?.collection)).toEqual(['pages']);
      expect(findUsageReferences(relations, ['pages'], byId).map((reference) => reference.parent?.collection)).toEqual([BLOCK]);
    });

    it('finds translations as a usage of the language, shown in the translations field', () => {
      const relations = m2m('articles', 'translations', 'languages', 'articles_translations');

      expect(findUsageReferences(relations, ['languages'], byId).map((reference) => reference.parent)).toEqual([
        { collection: 'articles', keyField: 'articles_id', field: 'translations' }
      ]);
    });

    it('finds a nested block: a block collection whose M2A field allows the collection', () => {
      const relations = m2a('expandable', 'children', ['expandable', BLOCK]);

      expect(findUsageReferences(relations, ['expandable'], byId).map((reference) => reference.parent)).toEqual([
        { collection: 'expandable', keyField: 'expandable_id', field: 'children' }
      ]);
    });

    it('keeps a junction whose other side the role cannot see, without a parent (its rows cannot be shown)', () => {
      const [, itemRelation] = m2a('secret', 'blocks', [BLOCK]);

      expect(findUsageReferences([itemRelation], [BLOCK], byId)).toEqual([
        expect.objectContaining({ collection: 'secret_blocks', itemField: 'item', parent: null, sortField: null })
      ]);
    });

    it('finds nothing for a collection that no relation references', () => {
      expect(findUsageReferences([m2o('articles', 'author', 'users')], [BLOCK], byId)).toEqual([]);
    });
  });

  describe('collectionsReaching (saved content versions, final review #1)', () => {
    const sorted = (collections: string[]) => [...collections].sort();

    it('reaches the item through every level: campaign -> M2O section -> section.blocks M2A', () => {
      const relations = [...m2a('sections', 'blocks', [BLOCK]), m2o('campaigns', 'section', 'sections')];

      expect(sorted(collectionsReaching(relations, [BLOCK]))).toEqual(['campaigns', 'sections', 'sections_blocks']);
    });

    it('follows an M2O that has a reverse alias, an O2M and an M2M as well (R53 is no limit here)', () => {
      const relations = [
        ...m2a('sections', 'blocks', [BLOCK]),
        // campaigns.section with the reverse alias sections.campaigns
        m2o('campaigns', 'section', 'sections', 'campaigns'),
        // An O2M of newsletters: issues.newsletter -> newsletters, alias newsletters.issues
        m2o('issues', 'newsletter', 'newsletters', 'issues'),
        m2o('issues', 'campaign', 'campaigns'),
        ...m2m('events', 'campaigns', 'campaigns', 'events_campaigns')
      ];

      expect(sorted(collectionsReaching(relations, [BLOCK]))).toEqual([
        'campaigns', 'events', 'events_campaigns', 'issues', 'newsletters', 'sections', 'sections_blocks'
      ]);
    });

    it('is safe with cycles: a tree of pages and a block that contains blocks', () => {
      const relations = [
        ...m2a('pages', 'content', [BLOCK]),
        m2o('pages', 'parent', 'pages', 'children'),
        ...m2a('expandable', 'children', ['expandable', BLOCK])
      ];

      expect(sorted(collectionsReaching(relations, [BLOCK]))).toEqual(['expandable', 'expandable_children', 'pages', 'pages_content']);
    });

    it('names a directus_* collection that reaches the item, but never goes up through it (controller ruling)', () => {
      const relations = [
        ...m2a('pages', 'content', [BLOCK]),
        m2o(BLOCK, 'image', 'directus_files', 'blocks'),
        m2o('pages', 'owner', 'directus_users', 'pages'),
        m2o('products', 'photo', 'directus_files'),
        m2o('articles', 'author', 'directus_users')
      ];

      expect(sorted(collectionsReaching(relations, [BLOCK]))).toEqual(['directus_files', 'directus_users', 'pages', 'pages_content']);
    });

    it('reaches nothing for a collection that no relation references', () => {
      expect(collectionsReaching([m2o('articles', 'author', 'users')], [BLOCK])).toEqual([]);
    });
  });

  describe('usageRequest', () => {
    const [m2aReference] = findUsageReferences(m2a('pages', 'content', [BLOCK, OTHER_BLOCK]), [BLOCK, OTHER_BLOCK], byId);
    const [m2oReference] = findUsageReferences([m2o('articles', 'featured_block', BLOCK)], [BLOCK], byId);

    it('asks an M2A junction for all collections and keys together; keys as the a2o stores them (strings)', () => {
      const request = usageRequest(m2aReference, [
        { collection: BLOCK, id: 1 },
        { collection: OTHER_BLOCK, id: 1 },
        { collection: BLOCK, id: 0 },
        { collection: OTHER_BLOCK, id: 'hero' }
      ]);

      // The filter is sent as JSON (like the Directus SDK): compact and independent of the array limit of qs
      expect(request).toEqual({
        path: '/items/pages_content',
        params: {
          filter: JSON.stringify({ _and: [{ collection: { _in: [BLOCK, OTHER_BLOCK] } }, { item: { _in: ['1', '0', 'hero'] } }] }),
          fields: 'id,item,collection,pages_id,sort',
          limit: -1,
          meta: 'filter_count'
        }
      });
    });

    it('asks a referencing collection for the keys as they are', () => {
      expect(usageRequest(m2oReference, [{ collection: BLOCK, id: 0 }, { collection: BLOCK, id: 7 }])).toEqual({
        path: '/items/articles',
        params: { filter: JSON.stringify({ featured_block: { _in: [0, 7] } }), fields: 'id,featured_block', limit: -1, meta: 'filter_count' }
      });
    });
  });

  describe('chunkUsageItems (#8: no request URL too long for the server)', () => {
    const QUERY_BUDGET = 4000;
    const MAX_ITEMS = 100;
    const [m2aReference] = findUsageReferences(m2a('pages', 'content', [BLOCK, OTHER_BLOCK]), [BLOCK, OTHER_BLOCK], byId);
    const uuid = (index: number) => `${String(index).padStart(8, '0')}-4b1c-4a8e-9f6d-0123456789ab`;
    const items = (count: number, key: (index: number) => string | number): ItemRef[] =>
      Array.from({ length: count }, (_, index) => ({ collection: index % 2 ? BLOCK : OTHER_BLOCK, id: key(index) }));

    it('keeps every request of 99 UUID keys below the query budget', () => {
      const chunks = chunkUsageItems(m2aReference, items(99, uuid), MAX_ITEMS, QUERY_BUDGET);

      expect(chunks.length).toBeGreaterThan(1);
      expect(chunks.flat()).toHaveLength(99);
      chunks.forEach((chunk) => expect(usageQueryLength(usageRequest(m2aReference, chunk))).toBeLessThanOrEqual(QUERY_BUDGET));
    });

    it('sends 99 numeric keys in one request and never more than the item limit in one', () => {
      expect(chunkUsageItems(m2aReference, items(99, (index) => index + 1), MAX_ITEMS, QUERY_BUDGET)).toHaveLength(1);
      expect(chunkUsageItems(m2aReference, items(150, (index) => index + 1), MAX_ITEMS, QUERY_BUDGET).map((chunk) => chunk.length))
        .toEqual([MAX_ITEMS, 50]);
    });

    it('measures the query as sent: every parameter percent-encoded', () => {
      const request = usageRequest(m2aReference, [{ collection: BLOCK, id: 'a b' }]);
      const expected = Object.entries(request.params)
        .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(String(value))}`).join('&').length;

      expect(usageQueryLength(request)).toBe(expected);
    });
  });

  describe('readUsageRow', () => {
    const [m2aReference] = findUsageReferences(m2a('pages', 'content', [BLOCK]), [BLOCK], byId);
    const [m2oReference] = findUsageReferences([m2o('articles', 'featured_block', BLOCK)], [BLOCK], byId);
    const [hiddenReference] = findUsageReferences([m2a('secret', 'blocks', [BLOCK])[1]], [BLOCK], byId);

    it('names the parent, its field, the junction row and the sort of a junction row', () => {
      expect(readUsageRow(m2aReference, { id: 10, item: '1', collection: BLOCK, pages_id: 5, sort: 2 })).toEqual({
        kind: 'usage',
        item: { collection: BLOCK, id: '1' },
        location: { collection: 'pages', id: 5, field: 'content', junction_id: 10, sort: 2 }
      });
    });

    it('names the referencing item and its m2o field for a plain M2O row', () => {
      expect(readUsageRow(m2oReference, { id: 0, featured_block: 7 })).toEqual({
        kind: 'usage',
        item: { collection: BLOCK, id: 7 },
        location: { collection: 'articles', id: 0, field: 'featured_block' }
      });
    });

    it('ignores a junction row without a parent: nothing shows it', () => {
      expect(readUsageRow(m2aReference, { id: 10, item: '1', collection: BLOCK, pages_id: null, sort: 1 })).toEqual({ kind: 'none' });
    });

    it('reports a row whose fields the role cannot read', () => {
      expect(readUsageRow(m2aReference, { id: 10, item: '1', collection: BLOCK })).toEqual({ kind: 'unreadable' });
      expect(readUsageRow(m2oReference, { id: 3 })).toEqual({ kind: 'unreadable' });
    });

    it('reports a row of a junction whose parent the role cannot see as hidden usage', () => {
      expect(readUsageRow(hiddenReference, { id: 10, item: '1', collection: BLOCK })).toEqual({
        kind: 'hidden',
        item: { collection: BLOCK, id: '1' }
      });
    });
  });

  describe('itemsPath', () => {
    it('uses the items endpoint of a collection and the system endpoint of a directus_* collection', () => {
      expect(itemsPath('pages')).toBe('/items/pages');
      expect(itemsPath('a/b')).toBe('/items/a%2Fb');
      expect(itemsPath('directus_users')).toBe('/users');
    });
  });

  describe('createUsageSchema', () => {
    const relations = m2a('pages', 'content', [BLOCK]);

    it('lists the relations of the relations store and the primary keys of the fields store', () => {
      const schema = createUsageSchema({
        relationsStore: { relations },
        fieldsStore: { getPrimaryKeyFieldForCollection: (collection: string) => (collection === 'pages_content' ? { field: 'uuid' } : null) }
      });

      expect(schema.relations()).toEqual(relations);
      expect(schema.primaryKeyFieldOf('pages_content')).toBe('uuid');
      expect(schema.primaryKeyFieldOf('pages')).toBe('id');
    });

    it('reads the relations anew on every call (the store may be hydrated again)', () => {
      const store: { relations: RelationLike[] } = { relations };
      const schema = createUsageSchema({ relationsStore: store });
      store.relations = [...relations, m2o('articles', 'featured_block', BLOCK)];

      expect(schema.relations()).toHaveLength(3);
    });

    it('lists no relations when the store has none to list: an empty or missing list is a store that is not loaded', () => {
      expect(createUsageSchema({ relationsStore: {} }).relations()).toBeNull();
      expect(createUsageSchema({ relationsStore: { relations: [] } }).relations()).toBeNull();
      expect(createUsageSchema({ relationsStore: null }).relations()).toBeNull();
    });

    it('tells an admin (who reads everything) from other roles, like the rest of the extension (R52)', () => {
      const admin = (userStore: Record<string, unknown> | null) => createUsageSchema({ relationsStore: { relations }, userStore }).isAdmin();

      expect(admin({ isAdmin: true })).toBe(true);
      expect(admin({ currentUser: { admin_access: true } })).toBe(true);
      expect(admin({ isAdmin: false, currentUser: { admin_access: false, role: { admin_access: false } } })).toBe(false);
      expect(admin(null)).toBe(false);
    });

    describe('titles of the places that use an item', () => {
      const fieldsStore = {
        getFieldsForCollection: (collection: string) => (collection === 'articles'
          ? [{ field: 'id' }, { field: 'headline' }, { field: 'name' }]
          : [{ field: 'id' }, { field: 'body' }])
      };
      const collectionsStore = {
        getCollection: (collection: string) => ({
          meta: { display_template: ({ pages: '{{ title }} ({{slug}})', events: '{{venue.name}}' } as Record<string, string>)[collection] ?? null }
        })
      };
      const { titles } = createUsageSchema({ relationsStore: { relations }, fieldsStore, collectionsStore });

      it('renders a simple display template from its fields', () => {
        expect(titles?.fieldsOf('pages')).toEqual(['title', 'slug']);
        expect(titles?.titleOf('pages', { title: 'Home', slug: 'home' })).toBe('Home (home)');
      });

      it('takes the first title-like field when the template is not simple or missing', () => {
        expect(titles?.fieldsOf('events')).toBeNull();
        expect(titles?.fieldsOf('articles')).toEqual(['name']);
        expect(titles?.titleOf('articles', { name: 'News' })).toBe('News');
      });

      it('names no title for a collection without one, or an empty one', () => {
        expect(titles?.fieldsOf('notes')).toBeNull();
        expect(titles?.titleOf('pages', { title: null, slug: '' })).toBeNull();
      });

      it('offers no titles without the collections store', () => {
        expect(createUsageSchema({ relationsStore: { relations } }).titles).toBeUndefined();
      });
    });
  });
});
