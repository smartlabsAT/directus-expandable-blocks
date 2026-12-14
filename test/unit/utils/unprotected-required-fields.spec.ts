import { describe, it, expect } from 'vitest';
import {
  areTranslationsResolved,
  findTranslationCollections,
  findUnprotectedRequiredFields,
  type UnprotectedFieldsDeps
} from '@/utils/unprotected-required-fields';
import type { DirectusField, DirectusRelation } from '@/types/directus';

type FieldFixture = {
  field: string;
  name?: string;
  type?: string;
  meta?: Record<string, unknown> | null;
  schema?: Record<string, unknown> | null;
};

/** A real column; required and nullable unless overridden */
function column(field: string, name: string, overrides: Partial<FieldFixture> = {}): DirectusField {
  return {
    field,
    name,
    type: 'string',
    meta: { required: true, ...(overrides.meta ?? {}) },
    schema: overrides.schema === null ? null : { is_nullable: true, ...(overrides.schema ?? {}) },
    ...(overrides.type ? { type: overrides.type } : {})
  } as unknown as DirectusField;
}

/** An alias field (no column): o2m, translations, presentation */
function alias(field: string, name: string, special: string[], meta: Record<string, unknown> = {}): DirectusField {
  return { field, name, type: 'alias', meta: { special, ...meta }, schema: null } as unknown as DirectusField;
}

const TRANSLATIONS = 'content_headline_translations';

/** Directus' two relations of a translations field: junction -> block, junction -> languages */
function translationRelations(blockCollection: string, field: string, junction = TRANSLATIONS): DirectusRelation[] {
  return [
    {
      collection: junction,
      field: `${blockCollection}_id`,
      related_collection: blockCollection,
      meta: { one_field: field, junction_field: 'languages_code' }
    },
    {
      collection: junction,
      field: 'languages_code',
      related_collection: 'languages',
      meta: { one_field: null, junction_field: `${blockCollection}_id` }
    }
  ] as unknown as DirectusRelation[];
}

const COLLECTION_NAMES: Record<string, string> = {
  content_headline: 'Content Headline',
  content_text: 'Content Text',
  [TRANSLATIONS]: 'Content Headline Translations'
};

function makeDeps(
  fields: Record<string, DirectusField[]>,
  relations: Record<string, DirectusRelation[]> = {}
): UnprotectedFieldsDeps {
  return {
    getFields: (collection) => fields[collection] ?? [],
    getRelationsForField: (collection, field) => relations[`${collection}.${field}`] ?? [],
    getCollectionName: (collection) => COLLECTION_NAMES[collection] ?? collection
  };
}

