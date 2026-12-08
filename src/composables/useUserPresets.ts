import { computed, reactive } from 'vue';
import { useStores } from '@directus/extensions-sdk';
import { cloneDeep, debounce } from 'lodash-es';
import type { DebouncedFunc } from 'lodash-es';
import { logDebug, logError, logWarn } from '../utils/logger-wrapper';

/** Collection key of the single directus_presets row that stores all item-selector settings. */
const PRESET_COLLECTION = 'expandable_blocks';
const PRESET_LAYOUT = 'custom';
const PRESET_ICON = 'view_module';
/** Delay before a settings change is written, so bursts of changes become one PATCH. */
const SAVE_DEBOUNCE_MS = 500;
const DEFAULT_ITEMS_PER_PAGE = 100;
const DEFAULT_DRAWER_WIDTH = 856;
/** Cache key used when settings cannot be persisted (no presets store or no logged-in user). */
const SESSION_ONLY_KEY = '__session_only__';

interface CollectionSettings {
  displayFields?: string[];
  selectedLanguage?: string;
  showIds?: boolean;
  hideEmptyFields?: boolean;
  sortField?: string | null;
  sortDirection?: 'asc' | 'desc';
  itemsPerPage?: number;
  showLastUpdate?: boolean;
  // viewMode removed - always table view
  rememberSearch?: boolean;
  lastSearch?: string;
  drawerWidth?: number;
  columnWidths?: Record<string, number>;
}

interface AllSettings {
  [collection: string]: CollectionSettings;
}

/** Fields of a directus_presets row this composable reads or writes. */
interface PresetRecord {
  id?: number | null;
  collection?: string;
  user?: string | null;
  role?: string | null;
  bookmark?: string | null;
  layout_options?: Record<string, any> | null;
}

/**
 * Subset of the native presets store (identical in Directus 11.x and 12.x) used here.
 * The store is hydrated by the app on login with the current user's own presets plus
 * their role and global defaults - never with presets of other users.
 */
interface PresetsStoreLike {
  collectionPresets: PresetRecord[];
  getPresetForCollection?: (collection: string) => PresetRecord | null;
  create: (preset: Record<string, any>) => Promise<PresetRecord | null>;
  update: (id: number, updates: Record<string, any>) => Promise<PresetRecord | null>;
}

type SettingKey = keyof CollectionSettings;

interface UserPresetState {
  /** Reactive part consumed by components. */
  view: {
    settings: AllSettings;
    loading: boolean;
    error: string | null;
  };
  /** Setting keys changed locally that still have to be persisted, per collection. */
  pendingChanges: Map<string, Set<SettingKey>>;
  /** Serialises saves so concurrent flushes can never create two presets. */
  saveChain: Promise<void>;
  scheduleSave: DebouncedFunc<() => void>;
}

/**
 * Settings shared by every useUserPresets() caller of this bundle, keyed by user id.
 * All interface instances and item-selector drawers read and write the same object,
 * so one instance can no longer overwrite the settings of another with a stale copy.
 * Other bundles (e.g. layout-blocks, which bundles the shared drawer) keep their own
 * cache; they stay consistent because reads and writes always go through the global
 * presets store and only the changed keys are written.
 */
const userPresetStates = new Map<string, UserPresetState>();

function isSettingsPreset(preset: PresetRecord): boolean {
  return preset.collection === PRESET_COLLECTION && !preset.bookmark;
}

/** The current user's own preset row - the only row this composable ever writes. */
function findOwnPreset(presetsStore: PresetsStoreLike, userId: string): PresetRecord | null {
  const presets = Array.isArray(presetsStore.collectionPresets) ? presetsStore.collectionPresets : [];
  return presets.find((preset) => isSettingsPreset(preset) && preset.user === userId) ?? null;
}

