import type { DirectusField, DirectusRelation } from '../types/directus';

/**
 * A required column of a block collection (or of a block's translation collection) that allows
 * NULL. Directus does not enforce `meta.required` on the server, so such a column is only checked
 * by the browser: a NOT NULL constraint makes Save and Publish reject a NULL value (an empty string
 * is not NULL and passes, as in Directus' own required check).
 */
export interface UnprotectedRequiredField {
  /** Collection holding the column to set NOT NULL */
  collection: string;
  /** Column to set NOT NULL */
  field: string;
  /** Display path, e.g. ['Content Headline', 'Translations', 'Description'] */
  path: string[];
}

export interface UnprotectedFieldsDeps {
  getFields: (collection: string) => DirectusField[];
  getRelationsForField: (collection: string, field: string) => DirectusRelation[];
  getCollectionName: (collection: string) => string;
}

const TRANSLATIONS_SPECIAL = 'translations';
/** Directus' marker of presentation fields, which its required check skips */
const NO_DATA_SPECIAL = 'no-data';
/** Field type of a column whose database type Directus does not know; its schema cannot be edited */
const UNKNOWN_TYPE = 'unknown';

interface FieldLike {
  field: string;
  name?: string | null;
  type?: string;
  meta?: {
    required?: boolean | null;
    special?: string[] | null;
    conditions?: Array<{ required?: boolean | null }> | null;
  } | null;
  schema?: { is_nullable?: boolean | null; is_primary_key?: boolean | null; is_generated?: boolean | null } | null;
}

/**
 * Required in every case and backed by a nullable column the data model can set NOT NULL. A
 * condition that makes the field optional rules it out: NOT NULL would then block valid saves.
 * Alias fields (lists, translations, presentation) have no column; a many-to-one foreign key is a
 * column and counts. Ruled out as well, because the data model cannot change their NULL setting or
 * Directus does not check them as required: primary keys (SQLite reports an INTEGER PRIMARY KEY as
 * nullable), columns the database generates, columns of an unknown database type, and presentation
 * fields (`no-data`) backed by a column.
 */
function isUnprotected(field: FieldLike): boolean {
  if (field.meta?.required !== true) return false;
  // Like Directus' apply-conditions, conditions that are not a list are ignored
  const conditions = Array.isArray(field.meta.conditions) ? field.meta.conditions : [];
  if (conditions.some((condition) => condition?.required === false)) return false;
  if (field.meta.special?.includes(NO_DATA_SPECIAL)) return false;
  if (field.type === 'alias' || field.type === UNKNOWN_TYPE || !field.schema) return false;
  if (field.schema.is_primary_key === true || field.schema.is_generated === true) return false;
  return field.schema.is_nullable === true;
}

function displayName(field: FieldLike): string {
  return field.name || field.field;
}

function isTranslationsField(field: FieldLike): boolean {
  return field.meta?.special?.includes(TRANSLATIONS_SPECIAL) === true;
}

/**
 * Translation collection of a translations field, found like Directus' use-relation-m2m: the
 * relation pointing at the block collection through this field that names a junction field.
 */
function findTranslationCollection(collection: string, field: string, deps: UnprotectedFieldsDeps): string | null {
  const junction = deps
    .getRelationsForField(collection, field)
    .find(
      (relation) =>
        relation.related_collection === collection &&
        relation.meta?.one_field === field &&
        Boolean(relation.meta?.junction_field)
    );
  return junction?.collection ?? null;
}

/** Translations fields of the block collections with their translation collections (one level) */
function translationLinks(blockCollections: string[], deps: UnprotectedFieldsDeps) {
  return blockCollections.flatMap((collection) =>
    (deps.getFields(collection) as unknown as FieldLike[])
      .filter(isTranslationsField)
      .map((field) => ({ collection, field, translationCollection: findTranslationCollection(collection, field.field, deps) }))
      .filter((link): link is typeof link & { translationCollection: string } => link.translationCollection !== null)
  );
}

/**
 * Required columns that NOT NULL does not protect yet, in the block collections and in the
 * translation collections of their translations fields. Nested relations are not walked.
 */
export function findUnprotectedRequiredFields(
  blockCollections: string[],
  deps: UnprotectedFieldsDeps
): UnprotectedRequiredField[] {
  const found = new Map<string, UnprotectedRequiredField>();

  const add = (collection: string, field: FieldLike, path: string[]) => {
    const key = `${collection}.${field.field}`;
    if (!found.has(key)) found.set(key, { collection, field: field.field, path });
  };

  for (const collection of blockCollections) {
    const collectionName = deps.getCollectionName(collection);

    for (const field of deps.getFields(collection) as unknown as FieldLike[]) {
      if (isUnprotected(field)) add(collection, field, [collectionName, displayName(field)]);
    }

    for (const link of translationLinks([collection], deps)) {
      for (const field of deps.getFields(link.translationCollection) as unknown as FieldLike[]) {
        if (isUnprotected(field)) {
          add(link.translationCollection, field, [collectionName, displayName(link.field), displayName(field)]);
        }
      }
    }
  }

  return [...found.values()];
}

/** Translation collections of the block collections' translations fields (same lookup as above) */
export function findTranslationCollections(blockCollections: string[], deps: UnprotectedFieldsDeps): string[] {
  return [...new Set(translationLinks(blockCollections, deps).map((link) => link.translationCollection))];
}

/**
 * Whether every translations field of the block collections has its junction relation. While the
 * relations store has not loaded one yet, the translation columns cannot be checked: a dismissal
 * of the notice must not be forgotten then.
 */
export function areTranslationsResolved(blockCollections: string[], deps: UnprotectedFieldsDeps): boolean {
  return blockCollections.every((collection) =>
    (deps.getFields(collection) as unknown as FieldLike[])
      .filter(isTranslationsField)
      .every((field) => findTranslationCollection(collection, field.field, deps) !== null)
  );
}
