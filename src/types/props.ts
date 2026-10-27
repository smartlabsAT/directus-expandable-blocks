/**
 * Component prop types for the expandable-blocks extension
 */

import type { ExpandableBlocksOptions } from './options';

/** Content version the item form currently edits (passed to interfaces by Directus 12) */
export interface ContentVersionLike {
  id?: string | number;
  key?: string;
  name?: string | null;
}

export interface UseExpandableBlocksProps {
  /**
   * Field value from the item form: the junction key array Directus loads, a staged
   * { create, update, delete } change set (form edits, content versions, drafts) or - for values
   * written by expandable-blocks before 1.4.0 - a full array of keys and junction objects
   */
  value: unknown;
  /** Current content version; null on main. Only provided by Directus 12+ */
  version?: ContentVersionLike | null;
  disabled?: boolean;
  field: any;
  collection: string;
  primaryKey: string | number;
  options?: ExpandableBlocksOptions;
}