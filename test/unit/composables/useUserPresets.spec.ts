import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

interface TestPreset {
  id: number;
  collection: string;
  user: string | null;
  role: string | null;
  bookmark: string | null;
  layout_options: Record<string, any> | null;
}

const PRESET_COLLECTION = 'expandable_blocks';
const ADMIN_ID = 'admin-1';
const EDITOR_ID = 'editor-1';
const EDITOR_ROLE_ID = 'role-editor';

const { sdk } = vi.hoisted(() => ({
  sdk: { presetsStore: null as any, userStore: null as any }
}));

vi.mock('@directus/extensions-sdk', () => ({
  useStores: () => ({
    usePresetsStore: () => sdk.presetsStore,
    useUserStore: () => sdk.userStore
  })
}));

vi.mock('@/utils/logger-wrapper', () => ({
  logDebug: vi.fn(),
  logError: vi.fn(),
  logWarn: vi.fn()
}));

import { useUserPresets, resetUserPresetsCache } from '@/composables/useUserPresets';

/**
 * Mirrors the native Directus 11/12 presets store: create() pushes the new row,
 * update() replaces it, getPresetForCollection() resolves user -> role -> global.
 */
function createPresetsStore(presets: TestPreset[], currentUser: { id: string; role: { id: string } | null }) {
  let nextId = 100;
  const store = {
    collectionPresets: presets.map((preset) => ({ ...preset })) as TestPreset[],
    hydrate: vi.fn(),
    create: vi.fn(async (preset: Partial<TestPreset>) => {
      const created = { id: nextId++, role: null, bookmark: null, layout_options: null, ...preset } as TestPreset;
      store.collectionPresets.push(created);
      return created;
    }),
    update: vi.fn(async (id: number, updates: Partial<TestPreset>) => {
      const existing = store.collectionPresets.find((preset) => preset.id === id)!;
      const updated = { ...existing, ...updates };
      store.collectionPresets = store.collectionPresets.map((preset) => (preset.id === id ? updated : preset));
      return updated;
    }),
    getPresetForCollection: vi.fn((collection: string) => {
      const candidates = store.collectionPresets.filter(
        (preset) => preset.collection === collection && !preset.bookmark
      );
      return (
        candidates.find((preset) => preset.user === currentUser.id) ??
        candidates.find((preset) => preset.user === null && preset.role === currentUser.role?.id) ??
        candidates.find((preset) => preset.user === null && preset.role === null) ?? {
          collection,
          user: currentUser.id,
          role: null,
          bookmark: null,
          layout_options: null
        }
      );
    })
  };
  return store;
}

function setup(presets: TestPreset[], currentUser: { id: string; role: { id: string } | null } | null) {
  sdk.userStore = { currentUser };
  sdk.presetsStore = createPresetsStore(presets, currentUser ?? { id: '', role: null });
  return sdk.presetsStore as ReturnType<typeof createPresetsStore>;
}

const editorPreset: TestPreset = {
  id: 34,
  collection: PRESET_COLLECTION,
  user: EDITOR_ID,
  role: null,
  bookmark: null,
  layout_options: { pages: { showIds: true, displayFields: ['title'] } }
};

