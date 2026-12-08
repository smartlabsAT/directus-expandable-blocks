import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createApiAvailabilityChecker,
  AVAILABILITY_RETRY_AFTER_MS,
  CUSTOM_API_HEALTH_ENDPOINT,
  NATIVE_API_HEALTH_ENDPOINT
} from '@/services/api-availability-checker';
import type { DirectusApiInstance } from '@/services/api-client.types';

vi.mock('@/utils/logger-wrapper', async () =>
  (await import('../../mocks/logger-wrapper-mock')).createLoggerWrapperMock()
);

const CONCURRENT_CALLERS = 99;
const ONE_HOUR_MS = 60 * 60 * 1000;

function createApi(get: (url: string, config?: any) => Promise<any>): DirectusApiInstance {
  return { get: vi.fn(get), post: vi.fn(), patch: vi.fn(), delete: vi.fn(), request: vi.fn() };
}

function tooManyRequests(): Error {
  return Object.assign(new Error('Request failed with status code 429'), { response: { status: 429 } });
}

describe('ApiAvailabilityChecker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('probes the custom API once for many concurrent callers across checker instances', async () => {
    const api = createApi(async () => ({ status: 200, data: { status: 'ok' } }));

    const results = await Promise.all(
      Array.from({ length: CONCURRENT_CALLERS }, () =>
        createApiAvailabilityChecker(api).checkCustomApiAvailable()
      )
    );

    expect(results.every(Boolean)).toBe(true);
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.get).toHaveBeenCalledWith(CUSTOM_API_HEALTH_ENDPOINT, expect.any(Object));
  });

  it('keeps a conclusive answer for the whole session', async () => {
    const api = createApi(async () => ({ status: 200, data: {} }));
    await createApiAvailabilityChecker(api).checkCustomApiAvailable();

    await vi.advanceTimersByTimeAsync(ONE_HOUR_MS);
    await createApiAvailabilityChecker(api).checkCustomApiAvailable();

    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it('treats HTTP 404 as "not installed" and does not probe again', async () => {
    const api = createApi(async () => ({ status: 404, data: {} }));
    const checker = createApiAvailabilityChecker(api);

    expect(await checker.checkCustomApiAvailable()).toBe(false);
    expect(await checker.isFeatureAvailable('cascadeDelete')).toBe(false);
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it('reports usage checking as available natively, without the companion extension (Task 14)', async () => {
    const api = createApi(async (url) => ({ status: url === CUSTOM_API_HEALTH_ENDPOINT ? 404 : 200, data: {} }));
    const checker = createApiAvailabilityChecker(api);

    expect(await checker.getAvailableFeatures()).toMatchObject({
      relationChecking: true,
      usageTracking: true,
      deleteProtection: true,
      usageSummary: true,
      cascadeDelete: false,
      hasCustomApi: false
    });
    expect(await checker.isFeatureAvailable('usageTracking')).toBe(true);
  });

  it('re-probes an inconclusive answer (HTTP 429) only after AVAILABILITY_RETRY_AFTER_MS', async () => {
    const get = vi.fn()
      .mockRejectedValueOnce(tooManyRequests())
      .mockResolvedValueOnce({ status: 200, data: {} });
    const api = createApi(get);
    const checker = createApiAvailabilityChecker(api);

    expect(await checker.checkCustomApiAvailable()).toBe(false);
    expect(await checker.checkCustomApiAvailable()).toBe(false);
    expect(api.get).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(AVAILABILITY_RETRY_AFTER_MS + 1);

    expect(await checker.checkCustomApiAvailable()).toBe(true);
    expect(api.get).toHaveBeenCalledTimes(2);
  });

  it('does not probe the native API for custom-API features', async () => {
    const api = createApi(async () => ({ status: 200, data: {} }));

    await createApiAvailabilityChecker(api).isFeatureAvailable('cascadeDelete');
    await createApiAvailabilityChecker(api).isFeatureAvailable('hasCustomApi');

    expect(api.get).toHaveBeenCalledTimes(1);
    expect(api.get).not.toHaveBeenCalledWith(NATIVE_API_HEALTH_ENDPOINT, expect.anything());
  });

  it('reports "unknown" (not "missing") while a probe is inconclusive', async () => {
    const api = createApi(async () => { throw tooManyRequests(); });
    const checker = createApiAvailabilityChecker(api);

    expect(await checker.getCustomApiStatus()).toBe('unknown');
    expect(await checker.checkCustomApiAvailable()).toBe(false);
    expect(api.get).toHaveBeenCalledTimes(1);
  });

  it('keeps separate state per API instance', async () => {
    const first = createApi(async () => ({ status: 200, data: {} }));
    const second = createApi(async () => ({ status: 404, data: {} }));

    expect(await createApiAvailabilityChecker(first).checkCustomApiAvailable()).toBe(true);
    expect(await createApiAvailabilityChecker(second).checkCustomApiAvailable()).toBe(false);
    expect(first.get).toHaveBeenCalledTimes(1);
    expect(second.get).toHaveBeenCalledTimes(1);
  });
});
