/**
 * Item-level update permissions, as the Directus app asks for them.
 *
 * When the update permission of a collection has an item filter (access 'partial'), only the API knows
 * which items the user may update. The Directus app then asks `GET /permissions/me/:collection/:pk`
 * per item (use-item-permissions / fetch-item-permissions / is-action-allowed, Directus 11.11 and 12.x)
 * and treats the item as read-only until the answer arrives. This service does the same for the blocks
 * of a list, with these differences:
 * - at most ITEM_PERMISSIONS_MAX_CONCURRENT_REQUESTS requests are in flight (a list may hold many blocks).
 *   The budget belongs to one service instance, i.e. to one field (each interface and each item edit
 *   drawer creates its own): several fields on a page each have their own budget (G4 #4, known issue);
 * - answers are cached per item, and a request in flight is shared;
 * - a failed request counts as "may not update" (fail closed - the app is optimistic): a nested update
 *   the API rejects would make the whole save of the parent item fail. It is not asked again until the
 *   answers are reset - the next load of the blocks (G4 #5);
 * - a reset (or forgetting an item) also drops the requests still waiting for a slot: they are never sent,
 *   so the items asked for afterwards do not wait for answers no longer needed (G4 #4).
 */
import { shallowReactive } from 'vue';
import { logWarn } from '../utils/logger-wrapper';
import { encodedPath } from '../utils/url-safety';
import { createRequestSlots } from '../utils/request-slots';
import { itemRefOf } from '../utils/m2a-patch';
import type { DirectusApiInstance } from './api-client.types';
import type { PrimaryKey } from '../types';

/** Maximum number of /permissions/me requests in flight at the same time */
export const ITEM_PERMISSIONS_MAX_CONCURRENT_REQUESTS = 4;

/**
 * The API's answer for an item: it may be updated, it may not, or the lookup failed (counts as "may not",
 * fail closed; asked again by the next load)
 */
export type ItemUpdateAnswer = 'allowed' | 'denied' | 'unchecked';

export interface LoadItemPermissionsResult {
  /**
   * Keys of the requested items whose permission could not be checked - asked by this load or failed
   * before (not asked again until a reset): they stay read-only (fail closed)
   */
  failed: PrimaryKey[];
}

export interface ItemPermissions {
  /** Loads the update permission of the items not known yet (resolves when all answers are in; never rejects) */
  load(collection: string, keys: readonly PrimaryKey[]): Promise<LoadItemPermissionsResult>;
  /** Whether the user may update the item: undefined while it is not loaded (reactive) */
  canUpdate(collection: string, key: PrimaryKey): boolean | undefined;
  /** The answer for the item, undefined while it is not loaded (reactive) */
  answerOf(collection: string, key: PrimaryKey): ItemUpdateAnswer | undefined;
  /**
   * Forgets every answer, e.g. after the items were saved: what the user may update can have changed.
   * The items are read-only again until asked anew; answers to requests made before do not count, and
   * requests still waiting for a slot are dropped.
   */
  reset(): void;
  /** Forgets the answer of one item, like reset() does for every item (e.g. after it was saved) */
  forget(collection: string, key: PrimaryKey): void;
  /**
   * Asks again for one item (e.g. after it was saved elsewhere). Unlike forget(), the answer known now stays
   * in force until the new one arrives (R51); a request for the item made before does not count. Resolves
   * with the answer before and the answer then in force (never rejects). A refresh replaced by a newer one
   * (or by reset/forget) resolves when its dropped request ends, with the answer in force at that moment -
   * possibly still the previous one: callers must not take it for the newest answer.
   */
  refresh(collection: string, key: PrimaryKey): Promise<RefreshedItemPermission>;
  /** Forgets everything for good, e.g. when the field unmounts: queued requests are never sent (G4 fix 2 #6) */
  dispose(): void;
}

export interface RefreshedItemPermission {
  /** The answer in force when the item was asked again */
  previous: ItemUpdateAnswer | undefined;
  /**
   * The answer in force once this request ended (undefined: forgotten meanwhile, e.g. by a reset). For a
   * refresh replaced by a newer one it is whatever is in force then - possibly still the previous answer.
   */
  answer: ItemUpdateAnswer | undefined;
}

/** The part of the answer of /permissions/me/:collection/:pk this service reads (Directus ItemPermissions) */
interface ItemPermissionsResponse {
  data?: { data?: { update?: { access?: unknown } } };
}

