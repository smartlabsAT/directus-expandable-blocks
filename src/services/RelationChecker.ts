import { logDebug, logError } from '../utils/logger-wrapper';
import {
  getUsageService,
  usageKey,
  type ItemUsageEntry,
  type UsageFailureReason,
  type UsageLocation
} from './usage-service';
import type { DirectusApiInstance } from './api-client.types';
import { encodedPath } from '../utils/url-safety';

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
 */
export type UsageUncheckedReason = 'usage-api-unavailable' | 'no-permission' | 'check-failed' | 'missing-reference';

export interface ItemUsageInfo {
  totalCount: number;
  currentPageUsage: boolean;
  locations: ItemUsageLocation[];
  canDelete: boolean;
  hasUncheckedUsage?: boolean;  // Indicates usage couldn't be verified
  uncheckedReason?: UsageUncheckedReason;  // Why usage couldn't be verified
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
  missing: 'no-permission'
};

export class RelationChecker {
  private api: DirectusAPI;
  private currentPage: UsageLocationRef | null;

  /**
   * @param currentPageId - Primary key of the item being edited
   * @param currentPageCollection - Collection of the item being edited; without it,
   *   usage locations are matched by id only (legacy behaviour)
   */
  constructor(api: DirectusAPI, currentPageId?: string | number | null, currentPageCollection?: string | null) {
    this.api = api;
    this.currentPage = currentPageId ? { id: currentPageId, collection: currentPageCollection ?? null } : null;
  }

  /**
   * Check where an item is being used across the system.
   * Always asks the API (no cache): a deletion must not rely on stale usage.
   */
  async checkItemUsage(collection: string, itemId: string | number): Promise<ItemUsageInfo> {
    const results = await this.checkMultipleItemsUsage([{ collection, id: itemId }]);
    return results.get(usageKey({ collection, id: itemId })) || createUncheckedUsageInfo('check-failed');
  }

  /**
   * Check multiple items at once - one request per collection through the shared usage
   * service (fresh, de-duplicated, HTTP 429 retried once, never a native fallback).
   */
  async checkMultipleItemsUsage(items: Array<{ collection: string; id: string | number }>): Promise<Map<string, ItemUsageInfo>> {
    const results = new Map<string, ItemUsageInfo>();

    try {
      const entries = await getUsageService(this.api as unknown as DirectusApiInstance)
        .fetchUsage(items, { force: true });
      entries.forEach((entry, key) => results.set(key, this.toUsageInfo(entry)));
    } catch (error) {
      logError('Failed to check item usage', error, { itemCount: items.length });
    }

    for (const item of items) {
      const key = usageKey(item);
      if (!results.has(key)) {
        results.set(key, createUncheckedUsageInfo('check-failed'));
      }
    }
    return results;
  }

  private toUsageInfo(entry: ItemUsageEntry): ItemUsageInfo {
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

    return {
      totalCount: entry.summary.total_count || locations.length,
      currentPageUsage: current.length > 0,
      locations,
      canDelete: external.length === 0 // Can delete if no external usage
    };
  }

  /**
   * Delete item from specific locations
   */
  async deleteFromLocations(
    item: { collection: string; id: string | number },
    locationIds: (string | number)[],
    junctionCollection: string
  ): Promise<boolean> {
    try {
      logDebug('Deleting item from locations', { 
        item, 
        locationIds, 
        junctionCollection 
      });

      // Find and delete junction records for specified locations
      interface JunctionRecord {
        id: string | number;
        parent_id?: string | number;
        page_id?: string | number;
        collection: string;
        item: string | number;
      }

      const junctionPath = encodedPath`/items/${junctionCollection}`;
      const junctionRecords = await this.api.get(junctionPath, {
        params: {
          filter: {
            _and: [
              { collection: { _eq: item.collection } },
              { item: { _eq: item.id } }
            ]
          }
        }
      });

      const recordsToDelete = junctionRecords.data.data.filter((record: JunctionRecord) => {
        // Check if this junction belongs to one of the specified locations
        // This depends on your junction structure
        return (record.parent_id && locationIds.includes(record.parent_id)) || 
               (record.page_id && locationIds.includes(record.page_id));
      });

      for (const record of recordsToDelete) {
        const junctionRecordPath = encodedPath`/items/${junctionCollection}/${record.id}`;
        await this.api.delete(junctionRecordPath);
      }

      return true;
    } catch (error) {
      logError('Failed to delete from locations', error);
      return false;
    }
  }
}