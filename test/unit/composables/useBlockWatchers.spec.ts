import { describe, it, expect, vi } from 'vitest';
import { nextTick, reactive } from 'vue';
import { useBlockWatchers } from '@/composables/useBlockWatchers';

function setup(initialValue: unknown = [1, 2]) {
  const props = reactive({ value: initialValue as unknown, primaryKey: 5 as string | number });
  const reload = vi.fn().mockResolvedValue(undefined);
  let own: unknown = initialValue;
  const state = { isOwnValue: (v: unknown) => JSON.stringify(v ?? null) === JSON.stringify(own ?? null), rememberValue: vi.fn((v: unknown) => { own = v; }) };
  const watchers = useBlockWatchers({ props, state, reload });
  watchers.setupWatchers();
  return { props, reload, state, setOwn: (v: unknown) => { own = v; } };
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

  it('reloads when the primary key changes', async () => {
    const { props, reload } = setup();
    props.primaryKey = 6;
    await nextTick();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
