import { logDebug, logError } from '../utils/logger-wrapper';
import {
  getUsageService,
  usageKey,
  type ItemUsageEntry,
  type UsageFailureReason,
  type UsageLocation
} from './usage-service';
import type { DirectusApiInstance } from './api-client.types';

export interface ItemUsageLocation {
  collection: string;
  id: string | number;
  field: string;
  title?: string;
  status?: string;
  junction_id?: string | number;  // Unique identifier for each usage
}

/**
 * Why the usage of an item could not be verified (set together with hasUncheckedUsage).
 * - usage-api-unavailable: the expandable-blocks-api extension is not installed/reachable
 * - no-permission: the item could not be read with the current user's permissions
 * - check-failed: the usage request failed or returned no usage data
 * - missing-reference: the block carries no item/collection that could be checked
 * - unsupported-key: the collection's primary key is not `id`, the only key the usage API looks items up by
 */
export type UsageUncheckedReason = 'usage-api-unavailable' | 'no-permission' | 'check-failed' | 'missing-reference' | 'unsupported-key';

export interface ItemUsageInfo {
  totalCount: number;
  currentPageUsage: boolean;
  locations: ItemUsageLocation[];
  /** No usage other than the block being deleted: "Delete permanently" needs no acknowledgement */
  canDelete: boolean;
  hasUncheckedUsage?: boolean;  // Indicates usage couldn't be verified
  uncheckedReason?: UsageUncheckedReason;  // Why usage couldn't be verified
  /**
   * Index in `locations` of the junction row being deleted - the only usage that needs no acknowledgement
   * (R46); null when none of them is (a block not saved yet). Undefined when the check named no row: then
   * every usage on the current item counts as the block's own (previous rule).
   */
  deletedRowIndex?: number | null;
}

/**
 * Result for an item whose usage could not be verified: deletion stays possible,
 * but DeleteConfirmationDialog explains the reason and asks for an acknowledgement.
 */
export function createUncheckedUsageInfo(reason: UsageUncheckedReason): ItemUsageInfo {
  return {
    totalCount: 0,
    currentPageUsage: false,
    locations: [],
    canDelete: true,
    hasUncheckedUsage: true,
    uncheckedReason: reason
  };
}

/** The item whose interface is being edited (the "current page" of a delete dialog). */
export interface UsageLocationRef {
  collection?: string | null;
  id: string | number | null | undefined;
}

/**
 * True when a usage location points at the given item. Usage locations of different
 * parent collections can share an id (pages #5 vs expandable #5), so the collection
 * has to match as well; ids are compared as strings (route params are strings).
 * Without a known collection (legacy callers) only the id is compared.
 */
export function isSameUsageLocation(
  location: Pick<ItemUsageLocation, 'collection' | 'id'>,
  current: UsageLocationRef | null | undefined
): boolean {
  if (!current || current.id === null || current.id === undefined || current.id === '') return false;
  if (String(location.id) !== String(current.id)) return false;
  return !current.collection || location.collection === current.collection;
}

/**
 * Splits usage locations into those on the current item and all others.
 */
export function partitionUsageLocations<T extends Pick<ItemUsageLocation, 'collection' | 'id'>>(
  locations: T[],
  current: UsageLocationRef | null | undefined
): { current: T[]; external: T[] } {
  const partition = { current: [] as T[], external: [] as T[] };
  for (const location of locations) {
    (isSameUsageLocation(location, current) ? partition.current : partition.external).push(location);
  }
  return partition;
}

/** A junction key as the usage API sends it; null/undefined when it sends none */
type JunctionKey = string | number | null | undefined;

const hasJunctionKey = (key: JunctionKey): key is string | number => key !== null && key !== undefined && key !== '';

/**
 * Where the junction row a delete removes is listed (R46). A usage is identified by its parent item
 * (collection and key), the field and the junction key - never by the junction key alone: two fields of one
 * item use different junction collections whose keys may be equal (G3 fix 2 #5). A usage API that sends no
 * junction keys cannot tell the rows of the field apart: the first of them stands for the block.
 * @param deletedJunctionKey - Key of the block's junction row; null for a block that is not saved yet
 * @param field - The field being edited; unknown (null), no row can be identified
 * @returns The index in `locations`, or null when none of them is the row being deleted
 */
