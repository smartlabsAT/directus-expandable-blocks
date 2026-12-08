/**
 * Usage Service
 *
 * Loads "where is this item used" information from the optional
 * expandable-blocks-api extension. Its endpoint
 * `POST /expandable-blocks-api/:collection/detail` accepts many ids per request,
 * so usage is loaded per collection instead of per block.
 *
 * One service exists per Directus API instance (i.e. per app session), so all
 * interfaces, the delete dialog and the API client share:
 * - batching: one request per collection, chunked to USAGE_BATCH_MAX_IDS ids
 * - bounded concurrency: at most USAGE_MAX_CONCURRENT_REQUESTS requests in flight
 * - de-duplication: concurrent lookups of the same item share one request - except a forced lookup,
 *   which always sends its own (an older request may predate a change of the usage)
 * - a TTL cache: re-renders and repeated loads do not hit the API again; only the latest request
 *   of an item writes it
 * - rate-limit handling: HTTP 429 is retried once after a back-off; a lookup
 *   that still fails is reported as "unverified" - never as "not used"
 *
 * The endpoint finds items by a primary key field named `id` only. Items of a
 * collection with another primary key are never sent to it (they would be reported
 * as missing): their usage is "unverified" (G4 #8). No native Directus endpoint
 * reports usage, so there is no other path for them (known issue).
 */

import { logDebug, logWarn } from '../utils/logger-wrapper';
import { createApiAvailabilityChecker, type ApiAvailabilityChecker } from './api-availability-checker';
import type { DirectusApiInstance } from './api-client.types';
import { encodedPath } from '../utils/url-safety';
import { createRequestSlots, type RequestSlots } from '../utils/request-slots';
import { DEFAULT_PRIMARY_KEY_FIELD } from '../utils/m2a-relation';

/** Maximum number of item ids sent in one /detail request. */
export const USAGE_BATCH_MAX_IDS = 100;
/** Maximum number of /detail requests in flight at the same time. */
export const USAGE_MAX_CONCURRENT_REQUESTS = 3;
/** How long verified usage is reused before it is requested again. */
export const USAGE_CACHE_TTL_MS = 60_000;
/** How long a failed lookup is remembered, so re-renders do not hammer the API. */
export const USAGE_FAILURE_TTL_MS = 30_000;
/** Upper bound of cached items per session; the oldest entries are evicted first. */
export const USAGE_CACHE_MAX_ENTRIES = 2000;
/** Back-off before the single retry after HTTP 429 when no Retry-After header is sent. */
export const USAGE_RETRY_DEFAULT_DELAY_MS = 2_000;
/** Upper bound for a server-provided Retry-After delay. */
export const USAGE_RETRY_MAX_DELAY_MS = 10_000;
/** Usage is computed server-side; only the primary key column is needed. */
export const USAGE_REQUEST_FIELDS: readonly string[] = ['id'];

const HTTP_TOO_MANY_REQUESTS = 429;
const MS_PER_SECOND = 1000;

export interface UsageLocation {
  id: string | number;
  collection: string;
  field?: string;
  title?: string;
  status?: string;
  path?: string;
  edit_url?: string;
  junction_id?: string | number;
  sort?: number;
  area?: string;
}

export interface UsageSummary {
  total_count: number;
  by_collection?: Record<string, number>;
  by_status?: Record<string, number>;
  by_field?: Record<string, number>;
  can_delete?: boolean;
}

/**
 * Why usage could not be verified:
 * - unavailable: the expandable-blocks-api extension is not installed (health 404)
 * - rate-limited: HTTP 429, also after the single retry
 * - error: any other failure, incl. an inconclusive health probe
 * - missing: the API answered but did not return the item
 * - unsupported-key: the collection's primary key is not `id`, which the API looks items up by (not asked)
 */
export type UsageFailureReason = 'unavailable' | 'rate-limited' | 'error' | 'missing' | 'unsupported-key';

export type ItemUsageEntry =
  | { status: 'verified'; locations: UsageLocation[]; summary: UsageSummary }
  | { status: 'unverified'; reason: UsageFailureReason };

export interface ItemRef {
  collection: string;
  id: string | number;
}

