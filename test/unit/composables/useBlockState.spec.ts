import { describe, it, expect, vi } from 'vitest';
import { performance } from 'node:perf_hooks';
import { ref } from 'vue';
import { useBlockState } from '@/composables/useBlockState';
import type { M2ARelationConfig } from '@/utils/m2a-relation';

const relation: M2ARelationConfig = {
  junctionCollection: 'pages_blocks', junctionPrimaryKeyField: 'id', foreignKeyField: 'pages_id',
  junctionField: 'item', collectionField: 'collection', sortField: 'sort',
  allowedCollections: ['headline'], deselectAction: 'nullify',
};

function setup(isVersion = false) {
  const emit = vi.fn();
  const state = useBlockState({
    emit, relation: ref(relation), isVersion: ref(isVersion),
    canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
  });
  state.setBaseline(
    [{ id: 1, collection: 'headline', item: { id: 11, title: 'A' }, sort: 1, itemKey: 11 },
     { id: 2, collection: 'headline', item: null, sort: 2, itemKey: 12 }],
    null,
  );
  return { emit, state };
}

describe('useBlockState', () => {
  it('loads display rows from the baseline', () => {
    const { state } = setup();
    expect(state.items.value.map((row) => row.id)).toEqual([1, 2]);
    expect(state.isBlockDirty('1')).toBe(false);
    expect(state.isBlockDirty('2')).toBe(false); // unreadable rows are never dirty (H1)
  });

  it('emits only the changed field', () => {
    const { state, emit } = setup();
    state.items.value[0].item = { id: 11, title: 'A2' };
    state.emitCurrentState('test');
    expect(emit).toHaveBeenCalledWith('input', { create: [], delete: [], update: [{ id: 1, collection: 'headline', item: { id: 11, title: 'A2' } }] });
    expect(state.isBlockDirty('1')).toBe(true);
  });

  it('emits undefined on main and an empty change set in a version once nothing is staged', () => {
    const main = setup(false);
    main.state.emitCurrentState('test');
    expect(main.emit).toHaveBeenCalledWith('input', undefined);
    const version = setup(true);
    version.state.emitCurrentState('test');
    expect(version.emit).toHaveBeenCalledWith('input', { create: [], update: [], delete: [] });
  });

  it('remembers the emitted value so the echo can be ignored', () => {
    const { state } = setup();
    state.items.value = state.items.value.slice(1);
    state.emitCurrentState('test');
    expect(state.isOwnValue({ create: [], update: [], delete: [1] })).toBe(true);
    expect(state.isOwnValue([1, 2])).toBe(false);
  });

  it('recognises its own value when Directus 12 echoes it with version stamps (draft autosave)', () => {
    const { state } = setup(true);
    state.items.value[0].item = { id: 11, title: 'A2' };
    state.emitCurrentState('test');
    const stamp = { _user: 'u1', _date: '2026-10-27T10:20:12.738Z' };
    const echo = {
      create: [],
      delete: [],
      update: [{ id: 1, collection: 'headline', item: { id: 11, title: 'A2', ...stamp }, ...stamp }],
      ...stamp,
    };
    expect(state.isOwnValue(echo)).toBe(true);
  });

  it('recognises its own value when Directus 12 hands a new draft back with the fields it fills on save', () => {
    const state = useBlockState({
      emit: vi.fn(), relation: ref(relation), isVersion: ref(true),
      canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
      getAutoFields: () => new Set(['user_updated', 'date_updated']),
    });
    state.setBaseline([{ id: 1, collection: 'headline', item: { id: 11, title: 'A' }, sort: 1, itemKey: 11 }], null);
    state.items.value[0].item = { id: 11, title: 'A2' };
    state.emitCurrentState('test');
    const filled = { user_updated: 'u1', date_updated: '2026-10-27T13:01:57.164Z' };
    const echo = (title: string) => ({
      create: [], delete: [],
      update: [{ id: 1, item: { id: 11, ...filled, title }, collection: 'headline' }],
    });

    expect(state.isOwnValue(echo('A2'))).toBe(true);
    expect(state.isOwnValue(echo('Changed elsewhere'))).toBe(false);
  });

  it('discards the edits of a newly linked item back to the data it had when linked', () => {
    const { state } = setup();
    state.items.value = [...state.items.value, { id: 'existing_1', collection: 'headline', item: { id: 13, title: 'Linked' } }];
    state.rememberLinkBaseline('existing_1', { id: 13, title: 'Linked' });
    state.items.value[2].item = { id: 13, title: 'Edited' };

    state.discardBlock('existing_1');

    expect(state.items.value[2].item).toEqual({ id: 13, title: 'Linked' });
  });

  it('marks persisted blocks that moved relative to each other as dirty; new rows do not move them', () => {
    const { state } = setup();
    const [first, second] = state.items.value;
    state.items.value = [first, { id: 'new_1', collection: 'headline', item: { title: 'New' } }, second];
    expect(state.isBlockDirty('1')).toBe(false);
    expect(state.isBlockDirty('2')).toBe(false);
    expect(state.isBlockDirty('new_1')).toBe(true);

    state.items.value = [second, first];
    expect(state.isBlockDirty('1')).toBe(true);
    expect(state.isBlockDirty('2')).toBe(false); // unreadable rows are never dirty (H1)
  });

  it('answers isBlockDirty for every block of a large list quickly (rendered twice per block)', () => {
    const emit = vi.fn();
    const state = useBlockState({
      emit, relation: ref(relation), isVersion: ref(false),
      canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
    });
    const count = 600;
    // Minimal items: the item comparison per block is not what this test measures
    state.setBaseline(
      Array.from({ length: count }, (_, index) => ({ id: index + 1, collection: 'headline', item: { id: 1000 + index }, sort: index + 1, itemKey: 1000 + index })),
      null,
    );

    const started = performance.now();
    for (let pass = 0; pass < 2; pass++) {
      for (const row of state.items.value) state.isBlockDirty(String(row.id));
    }

    // Rebuilding the persisted order per call (quadratic) took about 420 ms here, one order per list
    // change under 10 ms (measured); the bound leaves room for slower machines
    expect(performance.now() - started).toBeLessThan(200);
  });

  it('discardBlock restores the baseline item', () => {
    const { state } = setup();
    state.items.value[0].item = { id: 11, title: 'changed' };
    state.discardBlock('1');
    expect(state.items.value[0].item).toEqual({ id: 11, title: 'A' });
  });
});
