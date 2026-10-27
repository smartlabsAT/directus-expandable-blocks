/**
 * Request paths of RelationChecker.deleteFromLocations (F3). Separate from
 * RelationChecker.spec.ts, which mocks the API client and is rewritten by the usage tasks.
 */
import { describe, it, expect, vi } from 'vitest';
import { RelationChecker } from '@/services/RelationChecker';

vi.mock('@/utils/logger-wrapper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/utils/logger-wrapper')>()),
  logDebug: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn(),
}));

const HEALTH_PATH = '/expandable-blocks-api/health';
const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const JUNCTION_ROW = { id: 'x/y', page_id: 'page-1', collection: 'content_text', item: 1 };

describe('RelationChecker.deleteFromLocations request paths', () => {
  it('encodes the junction collection and the record ids', async () => {
    const api = {
      get: vi.fn((url: string) =>
        Promise.resolve(
          url === HEALTH_PATH
            ? { status: HTTP_NOT_FOUND, data: {} }
            : { status: HTTP_OK, data: { data: [JUNCTION_ROW] } },
        ),
      ),
      post: vi.fn(),
      delete: vi.fn().mockResolvedValue({ status: HTTP_OK }),
    };

    const result = await new RelationChecker(api, 'page-1').deleteFromLocations(
      { collection: 'content_text', id: 1 },
      ['page-1'],
      'a/b',
    );

    expect(result).toBe(true);
    expect(api.get).toHaveBeenCalledWith('/items/a%2Fb', expect.anything());
    expect(api.delete).toHaveBeenCalledWith('/items/a%2Fb/x%2Fy');
  });
});
