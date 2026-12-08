/**
 * Content versions as the Directus app hands them to interfaces
 */

/**
 * Id Directus 12 gives a content version that is not saved yet: the form shows main's item for it. Not the key
 * of an item that is not saved yet (NEW_ITEM_KEY in validation.ts): both are "+", but one names a version
 * record and the other an item.
 */
export const UNSAVED_VERSION_ID = '+';

/**
 * Whether the version record handed over changed only because a draft was saved for the first time: Directus 12
 * replaces the unsaved draft ("+") by its saved record. The list is not loaded again for it and scopes stay valid;
 * the caller checks that the version key stayed the same.
 */
export function isFirstDraftSave(fromId: string | number | null, toId: string | number | null): boolean {
  return fromId === UNSAVED_VERSION_ID && toId !== null && toId !== UNSAVED_VERSION_ID;
}
