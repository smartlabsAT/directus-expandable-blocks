import { describe, it, expect, vi } from 'vitest';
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

  it('discardBlock restores the baseline item', () => {
    const { state } = setup();
    state.items.value[0].item = { id: 11, title: 'changed' };
    state.discardBlock('1');
    expect(state.items.value[0].item).toEqual({ id: 11, title: 'A' });
  });
});
