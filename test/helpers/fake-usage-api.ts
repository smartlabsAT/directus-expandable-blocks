import { vi } from 'vitest';
import { useStores } from '@directus/extensions-sdk';
import type { RelationLike } from '@/utils/m2a-relation';
import { createUsageSchema, type UsageSchema } from '@/services/usage-relations';

/**
 * Fake Directus API for usage tests (Task 14: usage is read natively from the junction and referencing
 * collections). Records every request and answers GET /items/:collection from in-memory rows, evaluating
 * the filter operators the extension sends (_and, _eq, _in) and the requested fields.
 *
 * createNativeUsageApi: explicit relations and rows (service tests).
 * createFakeUsageApi: a page with an M2A field whose usage is described per item as locations (integration
 * tests); every location becomes a row of the junction of its parent field.
 */

export const PARENT_COLLECTION = 'pages';
export const PARENT_FIELD = 'content_blocks';
export const PARENT_ID = 1;
export const JUNCTION_COLLECTION = `${PARENT_COLLECTION}_${PARENT_FIELD}`;
/** Collections every M2A field of the page fake allows */
export const DEFAULT_BLOCK_COLLECTIONS = ['content_text', 'content_image', 'content_video'];
/** Prefix of the companion extension's routes - the usage check never calls them */
export const EXTENSION_PREFIX = '/expandable-blocks-api/';
export const HTTP_OK = 200;
export const HTTP_FORBIDDEN = 403;
export const HTTP_TOO_MANY_REQUESTS = 429;
export const HTTP_SERVER_ERROR = 500;

const ITEMS_PREFIX = '/items/';

export type FakeRow = Record<string, unknown>;

export interface RecordedRequest {
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  url: string;
  body?: any;
  config?: any;
  status: number;
  /** A usage request (GET of the rows that hold item keys) */
  usage?: boolean;
}

export interface UsageLocationFixture {
  id: number | string;
  collection: string;
  /** The parent's M2A field; the junction of the fake is `${collection}_${field}` */
  field: string;
  /** Key of the junction row; without one the page's own row of the item, else a stable made-up key */
  junction_id?: number | string;
}

export interface FakeJunctionRow {
  id: number;
  collection: string;
  item: { id: number; title: string } | null;
  pages_id: number;
  sort: number;
}

/** The two relations Directus stores for an M2A field: junction -> parent (o2m) and junction -> items (a2o) */
export function m2aRelations(parent: string, field: string, allowed: string[], junction = `${parent}_${field}`): RelationLike[] {
  return [
    {
      collection: junction,
      field: `${parent}_id`,
      related_collection: parent,
      meta: { one_field: field, junction_field: 'item', sort_field: 'sort' }
    },
    {
      collection: junction,
      field: 'item',
      related_collection: null,
      meta: { junction_field: `${parent}_id`, one_collection_field: 'collection', one_allowed_collections: allowed }
    }
  ];
}

/** The two relations of an M2M field: junction -> parent (shows the alias field) and junction -> related */
export function m2mRelations(parent: string, field: string, related: string, junction: string): RelationLike[] {
  return [
    {
      collection: junction,
      field: `${parent}_id`,
      related_collection: parent,
      meta: { one_field: field, junction_field: `${related}_id`, sort_field: null }
    },
    {
      collection: junction,
      field: `${related}_id`,
      related_collection: related,
      meta: { one_field: null, junction_field: `${parent}_id` }
    }
  ];
}

export function m2oRelation(collection: string, field: string, related: string): RelationLike {
  return { collection, field, related_collection: related, meta: { one_field: null, junction_field: null } };
}

function httpError(status: number, headers: Record<string, string> = {}): Error {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, headers, data: { error: 'fake' } }
  });
}

/** The filter of a request: sent as JSON (like the Directus SDK) or as an object */
export function filterOf(config: any): unknown {
  const filter = config?.params?.filter;
  return typeof filter === 'string' ? JSON.parse(filter) : filter;
}