export interface FetchUsageOptions {
  /**
   * Ignore cached results and requests already in flight: the usage is requested anew (G3 #1). An older
   * request may have been answered before the usage changed - the delete dialog must not rely on it.
   */
  force?: boolean;
  /**
   * Primary key field of a collection. Items of a collection whose key is not `id` are not sent to the
   * API (see 'unsupported-key'); without it every collection is assumed to be keyed by `id`.
   */
  primaryKeyFieldOf?: (collection: string) => string;
}

interface CacheEntry {
  entry: ItemUsageEntry;
  expiresAt: number;
}

interface DetailRow {
  id?: string | number;
  usage_locations?: unknown;
  usage_summary?: Partial<UsageSummary>;
}

/** Stable cache key of an item. */
export function usageKey(ref: ItemRef): string {
  return `${ref.collection}:${String(ref.id)}`;
}

function statusOf(error: any): number | undefined {
  return error?.response?.status;
}

function readHeader(headers: any, name: string): string | undefined {
  if (!headers) return undefined;
  const value = typeof headers.get === 'function' ? headers.get(name) : headers[name];
  return value === undefined || value === null ? undefined : String(value);
}

/** Back-off before the retry: Retry-After (seconds or HTTP date), clamped. */
function retryDelayMs(error: any): number {
  const header = readHeader(error?.response?.headers, 'retry-after');
  if (header !== undefined) {
    const seconds = Number(header);
    const delay = Number.isFinite(seconds)
      ? seconds * MS_PER_SECOND
      : Date.parse(header) - Date.now();
    if (Number.isFinite(delay) && delay >= 0) {
      return Math.min(delay, USAGE_RETRY_MAX_DELAY_MS);
    }
  }
  return USAGE_RETRY_DEFAULT_DELAY_MS;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function chunk<T>(values: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < values.length; start += size) {
    chunks.push(values.slice(start, start + size));
  }
  return chunks;
}

export class UsageService {
  private readonly api: DirectusApiInstance;
  private readonly availability: ApiAvailabilityChecker;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<ItemUsageEntry>>();
  /** At most USAGE_MAX_CONCURRENT_REQUESTS /detail requests in flight */
  private readonly withRequestSlot: RequestSlots = createRequestSlots(USAGE_MAX_CONCURRENT_REQUESTS);

  constructor(api: DirectusApiInstance) {
    this.api = api;
    this.availability = createApiAvailabilityChecker(api);
  }

  /**
   * Usage for every ref, keyed by usageKey(). Never rejects: failures are
   * returned as `unverified` entries.
   */
  async fetchUsage(refs: ItemRef[], options: FetchUsageOptions = {}): Promise<Map<string, ItemUsageEntry>> {
    const result = new Map<string, ItemUsageEntry>();
    const pending = new Map<string, Promise<ItemUsageEntry>>();
    const idsByCollection = new Map<string, Array<string | number>>();
    const now = Date.now();

    for (const ref of refs) {
      const key = usageKey(ref);
      if (result.has(key) || pending.has(key)) continue;

      if (options.primaryKeyFieldOf && options.primaryKeyFieldOf(ref.collection) !== DEFAULT_PRIMARY_KEY_FIELD) {
        result.set(key, { status: 'unverified', reason: 'unsupported-key' });
        continue;
      }

      const cached = this.cache.get(key);
      if (!options.force && cached && cached.expiresAt > now) {
        result.set(key, cached.entry);
        continue;
      }

      const running = options.force ? undefined : this.inFlight.get(key);
      if (running) {
        pending.set(key, running);
        continue;
      }

      const ids = idsByCollection.get(ref.collection) || [];
      ids.push(ref.id);
      idsByCollection.set(ref.collection, ids);
    }

    // Register every in-flight promise synchronously so concurrent callers join them
    idsByCollection.forEach((ids, collection) => {
      for (const idChunk of chunk(ids, USAGE_BATCH_MAX_IDS)) {
        const batch = this.withRequestSlot(() => this.loadChunk(collection, idChunk))
          .catch((error: unknown) => {
            logWarn('Usage lookup failed unexpectedly', { collection, error: String(error) });
            return this.toEntries(collection, idChunk, null, 'error');
          });
        for (const id of idChunk) {
          const key = usageKey({ collection, id });
          const entryPromise: Promise<ItemUsageEntry> = batch.then((entries) => {
            const entry = entries.get(key) || { status: 'unverified', reason: 'missing' } as ItemUsageEntry;
            // Only the latest request of the item is cached: an older one answering last (a forced lookup
            // was sent meanwhile) must not replace the newer answer
            if (this.inFlight.get(key) === entryPromise) {
              this.remember(key, entry);
              this.inFlight.delete(key);
            }
            return entry;
          });
          this.inFlight.set(key, entryPromise);
          pending.set(key, entryPromise);
        }
      }
    });

    await Promise.all(Array.from(pending, async ([key, promise]) => {
      result.set(key, await promise);
    }));
    return result;
  }

