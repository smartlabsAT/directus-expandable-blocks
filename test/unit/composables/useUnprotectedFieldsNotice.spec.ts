import { describe, it, expect, vi, beforeEach } from 'vitest';
import { computed, nextTick, ref } from 'vue';
import {
  useUnprotectedFieldsNotice,
  type UnprotectedFieldsNoticeDeps
} from '@/composables/useUnprotectedFieldsNotice';
import type { UnprotectedRequiredField } from '@/utils/unprotected-required-fields';

vi.mock('@/utils/logger-wrapper', () => ({ logWarn: vi.fn(), logDebug: vi.fn(), logError: vi.fn() }));

const STORAGE_KEY_PREFIX = 'expandable-blocks:unprotected-required:pages.';
/** The session fallback is shared page-wide: every test uses its own field (storage key) */
let fieldCounter = 0;

const A: UnprotectedRequiredField = { collection: 'content_headline', field: 'headline', path: ['Content Headline', 'Headline'] };
const B: UnprotectedRequiredField = { collection: 'content_text', field: 'text', path: ['Content Text', 'Text'] };
const C: UnprotectedRequiredField = { collection: 'content_text', field: 'title', path: ['Content Text', 'Title'] };

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    values,
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => void values.set(key, value)),
    removeItem: vi.fn((key: string) => void values.delete(key))
  };
}

function setup(
  overrides: Partial<UnprotectedFieldsNoticeDeps> = {},
  storage: ReturnType<typeof memoryStorage> | null = memoryStorage()
) {
  const unprotected = ref<UnprotectedRequiredField[]>([A]);
  const blockCollections = ref<string[]>(['content_headline', 'content_text']);
  const loaded = ref(true);
  const translationsResolved = ref(true);
  const reports = ref(true);
  const field = overrides.field ?? `main_content_${++fieldCounter}`;

  const notice = useUnprotectedFieldsNotice({
    collection: 'pages',
    field,
    blockCollections: computed(() => blockCollections.value),
    findFields: () => unprotected.value,
    findTranslationCollections: () => [],
    areTranslationsResolved: () => translationsResolved.value,
    isCollectionLoaded: () => loaded.value,
    isAdmin: () => true,
    scope: { reports: computed(() => reports.value), isTopLevel: true },
    storage,
    ...overrides
  });

  return {
    notice,
    unprotected,
    blockCollections,
    loaded,
    translationsResolved,
    reports,
    storage: storage as ReturnType<typeof memoryStorage>,
    storageKey: `${STORAGE_KEY_PREFIX}${field}`
  };
}

