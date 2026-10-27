import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Production-mode behaviour of the real logger (no module mock).
 * Under vitest `import.meta.env.MODE` is 'test' and no debug override is set,
 * so DEBUG is false - exactly the situation of a production Directus build.
 */
describe('logger (debug disabled, production-like)', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.resetModules();
    localStorage.removeItem('EXPANDABLE_BLOCKS_DEBUG');
    delete (window as any).EXPANDABLE_BLOCKS_DEBUG;
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    errorSpy.mockRestore();
    logSpy.mockRestore();
  });

  it('keeps debug output silent', async () => {
    const { logger } = await import('../../../src/utils/logger');

    expect(logger.isEnabled()).toBe(false);
    logger.debug('hidden');
    logger.log('hidden');

    expect(logSpy).not.toHaveBeenCalled();
  });

  it('always forwards errors to console.error', async () => {
    const { logger } = await import('../../../src/utils/logger');

    logger.error('Boom', { status: 500 });

    expect(errorSpy).toHaveBeenCalledWith('[ExpandableBlocks]', 'Boom', { status: 500 });
  });

  it('surfaces scoped errors of shared consumers (createScopedLogger)', async () => {
    const { createScopedLogger } = await import('../../../src/utils/logger-wrapper');

    createScopedLogger('LayoutBlocks').error('Failed to load items', new Error('403'));

    expect(errorSpy).toHaveBeenCalledWith(
      '[ExpandableBlocks]',
      '[LayoutBlocks] Failed to load items',
      expect.objectContaining({ error: '403' })
    );
  });
});