/** Read-only role/global default, resolved with the store's native fallback order. */
function findDefaultPreset(presetsStore: PresetsStoreLike): PresetRecord | null {
  if (typeof presetsStore.getPresetForCollection !== 'function') return null;
  const preset = presetsStore.getPresetForCollection(PRESET_COLLECTION);
  // The native lookup returns an id-less placeholder when nothing is stored.
  return preset && preset.id !== undefined && preset.id !== null && isSettingsPreset(preset) ? preset : null;
}

function toSettings(layoutOptions: unknown): AllSettings {
  return layoutOptions && typeof layoutOptions === 'object' ? cloneDeep(layoutOptions as AllSettings) : {};
}

/** Copies the given locally changed keys from `source` onto `target` (mutates and returns target). */
function applyChanges(
  target: AllSettings,
  source: AllSettings,
  changes: Map<string, Set<SettingKey>>
): AllSettings {
  changes.forEach((keys, collection) => {
    const changed: Record<string, unknown> = {};
    keys.forEach((key) => {
      changed[key] = cloneDeep(source[collection]?.[key]);
    });
    target[collection] = { ...(target[collection] ?? {}), ...changed } as CollectionSettings;
  });
  return target;
}

function mergeChanges(into: Map<string, Set<SettingKey>>, from: Map<string, Set<SettingKey>>): void {
  from.forEach((keys, collection) => {
    const existing = into.get(collection) ?? new Set<SettingKey>();
    keys.forEach((key) => existing.add(key));
    into.set(collection, existing);
  });
}

async function persist(state: UserPresetState, presetsStore: PresetsStoreLike, userId: string): Promise<void> {
  if (state.pendingChanges.size === 0) return;

  const changes = new Map(state.pendingChanges);
  state.pendingChanges = new Map();
  state.view.loading = true;
  state.view.error = null;

  try {
    // Re-read the stored preset right before writing and only replace the changed keys,
    // so values persisted by other instances or bundles are merged instead of overwritten.
    const ownPreset = findOwnPreset(presetsStore, userId);

    if (ownPreset?.id !== undefined && ownPreset?.id !== null) {
      const layoutOptions = applyChanges(toSettings(ownPreset.layout_options), state.view.settings, changes);
      await presetsStore.update(ownPreset.id, { layout_options: layoutOptions });
      logDebug('Updated own preset', { presetId: ownPreset.id, collections: Array.from(changes.keys()) });
    } else {
      // No own preset yet: create one for the current user, seeded from the read-only
      // role/global default (like Directus does for layouts). Defaults are never written.
      const layoutOptions = applyChanges(
        toSettings(findDefaultPreset(presetsStore)?.layout_options),
        state.view.settings,
        changes
      );
      const created = await presetsStore.create({
        collection: PRESET_COLLECTION,
        layout: PRESET_LAYOUT,
        layout_options: layoutOptions,
        icon: PRESET_ICON,
        user: userId
      });
      logDebug('Created own preset', { presetId: created?.id ?? null });
    }
  } catch (err) {
    // Keep the changes pending so the next change retries them.
    mergeChanges(state.pendingChanges, changes);
    state.view.error = 'Failed to save preset';
    logError('Failed to save preset', err);
  } finally {
    state.view.loading = false;
  }
}

function getOrCreateState(presetsStore: PresetsStoreLike | null, userId: string | null): UserPresetState {
  const key = presetsStore && userId ? userId : SESSION_ONLY_KEY;
  const existing = userPresetStates.get(key);
  if (existing) return existing;

  const state: UserPresetState = {
    view: reactive({ settings: {}, loading: false, error: null }),
    pendingChanges: new Map(),
    saveChain: Promise.resolve(),
    scheduleSave: debounce(() => {
      // Session-only settings (no store or no logged-in user) are never written.
      if (!presetsStore || !userId) return;
      state.saveChain = state.saveChain.then(() => persist(state, presetsStore, userId));
    }, SAVE_DEBOUNCE_MS)
  };
  userPresetStates.set(key, state);
  return state;
}