describe('useUserPresets', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetUserPresetsCache();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('never reads or writes a preset that belongs to another user (F4)', async () => {
    const store = setup([editorPreset], { id: ADMIN_ID, role: { id: 'role-admin' } });
    const presets = useUserPresets();

    await presets.initialize();
    expect(presets.getShowIds('pages')).toBe(false);
    expect(presets.getDisplayFields('pages')).toEqual([]);

    await presets.saveDrawerWidth('pages', 900);
    await vi.runAllTimersAsync();

    expect(store.update).not.toHaveBeenCalled();
    expect(store.create).toHaveBeenCalledTimes(1);
    expect(store.create).toHaveBeenCalledWith(
      expect.objectContaining({ collection: PRESET_COLLECTION, user: ADMIN_ID })
    );
    expect(store.collectionPresets.find((preset) => preset.id === 34)).toEqual(editorPreset);
  });

  it('loads the own preset from the hydrated store and updates it in place', async () => {
    const store = setup([editorPreset], { id: EDITOR_ID, role: { id: EDITOR_ROLE_ID } });
    const presets = useUserPresets();

    await presets.initialize();
    expect(presets.getDisplayFields('pages')).toEqual(['title']);
    expect(store.hydrate).not.toHaveBeenCalled();

    await presets.setDisplayFields('pages', ['title', 'slug']);
    await vi.runAllTimersAsync();

    expect(store.create).not.toHaveBeenCalled();
    expect(store.update).toHaveBeenCalledWith(34, {
      layout_options: { pages: { showIds: true, displayFields: ['title', 'slug'] } }
    });
  });

  it('uses the role default read-only and creates an own preset on the first change', async () => {
    const rolePreset: TestPreset = {
      id: 3,
      collection: PRESET_COLLECTION,
      user: null,
      role: EDITOR_ROLE_ID,
      bookmark: null,
      layout_options: { pages: { itemsPerPage: 25 } }
    };
    const store = setup([rolePreset], { id: EDITOR_ID, role: { id: EDITOR_ROLE_ID } });
    const presets = useUserPresets();

    await presets.initialize();
    expect(presets.getItemsPerPage('pages')).toBe(25);

    await presets.saveShowIds('pages', true);
    await vi.runAllTimersAsync();

    expect(store.update).not.toHaveBeenCalled();
    expect(store.create).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: PRESET_COLLECTION,
        user: EDITOR_ID,
        layout_options: { pages: { itemsPerPage: 25, showIds: true } }
      })
    );
    expect(store.collectionPresets.find((preset) => preset.id === 3)?.layout_options).toEqual({
      pages: { itemsPerPage: 25 }
    });
  });

  it('shares settings between instances so they cannot overwrite each other', async () => {
    const store = setup([editorPreset], { id: EDITOR_ID, role: { id: EDITOR_ROLE_ID } });
    const interfaceInstance = useUserPresets();
    const drawerInstance = useUserPresets();
    await interfaceInstance.initialize();
    await drawerInstance.initialize();

    await interfaceInstance.saveShowIds('pages', false);
    await drawerInstance.saveDrawerWidth('articles', 900);
    await vi.runAllTimersAsync();

    expect(interfaceInstance.getDrawerWidth('articles')).toBe(900);
    expect(drawerInstance.getShowIds('pages')).toBe(false);
    expect(store.update).toHaveBeenCalledTimes(1);
    expect(store.update).toHaveBeenCalledWith(34, {
      layout_options: {
        pages: { showIds: false, displayFields: ['title'] },
        articles: { drawerWidth: 900 }
      }
    });
  });

  it('writes only the changed keys on top of the latest stored preset', async () => {
    const store = setup([editorPreset], { id: EDITOR_ID, role: { id: EDITOR_ROLE_ID } });
    const presets = useUserPresets();
    await presets.initialize();

    // Another bundle sharing the global presets store (e.g. layout-blocks' drawer)
    // changed a key of the same collection and added a collection meanwhile.
    await store.update(34, {
      layout_options: { pages: { showIds: false, displayFields: ['title'] }, news: { itemsPerPage: 50 } }
    });
    store.update.mockClear();

    await presets.saveDrawerWidth('pages', 900);
    await vi.runAllTimersAsync();

    expect(store.update).toHaveBeenCalledWith(34, {
      layout_options: {
        pages: { showIds: false, displayFields: ['title'], drawerWidth: 900 },
        news: { itemsPerPage: 50 }
      }
    });
  });

  it('re-reads the store on initialize but keeps unsaved local changes', async () => {
    const store = setup([editorPreset], { id: EDITOR_ID, role: { id: EDITOR_ROLE_ID } });
    const presets = useUserPresets();
    await presets.initialize();

    await presets.saveDrawerWidth('pages', 900); // still pending (debounced)
    await store.update(34, { layout_options: { pages: { showIds: false, displayFields: ['slug'] } } });
    await presets.initialize();

    expect(presets.getDisplayFields('pages')).toEqual(['slug']);
    expect(presets.getShowIds('pages')).toBe(false);
    expect(presets.getDrawerWidth('pages')).toBe(900);
  });

  it('does not alias caller-owned arrays', async () => {
    setup([editorPreset], { id: EDITOR_ID, role: { id: EDITOR_ROLE_ID } });
    const presets = useUserPresets();
    await presets.initialize();

    const fields = ['title'];
    await presets.setDisplayFields('pages', fields);
    fields.push('mutated-after-save');

    expect(presets.getDisplayFields('pages')).toEqual(['title']);
  });

  it('keeps settings session-only and writes nothing without a logged-in user', async () => {
    const store = setup([editorPreset], null);
    const presets = useUserPresets();
    await presets.initialize();

    await presets.saveShowIds('pages', true);
    await vi.runAllTimersAsync();

    expect(presets.getShowIds('pages')).toBe(true);
    expect(store.create).not.toHaveBeenCalled();
    expect(store.update).not.toHaveBeenCalled();
  });

  it('retries collections of a failed save with the next change', async () => {
    const store = setup([editorPreset], { id: EDITOR_ID, role: { id: EDITOR_ROLE_ID } });
    const presets = useUserPresets();
    await presets.initialize();
    store.update.mockRejectedValueOnce(new Error('Network down'));

    await presets.saveShowIds('pages', false);
    await vi.runAllTimersAsync();
    expect(presets.error.value).toBe('Failed to save preset');

    await presets.saveDrawerWidth('articles', 700);
    await vi.runAllTimersAsync();

    expect(store.update).toHaveBeenLastCalledWith(34, {
      layout_options: {
        pages: { showIds: false, displayFields: ['title'] },
        articles: { drawerWidth: 700 }
      }
    });
    expect(presets.error.value).toBeNull();
  });
});