/** Whether a row matches a Directus filter (the operators the extension sends) */
export function matchesFilter(row: FakeRow, filter: unknown): boolean {
  if (!filter || typeof filter !== 'object') return true;
  return Object.entries(filter as Record<string, unknown>).every(([key, condition]) => {
    if (key === '_and') return (condition as unknown[]).every((part) => matchesFilter(row, part));
    if (key === '_or') return (condition as unknown[]).some((part) => matchesFilter(row, part));
    const operators = condition as Record<string, unknown>;
    const value = row[key];
    if ('_eq' in operators) return value !== null && value !== undefined && String(value) === String(operators._eq);
    if ('_in' in operators) {
      return value !== null && value !== undefined && (operators._in as unknown[]).map(String).includes(String(value));
    }
    return true;
  });
}

/** Whether a filter names a field (at any depth) */
function mentionsField(filter: unknown, field: string): boolean {
  if (!filter || typeof filter !== 'object') return false;
  return Object.entries(filter as Record<string, unknown>).some(([key, value]) =>
    key === field || (Array.isArray(value) ? value.some((part) => mentionsField(part, field)) : false));
}

/** Item keys a usage request asks for (the values of its `_in` on the item field) */
export function requestedItemKeys(config: any, itemField = 'item'): string[] {
  const found: string[] = [];
  const visit = (filter: unknown): void => {
    if (!filter || typeof filter !== 'object') return;
    Object.entries(filter as Record<string, unknown>).forEach(([key, value]) => {
      if (key === itemField) found.push(...((value as { _in?: unknown[] })._in ?? []).map(String));
      if (Array.isArray(value)) value.forEach(visit);
    });
  };
  visit(filterOf(config));
  return found;
}

function project(row: FakeRow, fields: unknown): FakeRow {
  const names = typeof fields === 'string' ? fields.split(',') : fields;
  if (!Array.isArray(names)) return { ...row };
  return Object.fromEntries(names.filter((field) => field in row).map((field) => [field, row[field]]));
}

function collectionOf(url: string): string | null {
  return url.startsWith(ITEMS_PREFIX) ? decodeURIComponent(url.slice(ITEMS_PREFIX.length)) : null;
}

const resolve = <T>(value: T | (() => T)): T => (typeof value === 'function' ? (value as () => T)() : value);

export interface NativeUsageApiOptions {
  relations: RelationLike[] | (() => RelationLike[]);
  /** Rows per collection that usage requests read */
  tables: Record<string, FakeRow[]> | (() => Record<string, FakeRow[]>);
  /** HTTP status every usage request of a collection fails with */
  failures?: Record<string, number>;
  /** Answer the next N usage requests with HTTP 429 */
  forced429Count?: number;
  /** Retry-After header (seconds) sent with forced 429 responses */
  retryAfterSeconds?: number;
  /** Primary key field per collection (default id) */
  primaryKeys?: Record<string, string>;
  /** The server's QUERY_LIMIT_MAX: `limit=-1` answers at most this many rows (filter_count stays complete) */
  queryLimitMax?: number;
  /** Singleton collections: answered with one object (Directus' readSingleton), not a list */
  singletons?: string[];
  /** Saved content versions (GET /versions) */
  versions?: FakeRow[];
  /** HTTP status GET /versions fails with */
  versionsFailure?: number;
  /** Admin access of the current user (default true: usage can be verified) */
  admin?: boolean;
  /** Display templates per collection: titles of the places that use an item are loaded */
  displayTemplates?: Record<string, string>;
}

const VERSIONS_PATH = '/versions';

