/**
 * Why a form of an existing item is read-only, and what the notice above it says.
 */
import type { ItemUpdateAnswer } from '../services/item-permissions';

/**
 * - 'collection': the update permission of the collection (or another reason the form is locked)
 * - 'item': the update permission has an item filter the item does not pass (#8)
 * - 'unchecked': the permission of the item could not be checked (fail closed, R40)
 * - 'pending': the permission of the item is still being checked - read-only meanwhile, without a notice
 */
export type ReadOnlyReason = 'collection' | 'item' | 'unchecked' | 'pending';

/** The notice of a read-only form per reason (null: none) */
export const READ_ONLY_NOTICES: Readonly<Record<ReadOnlyReason, string | null>> = {
  collection: "Read-only: You don't have permission to update this collection",
  item: "Read-only: You don't have permission to update this item",
  unchecked: 'Read-only: The permissions of this item could not be checked',
  pending: null,
};

/** Why an item whose update permission has an item filter is read-only, from the API's answer for it */
export function itemReadOnlyReason(answer: ItemUpdateAnswer | undefined): ReadOnlyReason {
  if (answer === undefined) return 'pending';
  return answer === 'unchecked' ? 'unchecked' : 'item';
}
