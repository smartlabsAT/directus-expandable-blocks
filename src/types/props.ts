/**
 * Component prop types for the expandable-blocks extension
 */

import type { ExpandableBlocksOptions } from './options';

/**
 * Content version the item form currently edits (passed to interfaces by Directus 11.15+ and 12): the
 * version record as the app loaded it, or - Directus 12 - one not saved yet (id "+")
 */
export interface ContentVersionLike {
  id?: string | number;
  key?: string;
  name?: string | null;
  /** Collection and key of the item the version belongs to (absent for a version not saved yet) */
  collection?: string;
  item?: string | number | null;
  /** The changes the version stores, by field (null: none) */
  delta?: Record<string, unknown> | null;
}

export interface UseExpandableBlocksProps {
  /**
   * Field value from the item form: the junction key array Directus loads, a staged
   * { create, update, delete } change set (form edits, content versions, drafts) or - for values
   * written by expandable-blocks before 1.4.0 - a full array of keys and junction objects
   */
  value: unknown;
  /** Current content version; null on main. Only provided by Directus 11.15+ (top-level forms) */
  version?: ContentVersionLike | null;
  disabled?: boolean;
  /**
   * Whether the field renders in the version comparison dialog. Passed by Directus 11.14+ and 12.0+
   * (`comparison-mode`); absent on 11.11. The interface keeps it undefined when absent.
   */
  comparisonMode?: boolean;
  /** Passed as `non-editable`; true in comparison and revision views */
  nonEditable?: boolean;
  field: any;
  collection: string;
  primaryKey: string | number;
  options?: ExpandableBlocksOptions;
}