/** Answers usage requests from rows (see the file comment); other GETs are left to `fallback` */
function createUsageAnswerer(options: NativeUsageApiOptions, requests: RecordedRequest[]) {
  let forced429 = options.forced429Count ?? 0;

  /** A usage request counts the matching rows (a title request does not) */
  const isUsageQuery = (config: any) => config?.params?.meta === 'filter_count';

  return async (url: string, config: any): Promise<unknown> => {
    if (url === VERSIONS_PATH) {
      const status = options.versionsFailure ?? HTTP_OK;
      requests.push({ method: 'GET', url, config, status });
      if (options.versionsFailure) throw httpError(options.versionsFailure);
      const versions = (options.versions ?? []).filter((row) => matchesFilter(row, filterOf(config)));
      return { status: HTTP_OK, statusText: '', data: { data: versions.slice(0, config?.params?.limit > 0 ? config.params.limit : undefined) } };
    }
    const collection = collectionOf(url)!;
    if (forced429 > 0) {
      forced429--;
      requests.push({ method: 'GET', url, config, status: HTTP_TOO_MANY_REQUESTS, usage: isUsageQuery(config) });
      const headers: Record<string, string> = options.retryAfterSeconds !== undefined
        ? { 'retry-after': String(options.retryAfterSeconds) }
        : {};
      throw httpError(HTTP_TOO_MANY_REQUESTS, headers);
    }
    const failure = options.failures?.[collection];
    if (failure) {
      requests.push({ method: 'GET', url, config, status: failure, usage: isUsageQuery(config) });
      throw httpError(failure);
    }
    requests.push({ method: 'GET', url, config, status: HTTP_OK, usage: isUsageQuery(config) });
    const rows = resolve(options.tables)[collection] ?? [];
    const matching = rows.filter((row) => matchesFilter(row, filterOf(config)));
    const answer = matching.slice(0, options.queryLimitMax ?? matching.length).map((row) => project(row, config?.params?.fields));
    const meta = config?.params?.meta === 'filter_count' ? { meta: { filter_count: matching.length } } : {};
    if (options.singletons?.includes(collection)) {
      // readSingleton: the matching item, or the collection's defaults with a null primary key
      const primaryKey = options.primaryKeys?.[collection] ?? 'id';
      return { status: HTTP_OK, statusText: '', data: { data: answer[0] ?? { [primaryKey]: null }, ...meta } };
    }
    return { status: HTTP_OK, statusText: '', data: { data: answer, ...meta } };
  };
}

function schemaOf(options: NativeUsageApiOptions): UsageSchema {
  const relationsStore = { get relations() { return resolve(options.relations); } };
  const fieldsStore = { getPrimaryKeyFieldForCollection: (collection: string) => ({ field: options.primaryKeys?.[collection] ?? 'id' }) };
  const collectionsStore = options.displayTemplates
    ? { getCollection: (collection: string) => ({ meta: { display_template: options.displayTemplates?.[collection] ?? null } }) }
    : null;
  return createUsageSchema({ relationsStore, fieldsStore, userStore: { isAdmin: options.admin ?? true }, collectionsStore });
}

function recorder(requests: RecordedRequest[]) {
  return {
    requests,
    usageGets: () => requests.filter((request) => request.usage),
    versionGets: () => requests.filter((request) => request.url === VERSIONS_PATH),
    /** GETs of the titles of the places that use an item (by primary key, not by item key) */
    titleGets: () => requests.filter((request) => request.url.startsWith(ITEMS_PREFIX) && !request.usage),
    extensionRequests: () => requests.filter((request) => request.url.startsWith(EXTENSION_PREFIX)),
    tooManyRequests: () => requests.filter((request) => request.status === HTTP_TOO_MANY_REQUESTS)
  };
}

/** A Directus API whose usage requests are answered from the given relations and rows */
export function createNativeUsageApi(options: NativeUsageApiOptions) {
  const requests: RecordedRequest[] = [];
  const answerUsage = createUsageAnswerer(options, requests);
  const get = vi.fn(async (url: string, config?: any) => {
    if (collectionOf(url) !== null || url === VERSIONS_PATH) return answerUsage(url, config);
    requests.push({ method: 'GET', url, config, status: HTTP_OK });
    return { status: HTTP_OK, statusText: '', data: { data: [] } };
  });
  const post = vi.fn(async (url: string, body?: any) => {
    requests.push({ method: 'POST', url, body, status: HTTP_OK });
    return { status: HTTP_OK, statusText: '', data: { data: {} } };
  });
  return {
    api: { get, post, patch: vi.fn(), delete: vi.fn(), request: vi.fn() },
    schema: schemaOf(options),
    ...recorder(requests)
  };
}

