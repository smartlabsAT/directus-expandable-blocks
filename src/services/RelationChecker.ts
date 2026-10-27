import { logDebug, logError, logWarn } from '../utils/logger-wrapper';
import { createApiClient } from './api-client';
import type { IDirectusApiClient } from './api-client.types';
import type { ItemUsageEntry, UsageLocation } from './usage-service';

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

export class RelationChecker {
  private api: DirectusAPI;
  private apiClient: IDirectusApiClient;
  private currentPage: UsageLocationRef | null;
  private isRelationCheckingAvailable: boolean = false;

  /**
   * @param currentPageId - Primary key of the item being edited
   * @param currentPageCollection - Collection of the item being edited; without it,
   *   usage locations are matched by id only (legacy behaviour)
   */
  constructor(api: DirectusAPI, currentPageId?: string | number | null, currentPageCollection?: string | null) {
    this.api = api;
    this.apiClient = createApiClient(api as any);
    this.currentPage = currentPageId ? { id: currentPageId, collection: currentPageCollection ?? null } : null;
    
    // Check if relation checking is available on initialization
    this.checkFeatureAvailability();
  }
  
  /**
   * Check if relation checking features are available
   */
  private async checkFeatureAvailability(): Promise<void> {
    try {
      this.isRelationCheckingAvailable = await this.apiClient.isFeatureAvailable('relationChecking');
      if (!this.isRelationCheckingAvailable) {
        logWarn('Relation checking not available - running in degraded mode');
      }
    } catch (error) {
      logError('Failed to check feature availability', error);
      this.isRelationCheckingAvailable = false;
    }
  }

  /**
   * Check where an item is being used across the system
   */
  async checkItemUsage(collection: string, itemId: string | number): Promise<ItemUsageInfo> {
    try {
      // First try to use the custom API if available
      const hasCustomApi = await this.apiClient.isFeatureAvailable('usageTracking');
      
      if (hasCustomApi) {
        logDebug('Using custom API for usage checking', { collection, itemId });
        
        // Try to get usage info from custom API
        const usageInfo = await this.apiClient.getItemUsage(collection, itemId);
        logDebug('Raw usage info from API', usageInfo || undefined);
        
        if (usageInfo !== null) {
          // Process the usage info from custom API
          const locations: ItemUsageLocation[] = [];
          let currentPageUsage = false;
          
          // Process locations from the custom API response
          // Keep ALL locations, just mark which ones are on current page
          if (usageInfo.locations && Array.isArray(usageInfo.locations)) {
            for (const location of usageInfo.locations) {
              // Check if this is the current page (same collection and id)
              if (isSameUsageLocation(location, this.currentPage)) {
                currentPageUsage = true;
              }
              
              // Add ALL locations to the list (including current page)
              locations.push({
                collection: location.collection,
                id: location.id,
                field: location.field || 'unknown',
                title: location.title || `${location.collection} #${location.id}`,
                status: location.status,
                junction_id: location.junction_id  // Include junction_id for uniqueness
              });
            }
          }
          
          // Get total count from API or calculate from locations
          const totalCount = usageInfo.total_count || locations.length;
          
          // Count external locations (not on current page)
          const externalCount = partitionUsageLocations(locations, this.currentPage).external.length;
          
          return {
            totalCount,
            currentPageUsage,
            locations,
            canDelete: externalCount === 0 // Can delete if no external usage
          };
        }
      }
      
      // Fallback: If custom API is not available or failed, try native approach
      logDebug('Custom API not available, using native API fallback', { collection, itemId });
      
      // Without the usage API there is nothing that could verify the usage. Use the awaited
      // availability result - the constructor's own check may not have finished yet.
      if (!hasCustomApi) {
        logDebug('Relation checking not available, returning with warning flag', { collection, itemId });
        return createUncheckedUsageInfo('usage-api-unavailable');
      }

      // Try to use native API, but it won't have usage_locations or usage_summary
      // These are custom fields only available through the expandable-blocks-api
      const items = await this.apiClient.loadItemsWithRelations(
        collection,
        [itemId],
        ['*.*'] // Load with one level of relations to check usage
      );

      const itemData = items?.[0];
      
      if (!itemData || itemData._no_permission) {
        logWarn('No data or permission for item', { collection, itemId });
        return createUncheckedUsageInfo('no-permission');
      }

      const locations: ItemUsageLocation[] = [];
      let currentPageUsage = false;

      // Process usage locations if available (only with custom API)
      if (itemData.usage_locations && Array.isArray(itemData.usage_locations)) {
        // Use a Set to track unique locations
        const uniqueLocationKeys = new Set<string>();
        
        for (const location of itemData.usage_locations) {
          // Create unique key for this location
          const locationKey = `${location.collection}:${location.id}:${location.field || 'unknown'}`;
          
          // Skip if we've already processed this location
          if (uniqueLocationKeys.has(locationKey)) {
            continue;
          }
          uniqueLocationKeys.add(locationKey);
          
          // Check if this is the current page (same collection and id)
          if (isSameUsageLocation(location, this.currentPage)) {
            currentPageUsage = true;
          }
          
          // Add ALL locations (including current page)
          const locationInfo: ItemUsageLocation = {
            collection: location.collection,
            id: location.id,
            field: location.field || 'unknown',
            title: location.title || `${location.collection} #${location.id}`,
            status: location.status,
            junction_id: location.junction_id  // Include junction_id if available
          };

          locations.push(locationInfo);
        }
      }

      // Check if we have usage data (only available with custom API)
      const hasUsageData = itemData.usage_summary || itemData.usage_locations;
      
      if (!hasUsageData) {
        // Native API doesn't provide usage data, return with warning
        logDebug('No usage data available (native API), returning with warning flag', { collection, itemId });
        logDebug('Item data received:', { 
          hasUsageSummary: !!itemData.usage_summary,
          hasUsageLocations: !!itemData.usage_locations,
          keys: Object.keys(itemData)
        });
        return createUncheckedUsageInfo('check-failed');
      }

      const totalCount = itemData.usage_summary?.total_count || 0;

      return {
        totalCount,
        currentPageUsage,
        locations,
        canDelete: totalCount === 0 || (totalCount === 1 && currentPageUsage)
      };

    } catch (error) {
      logError('Failed to check item usage', error, { collection, itemId });
      
      // In case of error, be permissive to not block users but flag as unchecked
      return createUncheckedUsageInfo('check-failed');
    }
  }

