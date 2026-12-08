import { describe, it, expect, vi } from 'vitest';
import { performance } from 'node:perf_hooks';
import { computed, ref } from 'vue';
import { useBlockState } from '@/composables/useBlockState';
import { applyM2AValue, type BaselineRow } from '@/utils/m2a-changes';
import type { M2ARelationConfig } from '@/utils/m2a-relation';

const relation: M2ARelationConfig = {
  junctionCollection: 'pages_blocks', junctionPrimaryKeyField: 'id', foreignKeyField: 'pages_id',
  junctionField: 'item', collectionField: 'collection', sortField: 'sort',
  // The block collections the staged values below use (others are invalid targets, Codex-6 #1)
  allowedCollections: ['headline', 'text', 'image', 'manual'], deselectAction: 'nullify',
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
  it('does not invalidate dirty dependents on an emit without a staged value (internal review minor 3)', () => {
    const { state } = setup();
    const evaluations = vi.fn();
    const dirty = computed(() => { evaluations(); return state.isBlockDirty('1'); });
    expect(dirty.value).toBe(false);
    evaluations.mockClear();

    state.emitCurrentState('first');
    state.emitCurrentState('second');

    expect(dirty.value).toBe(false);
    expect(evaluations).not.toHaveBeenCalled();
  });

  it('emits item edits only for items the user may update (an update permission with an item filter, #8)', () => {
    const emit = vi.fn();
    const state = useBlockState({
      emit, relation: ref(relation), isVersion: ref(false), getItemPrimaryKeyField: () => 'id',
      canUpdateCollection: () => true,
      canUpdateItem: (_collection, key) => String(key) === '11',
    });
    state.setBaseline(
      [{ id: 1, collection: 'headline', item: { id: 11, title: 'Own' }, sort: 1, itemKey: 11 },
       { id: 2, collection: 'headline', item: { id: 12, title: 'Foreign' }, sort: 2, itemKey: 12 }],
      null,
    );
    state.items.value = state.items.value.map((row) => ({ ...row, item: { ...row.item, title: 'Edited' } }));

    state.emitCurrentState('test');

    expect(emit).toHaveBeenLastCalledWith('input', {
      create: [], delete: [],
      update: [{ id: 1, collection: 'headline', item: { id: 11, title: 'Edited' } }],
    });
  });

  describe('the item data a block\'s edits are made on (R51)', () => {
    it('is the item as loaded, as linked, or as shown right after a staged value was applied', () => {
      const { state } = setup();
      state.rememberLinkBaseline('existing_1', { id: 14, title: 'Linked' });
      expect(state.itemBeforeEdits('1')).toEqual({ id: 11, title: 'A' });
      expect(state.itemBeforeEdits('existing_1')).toEqual({ id: 14, title: 'Linked' });
      // A row whose item the user cannot read has none
      expect(state.itemBeforeEdits('2')).toBeNull();

      const rows: BaselineRow[] = [{ id: 1, collection: 'headline', item: { id: 11, title: 'A' }, sort: 1, itemKey: 11 }];
      const ctx = { relation, canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id' };
      state.setBaseline(rows, applyM2AValue(new Map(rows.map((row) => [String(row.id), row])), { create: [], delete: [], update: [{ id: 1, item: { id: 11, title: 'Draft' } }] }, ctx), undefined);
      expect(state.itemBeforeEdits('1')).toEqual({ id: 11, title: 'Draft' });
    });
  });

  describe('the target a block points to once saved: its staged entries applied in order over the loaded row (#9, R27)', () => {
    const rows: BaselineRow[] = [{ id: 1, collection: 'headline', item: { id: 11, title: 'A' }, sort: 1, itemKey: 11 }];
    const baselineMap = new Map(rows.map((row) => [String(row.id), row]));
    const ctx = { relation, canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id' };
    function targetAfter(update: Record<string, unknown>[]) {
      const state = useBlockState({
        emit: vi.fn(), relation: ref(relation), isVersion: ref(false),
        canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
      });
      state.setBaseline(rows, applyM2AValue(baselineMap, { create: [], delete: [], update }, ctx), undefined);
      return state.effectiveTargetOf(state.items.value[0]);
    }

    it.each([
      ['another collection for the loaded key (R9)', [{ id: 1, collection: 'text' }], { collection: 'text', key: '11' }],
      ['a new item (R5)', [{ id: 1, collection: 'headline', item: { title: 'new' } }], { collection: 'headline', key: null }],
      ['no item (R9)', [{ id: 1, item: null }], { collection: 'headline', key: null }],
      ['a collection of null (Codex-5 #2)', [{ id: 1, collection: null }], { collection: null, key: '11' }],
      ['sequential updates: another item, then another collection (Codex-5 #9)',
        [{ id: 1, collection: 'image', item: 22 }, { id: 1, collection: 'manual' }], { collection: 'manual', key: '22' }],
      ['a retarget to another item', [{ id: 1, collection: 'headline', item: { id: 22, title: 'B' } }], { collection: 'headline', key: '22' }],
      ['an edit of the loaded item', [{ id: 1, collection: 'headline', item: { id: 11, title: 'A2' } }], { collection: 'headline', key: '11' }],
    ])('applies %s', (_case, update, target) => {
      expect(targetAfter(update)).toEqual(target);
    });

    it('is the loaded target for a block without staged entries, and what a new block links or none', () => {
      const state = useBlockState({
        emit: vi.fn(), relation: ref(relation), isVersion: ref(false),
        canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
      });
      state.setBaseline(rows, null);
      state.items.value = [
        ...state.items.value,
        { id: 'existing_1', collection: 'text', item: { id: 33, title: 'Linked' } },
        { id: 'new_1', collection: 'text', item: { id: 44, title: 'Typed key' } },
      ];
      state.rememberLinkBaseline('existing_1', { id: 33, title: 'Linked' });

      expect(state.items.value.map((row) => state.effectiveTargetOf(row))).toEqual([
        { collection: 'headline', key: '11' }, { collection: 'text', key: '33' }, { collection: 'text', key: null },
      ]);
    });
  });
  it('recomputes the read-only state of the other block after one of two blocks with staged updates is discarded (#10)', () => {
    const state = useBlockState({
      emit: vi.fn(), relation: ref(relation), isVersion: ref(false),
      canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
    });
    const rows: BaselineRow[] = [
      { id: 1, collection: 'headline', item: { id: 11, title: 'A' }, sort: 1, itemKey: 11 },
      { id: 2, collection: 'headline', item: { id: 11, title: 'A' }, sort: 2, itemKey: 11 },
    ];
    const baselineMap = new Map(rows.map((row) => [String(row.id), row]));
    const ctx = { relation, canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id' };
    // Both rows show item 11; both are staged to create a new item for it
    const value = { create: [], delete: [], update: [
      { id: 1, collection: 'headline', item: { title: 'one' } },
      { id: 2, collection: 'headline', item: { title: 'two' } },
    ] };
    state.setBaseline(rows, applyM2AValue(baselineMap, value, ctx), undefined);
    const [first, second] = state.items.value;
    expect([state.hasClearTarget(first), state.hasClearTarget(second)]).toEqual([false, false]);

    state.discardBlock('1');

    expect(state.hasClearTarget(state.items.value[0])).toBe(true);
    expect(state.hasClearTarget(state.items.value[1])).toBe(false);
    expect(state.buildChanges().update.map((entry) => entry.id)).toEqual([2]);
  });
  it('counts every load that replaced the list, so awaited actions can tell (G1 P2 #3)', () => {
    const { state } = setup();
    const before = state.reloadGeneration.value;
    state.setBaseline([{ id: 1, collection: 'headline', item: { id: 11, title: 'A' }, sort: 1, itemKey: 11 }], null);
    expect(state.reloadGeneration.value).toBe(before + 1);
  });
  it('treats rows of the baseline as persisted whatever their key looks like', () => {
    const { state } = setup();
    state.setBaseline(
      [{ id: 'new_section', collection: 'headline', item: { id: 11, title: 'S' }, sort: 1, itemKey: 11 }],
      null,
    );
    const row = (id: string | number) => ({ id, collection: 'headline', item: { id: 11 } });
    expect(state.isNewItem(row('new_section'))).toBe(false);
    expect(state.isNewItem(row('new_1'))).toBe(true);
    expect(state.isNewItem(row(42))).toBe(false); // unknown: neither loaded nor generated
    expect(state.isBlockDirty('new_section')).toBe(false);
  });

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

  it('recognises its own value with _date/_user inside a JSON field, echoed with version stamps (R25)', () => {
    const { state, emit } = setup(true);
    const settings = { _date: '2020-05-01', _user: 'designer', color: 'pink' };
    state.items.value[0].item = { id: 11, title: 'A', settings };
    state.emitCurrentState('test');
    const own = emit.mock.calls.at(-1)![1];
    expect(own.update[0].item.settings).toEqual(settings);
    const stamp = { _user: 'u1', _date: '2026-10-27T10:20:12.738Z' };
    const echo = (json: Record<string, unknown>) => ({
      create: [], delete: [],
      update: [{ id: 1, collection: 'headline', item: { id: 11, settings: json, ...stamp }, ...stamp }],
      ...stamp,
    });

    expect(state.isOwnValue(echo(settings))).toBe(true);
    // Inside a version the stamps are stripped at every depth as a fallback (R29), see below
  });

  it('on main a value differing only in a JSON _date is not its own: stamps go along relational paths only (R25, R29)', () => {
    const { state, emit } = setup(false);
    const settings = { _date: '2020-05-01', _user: 'designer', color: 'pink' };
    state.items.value[0].item = { id: 11, title: 'A', settings };
    state.emitCurrentState('test');
    expect(emit.mock.calls.at(-1)![1].update[0].item.settings).toEqual(settings);
    const echo = (json: Record<string, unknown>) => ({
      create: [], delete: [], update: [{ id: 1, collection: 'headline', item: { id: 11, settings: json } }],
    });

    expect(state.isOwnValue(echo(settings))).toBe(true);
    expect(state.isOwnValue(echo({ ...settings, _date: '2026-12-01' }))).toBe(false);
    expect(state.isOwnValue(echo({ color: 'pink' }))).toBe(false);
  });

  it('recognises a Directus 12.0-12.3 draft echo that stamps every object, JSON values included, inside a version (R29)', () => {
    const { state, emit } = setup(true);
    const settings = { color: 'pink', nested: { size: 2 } };
    state.items.value[0].item = { id: 11, title: 'A', settings };
    state.emitCurrentState('test');
    expect(emit.mock.calls.at(-1)![1].update[0].item.settings).toEqual(settings);
    const stamp = { _user: 'u1', _date: '2026-10-27T10:20:12.738Z' };
    const echo = (json: Record<string, unknown>) => ({
      create: [], delete: [],
      update: [{ id: 1, collection: 'headline', item: { id: 11, settings: json, ...stamp }, ...stamp }],
      ...stamp,
    });

    expect(state.isOwnValue(echo({ ...settings, nested: { size: 2, ...stamp }, ...stamp }))).toBe(true);
    expect(state.isOwnValue(echo({ color: 'blue', nested: { size: 2, ...stamp }, ...stamp }))).toBe(false);
  });

  describe('the every-depth stamp fallback only for Directus below 12.4.0 (R29 narrowed, Codex-6 #7)', () => {
    const stamp = { _user: 'u1', _date: '2026-10-27T10:20:12.738Z' };
    /** In a draft, the block's JSON field `settings` was edited and emitted */
    function draftWith(settings: Record<string, unknown>, hostVersion?: string | null) {
      const emit = vi.fn();
      const state = useBlockState({
        emit, relation: ref(relation), isVersion: ref(true),
        canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id', hostVersion: () => hostVersion,
      });
      state.setBaseline([{ id: 1, collection: 'headline', item: { id: 11, title: 'A' }, sort: 1, itemKey: 11 }], null);
      state.items.value[0].item = { id: 11, title: 'A', settings };
      state.emitCurrentState('test');
      return state;
    }
    const value = (settings: Record<string, unknown>, itemStamp: Record<string, unknown> = stamp) => ({
      create: [], delete: [],
      update: [{ id: 1, collection: 'headline', item: { id: 11, settings, ...itemStamp }, ...itemStamp }],
      ...itemStamp,
    });

    it.each(['12.4.0', '12.7.0', '13.0.0'])('on %s counts a value changing only a JSON _date as foreign, and its own echo as own', (version) => {
      const state = draftWith({ color: 'pink', _date: '2020-05-01' }, version);

      expect(state.isOwnValue(value({ color: 'pink', _date: '2026-12-01' }))).toBe(false);
      expect(state.isOwnValue(value({ color: 'pink', _date: '2020-05-01' }))).toBe(true);
    });

    it.each(['12.3.1', '12.0.0', '12.4.0-rc.1', '11.17.4', undefined, null, 'unknown'])(
      'on %s still recognises an echo stamped at every depth, JSON values included',
      (version) => {
        const state = draftWith({ color: 'pink', nested: { size: 2 } }, version);

        expect(state.isOwnValue(value({ color: 'pink', nested: { size: 2, ...stamp }, ...stamp }))).toBe(true);
        expect(state.isOwnValue(value({ color: 'blue', nested: { size: 2, ...stamp }, ...stamp }))).toBe(false);
      },
    );
  });

  it('recognises its own value when the stamps sit on nested items reached through relational fields the resolver knows (R25, R30 #8)', () => {
    const getRelatedCollection = vi.fn((collection: string, field: string) =>
      collection === 'headline' && field === 'translations' ? 'headline_translations' : null);
    const build = (resolver?: typeof getRelatedCollection) => {
      const emit = vi.fn();
      const state = useBlockState({
        emit, relation: ref(relation), isVersion: ref(false),
        canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id', getRelatedCollection: resolver,
      });
      state.setBaseline([{ id: 1, collection: 'headline', item: { id: 11, title: 'A' }, sort: 1, itemKey: 11 }], null);
      const settings = { _date: '2020-05-01', color: 'pink' };
      state.items.value[0].item = {
        id: 11, title: 'A', settings, translations: { create: [{ title: 'x', lang: 'de' }], update: [], delete: [] },
      };
      state.emitCurrentState('test');
      return { state, own: emit.mock.calls.at(-1)![1], settings };
    };
    const stamp = { _user: 'u1', _date: '2026-10-27T10:20:12.738Z' };
    const echoOf = (own: { update: Array<{ item: Record<string, unknown> }> }, settings: Record<string, unknown>) => ({
      create: [], delete: [],
      update: [{
        ...own.update[0],
        item: { ...own.update[0].item, settings, translations: { create: [{ title: 'x', lang: 'de', ...stamp }], update: [], delete: [] }, ...stamp },
        ...stamp,
      }],
    });

    const { state, own, settings } = build(getRelatedCollection);
    expect(state.isOwnValue(echoOf(own, settings))).toBe(true);
    expect(getRelatedCollection).toHaveBeenCalledWith('headline', 'translations', expect.any(Object));
    // Application data in a JSON field is no stamp
    expect(state.isOwnValue(echoOf(own, { ...settings, _date: '2026-12-01' }))).toBe(false);

    // Without the resolver the nested stamps are unknown and make the echo foreign
    const unresolved = build();
    expect(unresolved.state.isOwnValue(echoOf(unresolved.own, unresolved.settings))).toBe(false);
  });

  it('recognises its own value when Directus 12 hands a new draft back with the fields it fills on save', () => {
    const state = useBlockState({
      emit: vi.fn(), relation: ref(relation), isVersion: ref(true),
      canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
      getAutoFields: (_collection: string) => new Set(['user_updated', 'date_updated']),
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

  it('does not treat a differing auto-field-named key inside a JSON field as an echo (#7)', () => {
    const emit = vi.fn();
    const state = useBlockState({
      emit, relation: ref(relation), isVersion: ref(true),
      canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
      getAutoFields: (_collection: string) => new Set(['date_updated']),
    });
    state.setBaseline([{ id: 1, collection: 'headline', item: { id: 11, title: 'A', settings: { date_updated: '2026-01-01' } }, sort: 1, itemKey: 11 }], null);
    state.items.value[0].item = { id: 11, title: 'A', settings: { theme: 'dark', date_updated: '2026-01-01' } };
    state.emitCurrentState('test');
    const own = emit.mock.calls.at(-1)![1];
    expect(state.isOwnValue(own)).toBe(true);

    const foreign = JSON.parse(JSON.stringify(own));
    foreign.update[0].item.settings.date_updated = '2026-12-24';
    expect(state.isOwnValue(foreign)).toBe(false);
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

  it('without a staged value marks a block that is only renumbered as unchanged, as before (R33; staged: see Codex-7 #8)', () => {
    const emit = vi.fn();
    const state = useBlockState({
      emit, relation: ref(relation), isVersion: ref(false), canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
    });
    state.setBaseline([10, 20, 30].map((sort, index) => ({ id: index + 1, collection: 'headline', item: { id: 11 + index }, sort, itemKey: 11 + index })), null);
    const [first, second, third] = state.items.value;

    state.items.value = [second, first, third];
    state.emitCurrentState('onSort');

    expect(emit.mock.calls.at(-1)![1].update).toEqual([{ id: 2, sort: 1 }, { id: 1, sort: 2 }, { id: 3, sort: 3 }]);
    // Block 3 keeps its place: a Discard could not undo its new sort, so it is not shown as changed (c0ba4a5)
    expect(['1', '2', '3'].map((id) => state.isBlockDirty(id))).toEqual([true, true, false]);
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

  describe('other blocks of an item deleted permanently (R28)', () => {
    const shared: BaselineRow[] = [
      { id: 7, collection: 'headline', item: { id: 11, title: 'Shared' }, sort: 1, itemKey: 11 },
      { id: 8, collection: 'headline', item: { id: 11, title: 'Shared' }, sort: 2, itemKey: 11 },
      { id: 9, collection: 'headline', item: { id: 13, title: 'Other' }, sort: 3, itemKey: 13 },
    ];

    function deletedVia7(value?: unknown) {
      const emit = vi.fn();
      const state = useBlockState({
        emit, relation: ref(relation), isVersion: ref(false), canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
      });
      const applied = value === undefined ? null : applyM2AValue(new Map(shared.map((row) => [String(row.id), row])), value, {
        relation, canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
      });
      state.setBaseline(shared, applied, value);
      state.dropDeletedItem('headline', 11);
      state.items.value = state.items.value.filter((row) => String(row.id) !== '7');
      state.emitCurrentState('deletePermanently');
      return { state, emit, row8: () => state.items.value.find((row) => String(row.id) === '8')! };
    }

    it.each([
      ['without a staged value', undefined],
      ['with a staged value', { create: [], update: [{ id: 9, collection: 'headline', item: { id: 13, title: 'Draft' } }], delete: [] }],
    ])('shows them as a deleted reference without a clear item %s, also after a discard', (_case, value) => {
      const { state, row8 } = deletedVia7(value);
      expect(row8().item).toBeNull();
      expect(state.hasClearTarget(row8())).toBe(false);
      expect(state.showsDeletedItem(row8())).toBe(true);
      expect(state.showsDeletedItem(state.items.value.find((row) => String(row.id) === '9')!)).toBe(false);

      // A discard never brings the deleted item back (edits of a deleted reference are refused, see updateItem)
      state.discardBlock('8');
      expect(row8().item).toBeNull();
    });

    it('marks a block by the item it points to once saved, never by the item it was loaded with (Codex-6 #3, R28)', () => {
      // Block 8 was loaded with item 11; its staged entries point it to item 22 (read-only, R8)
      const value = {
        create: [],
        update: [{ id: 8, collection: 'headline', item: 22 }, { id: 8, note: 'keep' }, { id: 9, collection: 'headline', item: 11 }],
        delete: [],
      };
      const { state, emit } = deletedVia7(value);
      const shown = (id: string) => state.items.value.find((row) => String(row.id) === id)!;

      expect(state.showsDeletedItem(shown('8'))).toBe(false);
      // Block 9 points to item 11 once saved: it is the deleted reference
      expect(state.showsDeletedItem(shown('9'))).toBe(true);
      expect(shown('9').item).toBeNull();
      expect(emit.mock.calls.at(-1)![1]).toEqual({ create: [], update: [value.update[0], value.update[1], value.update[2]], delete: [7] });
    });
  });

  describe('whether the field holds a staged value (R31, Codex-7 #9)', () => {
    it.each([
      ['no value', undefined, false],
      ['a key list', [1, 2], false],
      ['an empty change set', { create: [], update: [], delete: [] }, false],
      ['a change set', { create: [], update: [{ id: 1, collection: 'headline', item: { id: 11, title: 'Draft' } }], delete: [] }, true],
      ['a removal only', { create: [], update: [], delete: [2] }, true],
    ])('answers for %s', (_case, value, expected) => {
      const state = useBlockState({
        emit: vi.fn(), relation: ref(relation), isVersion: ref(false), canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
      });
      const rows: BaselineRow[] = [
        { id: 1, collection: 'headline', item: { id: 11, title: 'A' }, sort: 1, itemKey: 11 },
        { id: 2, collection: 'headline', item: { id: 12, title: 'B' }, sort: 2, itemKey: 12 },
      ];
      const applied = applyM2AValue(new Map(rows.map((row) => [String(row.id), row])), value, {
        relation, canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
      });
      state.setBaseline(rows, applied, value);

      expect(state.holdsStagedValue()).toBe(expected);
    });

    it('holds none once the only staged entry was discarded: only live staged entries count (Codex-7 #9)', () => {
      const emit = vi.fn();
      const state = useBlockState({
        emit, relation: ref(relation), isVersion: ref(false), canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
      });
      const rows: BaselineRow[] = [
        { id: 1, collection: 'headline', item: { id: 11, title: 'A' }, sort: 1, itemKey: 11 },
        { id: 2, collection: 'headline', item: { id: 12, title: 'B' }, sort: 2, itemKey: 12 },
      ];
      const value = { create: [], update: [{ id: 1, collection: 'headline', item: { id: 11, title: 'Draft' } }], delete: [] };
      state.setBaseline(rows, applyM2AValue(new Map(rows.map((row) => [String(row.id), row])), value, {
        relation, canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
      }), value);

      state.discardBlock('1');
      state.emitCurrentState('discardChanges');

      expect(emit).toHaveBeenLastCalledWith('input', undefined);
      expect(state.holdsStagedValue()).toBe(false);
    });
  });

  describe('a removed staged create (Codex-8 #5)', () => {
    it('no longer counts once its block was unassigned: only entries that still take effect are held', () => {
      const emit = vi.fn();
      const state = useBlockState({
        emit, relation: ref(relation), isVersion: ref(false), canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
      });
      const rows: BaselineRow[] = [{ id: 1, collection: 'headline', item: { id: 11, title: 'A' }, sort: 1, itemKey: 11 }];
      const value = { create: [{ collection: 'headline', item: { title: 'New' }, sort: 2 }], update: [], delete: [] };
      state.setBaseline(rows, applyM2AValue(new Map(rows.map((row) => [String(row.id), row])), value, {
        relation, canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
      }), value);
      expect(state.holdsStagedValue()).toBe(true);

      state.items.value = state.items.value.filter((row) => state.getItemId(row) === '1');
      state.emitCurrentState('removeBlock');

      expect(emit).toHaveBeenLastCalledWith('input', undefined);
      expect(state.holdsStagedValue()).toBe(false);
    });
  });

  describe('whether the field holds anything not saved yet (R32: "Delete permanently" only on a clean field)', () => {
    const rows: BaselineRow[] = [
      { id: 1, collection: 'headline', item: { id: 11, title: 'A' }, sort: 1, itemKey: 11 },
      { id: 2, collection: 'headline', item: { id: 12, title: 'B' }, sort: 2, itemKey: 12 },
    ];
    type State = ReturnType<typeof useBlockState>;

    function loaded(value?: unknown) {
      const state = useBlockState({
        emit: vi.fn(), relation: ref(relation), isVersion: ref(false), canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
      });
      const applied = value === undefined ? null : applyM2AValue(new Map(rows.map((row) => [String(row.id), row])), value, {
        relation, canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
      });
      state.setBaseline(rows, applied, value);
      return state;
    }
    /** An operation of the editor: the list changes, then the change set is emitted */
    const operate = (state: State, change: (shown: State['items']['value']) => State['items']['value']) => {
      state.items.value = change(state.items.value);
      state.emitCurrentState('test');
    };
    const staged = { create: [], update: [{ id: 1, collection: 'headline', item: { id: 11, title: 'Draft' } }], delete: [] };

    it.each([
      ['nothing done', (_state: State) => {}, false],
      ['an edited block, also a nested edit (Codex-7 #1)', (state: State) => operate(state, ([first, second]) =>
        [first, { ...second, item: { ...(second.item as object), cards: [{ id: 5, featured: { id: 11, title: 'A' } }] } as never }]), true],
      ['a removed block', (state: State) => operate(state, ([first]) => [first]), true],
      ['a new block', (state: State) => operate(state, (shown) => [...shown, { id: 'new_1', collection: 'headline', item: { title: 'New' } as never }]), true],
      ['a moved block', (state: State) => operate(state, ([first, second]) => [second, first]), true],
    ])('answers for %s without a staged value', (_case, act, expected) => {
      const state = loaded();
      act(state);
      expect(state.hasUnsavedChanges()).toBe(expected);
    });

    it('answers true for a staged value, and false once its only entry was discarded (Codex-7 #9)', () => {
      const state = loaded(staged);
      expect(state.hasUnsavedChanges()).toBe(true);

      state.discardBlock('1');
      state.emitCurrentState('discardChanges');

      expect(state.hasUnsavedChanges()).toBe(false);
    });
  });

  it('does not count a changed key of a saved block\'s item as a change: it is never emitted either', () => {
    const { state, emit } = setup();
    state.items.value[0].item = { id: 99, title: 'A' };

    expect(state.isBlockDirty('1')).toBe(false);
    state.emitCurrentState('test');
    expect(emit).toHaveBeenLastCalledWith('input', undefined);
  });

  it('discardBlock restores the baseline item', () => {
    const { state } = setup();
    state.items.value[0].item = { id: 11, title: 'changed' };
    state.discardBlock('1');
    expect(state.items.value[0].item).toEqual({ id: 11, title: 'A' });
  });

  it('marks a block pointed to an item of another collection as dirty and discards back to the loaded one (#1)', () => {
    const { state, emit } = setup();
    // Same key, other collection: a version pointed the saved row to another item
    state.items.value = [{ id: 1, collection: 'text', item: { id: 11 } }, state.items.value[1]];
    expect(state.isBlockDirty('1')).toBe(true);

    state.discardBlock('1');

    expect(state.items.value[0]).toEqual({ id: 1, collection: 'headline', item: { id: 11, title: 'A' } });
    expect(state.isBlockDirty('1')).toBe(false);
    state.emitCurrentState('test');
    expect(emit).toHaveBeenLastCalledWith('input', undefined);
  });

  describe('discarding a block whose saved row a staged value pointed elsewhere', () => {
    const LOADED: BaselineRow[] = [
      { id: 1, collection: 'headline', item: { id: 11, title: 'A' }, sort: 1, itemKey: 11 },
      { id: 2, collection: 'headline', item: { id: 12, title: 'B' }, sort: 2, itemKey: 12 },
    ];

    /** State showing the staged value over the loaded rows, as useM2AData sets it up */
    function stage(value: unknown, canUpdate = true) {
      const emit = vi.fn();
      const canUpdateCollection = () => canUpdate;
      const state = useBlockState({
        emit, relation: ref(relation), isVersion: ref(false), canUpdateCollection, getItemPrimaryKeyField: () => 'id',
      });
      const applied = applyM2AValue(new Map(LOADED.map((row) => [String(row.id), row])), value, {
        relation, canUpdateCollection, getItemPrimaryKeyField: () => 'id',
      });
      state.setBaseline(LOADED, applied, value);
      return { state, emit };
    }

    it.each([
      ['a new item for the row (R5)', { id: 1, collection: 'headline', item: { title: 'neu' } }, true],
      ['an object retarget on a collection the user cannot update', { id: 1, collection: 'headline', item: { id: 22, title: 'X' } }, false],
      ['a scalar retarget', { id: 1, collection: 'headline', item: 22 }, true],
    ])('drops %s with the block\'s changes', (_case, entry, canUpdate) => {
      const { state, emit } = stage({ create: [], update: [entry], delete: [] }, canUpdate);
      expect(state.isBlockDirty('1')).toBe(true);

      state.discardBlock('1');

      expect(state.items.value[0]).toEqual({ id: 1, collection: 'headline', item: { id: 11, title: 'A' } });
      expect(state.changesTarget(state.items.value[0])).toBe(false);
      expect(state.isBlockDirty('1')).toBe(false);
      expect(state.getLinkBaseline('1')).toBeUndefined();
      state.emitCurrentState('test');
      expect(emit).toHaveBeenLastCalledWith('input', undefined);
    });

    it.each([
      ['a new item with the loaded field values (R5)', [{ id: 1, collection: 'headline', item: { title: 'A' } }]],
      ['several entries for the row (R8)', [
        { id: 1, collection: 'headline', item: { id: 11, title: 'A' } },
        { id: 1, collection: 'headline', item: { id: 11, title: 'A' } },
      ]],
      ['another collection without an item key (R9)', [{ id: 1, collection: 'text' }]],
      ['no item (R9)', [{ id: 1, item: null }]],
    ])('marks %s as changed before comparing any field, and drops it on discard (I5)', (_case, update) => {
      const { state, emit } = stage({ create: [], update, delete: [] });
      expect(state.isBlockDirty('1')).toBe(true);
      expect(state.isBlockDirty('2')).toBe(false);

      state.discardBlock('1');

      expect(state.isBlockDirty('1')).toBe(false);
      state.emitCurrentState('test');
      expect(emit).toHaveBeenLastCalledWith('input', undefined);
    });

    it('marks a block whose unreadable item a staged value points to a readable one as changed (I5)', () => {
      const emit = vi.fn();
      const state = useBlockState({
        emit, relation: ref(relation), isVersion: ref(false), canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
      });
      const hidden: BaselineRow[] = [{ id: 2, collection: 'headline', item: null, sort: 1, itemKey: 12 }];
      const applied = applyM2AValue(new Map([['2', hidden[0]]]), { create: [], update: [{ id: 2, item: 22 }], delete: [] }, {
        relation, canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
      });
      // What hydration does with the loaded item
      applied.rows[0].item = { id: 22, title: 'Z' };
      applied.linkBaselines.set('2', { id: 22, title: 'Z' });
      state.setBaseline(hidden, applied);

      expect(state.isBlockDirty('2')).toBe(true);
    });

    describe('which item a block points to once saved (R13)', () => {
      it.each([
        ['another collection without an item key (R9)', [{ id: 1, collection: 'text' }]],
        ['no item (R9)', [{ id: 1, item: null }]],
        ['a collection of null (R9, Codex-5 #2)', [{ id: 1, collection: null }]],
        ['a collection of null next to the loaded item (R9, Codex-5 #2)', [{ id: 1, collection: null, item: { id: 11, title: 'A2' } }]],
        ['a new item (R5)', [{ id: 1, collection: 'headline', item: { title: 'neu' } }]],
        ['several entries, the last to another item (R8)', [
          { id: 1, collection: 'headline', item: { id: 11, title: 'A2' } },
          { id: 1, collection: 'headline', item: 22 },
        ]],
      ])('is unclear for %s until the block is discarded', (_case, update) => {
        const { state } = stage({ create: [], update, delete: [] });
        expect(state.hasClearTarget(state.items.value[0])).toBe(false);
        expect(state.hasClearTarget(state.items.value[1])).toBe(true);

        state.discardBlock('1');

        expect(state.hasClearTarget(state.items.value[0])).toBe(true);
      });

      it('is clear for item edits kept for a collection the user cannot update (same item)', () => {
        const value = { create: [], update: [{ id: 1, collection: 'headline', item: { id: 11, title: 'A2' } }], delete: [] };
        const { state, emit } = stage(value, false);
        expect(state.hasClearTarget(state.items.value[0])).toBe(true);

        // The edits are passed on as staged: this user's edits of the item are never written
        state.items.value[0].item = { id: 11, title: 'typed' };
        state.emitCurrentState('test');
        expect(emit).toHaveBeenLastCalledWith('input', value);
      });

      it('is unclear for a staged retarget whose item could not be loaded, clear once it was', () => {
        const value = { create: [], update: [{ id: 1, collection: 'headline', item: 22 }], delete: [] };
        const unloaded = stage(value);
        expect(unloaded.state.hasClearTarget(unloaded.state.items.value[0])).toBe(true);

        const emit = vi.fn();
        const state = useBlockState({
          emit, relation: ref(relation), isVersion: ref(false), canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
        });
        const applied = applyM2AValue(new Map(LOADED.map((row) => [String(row.id), row])), value, {
          relation, canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
        });
        applied.unloadedTargets = new Set(['1']);
        state.setBaseline(LOADED, applied, value);
        expect(state.hasClearTarget(state.items.value[0])).toBe(false);

        state.discardBlock('1');
        expect(state.hasClearTarget(state.items.value[0])).toBe(true);
      });
    });

    it('re-emits the staged entries of a block the same value removes (G1-2 #7)', () => {
      const update = { id: 1, collection: 'headline', item: { id: 11, title: 'neu' } };
      const { state, emit } = stage({ create: [], update: [update], delete: [1] });
      expect(state.items.value.map((row) => row.id)).toEqual([2]);

      state.items.value[0].item = { id: 12, title: 'B2' };
      state.emitCurrentState('test');

      expect(emit).toHaveBeenLastCalledWith('input', {
        create: [], update: [update, { id: 2, collection: 'headline', item: { id: 12, title: 'B2' } }], delete: [1],
      });
    });

    it('drops the junction fields of its staged entry with the block\'s changes', () => {
      const { state, emit } = stage({
        create: [], update: [{ id: 1, collection: 'headline', item: { title: 'neu' }, hidden_on_mobile: true }], delete: [],
      });

      state.discardBlock('1');
      state.emitCurrentState('test');

      // The block's staged entry is spliced as a whole: the row is as loaded again (G1 redesign)
      expect(emit).toHaveBeenLastCalledWith('input', undefined);
    });

    it('drops the staged item edits kept on a link of a collection the user cannot update (#6)', () => {
      const { state, emit } = stage({ create: [{ collection: 'headline', item: { id: 99, title: 'Draft' } }], update: [], delete: [] }, false);
      const linkId = 'existing_staged_0';
      state.rememberLinkBaseline(linkId, { id: 99, title: 'Original' });
      state.emitCurrentState('test');
      expect(emit).toHaveBeenLastCalledWith('input', { create: [{ collection: 'headline', item: { id: 99, title: 'Draft' } }], update: [], delete: [] });

      state.discardBlock(linkId);

      expect(state.items.value[2].item).toEqual({ id: 99, title: 'Original' });
      expect(state.isBlockDirty(linkId)).toBe(true); // still a new row
      state.emitCurrentState('test');
      expect(emit).toHaveBeenLastCalledWith('input', { create: [{ collection: 'headline', item: 99 }], update: [], delete: [] });
    });
  });

  describe('a staged value is patched like the native interface does it (G1 redesign, R18)', () => {
    type Item = Record<string, unknown>;
    const text = (id: number, item: Item | null, sort: number): BaselineRow =>
      ({ id, collection: 'text', item, sort, itemKey: item ? (item.id as number) : null });
    const T7 = text(7, { id: 11, title: 'Text 11' }, 1);
    const T8 = text(8, { id: 12, title: 'Text 12' }, 2);
    const T9 = text(9, { id: 13, title: 'Text 13' }, 3);
    const editOf9 = { id: 9, collection: 'text', item: { id: 13, title: 'Text 13 edited' } };

    /** State showing the staged value over the loaded rows, as useM2AData sets it up */
    function stage(loaded: BaselineRow[], value: unknown) {
      const emit = vi.fn();
      const changesContext = { relation, canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id' };
      const state = useBlockState({
        emit, relation: ref(relation), isVersion: ref(true), canUpdateCollection: () => true, getItemPrimaryKeyField: () => 'id',
      });
      state.setBaseline(loaded, applyM2AValue(new Map(loaded.map((row) => [String(row.id), row])), value, changesContext), value);
      return { state, emitted: () => emit.mock.calls.at(-1)![1] };
    }
    const shown = (state: ReturnType<typeof useBlockState>, id: unknown) => state.items.value.find((row) => String(row.id) === String(id))!;
    /** What the editor types into a block (BlockActions.updateItem) */
    function type(state: ReturnType<typeof useBlockState>, id: unknown, fields: Item): void {
      state.items.value = state.items.value.map((row) =>
        String(row.id) === String(id) ? { ...row, item: { ...(row.item as Item), ...fields } as never } : row);
      state.emitCurrentState('test');
    }

    it('keeps the staged order of o2m child moves, so the moved child is not removed first (Codex-4 #1)', () => {
      const T8with22 = text(8, { id: 22, title: 'Text 22' }, 2);
      const move8 = { id: 8, collection: 'text', item: { id: 22, children: [{ id: 5 }] } };
      const clear7 = { id: 7, collection: 'text', item: { id: 11, children: [] } };
      const { state, emitted } = stage([T7, T8with22, T9], { create: [], update: [move8, clear7], delete: [] });

      type(state, 9, { title: 'Text 13 edited' });
      expect(emitted().update).toEqual([move8, clear7, editOf9]);

      // An edit of a block with a staged entry goes into that entry, where it is
      type(state, 7, { title: 'Seven' });
      expect(emitted().update).toEqual([move8, { ...clear7, item: { ...clear7.item, title: 'Seven' } }, editOf9]);
    });

    it('writes a fresh edit of a block after the staged entries, so it wins over a staged write of the same item (Codex-4 #4)', () => {
      const shared7 = text(7, { id: 22, title: 'Text 22' }, 1);
      const shared8 = text(8, { id: 22, title: 'Text 22' }, 2);
      const draft8 = { id: 8, collection: 'text', item: { id: 22, title: 'Draft' } };
      const { state, emitted } = stage([shared7, shared8], { create: [], update: [draft8], delete: [] });

      type(state, 7, { title: 'latest' });

      expect(emitted().update).toEqual([draft8, { id: 7, collection: 'text', item: { id: 22, title: 'latest' } }]);
    });

    it('keeps the staged order of nested creates in two blocks (Codex-4 #5)', () => {
      const nested = (title: string) => ({ create: [{ collection: 'manual', item: { slug: 'shared', title } }], update: [], delete: [] });
      const first8 = { id: 8, collection: 'text', item: { id: 12, sections: nested('first') } };
      const last7 = { id: 7, collection: 'text', item: { id: 11, sections: nested('last') } };
      const { state, emitted } = stage([T7, T8, T9], { create: [], update: [first8, last7], delete: [] });

      type(state, 9, { title: 'Text 13 edited' });

      expect(emitted().update).toEqual([first8, last7, editOf9]);
    });

    it('shows and edits blocks whose JSON fields hold an "id", and keeps their staged order (Codex-4 #6)', () => {
      const blue8 = { id: 8, collection: 'text', item: { id: 12, settings: { id: 'banner', color: 'blue' } } };
      const pink7 = { id: 7, collection: 'text', item: { id: 11, settings: { id: 'banner', color: 'pink' } } };
      const { state, emitted } = stage([T7, T8, T9], { create: [], update: [blue8, pink7], delete: [] });

      expect((shown(state, 7).item as Item).settings).toEqual({ id: 'banner', color: 'pink' });
      expect((shown(state, 8).item as Item).settings).toEqual({ id: 'banner', color: 'blue' });
      expect([7, 8].map((id) => state.hasClearTarget(shown(state, id)))).toEqual([true, true]);

      type(state, 9, { title: 'Text 13 edited' });
      expect(emitted().update).toEqual([blue8, pink7, editOf9]);

      type(state, 7, { title: 'Seven' });
      expect(emitted().update).toEqual([blue8, { ...pink7, item: { ...pink7.item, title: 'Seven' } }, editOf9]);
    });

    it('saves a new block shown after a block whose staged entries raise its sort after that block (Codex-4 #8)', () => {
      const created = { collection: 'text', item: { title: 'Neu' } };
      const { state, emitted } = stage([T7], { create: [created], update: [{ id: 7, sort: 100 }, { id: 7, flag: true }], delete: [] });
      const newRowId = String(state.items.value[1].id);
      expect(state.items.value.map((row) => String(row.id))).toEqual(['7', newRowId]);

      type(state, newRowId, { title: 'Neu edited' });

      // Directus creates first (a create without sort gets the highest loaded sort + its position + 1),
      // then applies the updates one after the other; the list loads by sort, then key
      const value = emitted() as { create: Item[]; update: Item[] };
      const sorts = new Map<string, number>([['7', T7.sort as number]]);
      value.create.forEach((entry, index) => sorts.set(`new${index}`, typeof entry.sort === 'number' ? entry.sort : (T7.sort as number) + index + 1));
      for (const entry of value.update) if (typeof entry.sort === 'number') sorts.set(String(entry.id), entry.sort);
      const saved = [...sorts.keys()].sort((left, right) => sorts.get(left)! - sorts.get(right)!);
      expect(saved).toEqual(['7', 'new0']);
      expect(value.create.map((entry) => (entry.item as Item).title)).toEqual(['Neu edited']);
    });

    it('keeps the staged entries of a saved block the editor removes, and removes the block (native remove, R20)', () => {
      const edit7 = { id: 7, collection: 'text', item: { id: 11, title: 'Staged' } };
      const created = { collection: 'text', item: { title: 'Neu' } };
      const { state, emitted } = stage([T7, T8], { create: [created], update: [edit7], delete: [] });
      const newRowId = String(state.items.value.find((row) => !state.getBaselineRow(String(row.id)))!.id);

      state.items.value = state.items.value.filter((row) => String(row.id) !== '7' && String(row.id) !== newRowId);
      state.emitCurrentState('test');

      // A removed staged create is dropped, like native "created" items
      expect(emitted()).toEqual({ create: [], update: [edit7], delete: [7] });
    });

    it('appends the entries of edited blocks in the order of their first edit, like native update() (Codex-5 #1, R26)', () => {
      // Child 5 (stored data) belongs to text 11; the user moves it to text 22 first, then clears text 11
      const with5 = text(7, { id: 11, title: 'Text 11', children: [5] }, 1);
      const text22 = text(8, { id: 22, title: 'Text 22', children: [] }, 2);
      const draft9 = { id: 9, collection: 'text', item: { id: 13, title: 'Draft 9' } };
      const { state, emitted } = stage([with5, text22, T9], { create: [], update: [draft9], delete: [] });

      type(state, 8, { children: [{ id: 5 }] });
      type(state, 7, { children: [] });

      // Display order [7, 8] would apply "clear text 11" first: with one_deselect_action=delete child 5 is deleted
      expect(emitted().update.map((entry: Item) => entry.id)).toEqual([9, 8, 7]);

      // A later edit of a block goes into its entry, where it is
      type(state, 8, { title: 'Text 22 edited' });
      expect(emitted().update).toEqual([
        draft9,
        { id: 8, collection: 'text', item: { id: 22, children: [{ id: 5 }], title: 'Text 22 edited' } },
        { id: 7, collection: 'text', item: { id: 11, children: [] } },
      ]);
    });

    it('creates new blocks in the order they were added and saves them in the order shown (R26)', () => {
      const { state, emitted } = stage([T7, T8], { create: [], update: [{ id: 8, hidden_on_mobile: true }], delete: [] });
      const add = (id: string, title: string) => {
        state.items.value = [...state.items.value, { id, collection: 'text', item: { title } }];
        state.emitCurrentState('addNewItem');
      };
      add('new_a', 'A');
      add('new_b', 'B');
      const [r7, r8, a, b] = state.items.value;
      state.items.value = [r7, r8, b, a];
      state.emitCurrentState('onSort');

      const value = emitted() as { create: Item[] };
      expect(value.create.map((entry) => (entry.item as Item).title)).toEqual(['A', 'B']);
      // Directus creates first (without sort: highest loaded sort + position + 1); the list loads by sort
      const sorts = value.create.map((entry, index) => (typeof entry.sort === 'number' ? entry.sort : 2 + index + 1));
      expect(sorts[1]).toBeLessThan(sorts[0]);
      expect(sorts[1]).toBeGreaterThan(T8.sort as number);
    });

    it('records an operation for every row in display order on a drag, like native sortItems, so a later edit of a row moved earlier keeps that order (R30 #2)', () => {
      const created = { collection: 'text', item: { title: 'Neu' } };
      const { state, emitted } = stage([T7, T8, T9], { create: [created], update: [], delete: [] });
      // Drag: 8 and 9 swap places; 7 keeps its sort value
      const [r7, r8, r9, rNew] = state.items.value;
      state.items.value = [r7, r9, r8, rNew];
      state.recordRowOrder();
      state.emitCurrentState('onSort');
      // Native sortItems writes the sort of every row, 7's unchanged one included (Codex-7 #7)
      expect(emitted().update.map((entry: Item) => entry.id)).toEqual([7, 9, 8]);

      type(state, 7, { title: 'Seven' });

      // Native sortItems called update() for 7, 9, 8 in that order; the edit of 7 goes into its entry
      expect(emitted().update.map((entry: Item) => entry.id)).toEqual([7, 9, 8]);
    });

    it('writes the sorts 1..n on every drag, so dragging a block back saves the order shown again (Codex-6 #8)', () => {
      const { state, emitted } = stage([T7, T8, T9], { create: [], update: [{ id: 7, sort: null }], delete: [] });
      /** The order Directus lists the rows in once the emitted value is saved: by sort, nulls last, ties by key */
      const savedOrder = (): number[] => {
        const sortOf = new Map([T7, T8, T9].map((row) => [Number(row.id), row.sort as number | null]));
        for (const entry of emitted().update as Item[]) if ('sort' in entry) sortOf.set(entry.id as number, entry.sort as number | null);
        return [...sortOf.entries()]
          .sort(([leftId, left], [rightId, right]) =>
            (left ?? Number.POSITIVE_INFINITY) - (right ?? Number.POSITIVE_INFINITY) || leftId - rightId)
          .map(([id]) => id);
      };
      const drag = (order: number[]) => {
        state.items.value = order.map((id) => shown(state, id));
        state.recordRowOrder();
        state.emitCurrentState('onSort');
      };

      drag([8, 7, 9]);
      expect(savedOrder()).toEqual([8, 7, 9]);
      drag([7, 8, 9]);
      expect(savedOrder()).toEqual([7, 8, 9]);
      // A later edit keeps the sorts the drags wrote
      type(state, 9, { title: 'Text 13 edited' });
      expect(savedOrder()).toEqual([7, 8, 9]);
    });

    describe('a drag writes the sort of every block once, like native sortItems (Codex-7 #7)', () => {
      const note7 = { id: 7, note: 'keep' };
      /** A drag in the list (BlockList v-model, then onSort) */
      const drag = (state: ReturnType<typeof useBlockState>, order: number[]) => {
        state.items.value = order.map((id) => shown(state, id));
        state.recordRowOrder();
        state.emitCurrentState('onSort');
      };

      it('writes every block\'s position, also of a block that stays where it is', () => {
        const { state, emitted } = stage([T7, T8, T9], { create: [], update: [note7], delete: [] });

        drag(state, [8, 7, 9]);

        expect(emitted().update).toEqual([{ ...note7, sort: 2 }, { id: 8, sort: 1 }, { id: 9, sort: 3 }]);
      });

      it('keeps the sorts the drag wrote when a block is unassigned afterwards, like native remove()', () => {
        const { state, emitted } = stage([T7, T8, T9], { create: [], update: [note7], delete: [] });
        drag(state, [8, 7, 9]);

        state.items.value = state.items.value.filter((row) => String(row.id) !== '8');
        state.emitCurrentState('unlinkItem');

        expect(emitted()).toEqual({ create: [], update: [{ ...note7, sort: 2 }, { id: 8, sort: 1 }, { id: 9, sort: 3 }], delete: [8] });
      });

      it('counts a drop in place as no drag: no sort is written and no operation recorded (internal review minor 4)', () => {
        const tens = [text(7, T7.item, 10), text(8, T8.item, 20), text(9, T9.item, 30)];
        const { state, emitted } = stage(tens, { create: [], update: [note7], delete: [] });

        drag(state, [7, 8, 9]);
        expect(emitted().update).toEqual([note7]);

        type(state, 9, { title: 'Text 13 edited' });
        type(state, 8, { title: 'Text 12 edited' });
        // Edits after it are appended in the order they were made, not in a drag's display order (R26)
        expect(emitted().update.map((entry: Item) => entry.id)).toEqual([7, 9, 8]);
      });

      it('marks blocks dirty whose emitted sort differs from the loaded one, also after dragging them back (Codex-7 #8)', () => {
        const tens = [text(7, T7.item, 10), text(8, T8.item, 20), text(9, T9.item, 30)];
        const { state, emitted } = stage(tens, { create: [], update: [{ id: 9, note: 'keep' }], delete: [] });

        drag(state, [8, 7, 9]);
        drag(state, [7, 8, 9]);

        expect(emitted().update).toEqual([{ id: 9, note: 'keep', sort: 3 }, { id: 8, sort: 2 }, { id: 7, sort: 1 }]);
        expect(['7', '8', '9'].map((id) => state.isBlockDirty(id))).toEqual([true, true, true]);
      });

      it('marks a block dirty whose item cannot be read when the emit writes another sort for it (Codex-8 #6)', () => {
        const tens = [text(7, T7.item, 10), text(8, null, 20), text(9, T9.item, 30)];
        const { state, emitted } = stage(tens, { create: [], update: [{ id: 7, note: 'keep' }], delete: [] });

        drag(state, [8, 7, 9]);

        expect(emitted().update).toContainEqual({ id: 8, sort: 1 });
        expect(state.isBlockDirty('8')).toBe(true);
      });
    });

    it('deletes removed blocks in the order they were removed, like native remove() (Codex-6 #9, R26)', () => {
      const { state, emitted } = stage([T7, T8, T9], { create: [], update: [editOf9], delete: [] });
      const remove = (id: number) => {
        state.items.value = state.items.value.filter((row) => String(row.id) !== String(id));
        state.emitCurrentState('unlinkItem');
      };

      remove(8);
      remove(7);

      expect(emitted().delete).toEqual([8, 7]);
    });

    it('keeps the deletes the value stages first, then the removed blocks in the order they were removed (R26)', () => {
      const T6 = text(6, { id: 10, title: 'Text 10' }, 0);
      const { state, emitted } = stage([T6, T7, T8, T9], { create: [], update: [editOf9], delete: [6] });

      state.items.value = state.items.value.filter((row) => String(row.id) !== '9');
      state.emitCurrentState('unlinkItem');
      state.items.value = state.items.value.filter((row) => !['7', '8'].includes(String(row.id)));
      state.emitCurrentState('removeDeletedReferences');

      expect(emitted().delete).toEqual([6, 9, 7, 8]);
    });

    it('keeps the current entry of a removed block - its edits included - where it is, and deletes it (Codex-5 #3)', () => {
      const incoming7 = { id: 7, collection: 'text', item: { id: 11, title: 'alt' } };
      const draft9 = { id: 9, collection: 'text', item: { id: 13, title: 'Draft 9' } };
      const { state, emitted } = stage([T7, T8, T9], { create: [], update: [incoming7, draft9], delete: [] });

      type(state, 7, { title: 'neu' });
      state.items.value = state.items.value.filter((row) => String(row.id) !== '7');
      state.emitCurrentState('unlinkItem');

      // Native remove() keeps the update as it is now and pushes the delete
      expect(emitted()).toEqual({ create: [], update: [{ ...incoming7, item: { id: 11, title: 'neu' } }, draft9], delete: [7] });
    });

    it('keeps the edit of a removed block without a staged entry and deletes it (Codex-5 #3)', () => {
      const draft9 = { id: 9, collection: 'text', item: { id: 13, title: 'Draft 9' } };
      const { state, emitted } = stage([T7, T8, T9], { create: [], update: [draft9], delete: [] });

      type(state, 7, { title: 'neu' });
      type(state, 8, { title: 'Text 12 edited' });
      state.items.value = state.items.value.filter((row) => String(row.id) !== '7');
      state.emitCurrentState('unlinkItem');
      type(state, 9, { title: 'Draft 9 edited' });

      expect(emitted()).toEqual({
        create: [],
        update: [
          { ...draft9, item: { id: 13, title: 'Draft 9 edited' } },
          { id: 7, collection: 'text', item: { id: 11, title: 'neu' } },
          { id: 8, collection: 'text', item: { id: 12, title: 'Text 12 edited' } },
        ],
        delete: [7],
      });
    });

    it('marks no block as changed for a staged entry whose only effect is the loaded sort (R24)', () => {
      const { state } = stage([T7, T8], { create: [], update: [{ id: 7, sort: 1 }, { id: 8, sort: 5 }], delete: [] });

      expect(state.isBlockDirty('7')).toBe(false);
      expect(state.isBlockDirty('8')).toBe(true);
    });

    it('marks no block of a full array written by 1.3.x as changed, unless its sort changed (R24)', () => {
      const whole = (base: BaselineRow, sort: number) => ({ id: base.id, collection: base.collection, item: { ...base.item }, sort });
      const unchanged = stage([T7, T8], [whole(T7, 1), whole(T8, 2)]);
      expect(['7', '8'].map((id) => unchanged.state.isBlockDirty(id))).toEqual([false, false]);

      const moved = stage([T7, T8], [whole(T8, 1), whole(T7, 2)]);
      expect(['7', '8'].map((id) => moved.state.isBlockDirty(id))).toEqual([true, true]);
    });

    it('drops the staged entries of a discarded block and keeps the others where they are', () => {
      const move8 = { id: 8, collection: 'text', item: { id: 12, title: 'Draft 8' } };
      const edit7 = { id: 7, collection: 'text', item: { id: 11, title: 'Draft 7' } };
      const hide9 = { id: 9, hidden_on_mobile: true };
      const { state, emitted } = stage([T7, T8, T9], { create: [], update: [move8, edit7, hide9], delete: [] });

      state.discardBlock('8');
      state.emitCurrentState('test');

      expect(shown(state, 8).item).toEqual(T8.item);
      expect(state.isBlockDirty('8')).toBe(false);
      expect(emitted().update).toEqual([edit7, hide9]);
    });
  });
});
