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
  /**
   * Whether a switch of the content version can change how the current value is shown, so the list has to be
   * loaded again (R54). Optional: without it every switch reloads (R43).
   */
  reloadsOnVersionSwitch?: () => boolean;
}

/**
 * The field value is the single source of staged changes (form edits, content versions, drafts,
 * pasted raw values). Every external change - save, discard, version switch, paste, remount -
 * reloads the baseline and re-applies the value. Echoes of this interface's own emits are ignored.
 * Nothing is ever written to the API from here.
 */
export function useBlockWatchers({ props, state, reload, versionKey, versionId, reloadsOnVersionSwitch }: BlockWatcherDeps) {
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
    // the field. Such a key list is read through the version, so the switch loads the list again (R43). The
    // same holds when Directus replaces a saved version under the same key, or the record arrives after the
    // route named the version - only the record tells whether the key list is main's (Fix round 1 #1). Every
    // other value is shown the same in every version, and a switch then changes nothing (R54): above all,
    // Directus 12 moves an edited item from main to its unsaved draft on the first edit - a reload would lock
    // the list under the cursor and lose the keystrokes after it. A new value still reloads as usual. The
    // same version handed over again (same key and id) changes nothing, and neither does the first save of a
    // draft: Directus 12 hands over the saved record in place of the unsaved one ("+") of the same key.
    if (versionKey || versionId) {
      watch(
        () => [versionKey?.() ?? null, versionId?.() ?? null] as const,
        ([key, id], [oldKey, oldId]) => {
          if (key === oldKey && id === oldId) return;
          if (key === oldKey && isFirstDraftSave(oldId, id)) {
            logger.debug('The draft was saved - the blocks stay as they are', { key, id });
            return;
          }
          if (reloadsOnVersionSwitch && !reloadsOnVersionSwitch()) {
            logger.debug('Content version switched - the value is shown the same, the blocks stay as they are', { from: [oldKey, oldId], to: [key, id] });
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
