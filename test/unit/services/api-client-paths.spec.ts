/**
 * Request paths built by the API client (F3). A separate file from api-client.spec.ts on
 * purpose: it drives the real availability probe through a fake API instead of mocking
 * modules, so it stays valid whichever usage/probe refactoring lands first.
 */
import { describe, it, expect, vi } from 'vitest';
import { createApiClient } from '@/services/api-client';
import { UnsafePathSegmentError } from '@/utils/url-safety';

vi.mock('@/utils/logger-wrapper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/logger-wrapper')>()),
  logDebug: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn(),
}));

const HEALTH_PATH = '/expandable-blocks-api/health';
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;

/** Hostile primary keys and the single path segment they must become. */
const HOSTILE_KEYS: Array<[string, string]> = [
  ['a/b', 'a%2Fb'],
  ['../x', '..%2Fx'],
  ['1?x=y', '1%3Fx%3Dy'],
  ['#frag', '%23frag'],
];

/** Fake Directus axios instance; the health probe decides whether the companion API exists. */
function createApi(customApiAvailable = false) {
  return {
    get: vi.fn((url: string) =>
      Promise.resolve(
        url === HEALTH_PATH
          ? { status: customApiAvailable ? HTTP_OK : HTTP_NOT_FOUND, data: {} }
          : { status: HTTP_OK, data: { data: [] } },
      ),
    ),
    post: vi.fn().mockResolvedValue({ status: HTTP_OK, data: { data: [] } }),
    patch: vi.fn().mockResolvedValue({ status: HTTP_OK, data: { data: {} } }),
    delete: vi.fn().mockResolvedValue({ status: HTTP_OK }),
  };
}

function createClient(api: ReturnType<typeof createApi>) {
  return createApiClient(api as any);
}

describe('DirectusApiClient request paths', () => {
  describe.each(HOSTILE_KEYS)('primary key %j', (key, encoded) => {
    it('loadItemWithRelations requests exactly one encoded segment', async () => {
      const api = createApi();
      await createClient(api).loadItemWithRelations('pages', key);
      expect(api.get).toHaveBeenCalledWith(`/items/pages/${encoded}`, expect.anything());
    });

    it('updateItem requests exactly one encoded segment', async () => {
      const api = createApi();
      await createClient(api).updateItem('pages', key, { title: 'x' });
      expect(api.patch).toHaveBeenCalledWith(`/items/pages/${encoded}`, { title: 'x' });
    });

    it('deleteItem requests exactly one encoded segment', async () => {
      const api = createApi();
      await createClient(api).deleteItem('pages', key);
      expect(api.delete).toHaveBeenCalledWith(`/items/pages/${encoded}`);
    });

    it('updatePreset requests exactly one encoded segment', async () => {
      const api = createApi();
      await createClient(api).updatePreset(key, {});
      expect(api.patch).toHaveBeenCalledWith(`/presets/${encoded}`, {});
    });
  });

  it('encodes a hostile collection taken from junction data', async () => {
    const api = createApi();
    await createClient(api).deleteItem('../users', 5);
    expect(api.delete).toHaveBeenCalledWith('/items/..%2Fusers/5');
  });

  it('encodes the collection on native endpoints', async () => {
    const api = createApi();
    const client = createClient(api);

    await client.searchItems('a/b');
    await client.loadItemsWithRelations('a/b', [1]);
    await client.createItem('a/b', { title: 'x' });
    await client.getFieldsInfo('a/b');
    await client.checkPermissions('a/b', 'read');
    await client.getCollectionMetadata('a/b');

    expect(api.get).toHaveBeenCalledWith('/items/a%2Fb', expect.anything());
    expect(api.post).toHaveBeenCalledWith('/items/a%2Fb', { title: 'x' });
    expect(api.get).toHaveBeenCalledWith('/fields/a%2Fb');
    expect(api.get).toHaveBeenCalledWith('/collections/a%2Fb');
  });

  it('encodes the collection on the companion API detail endpoint', async () => {
    const api = createApi(true);

    await createClient(api).loadItemsWithRelations('a/b', [1]);

    expect(api.post).toHaveBeenCalledWith('/expandable-blocks-api/a%2Fb/detail', expect.anything());
  });

  it('filters the native fallback by the given primary key field', async () => {
    const api = createApi();

    await createClient(api).loadItemsWithRelations('hero_blocks', ['hero'], ['*.*'], 'slug');

    expect(api.get).toHaveBeenCalledWith('/items/hero_blocks', {
      params: { filter: { slug: { _in: ['hero'] } }, fields: '*.*' },
    });
  });

  it('filters the native fallback by id by default', async () => {
    const api = createApi();

    await createClient(api).loadItemsWithRelations('pages', [1]);

    expect(api.get).toHaveBeenCalledWith('/items/pages', expect.objectContaining({
      params: expect.objectContaining({ filter: { id: { _in: [1] } } }),
    }));
  });

  it('skips the companion detail endpoint for a primary key other than id', async () => {
    const api = createApi(true);

    await createClient(api).loadItemsWithRelations('hero_blocks', ['hero'], ['*.*'], 'slug');

    expect(api.post).not.toHaveBeenCalled();
    expect(api.get).toHaveBeenCalledWith('/items/hero_blocks', expect.anything());
  });

  it.each([
    ['..', 5],
    ['pages', '..'],
    ['pages', '.'],
    ['', 5],
  ])('refuses to send a request for collection %j and key %j', async (collection, key) => {
    const api = createApi();

    await expect(createClient(api).deleteItem(collection, key)).rejects.toBeInstanceOf(UnsafePathSegmentError);
    expect(api.delete).not.toHaveBeenCalled();
  });
});
