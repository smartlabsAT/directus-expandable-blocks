/**
 * Usage Service
 *
 * Tells where items are used, read through the Directus API from every relation that can reference them
 * (Task 14): the junctions of M2A and M2M fields and the collections with an M2O to them - whatever the
 * data model, without the expandable-blocks-api extension. The relations come from the data model the
 * service is given (usage-relations.ts: the Directus relations store).
 *
 * One service exists per Directus API instance (i.e. per app session), so all
 * interfaces, the delete dialog and the API client share:
 * - batching: one request per referencing relation for all items asked together (an M2A junction is asked
 *   for all its collections at once), chunked to USAGE_BATCH_MAX_IDS items
 * - bounded concurrency: at most USAGE_MAX_CONCURRENT_REQUESTS requests in flight
 * - de-duplication: concurrent lookups of the same item share one request - except a forced lookup,
 *   which always sends its own (an older request may predate a change of the usage)
 * - a TTL cache: re-renders and repeated loads do not hit the API again; only the latest request
 *   of an item writes it
 * - rate-limit handling: HTTP 429 is retried once after a back-off
 *
 * Usage is "verified" only for an admin and only when every relation that can hold the item answered
 * completely. A client cannot see what the role may not read (relations hidden from its relations store,
 * junction rows filtered by item permissions): for every other role the usages found are returned as
 * "unverified" (partial-access, R52). A failed or forbidden request, rows cut off or unreadable and rows in a
 * place the role cannot see make it "unverified" too - never "not used"; the usages found are kept (#5).
 * The delete dialog also asks whether a saved content version of a collection that can use the item exists
 * (#4): such a version may still use it. And it reads the M2O fields the usage leaves out because they show as
 * an O2M field on the item's collection (R53b): their rows are listed grouped per relation.
 */

import { logDebug, logWarn } from '../utils/logger-wrapper';
import type { DirectusApiInstance } from './api-client.types';
import { createRequestSlots, type RequestSlots } from '../utils/request-slots';
import { createKeyedRecord, ownValue } from '../utils/keyed-records';
import { isSystemCollection } from './item-copy-schema';
import {
  chunkUsageItems,
  collectionsReaching,
  findO2MReferences,
  findUsageReferences,
  itemsPath,
  readUsageRow,
  usageRequest,
  type UsageReference,
  type UsageSchema
} from './usage-relations';

/** Maximum number of items asked for in one usage request. */
export const USAGE_BATCH_MAX_IDS = 100;
/**
 * Maximum length of the encoded query of one usage request: well below the 8 KiB request line servers and
 * proxies accept (#8: 99 UUID keys must not produce a 414).
 */
export const USAGE_MAX_QUERY_LENGTH = 4000;
/** Maximum number of keys asked for in one title request (best effort: no length check needed below it) */
export const USAGE_TITLE_BATCH_MAX_KEYS = 50;
/** Maximum number of usage requests in flight at the same time. */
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

const HTTP_FORBIDDEN = 403;
const HTTP_TOO_MANY_REQUESTS = 429;
const MS_PER_SECOND = 1000;
/** Directus' system collection of content versions (and Directus 12 drafts) */
const VERSIONS_COLLECTION = 'directus_versions';
/** Whether one version exists is enough */
const VERSION_PROBE_LIMIT = 1;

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
 * Why usage is not verified:
 * - rate-limited: HTTP 429, also after the single retry
 * - forbidden: the role may not read rows or fields of a relation that can hold the item (HTTP 403, fields
 *   missing from the answer), or the item is used in a place the role cannot see
 * - error: any other failure (network, 5xx, an unreadable or cut-off answer, the relations cannot be listed)
 * - versions: a saved content version of a collection that can use the item exists (delete dialog only)
 * - partial-access: every request answered, but the user is no admin: places the role cannot read are missing
 */
export type UsageFailureReason = 'rate-limited' | 'forbidden' | 'error' | 'versions' | 'partial-access';

