/**
 * Saves of items outside the fields, in the item edit drawer of an item selector.
 *
 * Several expandable-blocks fields on a page can show the same item. When it is saved in one field's selector,
 * what the user may update of it can have changed for all of them (e.g. an item filter that passes drafts only),
 * so every field is told and checks it again (G4 fix 2 #4, R51). One registry exists per Directus API instance
 * (i.e. per app session), like the usage service; it reaches the fields of this extension's bundle only.
 */
import type { PrimaryKey } from '../types';

/** Told which item was saved */
export type ItemSavedListener = (collection: string, key: PrimaryKey) => void;

const listenersByApi = new WeakMap<object, Set<ItemSavedListener>>();

/** Listens to the saves of items of an API instance; returns the function that stops listening */
export function onItemSaved(api: object | null | undefined, listener: ItemSavedListener): () => void {
  // Without an API instance (partial test contexts) there is no session to listen to
  if (!api) return () => {};
  let listeners = listenersByApi.get(api);
  if (!listeners) {
    listeners = new Set();
    listenersByApi.set(api, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners!.delete(listener);
  };
}

/** Tells every listener of the API instance that an item was saved */
export function notifyItemSaved(api: object | null | undefined, collection: string, key: PrimaryKey): void {
  if (!api) return;
  // A copy: a listener may stop listening while it is told
  for (const listener of [...(listenersByApi.get(api) ?? [])]) listener(collection, key);
}