describe('useUnprotectedFieldsNotice', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows unprotected fields to an administrator in the top-level reporting instance', () => {
    const { notice } = setup();

    expect(notice.visible.value).toBe(true);
    expect(notice.fields.value).toEqual([A]);
  });

  it('hides the notice from users without admin access', () => {
    const { notice } = setup({ isAdmin: () => false });

    expect(notice.visible.value).toBe(false);
  });

  it('does not look up fields for users who never see the notice', () => {
    const findFields = vi.fn(() => [A]);
    const { notice } = setup({ isAdmin: () => false, findFields });

    expect(notice.fields.value).toEqual([]);
    expect(findFields).not.toHaveBeenCalled();
  });

  it('hides the notice in nested instances and in the comparison dialog', () => {
    expect(setup({ scope: { reports: computed(() => true), isTopLevel: false } }).notice.visible.value).toBe(false);
    expect(setup({ scope: { reports: computed(() => false), isTopLevel: true } }).notice.visible.value).toBe(false);
  });

  it('hides the notice instead of breaking the field when the lookup fails', async () => {
    const { logWarn } = vi.mocked(await import('@/utils/logger-wrapper'));
    const findFields = vi.fn((): UnprotectedRequiredField[] => {
      throw new Error('unexpected schema shape');
    });

    const { notice } = setup({ findFields });

    expect(notice.visible.value).toBe(false);
    expect(notice.fields.value).toEqual([]);
    expect(logWarn).toHaveBeenCalled();
  });

  it('keeps the dismissal when only the field lookup fails, and still hides it afterwards', async () => {
    const storage = memoryStorage();
    const field = `main_content_${++fieldCounter}`;
    setup({ field }, storage).notice.dismiss();

    const failing = ref(true);
    const remount = setup(
      {
        field,
        findFields: () => {
          if (failing.value) throw new Error('unexpected schema shape');
          return [A];
        }
      },
      storage
    );
    await nextTick();
    expect(storage.removeItem).not.toHaveBeenCalled();

    failing.value = false;
    await nextTick();
    expect(remount.notice.visible.value).toBe(false);
  });

  it('keeps the dismissal when the schema check fails', async () => {
    const storage = memoryStorage();
    const field = `main_content_${++fieldCounter}`;
    setup({ field }, storage).notice.dismiss();

    const failing = setup(
      {
        field,
        findTranslationCollections: () => {
          throw new Error('unexpected schema shape');
        }
      },
      storage
    );
    failing.unprotected.value = [];
    await nextTick();

    expect(storage.removeItem).not.toHaveBeenCalled();
  });

  it('hides the notice when every required field is protected', () => {
    const { notice, unprotected } = setup();
    unprotected.value = [];

    expect(notice.visible.value).toBe(false);
  });

  it('stays hidden after dismiss for the same fields and returns when they change', async () => {
    const { notice, unprotected, storage, storageKey } = setup();

    notice.dismiss();
    expect(notice.visible.value).toBe(false);
    expect(storage.values.get(storageKey)).toBe('content_headline.headline');

    unprotected.value = [A, B];
    await nextTick();
    expect(notice.visible.value).toBe(true);
  });

  it('forgets the dismissal once every field is protected', async () => {
    const { notice, unprotected, storage, storageKey } = setup();
    notice.dismiss();

    unprotected.value = [];
    await nextTick();
    expect(storage.removeItem).toHaveBeenCalledWith(storageKey);

    unprotected.value = [A];
    await nextTick();
    expect(notice.visible.value).toBe(true);
  });

  it('keeps the dismissal while the schema is not loaded', async () => {
    const { notice, unprotected, loaded, storage, storageKey } = setup();
    notice.dismiss();

    loaded.value = false;
    unprotected.value = [];
    await nextTick();

    expect(storage.removeItem).not.toHaveBeenCalled();
    expect(storage.values.get(storageKey)).toBe('content_headline.headline');
  });

  it('keeps the dismissal while a translations field is not resolved yet', async () => {
    const { notice, unprotected, translationsResolved, storage, storageKey } = setup();
    notice.dismiss();

    // The translations alias is known, its junction relation is not loaded yet
    translationsResolved.value = false;
    unprotected.value = [];
    await nextTick();
    expect(storage.removeItem).not.toHaveBeenCalled();

    translationsResolved.value = true;
    unprotected.value = [A];
    await nextTick();
    expect(notice.visible.value).toBe(false);
    expect(storage.values.get(storageKey)).toBe('content_headline.headline');
  });

  it('keeps the dismissal on a remount before the relation is resolved', async () => {
    const storage = memoryStorage();
    const field = `main_content_${++fieldCounter}`;
    setup({ field }, storage).notice.dismiss();

    // Remount: the relation is not resolved yet, so there are no block collections and no fields
    const remount = setup({ field }, storage);
    remount.blockCollections.value = [];
    remount.unprotected.value = [];
    await nextTick();
    expect(storage.removeItem).not.toHaveBeenCalled();

    remount.blockCollections.value = ['content_headline', 'content_text'];
    remount.unprotected.value = [A];
    await nextTick();
    expect(remount.notice.visible.value).toBe(false);
  });

  it('shows a field again that returns after the list shrank', async () => {
    const { notice, unprotected, storage, storageKey } = setup();
    unprotected.value = [A, B];
    await nextTick();
    notice.dismiss();

    unprotected.value = [B];
    await nextTick();
    expect(notice.visible.value).toBe(false);
    expect(storage.values.get(storageKey)).toBe('content_text.text');

    unprotected.value = [A, B];
    await nextTick();
    expect(notice.visible.value).toBe(true);
  });

  it('forgets protected fields also when a new one appears at the same time', async () => {
    const { notice, unprotected, storage, storageKey } = setup();
    unprotected.value = [A, B];
    await nextTick();
    notice.dismiss();

    unprotected.value = [B, C];
    await nextTick();
    expect(notice.visible.value).toBe(true);
    expect(storage.values.get(storageKey)).toBe('content_text.text');

    unprotected.value = [A, B];
    await nextTick();
    expect(notice.visible.value).toBe(true);
  });

  it('keeps the dismissal for the page session when storage is unavailable', () => {
    const field = `main_content_${++fieldCounter}`;
    setup({ field }, null).notice.dismiss();

    // The field unmounts and mounts again, e.g. in a group that is collapsed and opened
    expect(setup({ field }, null).notice.visible.value).toBe(false);
  });

  it('keeps the dismissal for the page session when storage refuses to write', () => {
    const refusing = { ...memoryStorage(), setItem: vi.fn(() => {
      throw new Error('quota exceeded');
    }) };
    const field = `main_content_${++fieldCounter}`;
    setup({ field }, refusing).notice.dismiss();

    expect(setup({ field }, refusing).notice.visible.value).toBe(false);
  });

  it('shows the notice and survives dismiss when storage throws', async () => {
    const { logWarn } = vi.mocked(await import('@/utils/logger-wrapper'));
    const failing = {
      getItem: vi.fn(() => {
        throw new Error('storage disabled');
      }),
      setItem: vi.fn(() => {
        throw new Error('storage disabled');
      }),
      removeItem: vi.fn(() => {
        throw new Error('storage disabled');
      })
    };
    const { notice } = setup({}, failing as unknown as ReturnType<typeof memoryStorage>);

    expect(notice.visible.value).toBe(true);
    expect(() => notice.dismiss()).not.toThrow();
    expect(notice.visible.value).toBe(false);
    expect(logWarn).toHaveBeenCalledTimes(1);
  });
});
