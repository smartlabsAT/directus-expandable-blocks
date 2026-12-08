import { describe, it, expect, vi } from 'vitest';
import { nextTick, reactive, ref } from 'vue';
import { useBlockWatchers } from '@/composables/useBlockWatchers';

function setup(initialValue: unknown = [1, 2]) {
  const props = reactive({ value: initialValue as unknown, primaryKey: 5 as string | number });
  const reload = vi.fn().mockResolvedValue(undefined);
  let own: unknown = initialValue;
  const state = { isOwnValue: (v: unknown) => JSON.stringify(v ?? null) === JSON.stringify(own ?? null), rememberValue: vi.fn((v: unknown) => { own = v; }) };
  const versionKey = ref<string | null>('A');
  const versionId = ref<string | number | null>('version-a');
  const watchers = useBlockWatchers({
    props,
    state,
    reload,
    versionKey: () => versionKey.value,
    versionId: () => versionId.value
  });
  watchers.setupWatchers();
  return { props, reload, state, versionKey, versionId, setOwn: (v: unknown) => { own = v; } };
}

describe('useBlockWatchers', () => {
  it('ignores the echo of its own emit', async () => {
    const { props, reload, setOwn } = setup();
    setOwn({ create: [], update: [], delete: [1] });
    props.value = { create: [], update: [], delete: [1] };
    await nextTick();
    expect(reload).not.toHaveBeenCalled();
  });

  it('reloads on save (value becomes the key array again) without any API write', async () => {
    const { props, reload, setOwn } = setup();
    setOwn({ create: [], update: [], delete: [1] });
    props.value = { create: [], update: [], delete: [1] };
    await nextTick();
    props.value = [2];
    await nextTick();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads when a version or pasted value arrives', async () => {
    const { props, reload } = setup();
    props.value = { create: [{ collection: 'text', item: { title: 'x' } }], update: [], delete: [] };
    await nextTick();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('reloads once when the primary key and the value change together (item opened on 11.x)', async () => {
    // The interface mounts with the placeholder key "+" and receives key and value in one update
    const { props, reload } = setup(undefined);
    props.primaryKey = 11;
    props.value = [1, 2, 3];
    await nextTick();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledWith([1, 2, 3]);
  });

  describe('a switch of the content version only reloads when it decides how the value is read (R54)', () => {
    function setupR54(value: unknown, readsVersion: boolean) {
      const props = reactive({ value, primaryKey: 5 as string | number });
      const reload = vi.fn().mockResolvedValue(undefined);
      const state = { isOwnValue: () => true, rememberValue: vi.fn() };
      const versionKey = ref<string | null>(null);
      const versionId = ref<string | number | null>(null);
      const dependsOnVersion = ref(readsVersion);
      useBlockWatchers({
        props,
        state,
        reload,
        versionKey: () => versionKey.value,
        versionId: () => versionId.value,
        reloadsOnVersionSwitch: () => dependsOnVersion.value
      }).setupWatchers();
      return { reload, versionKey, versionId };
    }

    it('does not reload when Directus moves an edited item from main to its draft (change set value)', async () => {
      const { reload, versionKey, versionId } = setupR54({ create: [], update: [{ id: 1, item: { id: 11, title: 'a' } }], delete: [] }, false);

      versionKey.value = 'draft';
      versionId.value = '+';
      await nextTick();
      await Promise.resolve();

      expect(reload).not.toHaveBeenCalled();
    });

    it('does not reload for a key list naming exactly the loaded rows', async () => {
      const { reload, versionKey } = setupR54([1, 2], false);

      versionKey.value = 'A';
      await nextTick();
      await Promise.resolve();

      expect(reload).not.toHaveBeenCalled();
    });

    it('reloads a key list that the version decides about (it differs from the loaded rows)', async () => {
      const { reload, versionKey } = setupR54([1], true);

      versionKey.value = 'B';
      await nextTick();
      await Promise.resolve();

      expect(reload).toHaveBeenCalledWith([1]);
    });
  });

  describe('a switch of the content version (R43)', () => {
    it('reloads even when the primary key and the value stay the same', async () => {
      const { reload, versionKey } = setup([1]);

      versionKey.value = 'B';
      await nextTick();

      expect(reload).toHaveBeenCalledTimes(1);
      expect(reload).toHaveBeenCalledWith([1]);
    });

    it('reloads when switching back to main', async () => {
      const { reload, versionKey } = setup([1]);

      versionKey.value = null;
      await nextTick();

      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('does not reload when the draft is saved for the first time (Directus 12: "+" -> record of the same key)', async () => {
      const { reload, versionId } = setup([1]);
      versionId.value = '+';
      await nextTick();
      reload.mockClear();

      versionId.value = 'draft-1';
      await nextTick();

      expect(reload).not.toHaveBeenCalled();
    });

    it('reloads when a saved record is replaced under the same key by another saved one', async () => {
      const { reload, versionId } = setup([1]);

      versionId.value = 'version-a2';
      await nextTick();

      expect(reload).toHaveBeenCalledTimes(1);
      expect(reload).toHaveBeenCalledWith([1]);
    });

    it('reloads when the version record arrives for a version known only from the route (null -> record)', async () => {
      const { reload, versionId } = setup([1]);
      versionId.value = null;
      await nextTick();
      reload.mockClear();

      versionId.value = 'version-a';
      await nextTick();

      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('does not reload for the same version handed over again (same key and id)', async () => {
      const { reload, versionKey, versionId } = setup([1]);

      versionKey.value = 'A';
      versionId.value = 'version-a';
      await nextTick();

      expect(reload).not.toHaveBeenCalled();
    });

    it('reloads once when the version and the value change together', async () => {
      const { props, reload, versionKey } = setup([1]);

      versionKey.value = 'B';
      props.value = [1, 2];
      await nextTick();

      expect(reload).toHaveBeenCalledTimes(1);
      expect(reload).toHaveBeenCalledWith([1, 2]);
    });
  });

  it('reloads when the primary key changes', async () => {
    const { props, reload } = setup();
    props.primaryKey = 6;
    await nextTick();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
