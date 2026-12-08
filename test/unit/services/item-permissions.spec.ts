import { describe, it, expect, vi } from 'vitest';
import { computed } from 'vue';
import { createItemPermissions, ITEM_PERMISSIONS_MAX_CONCURRENT_REQUESTS } from '@/services/item-permissions';

vi.mock('@/utils/logger-wrapper', () => ({
  logDebug: vi.fn(),
  logWarn: vi.fn(),
  logError: vi.fn(),
}));

/** The body GET /permissions/me/:collection/:pk returns (Directus 11.11 and 12.x: ItemPermissions) */
const itemPermissions = (update: boolean) => ({
  data: { data: { update: { access: update }, delete: { access: update }, share: { access: false } } },
});

/** An API whose /permissions/me answers follow `allowed` (keys as strings) */
function apiAllowing(allowed: Record<string, boolean>) {
  return {
    get: vi.fn(async (url: string) => {
      const key = decodeURIComponent(url.split('/').pop()!);
      return itemPermissions(allowed[key] === true);
    }),
  };
}

/** An API whose requests stay open until released, counting the requests in flight */
function pendingApi() {
  let inFlight = 0;
  let peak = 0;
  const open: Array<{ url: string; resolve: (update: boolean) => void; reject: (error: Error) => void }> = [];
  const get = vi.fn((url: string) => {
    inFlight++;
    peak = Math.max(peak, inFlight);
    return new Promise((resolve, reject) => {
      open.push({
        url,
        resolve: (update) => { inFlight--; resolve(itemPermissions(update)); },
        reject: (error) => { inFlight--; reject(error); },
      });
    });
  });
  return { api: { get }, open, peak: () => peak };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('createItemPermissions', () => {
  it('asks the API per item, like the Directus app does for an item filter (#8)', async () => {
    const api = apiAllowing({ 12: true, 13: false });
    const permissions = createItemPermissions(api as never);

    await permissions.load('headline', [12, 13]);

    expect(api.get).toHaveBeenCalledWith('/permissions/me/headline/12');
    expect(api.get).toHaveBeenCalledWith('/permissions/me/headline/13');
    expect(permissions.canUpdate('headline', 12)).toBe(true);
    expect(permissions.canUpdate('headline', 13)).toBe(false);
  });

  it('knows nothing about an item that was not loaded', () => {
    const permissions = createItemPermissions(apiAllowing({}) as never);
    expect(permissions.canUpdate('headline', 12)).toBeUndefined();
  });

  it('treats a key and its string form as the same item', async () => {
    const permissions = createItemPermissions(apiAllowing({ 12: true }) as never);
    await permissions.load('headline', ['12']);
    expect(permissions.canUpdate('headline', 12)).toBe(true);
  });

  it('encodes collection and key as path segments', async () => {
    const api = apiAllowing({ 'a/b': true });
    const permissions = createItemPermissions(api as never);

    await permissions.load('headline', ['a/b']);

    expect(api.get).toHaveBeenCalledWith('/permissions/me/headline/a%2Fb');
    expect(permissions.canUpdate('headline', 'a/b')).toBe(true);
  });

  it('counts a failed request as no permission (fail closed)', async () => {
    const api = { get: vi.fn().mockRejectedValue(Object.assign(new Error('Forbidden'), { response: { status: 403 } })) };
    const permissions = createItemPermissions(api as never);

    await expect(permissions.load('headline', [13])).resolves.toEqual({ failed: [13] });

    expect(permissions.canUpdate('headline', 13)).toBe(false);
  });

  it('reports the items whose lookup failed, not those that were answered or known', async () => {
    const api = { get: vi.fn(async (url: string) => {
      if (url.endsWith('/13')) throw new Error('offline');
      return itemPermissions(false);
    }) };
    const permissions = createItemPermissions(api as never);
    await permissions.load('headline', [11]);

    await expect(permissions.load('headline', [11, 12, 13])).resolves.toEqual({ failed: [13] });
  });

  it('counts an answer without update access as no permission', async () => {
    const api = { get: vi.fn().mockResolvedValue({ data: { data: {} } }) };
    const permissions = createItemPermissions(api as never);

    await permissions.load('headline', [13]);

    expect(permissions.canUpdate('headline', 13)).toBe(false);
  });

  it(`never has more than ${ITEM_PERMISSIONS_MAX_CONCURRENT_REQUESTS} requests in flight`, async () => {
    const { api, open, peak } = pendingApi();
    const permissions = createItemPermissions(api as never);
    const keys = Array.from({ length: 10 }, (_, index) => index + 1);

    const loading = permissions.load('headline', keys);
    await flush();
    expect(open).toHaveLength(ITEM_PERMISSIONS_MAX_CONCURRENT_REQUESTS);

    for (let settled = 0; settled < keys.length; settled++) {
      open[settled].resolve(true);
      await flush();
    }
    await loading;

    expect(api.get).toHaveBeenCalledTimes(keys.length);
    expect(peak()).toBe(ITEM_PERMISSIONS_MAX_CONCURRENT_REQUESTS);
    expect(keys.every((key) => permissions.canUpdate('headline', key) === true)).toBe(true);
  });

  it('shares the limit between loads running at the same time', async () => {
    const { api, open, peak } = pendingApi();
    const permissions = createItemPermissions(api as never);

    const first = permissions.load('headline', [1, 2, 3]);
    const second = permissions.load('text', [4, 5, 6]);
    await flush();
    expect(open).toHaveLength(ITEM_PERMISSIONS_MAX_CONCURRENT_REQUESTS);

    for (let settled = 0; settled < 6; settled++) {
      open[settled].resolve(false);
      await flush();
    }
    await Promise.all([first, second]);

    expect(peak()).toBe(ITEM_PERMISSIONS_MAX_CONCURRENT_REQUESTS);
  });

  it('requests a loaded item only once (cache) and joins a request in flight', async () => {
    const { api, open } = pendingApi();
    const permissions = createItemPermissions(api as never);

    const first = permissions.load('headline', [12, 12]);
    const joined = permissions.load('headline', [12]);
    await flush();
    expect(api.get).toHaveBeenCalledTimes(1);

    open[0].resolve(true);
    await Promise.all([first, joined]);
    await permissions.load('headline', [12]);

    expect(api.get).toHaveBeenCalledTimes(1);
    expect(permissions.canUpdate('headline', 12)).toBe(true);
  });

  it('asks again for an item whose request failed only after a reset, i.e. with the next load of the blocks (G4 #5)', async () => {
    const api = { get: vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(itemPermissions(true)) };
    const permissions = createItemPermissions(api as never);

    await permissions.load('headline', [12]);
    expect(permissions.canUpdate('headline', 12)).toBe(false);

    // Within the same load of the blocks the failed item is not asked again, but still reported as failed
    await expect(permissions.load('headline', [12])).resolves.toEqual({ failed: [12] });
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(permissions.answerOf('headline', 12)).toBe('unchecked');

    permissions.reset();
    await permissions.load('headline', [12]);
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(permissions.canUpdate('headline', 12)).toBe(true);
  });

  it('drops the requests still queued at a reset: the first request after it starts before any of them (G4 #4)', async () => {
    const { api, open } = pendingApi();
    const permissions = createItemPermissions(api as never);
    const urlsRequested = () => api.get.mock.calls.map(([url]) => url);
    const oldKeys = [1, 2, 3, 4, 5, 6, 7, 8];
    const old = permissions.load('headline', oldKeys);
    await flush();
    expect(open).toHaveLength(ITEM_PERMISSIONS_MAX_CONCURRENT_REQUESTS);

    // A version switch: the blocks of the new view are asked for
    permissions.reset();
    const fresh = permissions.load('headline', [9]);
    await flush();
    // An old request in flight finishes and hands its slot on
    open[0].resolve(true);
    await flush();

    expect(urlsRequested()).toEqual([1, 2, 3, 4, 9].map((key) => `/permissions/me/headline/${key}`));

    open.slice(1).forEach((request) => request.resolve(true));
    await Promise.all([old, fresh]);
    expect(api.get).toHaveBeenCalledTimes(5);
    expect(permissions.canUpdate('headline', 9)).toBe(true);
    expect(oldKeys.every((key) => permissions.canUpdate('headline', key) === undefined)).toBe(true);
  });

  it('forgets the answer of one item, and its request in flight or queued does not count (G4 #2)', async () => {
    const { api, open } = pendingApi();
    const permissions = createItemPermissions(api as never);
    await Promise.all([permissions.load('headline', [11, 12]), flush().then(() => { open[0].resolve(true); open[1].resolve(true); })]);
    const queued = permissions.load('headline', [1, 2, 3, 4, 13]);
    await flush();

    permissions.forget('headline', 12);
    permissions.forget('headline', 13);
    expect(permissions.canUpdate('headline', 11)).toBe(true);
    expect(permissions.canUpdate('headline', 12)).toBeUndefined();
    open.slice(2).forEach((request) => request.resolve(true));
    await queued;

    // The queued request of 13 was dropped before it was sent
    expect(api.get).not.toHaveBeenCalledWith('/permissions/me/headline/13');
    expect(permissions.canUpdate('headline', 13)).toBeUndefined();
    const again = permissions.load('headline', [12]);
    await flush();
    open.at(-1)!.resolve(false);
    await again;
    expect(permissions.canUpdate('headline', 12)).toBe(false);
  });

  it('forgets every answer on reset, and an answer to a request made before does not count', async () => {
    const { api, open } = pendingApi();
    const permissions = createItemPermissions(api as never);
    await Promise.all([permissions.load('headline', [11]), flush().then(() => open[0].resolve(true))]);
    const before = permissions.load('headline', [12]);
    await flush();

    permissions.reset();
    expect(permissions.canUpdate('headline', 11)).toBeUndefined();
    const after = permissions.load('headline', [12]);
    await flush();
    expect(api.get).toHaveBeenCalledTimes(3);

    open[2].resolve(false);
    await after;
    // The answer to the request made before the reset is outdated
    open[1].resolve(true);
    await before;

    expect(permissions.canUpdate('headline', 12)).toBe(false);
  });

  it('tells a denial from a lookup that failed', async () => {
    const api = { get: vi.fn(async (url: string) => {
      if (url.endsWith('/13')) throw new Error('offline');
      return itemPermissions(url.endsWith('/11'));
    }) };
    const permissions = createItemPermissions(api as never);

    await permissions.load('headline', [11, 12, 13]);

    expect(permissions.answerOf('headline', 11)).toBe('allowed');
    expect(permissions.answerOf('headline', 12)).toBe('denied');
    expect(permissions.answerOf('headline', 13)).toBe('unchecked');
    expect(permissions.answerOf('headline', 14)).toBeUndefined();
  });

  it('is reactive: a computed reading it follows the loaded answer', async () => {
    const permissions = createItemPermissions(apiAllowing({ 12: true }) as never);
    const editable = computed(() => permissions.canUpdate('headline', 12) === true);

    expect(editable.value).toBe(false);
    await permissions.load('headline', [12]);
    expect(editable.value).toBe(true);
  });

  describe('asking again for an item (R51)', () => {
    it('keeps the answer in force until the new one arrives and tells both', async () => {
      const { api, open } = pendingApi();
      const permissions = createItemPermissions(api as never);
      await Promise.all([permissions.load('headline', [11]), flush().then(() => open[0].resolve(true))]);

      const refreshing = permissions.refresh('headline', 11);
      await flush();
      expect(api.get).toHaveBeenCalledTimes(2);
      expect(permissions.canUpdate('headline', 11)).toBe(true);

      open[1].resolve(false);
      await expect(refreshing).resolves.toEqual({ previous: 'allowed', answer: 'denied' });
      expect(permissions.canUpdate('headline', 11)).toBe(false);
    });

    it('lets the latest request decide when the item is asked again meanwhile', async () => {
      const { api, open } = pendingApi();
      const permissions = createItemPermissions(api as never);
      await Promise.all([permissions.load('headline', [11]), flush().then(() => open[0].resolve(true))]);

      const first = permissions.refresh('headline', 11);
      const second = permissions.refresh('headline', 11);
      await flush();
      open[2].resolve(false);
      // The answer to the request made before does not count
      open[1].resolve(true);

      await expect(second).resolves.toEqual({ previous: 'allowed', answer: 'denied' });
      await expect(first).resolves.toEqual({ previous: 'allowed', answer: 'denied' });
      expect(permissions.canUpdate('headline', 11)).toBe(false);
    });

    it('joins a load of the item to the request in flight', async () => {
      const { api, open } = pendingApi();
      const permissions = createItemPermissions(api as never);

      const refreshing = permissions.refresh('headline', 11);
      const loading = permissions.load('headline', [11]);
      await flush();
      open[0].resolve(true);
      await Promise.all([refreshing, loading]);

      expect(api.get).toHaveBeenCalledTimes(1);
      expect(permissions.canUpdate('headline', 11)).toBe(true);
    });
  });

  describe('dispose (G4 fix 2 #6)', () => {
    it('sends no queued request and ignores the answers of those in flight', async () => {
      const { api, open } = pendingApi();
      const permissions = createItemPermissions(api as never);
      const keys = Array.from({ length: 13 }, (_, index) => index + 1);
      const loading = permissions.load('headline', keys);
      await flush();
      expect(api.get).toHaveBeenCalledTimes(ITEM_PERMISSIONS_MAX_CONCURRENT_REQUESTS);

      permissions.dispose();
      open.forEach((request) => request.resolve(true));
      await loading;
      await permissions.load('headline', [99]);

      expect(api.get).toHaveBeenCalledTimes(ITEM_PERMISSIONS_MAX_CONCURRENT_REQUESTS);
      expect(permissions.canUpdate('headline', 1)).toBeUndefined();
    });
  });
});