function deletedRowIndexOf(
  locations: Array<Pick<ItemUsageLocation, 'collection' | 'id' | 'field' | 'junction_id'>>,
  current: UsageLocationRef | null | undefined,
  field: string | null,
  deletedJunctionKey: JunctionKey
): number | null {
  if (!hasJunctionKey(deletedJunctionKey) || !field) return null;
  const inField = locations
    .map((location, index) => ({ location, index }))
    .filter(({ location }) => isSameUsageLocation(location, current) && location.field === field);
  const own = inField.find(({ location }) =>
    hasJunctionKey(location.junction_id) && String(location.junction_id) === String(deletedJunctionKey));
  if (own) return own.index;
  if (inField.length > 0 && inField.every(({ location }) => !hasJunctionKey(location.junction_id))) {
    return inField[0].index;
  }
  return null;
}

/** What identifies a usage when two checks are compared: the place and the junction row linking the item */
function usageIdentity(location: Pick<ItemUsageLocation, 'collection' | 'id' | 'field' | 'junction_id'>): string {
  return JSON.stringify([
    location.collection,
    String(location.id),
    location.field ?? null,
    hasJunctionKey(location.junction_id) ? String(location.junction_id) : null
  ]);
}

/** The identity of the row being deleted as a check names it (see ItemUsageInfo.deletedRowIndex) */
function deletedRowIdentity(info: ItemUsageInfo): string | null | undefined {
  const index = info.deletedRowIndex;
  if (index === undefined || index === null) return index;
  const location = info.locations[index];
  return location ? usageIdentity(location) : null;
}

/**
 * Whether two usage checks of an item give the same answer (R42): the same usages - places and junction
 * rows, in any order -, counted and judged the same way. Titles and statuses of the places do not count.
 */
export function isSameUsage(shown: ItemUsageInfo, fresh: ItemUsageInfo): boolean {
  if (
    shown.totalCount !== fresh.totalCount ||
    shown.currentPageUsage !== fresh.currentPageUsage ||
    shown.canDelete !== fresh.canDelete ||
    !!shown.hasUncheckedUsage !== !!fresh.hasUncheckedUsage ||
    shown.uncheckedReason !== fresh.uncheckedReason ||
    deletedRowIdentity(shown) !== deletedRowIdentity(fresh) ||
    shown.locations.length !== fresh.locations.length
  ) {
    return false;
  }
  const shownUsages = shown.locations.map(usageIdentity).sort();
  const freshUsages = fresh.locations.map(usageIdentity).sort();
  return shownUsages.every((identity, index) => identity === freshUsages[index]);
}

/**
 * Why "Delete permanently" did not run after its usage check (R42): the usage differs from the one shown,
 * or it could not be checked again (a failed check is unverified usage - never "unchanged")
 */
export type UsageRecheck = 'changed' | 'unverified';

/** Usage of one block as shown in the block list (link chip and expanded notice). */
export interface BlockUsageInfo {
  usageCount: number;
  externalCount: number;
  internalCount: number;
  externalLocations: UsageLocation[];
  usageSummary: {
    total_count: number;
    by_collection: Record<string, number>;
    by_status: Record<string, number>;
  };
}

/**
 * Block-list view of verified usage: places outside the item being edited plus additional
 * uses on it (the block itself is one use). Null when there is nothing to show or the usage
 * is not verified.
 */
export function toBlockUsageInfo(
  entry: ItemUsageEntry,
  current: UsageLocationRef | null | undefined
): BlockUsageInfo | null {
  if (entry.status !== 'verified') {
    return null;
  }
  const { current: onCurrent, external } = partitionUsageLocations(entry.locations, current);
  const externalCount = external.length;
  const internalCount = onCurrent.length > 0 ? onCurrent.length - 1 : 0;
  if (externalCount === 0 && internalCount === 0) {
    return null;
  }
  return {
    usageCount: externalCount + internalCount,
    externalCount,
    internalCount,
    externalLocations: external.map((location) => ({ ...location })),
    usageSummary: {
      total_count: entry.summary.total_count || entry.locations.length,
      by_collection: { ...(entry.summary.by_collection || {}) },
      by_status: { ...(entry.summary.by_status || {}) }
    }
  };
}

interface DirectusAPI {
  post: (url: string, data?: any) => Promise<any>;
  get: (url: string, options?: any) => Promise<any>;
  delete: (url: string) => Promise<any>;
}

/** How a usage-service failure is explained to the user (see UsageUncheckedReason). */
const UNCHECKED_REASON_BY_FAILURE: Record<UsageFailureReason, UsageUncheckedReason> = {
  unavailable: 'usage-api-unavailable',
  'rate-limited': 'check-failed',
  error: 'check-failed',
  missing: 'no-permission',
  'unsupported-key': 'unsupported-key'
};

export class RelationChecker {
  private api: DirectusAPI;
  private currentPage: UsageLocationRef | null;
  private currentField: string | null;
  private primaryKeyFieldOf?: (collection: string) => string;