describe('findUnprotectedRequiredFields', () => {
  it('lists a required column that allows NULL', () => {
    const deps = makeDeps({ content_headline: [column('headline', 'Headline')] });

    expect(findUnprotectedRequiredFields(['content_headline'], deps)).toEqual([
      { collection: 'content_headline', field: 'headline', path: ['Content Headline', 'Headline'] }
    ]);
  });

  it('does not list a required column that is NOT NULL', () => {
    const deps = makeDeps({ content_headline: [column('headline', 'Headline', { schema: { is_nullable: false } })] });

    expect(findUnprotectedRequiredFields(['content_headline'], deps)).toEqual([]);
  });

  it('does not list optional columns', () => {
    const deps = makeDeps({
      content_headline: [
        column('subheadline', 'Subheadline', { meta: { required: false } }),
        column('note', 'Note', { meta: { required: null } })
      ]
    });

    expect(findUnprotectedRequiredFields(['content_headline'], deps)).toEqual([]);
  });

  it('does not list alias, presentation or group fields', () => {
    const deps = makeDeps({
      content_headline: [
        alias('items', 'Items', ['o2m'], { required: true }),
        alias('divider', 'Divider', ['alias', 'no-data'], { required: true }),
        alias('group', 'Group', ['alias', 'no-data', 'group'], { required: true })
      ]
    });

    expect(findUnprotectedRequiredFields(['content_headline'], deps)).toEqual([]);
  });

  it('does not list a field required only through a condition', () => {
    const deps = makeDeps({
      content_headline: [
        column('headline', 'Headline', {
          meta: { required: false, conditions: [{ name: 'when teaser', rule: {}, required: true }] }
        })
      ]
    });

    expect(findUnprotectedRequiredFields(['content_headline'], deps)).toEqual([]);
  });

  it('does not list a required field a condition makes optional', () => {
    const deps = makeDeps({
      content_headline: [
        column('subheadline', 'Subheadline', {
          meta: { required: true, conditions: [{ name: 'optional for teasers', rule: {}, required: false }] }
        })
      ]
    });

    expect(findUnprotectedRequiredFields(['content_headline'], deps)).toEqual([]);
  });

  it.each([
    ['a primary key', column('id', 'ID', { schema: { is_nullable: true, is_primary_key: true } })],
    ['a column the database generates', column('total', 'Total', { schema: { is_nullable: true, is_generated: true } })],
    ['a column of an unknown database type', column('shape', 'Shape', { type: 'unknown' })],
    ['a presentation field backed by a column', column('notice', 'Notice', { meta: { special: ['no-data'] } })]
  ])('does not list %s (the data model cannot set it NOT NULL)', (_case, field) => {
    const deps = makeDeps({ content_headline: [field] });

    expect(findUnprotectedRequiredFields(['content_headline'], deps)).toEqual([]);
  });

  it('treats conditions that are not a list as no conditions', () => {
    // Directus itself ignores them (apply-conditions checks Array.isArray); written e.g. through the API
    const deps = makeDeps({
      content_headline: [column('headline', 'Headline', { meta: { conditions: { required: false } } })]
    });

    expect(() => findUnprotectedRequiredFields(['content_headline'], deps)).not.toThrow();
    expect(findUnprotectedRequiredFields(['content_headline'], deps)).toHaveLength(1);
  });

  it('lists a required many-to-one foreign key column', () => {
    const deps = makeDeps({
      content_headline: [column('image', 'Image', { type: 'uuid', meta: { special: ['m2o'] } })]
    });

    expect(findUnprotectedRequiredFields(['content_headline'], deps)).toEqual([
      { collection: 'content_headline', field: 'image', path: ['Content Headline', 'Image'] }
    ]);
  });

  it('walks a translations field by its special, whatever its name', () => {
    const deps = makeDeps(
      {
        content_headline: [alias('texts', 'Texts', ['translations'])],
        [TRANSLATIONS]: [column('description', 'Description')]
      },
      { 'content_headline.texts': translationRelations('content_headline', 'texts') }
    );

    expect(findUnprotectedRequiredFields(['content_headline'], deps)).toEqual([
      { collection: TRANSLATIONS, field: 'description', path: ['Content Headline', 'Texts', 'Description'] }
    ]);
  });

  it('lists a nullable required column even when it has a default', () => {
    const deps = makeDeps({
      content_headline: [column('headline', 'Headline', { schema: { is_nullable: true, default_value: 'x' } })]
    });

    expect(findUnprotectedRequiredFields(['content_headline'], deps)).toHaveLength(1);
  });

  it('lists hidden and read-only required columns', () => {
    const deps = makeDeps({
      content_headline: [
        column('slug', 'Slug', { meta: { hidden: true } }),
        column('code', 'Code', { meta: { readonly: true } })
      ]
    });

    expect(findUnprotectedRequiredFields(['content_headline'], deps).map((entry) => entry.field)).toEqual([
      'slug',
      'code'
    ]);
  });

  it('skips a collection the fields store does not know', () => {
    const deps = makeDeps({});

    expect(() => findUnprotectedRequiredFields(['removed_collection'], deps)).not.toThrow();
    expect(findUnprotectedRequiredFields(['removed_collection'], deps)).toEqual([]);
  });

  it('lists a shared translation column once', () => {
    const deps = makeDeps(
      {
        content_headline: [alias('translations', 'Translations', ['translations'])],
        content_text: [alias('translations', 'Translations', ['translations'])],
        [TRANSLATIONS]: [column('description', 'Description')]
      },
      {
        'content_headline.translations': translationRelations('content_headline', 'translations'),
        'content_text.translations': translationRelations('content_text', 'translations')
      }
    );

    expect(findUnprotectedRequiredFields(['content_headline', 'content_text'], deps)).toHaveLength(1);
  });

  it('finds the translation collection when the languages relation comes first', () => {
    const deps = makeDeps(
      {
        content_headline: [alias('translations', 'Translations', ['translations'])],
        [TRANSLATIONS]: [column('description', 'Description')]
      },
      { 'content_headline.translations': translationRelations('content_headline', 'translations').reverse() }
    );

    expect(findUnprotectedRequiredFields(['content_headline'], deps)).toEqual([
      { collection: TRANSLATIONS, field: 'description', path: ['Content Headline', 'Translations', 'Description'] }
    ]);
  });

  it('skips a translations field without a junction relation', () => {
    const [toBlock] = translationRelations('content_headline', 'translations');
    const withoutJunction = { ...toBlock, meta: { one_field: 'translations', junction_field: null } };
    const deps = makeDeps(
      {
        content_headline: [alias('translations', 'Translations', ['translations'])],
        [TRANSLATIONS]: [column('description', 'Description')]
      },
      { 'content_headline.translations': [withoutJunction] as unknown as DirectusRelation[] }
    );

    expect(() => findUnprotectedRequiredFields(['content_headline'], deps)).not.toThrow();
    expect(findUnprotectedRequiredFields(['content_headline'], deps)).toEqual([]);
  });
});

describe('findTranslationCollections', () => {
  it('returns the translation collections it walks', () => {
    const deps = makeDeps(
      {
        content_headline: [column('headline', 'Headline'), alias('translations', 'Translations', ['translations'])],
        [TRANSLATIONS]: [column('description', 'Description')]
      },
      { 'content_headline.translations': translationRelations('content_headline', 'translations') }
    );

    expect(findTranslationCollections(['content_headline'], deps)).toEqual([TRANSLATIONS]);
  });
});

describe('areTranslationsResolved', () => {
  it('is true when every translations field has its junction relation', () => {
    const deps = makeDeps(
      { content_headline: [alias('translations', 'Translations', ['translations'])] },
      { 'content_headline.translations': translationRelations('content_headline', 'translations') }
    );

    expect(areTranslationsResolved(['content_headline'], deps)).toBe(true);
  });

  it('is false while a translations field has no junction relation yet', () => {
    const deps = makeDeps({ content_headline: [alias('translations', 'Translations', ['translations'])] });

    expect(areTranslationsResolved(['content_headline'], deps)).toBe(false);
  });

  it('is true for block collections without translations fields', () => {
    const deps = makeDeps({ content_headline: [column('headline', 'Headline')] });

    expect(areTranslationsResolved(['content_headline'], deps)).toBe(true);
  });
});