export interface FakeUsageApiOptions {
  /** Junction rows of the page field (the blocks the interface loads) */
  junctionRows?: FakeJunctionRow[];
  /**
   * Complete usage per `${collection}:${id}` (read on every request, so a test may change it). Without an
   * entry an item is used where the page's junction rows link it.
   */
  usageByKey?: Record<string, UsageLocationFixture[]>;
  /** Further M2A fields (parent collection and field) that allow the block collections, without usage */
  extraFields?: Array<{ collection: string; field: string }>;
  /** HTTP status every usage request of a junction collection fails with */
  failures?: Record<string, number>;
  /** Answer the next N usage requests with HTTP 429 */
  forced429Count?: number;
  /** Retry-After header (seconds) sent with forced 429 responses */
  retryAfterSeconds?: number;
  /** Admin access of the current user (default true: usage can be verified) */
  admin?: boolean;
  /** Saved content versions (GET /versions) */
  versions?: FakeRow[];
  /** Display templates per collection: titles of the places that use an item are loaded */
  displayTemplates?: Record<string, string>;
  /** Items of parent collections (read for their titles) */
  parentRows?: Record<string, FakeRow[]>;
}

function splitItemKey(key: string): { collection: string; id: string } {
  const separator = key.indexOf(':');
  return { collection: key.slice(0, separator), id: key.slice(separator + 1) };
}

/** A page with an M2A field (PARENT_COLLECTION.PARENT_FIELD) and the usage of its blocks (see the file comment) */
export function createFakeUsageApi(options: FakeUsageApiOptions = {}) {
  const requests: RecordedRequest[] = [];
  const pageRows = options.junctionRows ?? [];

  const itemKeyOf = (row: FakeJunctionRow) => (row.item ? `${row.collection}:${row.item.id}` : null);

  function locationsOf(itemKey: string): UsageLocationFixture[] {
    return options.usageByKey?.[itemKey]
      ?? pageRows.filter((row) => itemKeyOf(row) === itemKey)
        .map((row) => ({ id: PARENT_ID, collection: PARENT_COLLECTION, field: PARENT_FIELD, junction_id: row.id }));
  }

  function itemKeys(): string[] {
    const keys = [...Object.keys(options.usageByKey ?? {}), ...pageRows.map(itemKeyOf).filter((key): key is string => key !== null)];
    return [...new Set(keys)];
  }

  function parentFields(): Array<{ collection: string; field: string }> {
    const fields = new Map<string, { collection: string; field: string }>([
      [JUNCTION_COLLECTION, { collection: PARENT_COLLECTION, field: PARENT_FIELD }],
      ...(options.extraFields ?? []).map((extra) => [`${extra.collection}_${extra.field}`, extra] as const)
    ]);
    itemKeys().flatMap(locationsOf).forEach((location) => {
      fields.set(`${location.collection}_${location.field}`, { collection: location.collection, field: location.field });
    });
    return [...fields.values()];
  }

  function relations(): RelationLike[] {
    const allowed = [...new Set([
      ...DEFAULT_BLOCK_COLLECTIONS,
      ...pageRows.map((row) => row.collection),
      ...itemKeys().map((key) => splitItemKey(key).collection)
    ])];
    return parentFields().flatMap(({ collection, field }) => m2aRelations(collection, field, allowed));
  }

  /** Junction key of a location without one: the page's own rows of the item in order, else a stable made-up key */
  function junctionKeys(itemKey: string): Array<string | number> {
    const ownRows = pageRows.filter((row) => itemKeyOf(row) === itemKey).map((row) => row.id);
    return locationsOf(itemKey).map((location, index) => {
      if (location.junction_id !== undefined) return location.junction_id;
      const onPageField = location.collection === PARENT_COLLECTION && String(location.id) === String(PARENT_ID) &&
        location.field === PARENT_FIELD;
      const own = onPageField ? ownRows.shift() : undefined;
      return own ?? `${location.collection}_${location.field}#${location.id}#${itemKey}#${index}`;
    });
  }

  function tables(): Record<string, FakeRow[]> {
    const result: Record<string, FakeRow[]> = {};
    parentFields().forEach(({ collection, field }) => { result[`${collection}_${field}`] = []; });
    for (const itemKey of itemKeys()) {
      const { collection, id } = splitItemKey(itemKey);
      const keys = junctionKeys(itemKey);
      locationsOf(itemKey).forEach((location, index) => {
        result[`${location.collection}_${location.field}`].push({
          id: keys[index],
          [`${location.collection}_id`]: location.id,
          item: id,
          collection,
          sort: index + 1
        });
      });
    }
    return result;
  }

  const nativeOptions: NativeUsageApiOptions = {
    relations,
    tables: () => ({ ...(options.parentRows ?? {}), ...tables() }),
    failures: options.failures,
    forced429Count: options.forced429Count,
    retryAfterSeconds: options.retryAfterSeconds,
    admin: options.admin,
    versions: options.versions,
    displayTemplates: options.displayTemplates
  };
  const answerUsage = createUsageAnswerer(nativeOptions, requests);

  const get = vi.fn(async (url: string, config?: any) => {
    const collection = collectionOf(url);
    const isUsage = collection !== null && collection in tables() && mentionsField(filterOf(config), 'item');
    const isParent = collection !== null && collection in (options.parentRows ?? {});
    if (isUsage || isParent || url === VERSIONS_PATH) return answerUsage(url, config);
    requests.push({ method: 'GET', url, config, status: HTTP_OK });
    if (url === `${ITEMS_PREFIX}${JUNCTION_COLLECTION}`) {
      return { status: HTTP_OK, statusText: '', data: { data: pageRows } };
    }
    if (url === '/users/me') {
      return { status: HTTP_OK, statusText: '', data: { data: { id: 'u1', role: { id: 'r1', name: 'Administrator' } } } };
    }
    if (collection !== null) {
      // Items loaded by key (rows without usage data)
      const ids: Array<string | number> = (filterOf(config) as { id?: { _in?: Array<string | number> } } | undefined)?.id?._in ?? [];
      return { status: HTTP_OK, statusText: '', data: { data: ids.map((id) => ({ id })) } };
    }
    return { status: HTTP_OK, statusText: '', data: { data: [] } };
  });

  const post = vi.fn(async (url: string, body?: any, config?: any) => {
    requests.push({ method: 'POST', url, body, config, status: HTTP_OK });
    return { status: HTTP_OK, statusText: '', data: { data: {} } };
  });
  const patch = vi.fn(async (url: string, body?: any) => {
    requests.push({ method: 'PATCH', url, body, status: HTTP_OK });
    return { status: HTTP_OK, statusText: '', data: { data: {} } };
  });
  const del = vi.fn(async (url: string) => {
    requests.push({ method: 'DELETE', url, status: HTTP_OK });
    return { status: HTTP_OK, statusText: '', data: {} };
  });
  const request = vi.fn(async () => ({ status: HTTP_OK, statusText: '', data: {} }));

  return {
    api: { get, post, patch, delete: del, request },
    relations,
    schema: schemaOf(nativeOptions),
    ...recorder(requests),
    /** GETs of items by key that are neither the page's blocks nor usage requests */
    nativeContentGets: () => requests.filter((r) => r.method === 'GET' && !r.usage && r.url.startsWith(ITEMS_PREFIX) &&
      r.url !== `${ITEMS_PREFIX}${JUNCTION_COLLECTION}`)
  };
}