  /**
   * @param currentPageId - Primary key of the item being edited
   * @param currentPageCollection - Collection of the item being edited; without it,
   *   usage locations are matched by id only (legacy behaviour)
   * @param currentField - The field being edited: identifies the row a delete removes (see checkItemUsage)
   * @param primaryKeyFieldOf - Primary key field of a collection: items of a collection whose key is not
   *   `id` cannot be checked (see FetchUsageOptions); without it every collection is assumed to use `id`
   */
  constructor(
    api: DirectusAPI,
    currentPageId?: string | number | null,
    currentPageCollection?: string | null,
    currentField?: string | null,
    primaryKeyFieldOf?: (collection: string) => string
  ) {
    this.api = api;
    // Key presence is != null: a parent whose key is 0 is a current page (G4 fix 2 #10)
    this.currentPage = currentPageId !== null && currentPageId !== undefined && currentPageId !== ''
      ? { id: currentPageId, collection: currentPageCollection ?? null }
      : null;
    this.currentField = currentField ?? null;
    this.primaryKeyFieldOf = primaryKeyFieldOf;
  }

  /**
   * Check where an item is being used across the system.
   * Always asks the API (no cache): a deletion must not rely on stale usage.
   * @param deletedJunctionKey - The junction row the delete dialog is opened for (R46): every usage other
   *   than it - other blocks of the item on the current item included - needs an acknowledgement. null for
   *   a block that is not saved yet; omitted, every usage on the current item counts as the block's own.
   */
  async checkItemUsage(
    collection: string,
    itemId: string | number,
    deletedJunctionKey?: string | number | null
  ): Promise<ItemUsageInfo> {
    const ref = { collection, id: itemId };
    const entries = await this.fetchEntries([ref]);
    const entry = entries.get(usageKey(ref));
    return entry ? this.toUsageInfo(entry, deletedJunctionKey) : createUncheckedUsageInfo('check-failed');
  }

  /**
   * Check multiple items at once - one request per collection through the shared usage
   * service (fresh, de-duplicated, HTTP 429 retried once, never a native fallback).
   */
  async checkMultipleItemsUsage(items: Array<{ collection: string; id: string | number }>): Promise<Map<string, ItemUsageInfo>> {
    const results = new Map<string, ItemUsageInfo>();
    (await this.fetchEntries(items)).forEach((entry, key) => results.set(key, this.toUsageInfo(entry)));

    for (const item of items) {
      const key = usageKey(item);
      if (!results.has(key)) {
        results.set(key, createUncheckedUsageInfo('check-failed'));
      }
    }
    return results;
  }

  /** Fresh usage entries (never cached, see checkItemUsage); empty when the service failed unexpectedly */
  private async fetchEntries(items: Array<{ collection: string; id: string | number }>): Promise<Map<string, ItemUsageEntry>> {
    try {
      return await getUsageService(this.api as unknown as DirectusApiInstance)
        .fetchUsage(items, { force: true, primaryKeyFieldOf: this.primaryKeyFieldOf });
    } catch (error) {
      logError('Failed to check item usage', error, { itemCount: items.length });
      return new Map();
    }
  }

  private toUsageInfo(entry: ItemUsageEntry, deletedJunctionKey?: string | number | null): ItemUsageInfo {
    if (entry.status !== 'verified') {
      logDebug('Item usage could not be verified', { reason: entry.reason });
      return createUncheckedUsageInfo(UNCHECKED_REASON_BY_FAILURE[entry.reason]);
    }

    // Keep ALL locations (including the current page); junction_id keeps them unique
    const locations: ItemUsageLocation[] = entry.locations.map((location) => ({
      collection: location.collection,
      id: location.id,
      field: location.field || 'unknown',
      title: location.title || `${location.collection} #${location.id}`,
      status: location.status,
      junction_id: location.junction_id
    }));
    const { current, external } = partitionUsageLocations(locations, this.currentPage);
    const info: ItemUsageInfo = {
      totalCount: entry.summary.total_count || locations.length,
      currentPageUsage: current.length > 0,
      locations,
      canDelete: external.length === 0 // Can delete if no external usage
    };
    if (deletedJunctionKey === undefined) return info;

    // Every usage other than the row being deleted needs an acknowledgement, on the current item too (R46)
    const deletedRowIndex = deletedRowIndexOf(locations, this.currentPage, this.currentField, deletedJunctionKey);
    return {
      ...info,
      canDelete: locations.every((_location, index) => index === deletedRowIndex),
      deletedRowIndex
    };
  }
}