/** A request for the answer of an item (identity matters: see inFlight) */
interface ItemRequest {
  pending: Promise<void>;
}

/** Identifies an item across collections (see itemRefOf: a primary key is never missing, so never null) */
function cacheKeyOf(collection: string, key: PrimaryKey): string {
  return itemRefOf(collection, key)!;
}

export function createItemPermissions(api: DirectusApiInstance): ItemPermissions {
  /** Answers by item (see cacheKeyOf); reactive, so lists re-render when an answer arrives */
  const answers = shallowReactive(new Map<string, ItemUpdateAnswer>());
  /**
   * The request in flight - or waiting for a slot - per item. A request only runs, and its answer only
   * counts, while it is the item's entry here: a reset or forget removes it.
   */
  const inFlight = new Map<string, ItemRequest>();
  const withRequestSlot = createRequestSlots(ITEM_PERMISSIONS_MAX_CONCURRENT_REQUESTS);
  /** Disposed: nothing is asked any more */
  let disposed = false;

  /** The update access the API reports for the item */
  async function fetchAnswer(collection: string, key: PrimaryKey): Promise<ItemUpdateAnswer> {
    try {
      // Built inside the try: a key that is no safe path segment is no permission either
      const response = (await api.get(encodedPath`/permissions/me/${collection}/${key}`)) as ItemPermissionsResponse;
      return response?.data?.data?.update?.access === true ? 'allowed' : 'denied';
    } catch (error) {
      logWarn('Item permissions could not be loaded - the block stays read-only', { collection, key, error: String(error) });
      return 'unchecked';
    }
  }

  function request(collection: string, key: PrimaryKey): Promise<void> {
    const cacheKey = cacheKeyOf(collection, key);
    // Registered before the slot is taken: the task can start right away
    const entry: ItemRequest = { pending: Promise.resolve() };
    inFlight.set(cacheKey, entry);
    entry.pending = withRequestSlot(async () => {
      // Dropped while it waited for a slot (reset or forget): never sent
      if (inFlight.get(cacheKey) !== entry) return;
      const answer = await fetchAnswer(collection, key);
      // A reset or a newer request owns the item now
      if (inFlight.get(cacheKey) !== entry) return;
      inFlight.delete(cacheKey);
      answers.set(cacheKey, answer);
    });
    return entry.pending;
  }

  async function load(collection: string, keys: readonly PrimaryKey[]): Promise<LoadItemPermissionsResult> {
    if (disposed) return { failed: [] };
    /** Every requested item once, by cache key */
    const requested = new Map<string, PrimaryKey>();
    const waits: Promise<void>[] = [];
    for (const key of keys) {
      const cacheKey = cacheKeyOf(collection, key);
      if (requested.has(cacheKey)) continue;
      requested.set(cacheKey, key);
      const running = inFlight.get(cacheKey);
      if (running) {
        waits.push(running.pending);
        continue;
      }
      // Known - also a failed lookup, asked again only after a reset (G4 #5)
      if (answers.has(cacheKey)) continue;
      waits.push(request(collection, key));
    }
    await Promise.all(waits);
    // Also a failure known before counts: the load that saw it ask may no longer report it
    return { failed: [...requested].filter(([cacheKey]) => answers.get(cacheKey) === 'unchecked').map(([, key]) => key) };
  }

  function answerOf(collection: string, key: PrimaryKey): ItemUpdateAnswer | undefined {
    return answers.get(cacheKeyOf(collection, key));
  }

  function canUpdate(collection: string, key: PrimaryKey): boolean | undefined {
    const answer = answerOf(collection, key);
    return answer === undefined ? undefined : answer === 'allowed';
  }

  function reset(): void {
    answers.clear();
    inFlight.clear();
  }

  function forget(collection: string, key: PrimaryKey): void {
    const cacheKey = cacheKeyOf(collection, key);
    answers.delete(cacheKey);
    inFlight.delete(cacheKey);
  }

  async function refresh(collection: string, key: PrimaryKey): Promise<RefreshedItemPermission> {
    const cacheKey = cacheKeyOf(collection, key);
    const previous = answers.get(cacheKey);
    if (disposed) return { previous, answer: previous };
    // A request made before - in flight or queued - is replaced; the known answer stays until the new one
    inFlight.delete(cacheKey);
    await request(collection, key);
    return { previous, answer: answers.get(cacheKey) };
  }

  function dispose(): void {
    disposed = true;
    reset();
  }

  return { load, canUpdate, answerOf, reset, forget, refresh, dispose };
}
