import type { PrimaryKey } from './directus';

/**
 * Relation and M2A structure types for the expandable-blocks extension
 */

export interface RelationInfo {
  collection: string;
  field: string;
  related_collection?: string | null;
  meta?: {
    one_allowed_collections?: string[] | string | null;
    junction_field?: string;
    sort_field?: string;
    [key: string]: any;
  };
  junctionCollection?: string;
  foreignKeyField?: string;
  sort_field?: string;
}

export interface M2AFieldInfo {
  field: string;
  collection: string;
  junctionCollection: string;
  junctionField: string;
  foreignKeyField: string;
  sortField?: string;
  allowedCollections: string[];
  hasNestedM2A?: boolean;
  nestedM2AFields?: Record<string, M2AFieldInfo>;
}

export interface M2AStructure {
  junctionCollection: string;
  foreignKeyField: string;
  junctionField: string;
  sortField?: string;
}

/**
 * Junction row of an M2A field as last loaded from the API. The extension never mutates it:
 * it is the baseline the staged changes are computed against.
 */
export interface BaselineRow {
  /** Junction primary key */
  id: PrimaryKey;
  /** Collection of the related block item */
  collection: string;
  /** Related item, null when it is missing or not readable for the current user */
  item: Record<string, any> | null;
  /** Junction sort value, null for unsorted relations or unsorted rows */
  sort: number | null;
  /** Raw related key stored on the junction row (also known when the item is not readable) */
  itemKey: PrimaryKey | null;
  /** Other fields of the junction row (not set when it has none): what a legacy array's values are compared with */
  junction?: Record<string, unknown>;
}