/**
 * Clears the shared settings cache and cancels pending saves.
 * @internal Test helper - not part of the public API.
 */
export function resetUserPresetsCache(): void {
  userPresetStates.forEach((state) => state.scheduleSave.cancel());
  userPresetStates.clear();
}

export function useUserPresets() {
  let presetsStore: PresetsStoreLike | null = null;
  let userStore: { currentUser?: { id?: string | null } | null } | null = null;
  try {
    const { usePresetsStore, useUserStore } = useStores();
    presetsStore = usePresetsStore() ?? null;
    userStore = useUserStore() ?? null;
  } catch {
    logWarn('Preset store not available - item selector settings are kept for this session only');
  }

  const currentUserId = computed<string | null>(() => userStore?.currentUser?.id ?? null);

  function getState(): UserPresetState {
    return getOrCreateState(presetsStore, currentUserId.value);
  }

  const loading = computed(() => getState().view.loading);
  const error = computed(() => getState().view.error);

  /**
   * (Re)load the current user's settings from the presets store, which the app hydrates
   * on login - no request is made. Without an own preset the role/global default is used
   * read-only until the first change creates the user's own preset. Local changes that
   * are not persisted yet are kept on top of the stored values.
   */
  async function loadPreset(): Promise<void> {
    const state = getState();
    const userId = currentUserId.value;
    if (!presetsStore || !userId) {
      logDebug('No presets store or user - settings are session-only');
      return;
    }

    const ownPreset = findOwnPreset(presetsStore, userId);
    const sourcePreset = ownPreset ?? findDefaultPreset(presetsStore);
    state.view.settings = applyChanges(
      toSettings(sourcePreset?.layout_options),
      state.view.settings,
      state.pendingChanges
    );
    logDebug('Loaded item selector settings', {
      presetId: sourcePreset?.id ?? null,
      source: ownPreset ? 'user' : sourcePreset ? 'default' : 'none',
      collections: Object.keys(state.view.settings)
    });
  }

  /**
   * Get settings for a specific collection
   */
  function getCollectionSettings(collection: string): CollectionSettings {
    return getState().view.settings[collection] || {};
  }

  /**
   * Update settings for a specific collection
   */
  function updateCollectionSettings(collection: string, updates: Partial<CollectionSettings>): void {
    const state = getState();
    // Clone so callers that keep mutating their arrays (e.g. displayFields) do not
    // silently change the cached settings.
    state.view.settings[collection] = {
      ...(state.view.settings[collection] ?? {}),
      ...cloneDeep(updates)
    };
    const pendingKeys = state.pendingChanges.get(collection) ?? new Set<SettingKey>();
    (Object.keys(updates) as SettingKey[]).forEach((key) => pendingKeys.add(key));
    state.pendingChanges.set(collection, pendingKeys);
    state.scheduleSave();
  }
  
  // Specific getters and setters for each setting type
  function getDisplayFields(collection: string): string[] {
    return getCollectionSettings(collection).displayFields || [];
  }
  
  async function setDisplayFields(collection: string, fields: string[]): Promise<void> {
    updateCollectionSettings(collection, { displayFields: fields });
  }
  
  function getSelectedLanguage(collection: string): string | null {
    return getCollectionSettings(collection).selectedLanguage || null;
  }
  
  async function saveSelectedLanguage(collection: string, language: string): Promise<void> {
    updateCollectionSettings(collection, { selectedLanguage: language });
  }
  
  function getShowIds(collection: string): boolean {
    return getCollectionSettings(collection).showIds || false;
  }
  
  async function saveShowIds(collection: string, showIds: boolean): Promise<void> {
    updateCollectionSettings(collection, { showIds });
  }
  
  function getHideEmptyFields(collection: string): boolean {
    return getCollectionSettings(collection).hideEmptyFields || false;
  }
  
  async function saveHideEmptyFields(collection: string, hideEmptyFields: boolean): Promise<void> {
    updateCollectionSettings(collection, { hideEmptyFields });
  }
  
  function getSortField(collection: string): string | null {
    return getCollectionSettings(collection).sortField || null;
  }
  
  function getSortDirection(collection: string): 'asc' | 'desc' {
    return getCollectionSettings(collection).sortDirection || 'asc';
  }
  
  async function saveSortSettings(collection: string, sortField: string | null, sortDirection: 'asc' | 'desc'): Promise<void> {
    updateCollectionSettings(collection, { sortField, sortDirection });
  }
  
  function getItemsPerPage(collection: string): number {
    return getCollectionSettings(collection).itemsPerPage || DEFAULT_ITEMS_PER_PAGE;
  }
  
  async function saveItemsPerPage(collection: string, itemsPerPage: number): Promise<void> {
    updateCollectionSettings(collection, { itemsPerPage });
  }
  
  function getShowLastUpdate(collection: string): boolean {
    return getCollectionSettings(collection).showLastUpdate || false;
  }
  
  async function saveShowLastUpdate(collection: string, showLastUpdate: boolean): Promise<void> {
    updateCollectionSettings(collection, { showLastUpdate });
  }
  
  // View mode functions removed - always table view
  function getViewMode(_collection: string): 'list' | 'table' {
    return 'table'; // Always return table
  }
  
  async function saveViewMode(_collection: string, _viewMode: 'list' | 'table'): Promise<void> {
    // No longer saving view mode - always table
    return Promise.resolve();
  }
  
  function getRememberSearch(collection: string): boolean {
    return getCollectionSettings(collection).rememberSearch || false;
  }
  
  async function saveRememberSearch(collection: string, rememberSearch: boolean): Promise<void> {
    updateCollectionSettings(collection, { rememberSearch });
  }
  
  function getLastSearch(collection: string): string {
    return getCollectionSettings(collection).lastSearch || '';
  }
  
  async function saveLastSearch(collection: string, lastSearch: string): Promise<void> {
    const settings = getCollectionSettings(collection);
    if (settings.rememberSearch) {
      updateCollectionSettings(collection, { lastSearch });
    }
  }
  
  function getDrawerWidth(collection: string): number {
    return getCollectionSettings(collection).drawerWidth || DEFAULT_DRAWER_WIDTH;
  }
  
  async function saveDrawerWidth(collection: string, drawerWidth: number): Promise<void> {
    updateCollectionSettings(collection, { drawerWidth });
  }
  
  function loadColumnWidths(collection: string): Record<string, number> {
    return getCollectionSettings(collection).columnWidths || {};
  }
  
  async function saveColumnWidths(collection: string, columnWidths: Record<string, number>): Promise<void> {
    updateCollectionSettings(collection, { columnWidths });
  }
  
  async function clearColumnWidths(collection: string): Promise<void> {
    updateCollectionSettings(collection, { columnWidths: {} });
  }
  
  /**
   * Initialize - load preset
   */
  async function initialize(): Promise<void> {
    await loadPreset();
  }
  
  return {
    // State
    loading,
    error,
    
    // Methods
    loadPresets: loadPreset,
    saveDisplayFields: setDisplayFields,
    getDisplayFields,
    setDisplayFields,
    getSelectedLanguage,
    saveSelectedLanguage,
    getShowIds,
    saveShowIds,
    getHideEmptyFields,
    saveHideEmptyFields,
    getSortField,
    getSortDirection,
    saveSortSettings,
    getItemsPerPage,
    saveItemsPerPage,
    getShowLastUpdate,
    saveShowLastUpdate,
    getViewMode,
    saveViewMode,
    getRememberSearch,
    saveRememberSearch,
    getLastSearch,
    saveLastSearch,
    getDrawerWidth,
    saveDrawerWidth,
    saveColumnWidths,
    loadColumnWidths,
    clearColumnWidths,
    initialize
  };
}