  /**
   * Check multiple items at once
   */
  async checkMultipleItemsUsage(items: Array<{ collection: string; id: string | number }>): Promise<Map<string, ItemUsageInfo>> {
    const results = new Map<string, ItemUsageInfo>();

    // If relation checking is not available, return with warning flag for all items
    if (!this.isRelationCheckingAvailable) {
      logDebug('Relation checking not available, returning with warning flag for all items');
      for (const item of items) {
        const key = `${item.collection}:${item.id}`;
        results.set(key, createUncheckedUsageInfo('usage-api-unavailable'));
      }
      return results;
    }

    try {
      // Group items by collection for efficiency
      const itemsByCollection = new Map<string, (string | number)[]>();
      
      for (const item of items) {
        if (!itemsByCollection.has(item.collection)) {
          itemsByCollection.set(item.collection, []);
        }
        itemsByCollection.get(item.collection)!.push(item.id);
      }

      // Check each collection
      for (const [collection, ids] of itemsByCollection) {
        try {
          // Use native API client to get items data with relations
          const itemsData = await this.apiClient.loadItemsWithRelations(
            collection,
            ids,
            ['*.*']
          ) || [];
          
          for (const itemData of itemsData) {
            if (!itemData || itemData._no_permission) continue;

            const locations: ItemUsageLocation[] = [];
            let currentPageUsage = false;

            if (itemData.usage_locations && Array.isArray(itemData.usage_locations)) {
              for (const location of itemData.usage_locations) {
                if (isSameUsageLocation(location, this.currentPage)) {
                  currentPageUsage = true;
                }
                
                locations.push({
                  collection: location.collection,
                  id: location.id,
                  field: location.field || 'unknown',
                  title: location.title || `${location.collection} #${location.id}`,
                  status: location.status
                });
              }
            }

            const totalCount = itemData.usage_summary?.total_count || 0;
            const key = `${collection}:${itemData.id}`;

            results.set(key, {
              totalCount,
              currentPageUsage,
              locations,
              canDelete: totalCount === 0 || (totalCount === 1 && currentPageUsage)
            });
          }
        } catch (error) {
          logError(`Failed to check usage for collection ${collection}`, error);
        }
      }

    } catch (error) {
      logError('Failed to check multiple items usage', error);
    }

    return results;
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

      const junctionRecords = await this.api.get(`/items/${junctionCollection}`, {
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
        await this.api.delete(`/items/${junctionCollection}/${record.id}`);
      }

      return true;
    } catch (error) {
      logError('Failed to delete from locations', error);
      return false;
    }
  }
}