/** Builds `count` junction rows spread round-robin over `collections`. */
export function buildJunctionRows(count: number, collections: string[]): FakeJunctionRow[] {
  return Array.from({ length: count }, (_, index) => ({
    id: index + 1,
    collection: collections[index % collections.length],
    item: { id: index + 1, title: `Block ${index + 1}` },
    pages_id: PARENT_ID,
    sort: index + 1
  }));
}

/**
 * Lets the interface's relations store list the fake's relations (Directus' `relations` state) for the rest
 * of the test; the stores of the other tests stay as they are.
 * @param options.admin - Admin access of the current user (default: the mocked admin user)
 */
export function provideFakeRelations(
  fake: { relations: () => RelationLike[] },
  onFinished: (restore: () => void) => void,
  options: { admin?: boolean } = {}
): void {
  const defaultStores = vi.mocked(useStores).getMockImplementation()!;
  vi.mocked(useStores).mockImplementation(() => {
    const stores = defaultStores() as Record<string, () => Record<string, unknown>>;
    return {
      ...stores,
      useRelationsStore: () => {
        const store = stores.useRelationsStore();
        return Object.defineProperty({ ...store }, 'relations', { get: () => fake.relations(), enumerable: true });
      },
      ...(options.admin === false ? { useUserStore: () => ({ ...stores.useUserStore(), isAdmin: false }) } : {})
    } as never;
  });
  onFinished(() => vi.mocked(useStores).mockImplementation(defaultStores));
}
