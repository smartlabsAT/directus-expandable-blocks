import { computed, ref, watch, type ComputedRef } from 'vue';
import type { UnprotectedRequiredField } from '../utils/unprotected-required-fields';
import { logWarn } from '../utils/logger-wrapper';

/** localStorage key prefix; the key ends with the parent collection and field */
const STORAGE_KEY_PREFIX = 'expandable-blocks:unprotected-required:';
const KEY_SEPARATOR = ',';

/**
 * Dismissals of this page session, per storage key: read before localStorage and written with it,
 * so a dismissal holds across remounts (a collapsed and reopened group) also when localStorage is
 * unavailable or refuses to write. An empty string records a removed dismissal.
 */
const sessionDismissals = new Map<string, string>();

/** The part of the Web Storage API the dismissal uses (window.localStorage in the browser) */
interface NoticeStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export interface UnprotectedFieldsNoticeDeps {
  /** Parent collection and field: the dismissal key */
  collection: string;
  field: string;
  blockCollections: ComputedRef<string[]>;
  findFields: (blockCollections: string[]) => UnprotectedRequiredField[];
  isAdmin: () => boolean;
  scope: { reports: ComputedRef<boolean>; isTopLevel: boolean };
  /** Whether the fields store knows the collection (schema loaded); asked for block and translation collections */
  isCollectionLoaded: (collection: string) => boolean;
  /** Translation collections the lookup walked, for the settled-schema check */
  findTranslationCollections: (blockCollections: string[]) => string[];
  /** Whether every translations field of the block collections has its junction relation loaded */
  areTranslationsResolved: (blockCollections: string[]) => boolean;
  /** Defaults to window.localStorage; null when unavailable */
  storage?: NoticeStorage | null;
}

function defaultStorage(): NoticeStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    // Accessing localStorage throws when the browser blocks storage
    return null;
  }
}

function keyOf(field: UnprotectedRequiredField): string {
  return `${field.collection}.${field.field}`;
}

/**
 * Administrator notice listing required block fields that NOT NULL does not protect.
 *
 * "Don't show again" remembers the acknowledged fields per parent field. The notice returns for a
 * field that was not acknowledged. When a settled schema shows fewer unprotected fields, the
 * remembered set shrinks to them (empty: removed), so a column made nullable again shows the
 * notice again. Only the instance that shows the notice (administrator, top level, reporting) with
 * the relation resolved and every block and translation collection loaded may shrink it - a
 * remount before the relation resolves sees no fields and must not forget the dismissal.
 */
export function useUnprotectedFieldsNotice(deps: UnprotectedFieldsNoticeDeps) {
  const storage = deps.storage === undefined ? defaultStorage() : deps.storage;
  const storageKey = `${STORAGE_KEY_PREFIX}${deps.collection}.${deps.field}`;
  let storageFailed = false;

  function onStorageError(error: unknown) {
    // Logged once; the dismissal then lasts for this session only
    if (storageFailed) return;
    storageFailed = true;
    logWarn('Could not access localStorage for the unprotected fields notice', { storageKey, error });
  }

  function parse(stored: string | null | undefined): Set<string> {
    return new Set(stored ? stored.split(KEY_SEPARATOR) : []);
  }

  function readAcknowledged(): Set<string> {
    if (sessionDismissals.has(storageKey)) return parse(sessionDismissals.get(storageKey));
    try {
      return parse(storage?.getItem(storageKey));
    } catch (error) {
      onStorageError(error);
      return new Set();
    }
  }

  function writeAcknowledged(keys: Set<string>) {
    const value = [...keys].sort().join(KEY_SEPARATOR);
    sessionDismissals.set(storageKey, value);
    try {
      if (keys.size === 0) storage?.removeItem(storageKey);
      else storage?.setItem(storageKey, value);
    } catch (error) {
      onStorageError(error);
    }
  }

  const acknowledged = ref<Set<string>>(readAcknowledged());

  // Only the instance that shows the notice looks the fields up: editors never pay for it
  const isResponsible = computed(() => deps.isAdmin() && deps.scope.isTopLevel && deps.scope.reports.value);

  /**
   * A notice must never break the field: an unexpected schema shape hides it instead. A failed
   * lookup is null, so it is not mistaken for "every field is protected" and cannot forget a dismissal.
   */
  function lookUpFields(): UnprotectedRequiredField[] | null {
    try {
      return deps.findFields(deps.blockCollections.value);
    } catch (error) {
      logWarn('Could not check required block fields for the unprotected fields notice', { storageKey, error });
      return null;
    }
  }

  const lookup = computed(() => (isResponsible.value ? lookUpFields() : []));
  const fields = computed(() => lookup.value ?? []);
  const currentKeys = computed(() => fields.value.map(keyOf));

  const visible = computed(
    () => isResponsible.value && currentKeys.value.some((key) => !acknowledged.value.has(key))
  );

  /**
   * The relation is resolved, every translations field has its junction relation and the fields
   * store knows every collection the lookup reads
   */
  function isSchemaSettled(): boolean {
    const blockCollections = deps.blockCollections.value;
    if (blockCollections.length === 0) return false;
    try {
      if (!deps.areTranslationsResolved(blockCollections)) return false;
      return [...blockCollections, ...deps.findTranslationCollections(blockCollections)].every((collection) =>
        deps.isCollectionLoaded(collection)
      );
    } catch (error) {
      // Unknown schema state: keep the dismissal
      logWarn('Could not check whether the schema is loaded for the unprotected fields notice', { storageKey, error });
      return false;
    }
  }

  watch(
    () => [currentKeys.value, lookup.value !== null && isResponsible.value && isSchemaSettled()] as const,
    ([keys, settled]) => {
      if (!settled || acknowledged.value.size === 0) return;
      // Forget acknowledged fields that are protected now; new fields stay unacknowledged
      const stillUnprotected = new Set([...acknowledged.value].filter((key) => keys.includes(key)));
      if (stillUnprotected.size === acknowledged.value.size) return;
      acknowledged.value = stillUnprotected;
      writeAcknowledged(acknowledged.value);
    },
    { immediate: true }
  );

  function dismiss() {
    acknowledged.value = new Set(currentKeys.value);
    writeAcknowledged(acknowledged.value);
  }

  return { fields, visible, dismiss };
}