/** The reason reported when an item is not verified for several reasons: the most specific one */
const FAILURE_PRECEDENCE: readonly UsageFailureReason[] = ['forbidden', 'rate-limited', 'error', 'versions', 'partial-access'];

/** Reasons that are the complete answer for the role (cached like verified usage), not a failure */
const ANSWER_REASONS: ReadonlySet<UsageFailureReason> = new Set(['partial-access']);

/**
 * Items of one collection that reference an item through an M2O whose O2M alias is shown on the item's
 * collection (R53b): listed together, acknowledged once in the delete dialog
 */
export interface UsageGroup {
  /** Collection of the referencing items */
  collection: string;
  /** Their M2O field holding the item's key */
  field: string;
  locations: UsageLocation[];
  /** false: the server cut the answer off (or did not count it) - more items may reference the item; else unset */
  complete?: false;
}

export type ItemUsageEntry =
  | { status: 'verified'; locations: UsageLocation[]; summary: UsageSummary; groups?: UsageGroup[] }
  /** `locations`: the usages found all the same (#5); always set by the service */
  | { status: 'unverified'; reason: UsageFailureReason; locations?: UsageLocation[]; groups?: UsageGroup[] };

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
   * Also ask whether a saved content version of a collection that can use the items exists (#4): then their
   * usage is not verified. For the delete dialog; the answer is not cached.
   */
  versions?: boolean;
  /**
   * Also read the M2O fields the usage leaves out because they show as an O2M field on the items' collection
   * (R53b): their rows are added as `groups`, per relation; a failed request makes the usage unverified. For
   * the delete dialog; the answer is not cached (the badges never show them).
   */
  o2mReferences?: boolean;
}

interface CacheEntry {
  entry: ItemUsageEntry;
  expiresAt: number;
}

/** What a usage request answers: the rows and, as asked for, the number of all matching rows */
interface UsageResponseBody {
  data?: unknown;
  meta?: { filter_count?: unknown };
}

/**
 * The answer to the usage request of one reference for some items: the rows it returned and, when they are
 * not the complete answer, why (a failed request returns none; rows cut off by the server's limit are kept
 * - final review #6)
 */
interface ReferenceAnswer {
  reference: UsageReference;
  items: ItemRef[];
  rows: unknown[];
  failure?: UsageFailureReason;
}

/** Stable cache key of an item. */
export function usageKey(ref: ItemRef): string {
  return `${ref.collection}:${String(ref.id)}`;
}

function statusOf(error: any): number | undefined {
  return error?.response?.status;
}

