import { watch } from 'vue';
import { logger } from '../utils/logger-wrapper';

export interface BlockWatcherDeps {
  props: { value: unknown; primaryKey: string | number };
  state: {
    isOwnValue: (value: unknown) => boolean;
    rememberValue: (value: unknown) => void;
  };
  /** Reload the baseline from the API and apply the given field value on top */
  reload: (value: unknown) => Promise<void>;
}

/**
 * The field value is the single source of staged changes (form edits, content versions, drafts,
 * pasted raw values). Every external change - save, discard, version switch, paste, remount -
 * reloads the baseline and re-applies the value. Echoes of this interface's own emits are ignored.
 * Nothing is ever written to the API from here.
 */
export function useBlockWatchers({ props, state, reload }: BlockWatcherDeps) {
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
  }

  return { setupWatchers };
}
