import { watch } from 'vue';
import { logger } from '../utils/logger-wrapper';
import { isFirstDraftSave } from '../utils/content-version';

export interface BlockWatcherDeps {
  props: { value: unknown; primaryKey: string | number };
  state: {
    isOwnValue: (value: unknown) => boolean;
    rememberValue: (value: unknown) => void;
  };
  /** Reload the baseline from the API and apply the given field value on top */
  reload: (value: unknown) => Promise<void>;
  /**
   * Key of the content version being edited, null on main - the one the action scope uses (see
   * useBlockActions.captureScope). Optional: without it a version switch reloads only with a new value.
   */
  versionKey?: () => string | null;
  /**
   * Id of the content version record the form hands over (null: none). Optional: without it a version that
   * Directus replaces under the same key reloads only with a new value.
   */
  versionId?: () => string | number | null;
}

/**
 * The field value is the single source of staged changes (form edits, content versions, drafts,
 * pasted raw values). Every external change - save, discard, version switch, paste, remount -
 * reloads the baseline and re-applies the value. Echoes of this interface's own emits are ignored.
 * Nothing is ever written to the API from here.
 */
export function useBlockWatchers({ props, state, reload, versionKey, versionId }: BlockWatcherDeps) {
  let reloadScheduled = false;

  /**
   * One reload per update: Directus 11 mounts the interface of an opened item with the placeholder
   * key "+" and hands over key and value together - each would otherwise start its own load
   */
  function scheduleReload(): void {
    if (reloadScheduled) return;
    reloadScheduled = true;
    // After the current update (microtask), with the props as they are then
    void Promise.resolve().then(() => {
      reloadScheduled = false;
      void reload(props.value);
    });
  }

  function setupWatchers(): void {
    watch(
      () => props.value,
      (value) => {
        if (state.isOwnValue(value)) return;
        state.rememberValue(value);
        logger.debug('External field value change - reloading blocks');
        scheduleReload();
      },
      { deep: true },
    );

    watch(
      () => props.primaryKey,
      (newKey, oldKey) => {
        if (newKey === oldKey) return;
        scheduleReload();
      },
    );

    // Another content version (or main) is shown even when the primary key and the value stay the same -
    // Directus hands over main's key list, cut at the query limit, for every version that does not touch
    // the field. The reload reads the new version: what the last one staged or failed to load is replaced
    // by its result (R43). The same holds when Directus replaces a saved version under the same key, or the
    // record arrives after the route named the version - only the record tells whether the key list is
    // main's (Fix round 1 #1). The same version handed over again (same key and id) changes nothing, and so
    // does the first save of a draft: Directus 12 hands over the saved record in place of the unsaved one
    // ("+") of the same key and nothing else changed - a reload would lock the list under the cursor.
    if (versionKey || versionId) {
      watch(
        () => [versionKey?.() ?? null, versionId?.() ?? null] as const,
        ([key, id], [oldKey, oldId]) => {
          if (key === oldKey && id === oldId) return;
          if (key === oldKey && isFirstDraftSave(oldId, id)) {
            logger.debug('The draft was saved - the blocks stay as they are', { key, id });
            return;
          }
          logger.debug('Content version switched - reloading blocks', { from: [oldKey, oldId], to: [key, id] });
          scheduleReload();
        },
      );
    }
  }

  return { setupWatchers };
}