function failureOf(error: unknown): UsageFailureReason {
  const status = statusOf(error);
  if (status === HTTP_TOO_MANY_REQUESTS) return 'rate-limited';
  return status === HTTP_FORBIDDEN ? 'forbidden' : 'error';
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

/** The failure of an item that is worse (more specific) than the one it already has */
function worseFailure(current: UsageFailureReason | undefined, next: UsageFailureReason): UsageFailureReason {
  if (!current) return next;
  return FAILURE_PRECEDENCE.indexOf(next) < FAILURE_PRECEDENCE.indexOf(current) ? next : current;
}

/** Counts of the locations per value of one of their properties (values come from item data: keyed record) */
function countBy(locations: UsageLocation[], key: (location: UsageLocation) => string | undefined): Record<string, number> {
  const counts = createKeyedRecord<number>();
  for (const location of locations) {
    const value = key(location);
    if (value !== undefined) counts[value] = (ownValue(counts, value) ?? 0) + 1;
  }
  return counts;
}

function verifiedEntry(locations: UsageLocation[]): ItemUsageEntry {
  return {
    status: 'verified',
    locations,
    summary: {
      total_count: locations.length,
      by_collection: countBy(locations, (location) => location.collection),
      by_field: countBy(locations, (location) => location.field)
    }
  };
}

function failedEntries(items: ItemRef[], reason: UsageFailureReason): Map<string, ItemUsageEntry> {
  return new Map(items.map((item) => [usageKey(item), { status: 'unverified', reason, locations: [] } as ItemUsageEntry]));
}

/** An entry that is not verified for the reason (the more specific one wins), keeping the usages found */
function unverifiedEntry(entry: ItemUsageEntry, reason: UsageFailureReason): ItemUsageEntry {
  return {
    status: 'unverified',
    reason: entry.status === 'unverified' ? worseFailure(entry.reason, reason) : reason,
    locations: entry.locations ?? [],
    ...(entry.groups ? { groups: entry.groups } : {})
  };
}

/** Key of the group of a referencing collection and field */
const groupKey = (collection: string, field: string): string => JSON.stringify([collection, field]);

/**
 * The locations grouped by their collection and field, in the order they were found
 * @param cut - Keys (groupKey) of the relations whose answer was cut off: their groups are not complete
 */
function groupLocations(locations: UsageLocation[], cut: ReadonlySet<string>): UsageGroup[] {
  const groups = new Map<string, UsageGroup>();
  for (const location of locations) {
    const field = location.field ?? '';
    const key = groupKey(location.collection, field);
    const group = groups.get(key) ?? { collection: location.collection, field, locations: [], ...(cut.has(key) ? { complete: false as const } : {}) };
    group.locations.push(location);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/**
 * The rows of an answer: a list, or the single object a singleton collection answers with (#6) - one row
 * when it has a key, none when it is the collection's defaults (no matching item). Null for anything else.
 */
function rowsOf(data: unknown, primaryKeyField: string): unknown[] | null {
  if (Array.isArray(data)) return data;
  if (typeof data !== 'object' || data === null) return null;
  const key = (data as Record<string, unknown>)[primaryKeyField];
  return key === null || key === undefined ? [] : [data];
}

/**
 * The usage entry of every item from the answers of its requests: the locations of the rows that hold it -
 * not verified (with the most specific reason) when a request asked for it failed, its rows cannot be read,
 * a row is in a place the role cannot see, or the answers are not complete for the role (R52).
 */
function entriesFromAnswers(items: ItemRef[], answers: ReferenceAnswer[], complete: boolean): Map<string, ItemUsageEntry> {
  const locations = new Map<string, UsageLocation[]>(items.map((item) => [usageKey(item), []]));
  const failures = new Map<string, UsageFailureReason>();
  const fail = (key: string, reason: UsageFailureReason) => failures.set(key, worseFailure(failures.get(key), reason));

  for (const answer of answers) {
    const requestedKeys = new Set(answer.items.map(usageKey));
    const { failure } = answer;
    if (failure) requestedKeys.forEach((key) => fail(key, failure));
    // The rows of an incomplete answer are usages all the same: listed, each to acknowledge (#5, final review #6)
    for (const row of answer.rows) {
      const reading = readUsageRow(answer.reference, row);
      if (reading.kind === 'unreadable') {
        logWarn('Usage rows cannot be read - usage is reported as unverified', { collection: answer.reference.collection });
        requestedKeys.forEach((key) => fail(key, 'forbidden'));
        break;
      }
      if (reading.kind === 'none') continue;
      const key = usageKey(reading.item);
      // Only the items this request asked for: the same key of another collection is another item
      if (!requestedKeys.has(key)) continue;
      if (reading.kind === 'hidden') {
        fail(key, 'forbidden');
      } else {
        locations.get(key)?.push(reading.location);
      }
    }
  }

  const entries = new Map<string, ItemUsageEntry>();
  locations.forEach((found, key) => {
    const failure = failures.get(key) ?? (complete ? null : 'partial-access');
    entries.set(key, failure ? { status: 'unverified', reason: failure, locations: found } : verifiedEntry(found));
  });
  return entries;
}

export class UsageService {
  private readonly api: DirectusApiInstance;
  private schema: UsageSchema | null;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<ItemUsageEntry>>();
  /** At most USAGE_MAX_CONCURRENT_REQUESTS usage requests in flight */
  private readonly withRequestSlot: RequestSlots = createRequestSlots(USAGE_MAX_CONCURRENT_REQUESTS);

  /**
   * @param schema - The data model the usage is read from; without one no usage can be verified
   */
  constructor(api: DirectusApiInstance, schema?: UsageSchema | null) {
    this.api = api;
    this.schema = schema ?? null;
  }

  /** Check usage with this data model from now on (every caller of a session passes the same stores) */
  setSchema(schema: UsageSchema): void {
    this.schema = schema;
  }

  /**
   * Usage for every ref, keyed by usageKey(). Never rejects: failures are
   * returned as `unverified` entries.
   */
  async fetchUsage(refs: ItemRef[], options: FetchUsageOptions = {}): Promise<Map<string, ItemUsageEntry>> {
    const result = new Map<string, ItemUsageEntry>();
    const pending = new Map<string, Promise<ItemUsageEntry>>();
    const toLoad = new Map<string, ItemRef>();
    const now = Date.now();

    for (const ref of refs) {
      const key = usageKey(ref);
      if (result.has(key) || pending.has(key) || toLoad.has(key)) continue;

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
      toLoad.set(key, ref);
    }

    if (toLoad.size > 0) {
      // Register every in-flight promise synchronously so concurrent callers join them
      const items = [...toLoad.values()];
      const batch = this.loadBatch(items).catch((error: unknown) => {
        logWarn('Usage lookup failed unexpectedly', { itemCount: items.length, error: String(error) });
        return failedEntries(items, 'error');
      });
      toLoad.forEach((_ref, key) => {
        const entryPromise: Promise<ItemUsageEntry> = batch.then((entries) => {
          const entry = entries.get(key) ?? { status: 'unverified', reason: 'error' } as ItemUsageEntry;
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
      });
    }

    await Promise.all(Array.from(pending, async ([key, promise]) => {
      result.set(key, await promise);
    }));
    // Both lookups of the delete dialog are independent of each other: sent at the same time
    const [grouped, versionFailure] = await Promise.all([
      options.o2mReferences ? this.withO2MReferences(refs, result) : result,
      options.versions ? this.versionFailure(refs) : null
    ]);
    if (!versionFailure) return grouped;
    return new Map(Array.from(grouped, ([key, entry]) => [key, unverifiedEntry(entry, versionFailure)]));
  }

  /**
   * The entries with the rows of the M2O fields that show as an O2M field on the items' collection, grouped
   * per relation (R53b); not verified where such a relation could not be read completely. The cache is left
   * as it is.
   */
  private async withO2MReferences(refs: ItemRef[], entries: Map<string, ItemUsageEntry>): Promise<Map<string, ItemUsageEntry>> {
    const relations = this.schema?.relations() ?? null;
    if (!this.schema || !relations) return entries;
    const items = [...new Map(refs.map((ref) => [usageKey(ref), ref])).values()];
    const references = findO2MReferences(relations, new Set(items.map((item) => item.collection)), this.schema.primaryKeyFieldOf);
    if (references.length === 0) return entries;

    // Complete for every role as far as the rows go: partial access is already the entry's own reason
    const answers = await this.loadAnswers(references, items);
    const found = entriesFromAnswers(items, answers, true);
    // An answer that failed but kept rows was cut off by the server's limit (or not counted): "at least" its rows
    const cut = new Set(answers
      .filter((answer) => answer.failure && answer.rows.length > 0)
      .map((answer) => groupKey(answer.reference.collection, answer.reference.itemField)));
    return new Map(Array.from(entries, ([key, entry]) => {
      const referenced = found.get(key);
      if (!referenced) return [key, entry];
      const groups = groupLocations(referenced.locations ?? [], cut);
      const grouped: ItemUsageEntry = groups.length > 0 ? { ...entry, groups } : entry;
      return [key, referenced.status === 'verified' ? grouped : unverifiedEntry(grouped, referenced.reason)];
    }));
  }

  /**
   * Why the usage of the items is not verified because of saved content versions (#4): a saved version of a
   * collection that can use the items exists ('versions'), or it cannot be asked; null when none exists.
   * Every collection that reaches the items through relations counts, not only their direct parents (final
   * review #1: a campaign's version stores the change of its section's blocks); directus_* collections have
   * no versions. One request for all of them; the cache is left as it is.
   */
  private async versionFailure(refs: ItemRef[]): Promise<UsageFailureReason | null> {
    const relations = this.schema?.relations() ?? null;
    if (!this.schema || !relations) return null;
    const versioned = collectionsReaching(relations, refs.map((ref) => ref.collection))
      .filter((collection) => !isSystemCollection(collection));
    if (versioned.length === 0) return null;

    let reason: UsageFailureReason | null;
    try {
      const params = { filter: JSON.stringify({ collection: { _in: versioned } }), fields: 'id', limit: VERSION_PROBE_LIMIT };
      const versions = (await this.withRequestSlot(() => this.getWithRetry(itemsPath(VERSIONS_COLLECTION), params)))?.data;
      reason = !Array.isArray(versions) ? 'error' : versions.length > 0 ? 'versions' : null;
    } catch (error: unknown) {
      reason = failureOf(error);
      logWarn('Saved content versions could not be checked - usage is reported as unverified', { status: statusOf(error), reason });
    }
    return reason;
  }

  /**
   * The locations with the titles of their items: one request per collection with the keys of
   * its items, the title from the collection's display template or title field. Best effort - a location
   * whose title cannot be loaded keeps none (shown as "collection #key"); the usage itself is unchanged.
   */
  async loadTitles(locations: UsageLocation[]): Promise<UsageLocation[]> {
    const schema = this.schema;
    const titles = schema?.titles;
    if (!schema || !titles) return locations;
    const keysByCollection = new Map<string, Map<string, string | number>>();
    for (const location of locations) {
      if (location.title || !titles.fieldsOf(location.collection)) continue;
      const keys = keysByCollection.get(location.collection) ?? new Map<string, string | number>();
      keys.set(String(location.id), location.id);
      keysByCollection.set(location.collection, keys);
    }

    const found = new Map<string, string>();
    const requests = Array.from(keysByCollection, ([collection, keys]) =>
      chunk([...keys.values()], USAGE_TITLE_BATCH_MAX_KEYS).map((chunkKeys) => ({ collection, keys: chunkKeys }))).flat();
    await Promise.all(requests.map(({ collection, keys }) => this.withRequestSlot(async () => {
      const primaryKeyField = schema.primaryKeyFieldOf(collection);
      const fields = [...new Set([primaryKeyField, ...(titles.fieldsOf(collection) ?? [])])];
      try {
        const params = { filter: JSON.stringify({ [primaryKeyField]: { _in: keys } }), fields: fields.join(','), limit: keys.length };
        const rows = rowsOf((await this.getWithRetry(itemsPath(collection), params))?.data, primaryKeyField) ?? [];
        for (const row of rows) {
          const item = row as Record<string, unknown>;
          const title = titles.titleOf(collection, item);
          if (title) found.set(usageKey({ collection, id: item[primaryKeyField] as string | number }), title);
        }
      } catch (error: unknown) {
        logDebug('Titles of usage locations could not be loaded', { collection, status: statusOf(error) });
      }
    })));
    return locations.map((location) => {
      const title = location.title ? undefined : found.get(usageKey(location));
      return title ? { ...location, title } : location;
    });
  }

  /**
   * The usage of the items: one request per reference and chunk of items (see the file comment). An item
   * is verified when every request asked for it answered with rows the check can read.
   */
  private async loadBatch(items: ItemRef[]): Promise<Map<string, ItemUsageEntry>> {
    const relations = this.schema?.relations() ?? null;
    if (!this.schema || !relations) {
      logWarn('Usage cannot be checked: the relations of the data model are not available', { itemCount: items.length });
      return failedEntries(items, 'error');
    }
    const references = findUsageReferences(relations, new Set(items.map((item) => item.collection)), this.schema.primaryKeyFieldOf);
    return entriesFromAnswers(items, await this.loadAnswers(references, items), this.schema.isAdmin?.() === true);
  }

  /** The answers of the references for the items each can hold: one request per reference and chunk of items */
  private loadAnswers(references: UsageReference[], items: ItemRef[]): Promise<ReferenceAnswer[]> {
    const requests = references.flatMap((reference) => {
      const held = items.filter((item) => reference.targets.includes(item.collection));
      return chunkUsageItems(reference, held, USAGE_BATCH_MAX_IDS, USAGE_MAX_QUERY_LENGTH)
        .map((requested) => ({ reference, items: requested }));
    });
    return Promise.all(requests.map(({ reference, items: requested }) =>
      this.withRequestSlot(() => this.loadReference(reference, requested))));
  }

  /** The rows of a reference that hold one of the items, or why they could not be read */
  private async loadReference(reference: UsageReference, items: ItemRef[]): Promise<ReferenceAnswer> {
    try {
      const { path, params } = usageRequest(reference, items);
      const body = await this.getWithRetry(path, params);
      const rows = rowsOf(body?.data, reference.primaryKeyField);
      if (!rows) return { reference, items, rows: [], failure: 'error' };
      // The server caps limit=-1 at its QUERY_LIMIT_MAX: rows left out are usages nobody saw. Without the
      // count of all matching rows, rows that came back cannot be known to be all of them.
      const matching = body?.meta?.filter_count === undefined || body?.meta?.filter_count === null
        ? Number.NaN
        : Number(body.meta.filter_count);
      if (Number.isFinite(matching) ? matching > rows.length : rows.length > 0) {
        logWarn('Usage rows may be incomplete (cut off by the query limit, or not counted) - usage is reported as unverified', {
          collection: reference.collection,
          rowCount: rows.length,
          matching
        });
        return { reference, items, rows, failure: 'error' };
      }
      return { reference, items, rows };
    } catch (error: unknown) {
      const failure = failureOf(error);
      // One warning per request (not per item); the logger is silent in production unless debug is enabled
      logWarn('Usage lookup failed - usage is reported as unverified', {
        collection: reference.collection,
        itemCount: items.length,
        status: statusOf(error),
        reason: failure
      });
      return { reference, items, rows: [], failure };
    }
  }

  /** The body of a GET (`{ data, meta }`); HTTP 429 is retried once after a back-off */
  private async getWithRetry(path: string, params: Record<string, unknown>): Promise<UsageResponseBody | undefined> {
    try {
      return (await this.api.get(path, { params }))?.data;
    } catch (error: any) {
      if (statusOf(error) !== HTTP_TOO_MANY_REQUESTS) {
        throw error;
      }
      const delayMs = retryDelayMs(error);
      logDebug('Usage lookup rate-limited, retrying once', { path, delayMs });
      await wait(delayMs);
      return (await this.api.get(path, { params }))?.data;
    }
  }

  private remember(key: string, entry: ItemUsageEntry): void {
    const isAnswer = entry.status === 'verified' || ANSWER_REASONS.has(entry.reason);
    const ttl = isAnswer ? USAGE_CACHE_TTL_MS : USAGE_FAILURE_TTL_MS;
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

/**
 * Shared usage service of a Directus API instance (one per app session).
 * @param schema - The data model to check usage with; when given, the service uses it from now on
 */
export function getUsageService(api: DirectusApiInstance, schema?: UsageSchema): UsageService {
  let service = services.get(api);
  if (!service) {
    service = new UsageService(api, schema);
    services.set(api, service);
  } else if (schema) {
    service.setSchema(schema);
  }
  return service;
}