  private async loadChunk(collection: string, ids: Array<string | number>): Promise<Map<string, ItemUsageEntry>> {
    const apiStatus = await this.availability.getCustomApiStatus();
    if (apiStatus !== 'available') {
      // 'missing' = not installed; 'unknown' = the probe failed (e.g. 429) - not proof of absence
      return this.toEntries(collection, ids, null, apiStatus === 'missing' ? 'unavailable' : 'error');
    }
    try {
      const rows = await this.postDetail(collection, ids);
      return this.toEntries(collection, ids, rows, null);
    } catch (error: any) {
      const reason: UsageFailureReason = statusOf(error) === HTTP_TOO_MANY_REQUESTS ? 'rate-limited' : 'error';
      // One warning per batch (not per item); the logger is silent in production unless debug is enabled
      logWarn('Usage lookup failed - usage is reported as unverified', {
        collection,
        itemCount: ids.length,
        status: statusOf(error),
        reason
      });
      return this.toEntries(collection, ids, null, reason);
    }
  }

  private async postDetail(collection: string, ids: Array<string | number>): Promise<DetailRow[]> {
    const url = encodedPath`/expandable-blocks-api/${collection}/detail`;
    const payload = { ids, fields: [...USAGE_REQUEST_FIELDS] };
    try {
      const response = await this.api.post(url, payload);
      return this.rowsOf(response);
    } catch (error: any) {
      if (statusOf(error) !== HTTP_TOO_MANY_REQUESTS) {
        throw error;
      }
      const delayMs = retryDelayMs(error);
      logDebug('Usage lookup rate-limited, retrying once', { collection, delayMs });
      await wait(delayMs);
      const response = await this.api.post(url, payload);
      return this.rowsOf(response);
    }
  }

  private rowsOf(response: any): DetailRow[] {
    const rows = response?.data?.data;
    return Array.isArray(rows) ? rows : [];
  }

  /** The usage entry of every id of a chunk, from the API rows or the failure (cached by fetchUsage) */
  private toEntries(
    collection: string,
    ids: Array<string | number>,
    rows: DetailRow[] | null,
    failure: UsageFailureReason | null
  ): Map<string, ItemUsageEntry> {
    const rowsById = new Map<string, DetailRow>();
    (rows || []).forEach((row) => {
      if (row && row.id !== undefined && row.id !== null) {
        rowsById.set(String(row.id), row);
      }
    });

    const entries = new Map<string, ItemUsageEntry>();
    for (const id of ids) {
      const key = usageKey({ collection, id });
      const row = rowsById.get(String(id));
      let entry: ItemUsageEntry;
      if (failure) {
        entry = { status: 'unverified', reason: failure };
      } else if (!row) {
        entry = { status: 'unverified', reason: 'missing' };
      } else if (!Array.isArray(row.usage_locations)) {
        entry = { status: 'unverified', reason: 'error' };
      } else {
        const locations = row.usage_locations as UsageLocation[];
        entry = {
          status: 'verified',
          locations,
          summary: { ...row.usage_summary, total_count: row.usage_summary?.total_count ?? locations.length }
        };
      }
      entries.set(key, entry);
    }
    return entries;
  }

  private remember(key: string, entry: ItemUsageEntry): void {
    const ttl = entry.status === 'verified' ? USAGE_CACHE_TTL_MS : USAGE_FAILURE_TTL_MS;
    // Re-insert so Map order stays "oldest first" for eviction
    this.cache.delete(key);
    this.cache.set(key, { entry, expiresAt: Date.now() + ttl });
    while (this.cache.size > USAGE_CACHE_MAX_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      this.cache.delete(oldestKey);
    }
  }
}

const services = new WeakMap<object, UsageService>();

/** Shared usage service of a Directus API instance (one per app session). */
export function getUsageService(api: DirectusApiInstance): UsageService {
  let service = services.get(api);
  if (!service) {
    service = new UsageService(api);
    services.set(api, service);
  }
  return service;
}
