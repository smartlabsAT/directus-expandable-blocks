import { describe, it, expect, vi } from 'vitest';
import {
  buildM2AChanges, SORT_OFFSET, applyM2AValue, legacyArrayToChanges, diffItemFields,
  isEmptyChanges, isPersistedRow, createEmptyChanges, collectAutoFields, withoutEntryAutoFields, withoutVersionStamps,
  uniqueRowId, rowIdsInUse, stageUnloadedLinksAsCreates, keepNewRowIds,
  type AppliedValue, type BaselineRow, type ChangesContext,
} from '@/utils/m2a-changes';
import { createStagedPatch, emitM2AChanges, withoutStagedEntries } from '@/utils/m2a-patch';
import type { M2ARelationConfig } from '@/utils/m2a-relation';
import type { JunctionRecord } from '@/types';

const relation: M2ARelationConfig = {
  junctionCollection: 'pages_blocks', junctionPrimaryKeyField: 'id', foreignKeyField: 'pages_id',
  junctionField: 'item', collectionField: 'collection', sortField: 'sort',
  // The block collections the values below use; any other one is an invalid target (Codex-6 #1)
  allowedCollections: ['headline', 'text', 'image', 'manual'], deselectAction: 'nullify',
};
const ctx = (overrides: Partial<ChangesContext> = {}): ChangesContext => ({
  relation, getItemPrimaryKeyField: () => 'id', canUpdateCollection: () => true, ...overrides,
});
const row = (id: number, item: Record<string, unknown> | null, sort: number, collection = 'headline'): BaselineRow =>
  ({ id, collection, item, sort, itemKey: item ? (item.id as number) : 5000 + id });
const baselineOf = (...rows: BaselineRow[]) => new Map(rows.map((r) => [String(r.id), r]));
const display = (b: BaselineRow) => ({ id: b.id, collection: b.collection, item: b.item ? JSON.parse(JSON.stringify(b.item)) : null });

const A = row(1, { id: 11, title: 'A', translations: [28, 29] }, 1);
const B = row(2, { id: 12, title: 'B' }, 2);
const HIDDEN = row(3, null, 3);

/**
 * A value applied over the loaded rows as useM2AData does it, and what useBlockState emits for the
 * rows shown then: `load` stands for loading the linked items, done before anything is edited
 */
function staged(base: Map<string, BaselineRow>, value: unknown, context = ctx(), load: (applied: AppliedValue) => void = () => {}) {
  const applied = applyM2AValue(base, value, context);
  load(applied);
  let patch = createStagedPatch(applied);
  return {
    applied,
    rows: applied.rows,
    /** The change set for the rows as shown now (or as given) */
    emit: (rows: JunctionRecord[] = applied.rows) =>
      emitM2AChanges(patch, { rows, baseline: base, linkBaselines: applied.linkBaselines, unloadedTargets: applied.unloadedTargets ?? new Set<string>() }, context),
    /** Drops the staged entries of a block (useBlockState.discardBlock also restores its loaded item) */
    discard: (rowId: unknown) => { patch = patch && withoutStagedEntries(patch, String(rowId)); },
  };
}
/** Whether a staged value points a row to a target its block cannot show or edit (R5, R8, R9) */
const keepsTarget = (applied: AppliedValue, rowId: unknown) => applied.origins.get(String(rowId))?.keepsTarget === true;

describe('buildM2AChanges', () => {
  describe('persisted rows are the rows of the baseline', () => {
    const keyed = (id: number | string, itemId: number, sort: number): BaselineRow =>
      ({ id: id as number, collection: 'headline', item: { id: itemId, title: `T${itemId}` }, sort, itemKey: itemId });

    it('does not recreate a persisted row whose key looks temporary', () => {
      const section = keyed('new_section', 11, 1);
      const hero = keyed('hero', 12, 2);
      const current = [display(section), display(hero)];
      (current[1].item as Record<string, unknown>).title = 'Hero edited';
      expect(buildM2AChanges(current, baselineOf(section, hero), ctx())).toEqual({
        create: [], delete: [],
        update: [{ id: 'hero', collection: 'headline', item: { id: 12, title: 'Hero edited' } }],
      });
    });

    it('does not recreate a persisted row with junction key 0', () => {
      const zero = keyed(0, 11, 1);
      const other = keyed(5, 12, 2);
      const current = [display(zero), display(other)];
      (current[1].item as Record<string, unknown>).title = 'edited';
      const changes = buildM2AChanges(current, baselineOf(zero, other), ctx());
      expect(changes.create).toEqual([]);
      expect(changes.delete).toEqual([]);
      expect(changes.update).toEqual([{ id: 5, collection: 'headline', item: { id: 12, title: 'edited' } }]);
    });

    it('counts a numeric row id as persisted against a string baseline key', () => {
      const base = baselineOf(A);
      expect(isPersistedRow({ id: 1, collection: 'headline', item: null }, base)).toBe(true);
      expect(isPersistedRow({ id: 'new_1', collection: 'headline', item: null }, base)).toBe(false);
    });

    it('writes nothing for a row that is neither in the baseline nor has a generated id', () => {
      const changes = buildM2AChanges(
        [display(A), { id: 42, collection: 'headline', item: { id: 99, title: 'Unknown' } }], baselineOf(A), ctx(),
      );
      expect(changes).toEqual({ create: [], update: [], delete: [] });
    });

    it('still creates rows that are not in the baseline', () => {
      const changes = buildM2AChanges(
        [display(A), { id: 'new_1', collection: 'headline', item: { title: 'N' } as never }], baselineOf(A), ctx(),
      );
      expect(changes.create).toHaveLength(1);
      expect(changes.delete).toEqual([]);
    });
  });

  it('emits nothing for an untouched list', () => {
    expect(isEmptyChanges(buildM2AChanges([display(A), display(B)], baselineOf(A, B), ctx()))).toBe(true);
  });

  it('sends only the changed field plus collection and item key (H3)', () => {
    const current = [display(A), display(B)];
    (current[0].item as Record<string, unknown>).title = 'A2';
    expect(buildM2AChanges(current, baselineOf(A, B), ctx())).toEqual({
      create: [], delete: [],
      update: [{ id: 1, collection: 'headline', item: { id: 11, title: 'A2' } }],
    });
  });

  it('never writes rows whose item is unreadable (H1)', () => {
    const changes = buildM2AChanges([display(A), display(HIDDEN), display(B)], baselineOf(A, HIDDEN, B), ctx());
    expect(changes.update).toEqual([]);
    expect(changes.delete).toEqual([]);
  });

  it('never deletes rows that are not in the baseline (H2)', () => {
    // Row 32 was added by another editor after our load: it is neither in rows nor baseline.
    const changes = buildM2AChanges([display(A)], baselineOf(A, B), ctx());
    expect(changes.delete).toEqual([2]);
  });

  it('ignores item edits for collections the user cannot update but keeps the reorder', () => {
    const current = [display(B), display(A)];
    (current[1].item as Record<string, unknown>).title = 'nope';
    expect(buildM2AChanges(current, baselineOf(A, B), ctx({ canUpdateCollection: () => false }))).toEqual({
      create: [], delete: [], update: [{ id: 2, sort: 1 }, { id: 1, sort: 2 }],
    });
  });

  it('keeps sort values when only removing or appending', () => {
    const current = [display(B), { id: 'new_1', collection: 'text', item: { title: 'New' } }];
    expect(buildM2AChanges(current, baselineOf(A, B), ctx())).toEqual({
      create: [{ collection: 'text', item: { title: 'New' } }], update: [], delete: [1],
    });
  });

  it('renumbers when a block is inserted between persisted rows', () => {
    const current = [display(A), { id: 'dup_1', collection: 'headline', item: { title: 'A (Copy)' } }, display(B)];
    expect(buildM2AChanges(current, baselineOf(A, B), ctx())).toEqual({
      create: [{ collection: 'headline', item: { title: 'A (Copy)' }, sort: 2 }],
      update: [{ id: 2, sort: 3 }],
      delete: [],
    });
  });

  it('links an existing item by key and sends edits made to it', () => {
    const linked = { id: 'existing_1', collection: 'text', item: { id: 77, title: 'Shared' } };
    const linkBaselines = new Map([['existing_1', { id: 77, title: 'Shared' }]]);
    expect(buildM2AChanges([linked], baselineOf(), ctx(), linkBaselines).create).toEqual([{ collection: 'text', item: 77 }]);
    linked.item.title = 'Shared v2';
    expect(buildM2AChanges([linked], baselineOf(), ctx(), linkBaselines).create)
      .toEqual([{ collection: 'text', item: { id: 77, title: 'Shared v2' } }]);
  });

  it('drops display-only keys and undefined values from new items', () => {
    const current = [{ id: 'new_1', collection: 'text', item: { title: 'x', $meta: 1, body: undefined } }];
    expect(buildM2AChanges(current, baselineOf(), ctx()).create).toEqual([{ collection: 'text', item: { title: 'x' } }]);
  });
});

describe('applyM2AValue', () => {
  it('shows the baseline for null and for the key array Directus loads', () => {
    for (const value of [null, undefined, [1, 2]]) {
      const applied = applyM2AValue(baselineOf(A, B), value, ctx());
      expect(applied.rows.map((r) => r.id)).toEqual([1, 2]);
      expect(applied.staged).toBeNull();
    }
  });

  it('applies a staged change set from a version or draft (H5)', () => {
    const value = {
      create: [{ collection: 'text', item: { title: 'Draft block' }, sort: 0 }],
      update: [{ id: 2, collection: 'headline', item: { id: 12, title: 'B (draft)' } }],
      delete: [1],
    };
    const { applied, emit } = staged(baselineOf(A, B), value);
    expect(applied.rows.map((r) => [r.collection, (r.item as Record<string, unknown>).title])).toEqual([
      ['text', 'Draft block'], ['headline', 'B (draft)'],
    ]);
    // Re-emitting the untouched state reproduces the staged value exactly - its sort included: it
    // already saves the order shown (native patch, R18)
    expect(emit()).toEqual(value);
  });

  it('ignores the _user/_date stamps Directus 12 adds to a saved draft delta', () => {
    const stamp = { _user: 'u1', _date: '2026-10-27T10:20:12.738Z' };
    const value = {
      create: [{ collection: 'text', item: { title: 'Draft block', ...stamp }, ...stamp }],
      update: [{ id: 2, collection: 'headline', item: { id: 12, title: 'B (draft)', ...stamp }, ...stamp }, { id: 99, sort: 5, ...stamp }],
      delete: [1],
      ...stamp,
    };
    const { applied, emit } = staged(baselineOf(A, B), value);
    // A create without sort is appended
    expect(applied.rows.map((r) => r.item)).toEqual([{ id: 12, title: 'B (draft)' }, { title: 'Draft block' }]);
    // The relation tells which objects are items (R25)
    expect(emit()).toEqual(withoutVersionStamps(value, relation));
  });

  describe('version stamps only where Directus 12 writes them: items along relational paths (R25)', () => {
    const stamp = { _user: 'u1', _date: '2026-10-27T10:20:12.738Z' };
    /** As the relations store tells it: headline.translations is an o2m, headline.author an m2o */
    const getRelatedCollection = (collection: string, field: string): string | null =>
      ({ 'headline.translations': 'headline_translations', 'headline.author': 'authors' })[`${collection}.${field}`] ?? null;

    it('keeps _date and _user inside a JSON field of a staged item: they are application data (Codex-5 #7)', () => {
      const settings = { _date: '2020-05-01', _user: 'designer', color: 'pink' };
      const entry = { id: 2, collection: 'headline', item: { id: 12, title: 'B (draft)', settings } };
      const { applied, emit } = staged(baselineOf(A, B), { create: [], update: [entry], delete: [] }, ctx({ getRelatedCollection }));
      (applied.rows[0].item as Record<string, unknown>).title = 'A2';

      const { update } = emit();

      expect(update[0]).toEqual(entry);
      expect((applied.rows[1].item as Record<string, unknown>).settings).toEqual(settings);
    });

    it('drops them from the change set, its entries, their items and related items, nowhere else', () => {
      const json = { _date: '2020-05-01', blocks: [{ _user: 'designer' }] };
      const value = {
        create: [{ collection: 'text', item: { title: 'Draft block', ...stamp }, ...stamp }],
        update: [{
          id: 2, collection: 'headline', ...stamp,
          item: {
            id: 12, title: 'B (draft)', settings: json, ...stamp,
            author: { id: 5, name: 'Ann', ...stamp },
            translations: { create: [{ title: 'EN', meta: json, ...stamp }], update: [{ id: 3, title: 'DE', ...stamp }], delete: [], ...stamp },
          },
        }],
        delete: [1],
        ...stamp,
      };

      expect(withoutVersionStamps(value, relation, getRelatedCollection)).toEqual({
        create: [{ collection: 'text', item: { title: 'Draft block' } }],
        update: [{
          id: 2, collection: 'headline',
          item: {
            id: 12, title: 'B (draft)', settings: json,
            author: { id: 5, name: 'Ann' },
            translations: { create: [{ title: 'EN', meta: json }], update: [{ id: 3, title: 'DE' }], delete: [] },
          },
        }],
        delete: [1],
      });
    });

    it('drops them from the entries of a legacy full array and their items', () => {
      const value = [{ id: 2, collection: 'headline', item: { id: 12, title: 'B', settings: { _date: 'keep' }, ...stamp }, ...stamp }];

      expect(withoutVersionStamps(value, relation)).toEqual([{ id: 2, collection: 'headline', item: { id: 12, title: 'B', settings: { _date: 'keep' } } }]);
    });
  });

  it('keeps entries for rows it cannot display instead of dropping them', () => {
    const value = { create: [], update: [{ id: 99, sort: 5 }], delete: [98] };
    const { applied, emit } = staged(baselineOf(A), value);
    (applied.rows[0].item as Record<string, unknown>).title = 'A2';
    expect(emit()).toEqual({ ...value, update: [...value.update, { id: 1, collection: 'headline', item: { id: 11, title: 'A2' } }] });
  });

  it('collects created links that need display data', () => {
    const applied = applyM2AValue(baselineOf(), { create: [{ collection: 'text', item: 77 }], update: [], delete: [] }, ctx());
    expect(applied.pendingLinks).toEqual([{ rowId: applied.rows[0].id, collection: 'text', key: 77 }]);
  });

  it('asks the resolver about object and list children only, never about primitives (R30 #4)', () => {
    const resolver = vi.fn((collection: string, field: string) => (collection === 'headline' && field === 'children' ? 'headline' : null));
    const value = [{ id: 1, collection: 'headline', item: { id: 11, title: 'A', count: 3, flag: true, gone: null, children: [{ id: 12, _date: 'x' }] } }];

    const out = withoutVersionStamps(value, relation, resolver);

    expect(out[0].item.children).toEqual([{ id: 12 }]);
    expect(resolver.mock.calls.map(([, field]) => field)).toEqual(['children']);
  });

  describe('row ids of staged rows never equal a saved junction key (C1)', () => {
    const savedAs = (id: string, itemId: number, sort: number): BaselineRow =>
      ({ id: id as never, collection: 'text', item: { id: itemId, title: `Text ${itemId}` }, sort, itemKey: itemId });

    it('creates a staged new item instead of writing it into the saved row with the same key', () => {
      const base = baselineOf(savedAs('new_staged_0', 11, 1));
      const value = { create: [{ collection: 'text', item: { title: 'neu' } }], update: [], delete: [] };

      const { applied, emit } = staged(base, value);
      const out = emit();

      expect(new Set(applied.rows.map((r) => String(r.id))).size).toBe(2);
      expect(out).toEqual({ create: [{ collection: 'text', item: { title: 'neu' } }], update: [], delete: [] });
    });

    it('links a staged existing item instead of writing it into the saved row with the same key', () => {
      const base = baselineOf(savedAs('existing_staged_0', 11, 1), savedAs('existing_staged_0_1', 12, 2));
      const value = { create: [{ collection: 'text', item: 22 }], update: [], delete: [] };

      const { applied, emit } = staged(base, value);
      const out = emit();

      expect(new Set(applied.rows.map((r) => String(r.id))).size).toBe(3);
      expect(applied.pendingLinks.map((link) => link.rowId)).toEqual([applied.rows[2].id]);
      expect(applied.linkBaselines.has('existing_staged_0')).toBe(false);
      expect(out).toEqual({ create: [{ collection: 'text', item: 22 }], update: [], delete: [] });
    });
  });
});

describe('stageUnloadedLinksAsCreates (I8, R10)', () => {
  const saved: BaselineRow = { id: 'new_staged_0' as never, collection: 'text', item: { id: 11, title: 'Text 11' }, sort: 1, itemKey: 11 };
  const value = {
    create: [
      { collection: 'text', item: { id: 'neu', title: 'Draft' }, hidden_on_mobile: true },
      { collection: 'text', item: 77 },
    ],
    update: [],
    delete: [],
  };

  it('stages an unloaded link staged as an object as a new item with an id no row has', () => {
    const base = baselineOf(saved);
    let linkRowId = '';
    const { applied, rows, emit } = staged(base, value, ctx(), (loaded) => {
      linkRowId = String(loaded.rows[1].id);
      stageUnloadedLinksAsCreates(loaded, new Set(), base);
    });

    const ids = applied.rows.map((r) => String(r.id));
    expect(new Set(ids).size).toBe(3);
    expect(ids[1]).toMatch(/^new_staged_/);
    expect(applied.origins.get(ids[1])).toEqual({ create: 0, update: [] });
    // Read-only: what it points to is unclear, and the staged object is emitted as it is (G1-2 #6)
    expect(applied.unloadedTargets).toEqual(new Set([ids[1], ids[2]]));
    expect(applied.linkBaselines.has(linkRowId)).toBe(false);
    expect(ids[2]).toMatch(/^existing_staged_/); // a bare key stays a link, kept as staged (G1-3 #2)
    Object.assign(rows[1].item as Record<string, unknown>, { id: 'other', title: 'typed' });
    Object.assign(rows[2].item as Record<string, unknown>, { title: 'typed' });
    expect(emit()).toEqual(value);
  });

  it('keeps links whose item was loaded', () => {
    const base = baselineOf(saved);
    const applied = applyM2AValue(base, value, ctx());

    stageUnloadedLinksAsCreates(applied, new Set([String(applied.rows[1].id)]), base);

    expect(String(applied.rows[1].id)).toMatch(/^existing_staged_/);
  });
});

describe('uniqueRowId', () => {
  it('keeps a free id and appends the first free suffix to a taken one', () => {
    expect(uniqueRowId('new_1', new Set(['1', '2']))).toBe('new_1');
    expect(uniqueRowId('new_1', new Set(['new_1', 'new_1_1']))).toBe('new_1_2');
  });

  it('counts the keys of the loaded rows and the ids of the shown rows as taken', () => {
    const taken = rowIdsInUse(baselineOf(A), [{ id: 'new_5', collection: 'headline', item: {} as never }]);
    expect(taken).toEqual(new Set(['1', 'new_5']));
  });
});

describe('a staged value pointing a saved block to another item (#1)', () => {
  type Item = Record<string, unknown>;
  const T7 = row(7, { id: 11, title: 'Text 11' }, 1, 'text');
  const T8 = row(8, { id: 12, title: 'Text 12' }, 2, 'text');
  const base = () => baselineOf(T7, T8);
  /** Applies the value, lets the editor change the shown rows and returns the next emit */
  const emitAfter = (value: unknown, edit: (rows: { item: unknown }[]) => void, context = ctx()) => {
    const { rows, emit } = staged(base(), value, context);
    edit(rows);
    return emit();
  };
  const editSecondBlock = (rows: { item: unknown }[]) => { (rows[1].item as Item).title = 'Text 12 edited'; };
  const writesInto = (changes: { update: Record<string, unknown>[] }, itemKey: number) =>
    changes.update.filter((entry) => (entry.item as Item | undefined)?.id === itemKey || entry.item === itemKey);

  it('shows the new item and stages it as a link of the saved junction row', () => {
    const applied = applyM2AValue(base(), { create: [], update: [{ id: 7, collection: 'text', item: { id: 22, title: 'für 22' } }], delete: [] }, ctx());

    expect(applied.rows.map((r) => r.id)).toEqual([7, 8]);
    expect(applied.rows[0].item).toEqual({ id: 22, title: 'für 22' });
    // The staged object is kept as it is should the item not load (G1-2 #5)
    expect(applied.pendingLinks).toEqual([{ rowId: '7', collection: 'text', key: 22, staged: { id: 22, title: 'für 22' } }]);
    expect(applied.linkBaselines.get('7')).toEqual({ id: 22 });
  });

  it('re-emits an object retarget to the new item when another block is edited', () => {
    const out = emitAfter({ create: [], update: [{ id: 7, collection: 'text', item: { id: 22, title: 'für 22' } }], delete: [] }, editSecondBlock);

    expect(out.update).toContainEqual({ id: 7, collection: 'text', item: { id: 22, title: 'für 22' } });
    expect(writesInto(out, 11)).toEqual([]);
  });

  it('re-emits a scalar retarget when another block is edited', () => {
    const value = { create: [], update: [{ id: 7, collection: 'text', item: 22 }], delete: [] };
    const applied = applyM2AValue(base(), value, ctx());
    expect(applied.rows[0].item).toEqual({ id: 22 });
    expect(applied.pendingLinks).toEqual([{ rowId: '7', collection: 'text', key: 22 }]);

    const out = emitAfter(value, editSecondBlock);
    expect(out.update).toContainEqual({ id: 7, collection: 'text', item: 22 });
    expect(writesInto(out, 11)).toEqual([]);
  });

  it('re-emits an untouched retarget exactly as staged', () => {
    for (const item of [22, { id: 22, title: 'für 22' }]) {
      const value = { create: [], update: [{ id: 7, collection: 'text', item }], delete: [] };
      expect(emitAfter(value, () => {})).toEqual(value);
    }
  });

  it('writes edits of the retargeted block into the new item', () => {
    const editFirstBlock = (rows: { item: unknown }[]) => { (rows[0].item as Item).title = 'X'; };

    expect(emitAfter({ create: [], update: [{ id: 7, collection: 'text', item: { id: 22, title: 'für 22' } }], delete: [] }, editFirstBlock).update)
      .toEqual([{ id: 7, collection: 'text', item: { id: 22, title: 'X' } }]);
    expect(emitAfter({ create: [], update: [{ id: 7, collection: 'text', item: 22 }], delete: [] }, editFirstBlock).update)
      .toEqual([{ id: 7, collection: 'text', item: { id: 22, title: 'X' } }]);
  });

  it('diffs a retargeted block against the new item once its data is loaded', () => {
    const loaded = { id: 22, title: 'Text 22', body: 'Body 22' };
    const { rows, emit } = staged(base(), { create: [], update: [{ id: 7, collection: 'text', item: { id: 22, title: 'für 22' } }], delete: [] }, ctx(), (applied) => {
      // What hydration does with the loaded item
      applied.rows[0].item = { ...loaded, ...(applied.rows[0].item as Item) } as never;
      applied.linkBaselines.set('7', loaded);
    });

    expect(emit().update).toEqual([{ id: 7, collection: 'text', item: { id: 22, title: 'für 22' } }]);
    (rows[0].item as Item).body = 'Body edited';
    expect(emit().update).toEqual([{ id: 7, collection: 'text', item: { id: 22, title: 'für 22', body: 'Body edited' } }]);
  });

  it('treats a retarget to another collection as a link of that collection', () => {
    const value = { create: [], update: [{ id: 7, collection: 'headline', item: 11 }], delete: [] };
    const applied = applyM2AValue(base(), value, ctx());

    expect(applied.rows[0]).toMatchObject({ id: 7, collection: 'headline', item: { id: 11 } });
    expect(applied.pendingLinks).toEqual([{ rowId: '7', collection: 'headline', key: 11 }]);
    expect(emitAfter(value, () => {})).toEqual(value);
  });

  it('keeps an update with the loaded item key a normal item edit (also as a string key)', () => {
    for (const id of [11, '11']) {
      const { applied, rows, emit } = staged(base(), { create: [], update: [{ id: 7, collection: 'text', item: { id, title: 'Y' } }], delete: [] });
      expect(applied.pendingLinks).toEqual([]);
      expect(applied.linkBaselines.size).toBe(0);
      expect(keepsTarget(applied, 7)).toBe(false);
      // Passed on with the key as staged (native patch); an edit goes into that entry
      (rows[0].item as Item).body = 'Z';
      expect(emit().update).toEqual([{ id: 7, collection: 'text', item: { id, title: 'Y', body: 'Z' } }]);
    }
  });

  describe('an item object written into a staged entry carries its collection (Codex-5 #5)', () => {
    // Directus rejects an a2o item object without the collection field (INVALID_PAYLOAD, payload.ts);
    // native list-m2a adds it when the editor opens
    it.each([
      ['a bare key', { id: 7, item: 11 }, { id: 7, collection: 'text', item: { id: 11, title: 'neu' } }],
      ['a bare string key', { id: 7, item: '11' }, { id: 7, collection: 'text', item: { id: '11', title: 'neu' } }],
      ['an item object', { id: 7, item: { id: 11, body: 'B' } }, { id: 7, collection: 'text', item: { id: 11, body: 'B', title: 'neu' } }],
    ])('adds it when an edit turns %s without collection into an item object', (_case, entry, patched) => {
      const { applied, rows, emit } = staged(base(), { create: [], update: [entry], delete: [] });
      expect(keepsTarget(applied, 7)).toBe(false);

      (rows[0].item as Item).title = 'neu';

      expect(emit().update).toEqual([patched]);
    });

    it('passes the entry on as staged while nothing is written into it', () => {
      const value = { create: [], update: [{ id: 7, item: 11 }], delete: [] };
      expect(emitAfter(value, editSecondBlock).update)
        .toEqual([{ id: 7, item: 11 }, { id: 8, collection: 'text', item: { id: 12, title: 'Text 12 edited' } }]);
    });
  });

  describe('an edited manual primary key is never a retarget (C2)', () => {
    const slugCtx = () => ctx({ getItemPrimaryKeyField: () => 'slug' });
    const SA: BaselineRow = { id: 7, collection: 'text', item: { slug: 'A', title: 'von A', details: 'alt' }, sort: 1, itemKey: 'A' };
    const SB: BaselineRow = { id: 8, collection: 'text', item: { slug: 'B', title: 'von B', details: 'B' }, sort: 2, itemKey: 'B' };
    const slugBase = () => baselineOf(SA, SB);

    it('writes nothing into the item whose key was typed into a saved block', () => {
      const rows = [display(SA), display(SB)];
      (rows[0].item as Item).slug = 'B';

      const out = buildM2AChanges(rows, slugBase(), slugCtx());

      expect(out).toEqual({ create: [], update: [], delete: [] });
    });

    it('keeps writing the other edits of that block into its loaded item', () => {
      const rows = [display(SA), display(SB)];
      Object.assign(rows[0].item as Item, { slug: 'B', details: 'neu' });

      expect(buildM2AChanges(rows, slugBase(), slugCtx()).update)
        .toEqual([{ id: 7, collection: 'text', item: { slug: 'A', details: 'neu' } }]);
    });

    it('keeps a linked existing item linked by the key it was linked with', () => {
      const linked = { id: 'existing_1', collection: 'text', item: { slug: 'C', title: 'von C' } };
      const linkBaselines = new Map([['existing_1', { slug: 'C', title: 'von C' }]]);
      (linked.item as Item).slug = 'B';

      expect(buildM2AChanges([display(SA), display(SB), linked as never], slugBase(), slugCtx(), linkBaselines).create)
        .toEqual([{ collection: 'text', item: 'C' }]);
    });
  });

  describe('a key typed into a patched staged entry is no retarget and not merged (C2, R24)', () => {
    const slugCtx = () => ctx({ getItemPrimaryKeyField: () => 'slug' });
    const SA: BaselineRow = { id: 7, collection: 'text', item: { slug: 'A', title: 'von A', details: 'alt' }, sort: 1, itemKey: 'A' };
    const SB: BaselineRow = { id: 8, collection: 'text', item: { slug: 'B', title: 'von B' }, sort: 2, itemKey: 'B' };

    it('keeps a staged update entry of a saved block as staged, with the other edits merged', () => {
      const entry = { id: 7, collection: 'text', item: { slug: 'A', details: 'draft' } };
      const { rows, emit } = staged(baselineOf(SA, SB), { create: [], update: [entry], delete: [] }, slugCtx());

      (rows[0].item as Item).slug = 'B';
      expect(emit().update).toEqual([entry]);

      (rows[0].item as Item).title = 'neu';
      expect(emit().update).toEqual([{ ...entry, item: { slug: 'A', details: 'draft', title: 'neu' } }]);
    });

    it('keeps a staged create of a linked item linked by its staged key', () => {
      const entry = { collection: 'text', item: { slug: 'C', title: 'Draft' } };
      const hydrate = (applied: AppliedValue) => {
        const link = applied.pendingLinks[0];
        applied.linkBaselines.set(String(link.rowId), { slug: 'C', title: 'Stored' });
      };
      const { rows, emit } = staged(baselineOf(SA), { create: [entry], update: [], delete: [] }, slugCtx(), hydrate);
      const linkRow = rows.find((candidate) => String(candidate.id).startsWith('existing_'))!;

      (linkRow.item as Item).slug = 'B';
      expect(emit().create).toEqual([entry]);
      expect(emit().update).toEqual([]);

      (linkRow.item as Item).title = 'Edited';
      expect(emit().create).toEqual([{ ...entry, item: { slug: 'C', title: 'Edited' } }]);
    });
  });

  it('re-emits a retarget unchanged for an editor who cannot update the new item', () => {
    const readOnly = ctx({ canUpdateCollection: () => false });
    for (const item of [22, { id: 22, title: 'für 22' }]) {
      const value = { create: [], update: [{ id: 7, collection: 'text', item }], delete: [] };
      expect(emitAfter(value, () => {}, readOnly)).toEqual(value);
    }
  });

  describe('several update entries for one saved block (C3, R8)', () => {
    const twice = {
      create: [],
      update: [
        { id: 7, collection: 'text', item: { id: 22, title: 'für 22' } },
        { id: 7, collection: 'text', item: { id: 11, body: 'für 11' } },
      ],
      delete: [],
    };

    it('re-emits all of them unchanged and in their order when another block is edited', () => {
      const out = emitAfter(twice, editSecondBlock);

      expect(out.update).toEqual([...twice.update, { id: 8, collection: 'text', item: { id: 12, title: 'Text 12 edited' } }]);
    });

    it('re-emits them exactly as staged when nothing is edited', () => {
      expect(emitAfter(twice, () => {})).toEqual(twice);
    });

    it('shows the block as loaded and read-only, and loads no other item for it', () => {
      const applied = applyM2AValue(base(), twice, ctx());

      expect(applied.rows[0]).toMatchObject({ id: 7, collection: 'text', item: { id: 11, title: 'Text 11' } });
      expect(applied.pendingLinks).toEqual([]);
      expect(applied.linkBaselines.size).toBe(0);
      expect(keepsTarget(applied, 7)).toBe(true);
      expect(keepsTarget(applied, 8)).toBe(false);
    });

    it('writes edits of the shown item nowhere', () => {
      expect(emitAfter(twice, (rows) => { (rows[0].item as Item).title = 'X'; })).toEqual(twice);
    });

    it('drops them with the block\'s changes', () => {
      const { rows, emit, discard } = staged(base(), twice);
      discard(7);

      expect(emit(rows)).toEqual(createEmptyChanges());
    });

    it('moves the block with a sort entry of its own after them', () => {
      const { rows, emit } = staged(base(), twice);

      // The staged entries stay first, in their staged order; the new sort entries follow
      expect(emit([rows[1], rows[0]]).update).toEqual([...twice.update, { id: 8, sort: 1 }, { id: 7, sort: 2 }]);
    });

    it('passes on entries that move a block as they are when the order shown is the one they save', () => {
      const moved = { create: [], update: [{ id: 7, sort: 3 }, { id: 7, collection: 'text', item: { id: 11, title: 'X' } }], delete: [] };
      const applied = applyM2AValue(base(), moved, ctx());

      expect(applied.rows.map((r) => r.id)).toEqual([8, 7]);
      expect(emitAfter(moved, () => {})).toEqual(moved);
    });

    it('passes on the sort the entries set as they are when the order shown is the one they save', () => {
      const T9 = row(9, { id: 13, title: 'Text 13' }, 3, 'text');
      const threeRows = () => baselineOf(T7, T8, T9);
      const edit = { id: 7, collection: 'text', item: { id: 11, title: 'X' } };
      const value = { create: [], update: [{ id: 7, sort: 2 }, edit, { id: 8, sort: 5 }], delete: [] };

      const { applied, emit } = staged(threeRows(), value);

      // Row 7 is loaded with sort 1, its entries leave it at 2 - before row 9 (3) and row 8 (5)
      expect(applied.rows.map((r) => r.id)).toEqual([7, 9, 8]);
      expect(emit()).toEqual(value);
    });
  });

  describe('a staged target change without an item key (I4, R9)', () => {
    it.each([
      ['another collection without an item key', { id: 7, collection: 'headline' }],
      ['no item', { id: 7, collection: 'text', item: null }],
      ['no item and no collection', { id: 7, item: null }],
    ])('re-emits %s unchanged when another block is edited', (_case, entry) => {
      const value = { create: [], update: [entry], delete: [] };

      expect(emitAfter(value, editSecondBlock).update)
        .toEqual([entry, { id: 8, collection: 'text', item: { id: 12, title: 'Text 12 edited' } }]);
      expect(emitAfter(value, () => {})).toEqual(value);
    });

    it('shows the block as loaded and read-only, writes its edits nowhere and can drop the change', () => {
      const value = { create: [], update: [{ id: 7, collection: 'headline', hidden_on_mobile: true }], delete: [] };
      const { applied, emit, discard } = staged(base(), value);

      expect(applied.rows[0]).toMatchObject({ id: 7, collection: 'text', item: { id: 11, title: 'Text 11' } });
      expect(keepsTarget(applied, 7)).toBe(true);
      expect(emitAfter(value, (rows) => { (rows[0].item as Item).title = 'X'; })).toEqual(value);

      // Discard splices the block's staged entry as a whole: the row is as loaded again (G1 redesign)
      discard(7);
      expect(emit()).toEqual(createEmptyChanges());
    });

    it('keeps it for a block the user cannot read', () => {
      const hidden = row(9, null, 3, 'text');
      const value = { create: [], update: [{ id: 9, item: null }], delete: [] };

      expect(staged(baselineOf(T7, hidden), value).emit()).toEqual(value);
    });

    describe('a staged create naming a collection that is no collection name (R30 #1, native hasAllowedCollection)', () => {
      it.each([
        ['a null collection', { collection: null, item: { title: 'new' } }],
        ['a numeric collection', { collection: 5, item: 22 }],
      ])('treats %s as an invalid target: read-only, no link to load, re-emitted verbatim', (_case, entry) => {
        const value = { create: [entry], update: [], delete: [] };
        const { applied } = staged(base(), value);

        const created = applied.rows.find((shown) => !base().has(String(shown.id)))!;
        expect(keepsTarget(applied, created.id)).toBe(true);
        expect(applied.pendingLinks).toEqual([]);
        expect(applied.linkBaselines.size).toBe(0);
        const out = emitAfter(value, (rows) => { rows.forEach((shown) => { if (shown.item && typeof shown.item === 'object') (shown.item as Item).title = 'typed'; }); });
        expect(out.create).toEqual([entry]);
      });
    });

    describe('a collection that is no collection name: null or another value (Codex-5 #2)', () => {
      it.each([
        ['a null collection', { id: 7, collection: null }],
        ['a null collection next to the loaded item', { id: 7, collection: null, item: { id: 11, title: 'neu' } }],
        ['a null collection next to another item', { id: 7, collection: null, item: 22 }],
        ['a numeric collection', { id: 7, collection: 5 }],
      ])('treats %s as a target change: shown as loaded, read-only, re-emitted verbatim', (_case, entry) => {
        const value = { create: [], update: [entry], delete: [] };
        const { applied } = staged(base(), value);

        expect(keepsTarget(applied, 7)).toBe(true);
        expect(applied.rows[0]).toEqual({ id: 7, collection: 'text', item: { id: 11, title: 'Text 11' } });
        expect(applied.pendingLinks).toEqual([]);
        // What is typed into the block is never written into text/11: the entry stays as staged
        const out = emitAfter(value, (rows) => { (rows[0].item as Item).title = 'typed'; editSecondBlock(rows); });
        expect(out.update).toEqual([entry, { id: 8, collection: 'text', item: { id: 12, title: 'Text 12 edited' } }]);
      });
    });

    describe('a target outside the collections the relation allows (Codex-6 #1, native hasAllowedCollection)', () => {
      it.each([
        ['another item of it', { id: 7, collection: 'archive', item: 22 }],
        ['an item object of it', { id: 7, collection: 'archive', item: { id: 22, title: 'foreign' } }],
        ['it without an item key', { id: 7, collection: 'archive' }],
      ])('treats %s as an invalid target: shown as loaded, read-only, never loaded, re-emitted verbatim', (_case, entry) => {
        const value = { create: [], update: [entry], delete: [] };
        const { applied } = staged(base(), value);

        expect(keepsTarget(applied, 7)).toBe(true);
        expect(applied.rows[0]).toEqual({ id: 7, collection: 'text', item: { id: 11, title: 'Text 11' } });
        expect(applied.pendingLinks).toEqual([]);
        expect(applied.linkBaselines.size).toBe(0);
        const out = emitAfter(value, (rows) => { (rows[0].item as Item).title = 'typed'; editSecondBlock(rows); });
        expect(out.update).toEqual([entry, { id: 8, collection: 'text', item: { id: 12, title: 'Text 12 edited' } }]);
      });

      it('treats a row loaded from a collection the relation no longer allows like one: its staged entry is never patched', () => {
        const archived = row(7, { id: 11, title: 'Old' }, 1, 'archive');
        const value = { create: [], update: [{ id: 7, item: 22 }], delete: [] };
        const { applied, rows, emit } = staged(baselineOf(archived, T8), value);

        expect(keepsTarget(applied, 7)).toBe(true);
        expect(applied.pendingLinks).toEqual([]);
        (rows[0].item as Item).title = 'typed';
        expect(emit()).toEqual(value);
      });

      it.each([
        ['a link of an item', { collection: 'archive', item: 22 }],
        ['an item object', { collection: 'archive', item: { id: 22, title: 'foreign' } }],
        ['a new item', { collection: 'archive', item: { title: 'new' } }],
      ])('treats a staged create of %s of it as an invalid target: no item shown or loaded, re-emitted verbatim', (_case, entry) => {
        const value = { create: [entry], update: [], delete: [] };
        const { applied } = staged(base(), value);

        const created = applied.rows.find((shown) => !base().has(String(shown.id)))!;
        expect(keepsTarget(applied, created.id)).toBe(true);
        expect(created.item).toBeNull();
        expect(applied.pendingLinks).toEqual([]);
        expect(applied.linkBaselines.size).toBe(0);
        const out = emitAfter(value, (rows) => { rows.forEach((shown) => { if (shown.item && typeof shown.item === 'object') (shown.item as Item).title = 'typed'; }); });
        expect(out.create).toEqual([entry]);
      });
    });
  });

  describe('an item object without a key: a new item for the saved row (R5)', () => {
    const value = { create: [], update: [{ id: 7, collection: 'text', item: { title: 'neu' } }], delete: [] };

    it('shows the staged fields only and keeps the row read-only', () => {
      const applied = applyM2AValue(base(), value, ctx());

      expect(applied.rows[0]).toMatchObject({ id: 7, collection: 'text', item: { title: 'neu' } });
      expect((applied.rows[0].item as Item).id).toBeUndefined();
      expect(applied.pendingLinks).toEqual([]);
      expect(keepsTarget(applied, 7)).toBe(true);
      expect(keepsTarget(applied, 8)).toBe(false);
    });

    it('re-emits the staged entry verbatim when another block is edited', () => {
      const out = emitAfter(value, editSecondBlock);

      expect(out.update).toContainEqual({ id: 7, collection: 'text', item: { title: 'neu' } });
      expect(writesInto(out, 11)).toEqual([]);
    });

    it('re-emits it unchanged with the junction fields it carries, also when the shown item changes', () => {
      const withExtras = { create: [], update: [{ id: 7, collection: 'text', item: { title: 'neu' }, hidden_on_mobile: true }], delete: [] };
      expect(emitAfter(withExtras, () => {})).toEqual(withExtras);
      expect(emitAfter(withExtras, (rows) => { (rows[0].item as Item).title = 'changed'; })).toEqual(withExtras);
    });

    it('drops the whole staged entry with the block\'s changes, its other junction fields included', () => {
      const withExtras = { create: [], update: [{ id: 7, collection: 'text', item: { title: 'neu' }, hidden_on_mobile: true }], delete: [] };
      const { rows, emit, discard } = staged(base(), withExtras);
      rows[0] = display(T7) as never;

      discard(7);

      // The row is as loaded again (G1 redesign: Discard splices the block's staged entries)
      expect(emit()).toEqual(createEmptyChanges());
    });

    it('re-emits it unchanged for a block the user cannot read', () => {
      const hidden = row(9, null, 3, 'text');
      const value = { create: [], update: [{ id: 9, collection: 'text', item: { title: 'neu' } }], delete: [] };
      expect(staged(baselineOf(T7, hidden), value).emit()).toEqual(value);
    });
  });
});

describe('re-emitting a version (M2)', () => {
  /** Change set the interface emits for the displayed state, unchanged by the editor */
  const reEmit = (baseline: Map<string, BaselineRow>, value: unknown) => staged(baseline, value).emit();

  it('re-emits a legacy full array with the meaning it had (sort renumbering aside)', () => {
    // A edited (object), B kept (bare key), 99 not loaded (bare key), a new block, HIDDEN missing
    const legacy = [{ id: 1, collection: 'headline', item: { id: 11, title: 'A2' }, sort: 0 }, 2, 99, { collection: 'text', item: { title: 'New' } }];
    const withoutSort = (changes: ReturnType<typeof createEmptyChanges>) => ({
      create: changes.create.map(({ sort: _sort, ...rest }) => rest),
      // a sort-only update disappears; a bare re-link ({ id }) stays
      update: changes.update.flatMap(({ sort, ...rest }) => (Object.keys(rest).length > 1 || sort === undefined ? [rest] : [])),
      delete: changes.delete,
    });

    expect(withoutSort(reEmit(baselineOf(A, B, HIDDEN), legacy)))
      .toEqual(withoutSort(legacyArrayToChanges(legacy, baselineOf(A, B, HIDDEN), ctx())));
  });

  it('keeps version edits of a block the user cannot read', () => {
    const value = { create: [], update: [{ id: 3, collection: 'headline', item: { id: 5003, title: 'Edited by someone who can read it' } }], delete: [] };
    expect(reEmit(baselineOf(A, HIDDEN, B), value)).toEqual(value);
  });

  it('keeps version edits of a block the user can read but not update', () => {
    const value = { create: [], update: [{ id: 2, collection: 'headline', item: { id: 12, title: 'B by an editor who may update it' } }], delete: [] };
    const readOnly = ctx({ canUpdateCollection: () => false });
    const { applied, emit } = staged(baselineOf(A, B), value, readOnly);

    // Shown in the (read-only) block and emitted again unchanged
    expect((applied.rows[1].item as Record<string, unknown>).title).toBe('B by an editor who may update it');
    expect(emit()).toEqual(value);
  });

  it('keeps junction fields the interface does not edit', () => {
    const value = {
      create: [{ collection: 'text', item: { title: 'Staged' }, hidden_on_mobile: true }],
      update: [{ id: 2, hidden_on_mobile: true }],
      delete: [],
    };
    expect(reEmit(baselineOf(A, B), value)).toEqual(value);
  });

  it('keeps the staged entries of a block once the block is removed, and removes it (native remove, R20)', () => {
    const value = { create: [], update: [{ id: 3, collection: 'headline', item: { id: 5003, title: 'Edited' } }], delete: [] };
    const { rows, emit } = staged(baselineOf(A, HIDDEN, B), value);
    const remaining = rows.filter((displayRow) => displayRow.id !== 3);
    expect(emit(remaining)).toEqual({ create: [], update: value.update, delete: [3] });
  });
});

describe('legacyArrayToChanges', () => {
  it('converts a legacy full array with the semantics the API applied to it', () => {
    const legacy = [2, { id: 1, collection: 'headline', item: { id: 11, title: 'A edited', translations: [28, 29] }, sort: 1 },
      { collection: 'text', item: { title: 'new' }, sort: 2 }];
    expect(legacyArrayToChanges(legacy, baselineOf(A, B), ctx())).toEqual({
      create: [{ collection: 'text', item: { title: 'new' }, sort: 2 }],
      // sort 1 is the loaded sort of A: not staged (R24)
      update: [{ id: 1, collection: 'headline', item: { id: 11, title: 'A edited' } }],
      delete: [],
    });
  });

  it('never treats the junction key 0 as a generated temporary id: an unknown row is updated, not created (G4 fix 2 #9)', () => {
    const out = legacyArrayToChanges([{ id: 0, collection: 'text', item: 123 }], baselineOf(), ctx());

    expect(out.create).toEqual([]);
    expect(out.update).toEqual([{ id: 0, collection: 'text', item: 123 }]);
    // Like the string '0'
    expect(legacyArrayToChanges([{ id: '0', collection: 'text', item: 123 }], baselineOf(), ctx()).create).toEqual([]);
  });

  it('deletes baseline rows the legacy array no longer lists', () => {
    expect(legacyArrayToChanges([{ id: 2, item: 12 }], baselineOf(A, B), ctx()).delete).toEqual([1]);
  });

  it('keeps a saved row pointed to another item as an update of the new item (#1)', () => {
    const T7 = row(7, { id: 11, title: 'Text 11' }, 1, 'text');
    const T8 = row(8, { id: 12, title: 'Text 12' }, 2, 'text');

    const out = legacyArrayToChanges([{ id: 7, collection: 'text', item: { id: 22, title: 't' } }, 8], baselineOf(T7, T8), ctx());
    expect(out.update).toEqual([{ id: 7, collection: 'text', item: { id: 22, title: 't' } }]);
    expect((out.update[0].item as Record<string, unknown>).id).toBe(22);

    expect(legacyArrayToChanges([{ id: 7, item: 22 }, 8], baselineOf(T7, T8), ctx()).update)
      .toEqual([{ id: 7, collection: 'text', item: 22 }]);
  });

  describe('a saved row pointed to another collection (G1-2 #8)', () => {
    const T7 = row(7, { id: 11, title: 'Text 11' }, 1, 'text');
    const T8 = row(8, { id: 12, title: 'Text 12' }, 2, 'text');
    const base = () => baselineOf(T7, T8);

    it.each([
      ['without an item key', { id: 7, collection: 'image' }],
      ['with an item key', { id: 7, collection: 'image', item: 11 }],
    ])('keeps the collection change %s as staged (R9)', (_case, record) => {
      expect(legacyArrayToChanges([record, 8], base(), ctx())).toEqual({ create: [], update: [record], delete: [] });
    });

    it('emits the collection change again when another block is edited', () => {
      const { rows, emit } = staged(base(), [{ id: 7, collection: 'image' }, 8]);
      (rows[1].item as Record<string, unknown>).title = 'Text 12 edited';

      expect(emit().update).toEqual([{ id: 7, collection: 'image' }, { id: 8, collection: 'text', item: { id: 12, title: 'Text 12 edited' } }]);
    });

    it('keeps the junction fields of the collection change that differ from the loaded row (G1-3 #6, R21, R22)', () => {
      // R21/R22: fields equal to the loaded row, auto fields and fields the loaded row lacks are dropped
      const loadedRows = () => baselineOf({ ...T7, junction: { hidden_on_mobile: false, label: 'x', date_updated: 'old' } }, T8);
      const record = { id: 7, collection: 'image', item: 11, hidden_on_mobile: true, label: 'x', date_updated: 'new', unreadable: 1 };
      const autoCtx = () => ctx({ getAutoFields: () => new Set(['date_updated']) });
      const kept = { id: 7, collection: 'image', item: 11, hidden_on_mobile: true };
      expect(legacyArrayToChanges([record, 8], loadedRows(), autoCtx())).toEqual({ create: [], update: [kept], delete: [] });

      const { rows, emit } = staged(loadedRows(), [record, 8], autoCtx());
      (rows[1].item as Record<string, unknown>).title = 'Text 12 edited';
      expect(emit().update).toEqual([kept, { id: 8, collection: 'text', item: { id: 12, title: 'Text 12 edited' } }]);
    });

    it('never applies an explicit item null, whatever the collection (R9-legacy-2)', () => {
      // 1.3.6 wrote the null it showed for an item the user could not read; the row's collection may
      // have changed on main since that draft was written
      expect(legacyArrayToChanges([{ id: 7, collection: 'image', item: null }, 8], base(), ctx()))
        .toEqual({ create: [], update: [], delete: [] });
    });

    const withHidden = () => baselineOf({ ...T7, junction: { hidden: false } }, T8);

    it('keeps the junction fields of a row whose target change is ignored (#7)', () => {
      // The null item is no target change, but the other fields of the row are staged values
      expect(legacyArrayToChanges([{ id: 7, collection: 'image', item: null, hidden: true }, 8], withHidden(), ctx()))
        .toEqual({ create: [], update: [{ id: 7, hidden: true }], delete: [] });
    });

    describe('junction fields are staged only when they differ from the loaded row (R21)', () => {
      const loaded = (junction: Record<string, unknown>): Map<string, BaselineRow> =>
        baselineOf({ ...T7, junction }, T8);
      const autoCtx = () => ctx({ getAutoFields: () => new Set(['date_updated', 'user_updated']) });

      it('stages nothing for a legacy row whose extra fields equal the loaded ones', () => {
        const legacy = [{ id: 7, collection: 'text', item: { id: 11, title: 'Text 11' }, hidden: true, label: 'x', sort: 1 }, 8];
        const { rows, emit } = staged(loaded({ hidden: true, label: 'x' }), legacy);
        expect(legacyArrayToChanges(legacy, loaded({ hidden: true, label: 'x' }), autoCtx()).update).toEqual([]); // the sort is the loaded one (R24)
        expect(rows).toHaveLength(2);
        expect(emit().update.every((entry) => !('hidden' in entry) && !('label' in entry))).toBe(true);
        const noSort = [{ id: 7, collection: 'text', item: { id: 11, title: 'Text 11' }, hidden: true }, 8];
        expect(legacyArrayToChanges(noSort, loaded({ hidden: true }), autoCtx())).toEqual({ create: [], update: [], delete: [] });
      });

      it('never stages an auto field of the junction, changed or not', () => {
        const legacy = [{ id: 7, collection: 'text', item: null, hidden: true, date_updated: '2026-02-02', user_updated: 'u2' }, 8];
        expect(legacyArrayToChanges(legacy, loaded({ hidden: false, date_updated: '2026-01-01' }), autoCtx()).update)
          .toEqual([{ id: 7, hidden: true }]);
      });

      it('never stages a field the loaded junction row lacks, the role cannot read it (R22)', () => {
        const legacy = [{ id: 7, collection: 'text', item: { id: 11, title: 'Text 11' }, secret: 'x' }, 8];
        expect(legacyArrayToChanges(legacy, loaded({ hidden: true }), autoCtx())).toEqual({ create: [], update: [], delete: [] });
        expect(legacyArrayToChanges(legacy, baselineOf(T7, T8), autoCtx())).toEqual({ create: [], update: [], delete: [] });
        expect(legacyArrayToChanges([{ id: 7, collection: 'image', item: null, secret: 'x', hidden: true }, 8], loaded({ hidden: false }), autoCtx()).update)
          .toEqual([{ id: 7, hidden: true }]);
        // Not dirty: the only difference is the unreadable field
        const { rows, emit } = staged(loaded({ hidden: true }), legacy, autoCtx());
        expect(rows).toHaveLength(2);
        expect(emit().update).toEqual([]);
      });

      it('stages an extra field that changed', () => {
        expect(legacyArrayToChanges([{ id: 7, collection: 'image', item: null, hidden: true }, 8], loaded({ hidden: false }), autoCtx()).update)
          .toEqual([{ id: 7, hidden: true }]);
        expect(legacyArrayToChanges([{ id: 7, collection: 'text', item: 22, hidden: true }, 8], loaded({ hidden: false }), autoCtx()).update)
          .toEqual([{ id: 7, collection: 'text', item: 22, hidden: true }]);
      });
    });

    it('keeps the junction fields next to a retarget and next to item edits (#7)', () => {
      expect(legacyArrayToChanges([{ id: 7, collection: 'text', item: 22, hidden: true }, 8], withHidden(), ctx()).update)
        .toEqual([{ id: 7, collection: 'text', item: 22, hidden: true }]);
      expect(legacyArrayToChanges([{ id: 7, collection: 'text', item: { id: 11, title: 'edit' }, hidden: true }, 8], withHidden(), ctx()).update)
        .toEqual([{ id: 7, hidden: true, collection: 'text', item: { id: 11, title: 'edit' } }]);
    });
  });

  it('keeps an item object without a key as a new item for the saved row (R5)', () => {
    const T7 = row(7, { id: 11, title: 'Text 11' }, 1, 'text');
    const T8 = row(8, { id: 12, title: 'Text 12' }, 2, 'text');
    const legacy = [{ id: 7, collection: 'text', item: { title: 'neu' } }, 8];

    const out = legacyArrayToChanges(legacy, baselineOf(T7, T8), ctx());
    expect(out.update).toEqual([{ id: 7, collection: 'text', item: { title: 'neu' } }]);

    // Shown and emitted again the same way
    expect(staged(baselineOf(T7, T8), legacy).emit()).toEqual(out);
  });
});

describe('legacyArrayToChanges over a full array written by 1.3.x (R24)', () => {
  const T1 = row(7, { id: 11, title: 'Text 11' }, 1, 'text');
  const T2 = row(8, { id: 12, title: 'Text 12' }, 2, 'text');
  const whole = (b: BaselineRow, sort: number) => ({ id: b.id, collection: b.collection, item: { ...b.item }, sort });

  it('stages nothing for rows whose sort is the loaded one', () => {
    const legacy = [whole(T1, 1), whole(T2, 2)];
    expect(legacyArrayToChanges(legacy, baselineOf(T1, T2), ctx())).toEqual({ create: [], update: [], delete: [] });
    expect(createStagedPatch(applyM2AValue(baselineOf(T1, T2), legacy, ctx()))).toBeNull();
  });

  it('still stages a changed sort', () => {
    const legacy = [whole(T2, 1), whole(T1, 2)];
    expect(legacyArrayToChanges(legacy, baselineOf(T1, T2), ctx()).update).toEqual([{ id: 8, sort: 1 }, { id: 7, sort: 2 }]);
  });
});

describe('legacyArrayToChanges over an explicit invalid collection (Codex-8 #4)', () => {
  const T7 = row(7, { id: 11, title: 'Text 11' }, 1, 'text');

  it.each([
    ['null', null],
    ['a number', 5],
  ])('keeps %s verbatim as an invalid target instead of replacing it by the loaded collection', (_case, collection) => {
    const entry = { id: 7, collection, item: { id: 22, title: 'Changed' } };

    const out = legacyArrayToChanges([entry], baselineOf(T7), ctx());

    expect(out).toEqual({ create: [], update: [entry], delete: [] });
  });
});

describe('legacyArrayToChanges over blocks the user cannot read', () => {
  const HIDDEN_T7: BaselineRow = { id: 7, collection: 'text', item: null, sort: 1, itemKey: 11 };
  const T8 = row(8, { id: 12, title: 'Text 12' }, 2, 'text');
  const base = () => baselineOf(HIDDEN_T7, T8);
  const reEmitAfterEdit = (legacy: unknown[]) => {
    const { rows, emit } = staged(base(), legacy);
    (rows[1].item as Record<string, unknown>).title = 'Text 12 edited';
    return emit();
  };
  const editOfT8 = { id: 8, collection: 'text', item: { id: 12, title: 'Text 12 edited' } };

  it('keeps edits of an item the user cannot read, as for a change set (I9)', () => {
    const legacy = [{ id: 7, collection: 'text', item: { id: 11, title: 'von A' } }, 8];
    const kept = { id: 7, collection: 'text', item: { id: 11, title: 'von A' } };

    expect(legacyArrayToChanges(legacy, base(), ctx()).update).toEqual([kept]);
    expect(reEmitAfterEdit(legacy).update).toEqual([kept, editOfT8]);
  });

  it('never clears the item of a block an older release wrote with the null it showed for it', () => {
    // Releases before 1.4.0 wrote the whole row of a moved block, also with `item: null` for an item
    // the user could not read: that null is no change of the item
    const legacy = [{ id: 7, collection: 'text', item: null, sort: 1 }, 8];

    // The sort the row was written with is the loaded one: no change, so nothing is staged for it (R24)
    expect(legacyArrayToChanges(legacy, base(), ctx())).toEqual({ create: [], update: [], delete: [] });
    expect(reEmitAfterEdit(legacy).update).toEqual([editOfT8]);
  });
});

describe('diffItemFields', () => {
  it('compares deeply and keeps nested change sets', () => {
    const delta = { create: [{ languages_code: 'de' }], update: [], delete: [] };
    expect(diffItemFields({ id: 1, tags: ['a'], translations: [1] }, { id: 1, tags: ['a'], translations: delta }))
      .toEqual({ translations: delta });
  });
});

describe('fields Directus fills on save', () => {
  it('collects the fields with a user / date created / updated special', () => {
    const fields = [
      { field: 'date_updated', meta: { special: ['date-updated'] } },
      { field: 'modified_by', meta: { special: ['user-updated'] } },
      { field: 'created_on', meta: { special: ['date-created', 'cast-timestamp'] } },
      { field: 'tags', meta: { special: ['cast-json'] } },
      { field: 'title', meta: null },
    ];

    expect(collectAutoFields(fields)).toEqual(new Set(['date_updated', 'modified_by', 'created_on']));
  });

  it('leaves them out of the entries and their items only, using the auto fields of each collection', () => {
    const entryRelation = {
      junctionCollection: 'pages_blocks', junctionPrimaryKeyField: 'id', foreignKeyField: 'pages_id',
      junctionField: 'item', collectionField: 'collection', sortField: 'sort',
      allowedCollections: ['headline'], deselectAction: 'nullify' as const,
    };
    const autoFields = (collection: string) =>
      new Set(collection === 'pages_blocks' ? ['date_updated'] : collection === 'headline' ? ['date_created', 'date_updated'] : []);
    const value = {
      create: [{ collection: 'headline', item: { title: 'New', date_created: 'x', settings: { date_created: 'j' } } }],
      update: [{ id: 1, collection: 'headline', date_updated: 'e', item: { id: 11, title: 'A2', date_updated: 'x', settings: { date_updated: 'j' } } }],
      delete: [2],
    };

    expect(withoutEntryAutoFields(value, entryRelation, autoFields)).toEqual({
      create: [{ collection: 'headline', item: { title: 'New', settings: { date_created: 'j' } } }],
      update: [{ id: 1, collection: 'headline', item: { id: 11, title: 'A2', settings: { date_updated: 'j' } } }],
      delete: [2],
    });
  });

  it('keeps an own "__proto__" key of a JSON value when dropping version stamps (#13)', () => {
    // R25: stamps are dropped from items only, so the key sits in a staged item here
    const value = { create: [{ collection: 'headline', item: JSON.parse('{"__proto__":{"x":1},"a":2,"_user":"u"}') }], update: [], delete: [] };
    const result = withoutVersionStamps(value, relation);
    const item = result.create[0].item as Record<string, unknown>;
    expect(Object.hasOwn(item, '__proto__')).toBe(true);
    expect(JSON.stringify(result)).toContain('"__proto__"');
    expect(Object.getPrototypeOf(item)).toBe(Object.prototype);
    expect(item).not.toHaveProperty('_user');
  });
});

describe('a staged link of an item the user may not update (#6)', () => {
  const stagedLink = { create: [{ collection: 'text', item: { id: 99, title: 'Draft' } }], update: [], delete: [] };
  const hydrate = (applied: AppliedValue) => {
    const link = applied.pendingLinks[0];
    const linkRow = applied.rows.find((entry) => entry.id === link.rowId)!;
    const fetched = { id: 99, title: 'Original' };
    linkRow.item = { ...fetched, ...(linkRow.item as Record<string, unknown>) } as never;
    applied.linkBaselines.set(String(link.rowId), { ...fetched });
  };
  const linkRowOf = (rows: JunctionRecord[]) => rows.find((entry) => String(entry.id).startsWith('existing_'))!;

  it('re-emits the staged item edits when another block is edited', () => {
    const base = baselineOf(A);
    const editorB = ctx({ canUpdateCollection: (collection) => collection !== 'text' });
    const { rows, emit } = staged(base, stagedLink, editorB, hydrate);

    (rows[0].item as Record<string, unknown>).title = 'A by B';
    (linkRowOf(rows).item as Record<string, unknown>).title = 'B cannot write this';
    const out = emit();

    expect(out.create).toEqual([{ collection: 'text', item: { id: 99, title: 'Draft' } }]);
    expect(out.update).toEqual([{ id: 1, collection: 'headline', item: { id: 11, title: 'A by B' } }]);
  });

  it('lets a user who may update the collection edit the staged fields', () => {
    const base = baselineOf(A);
    const { rows, emit } = staged(base, stagedLink, ctx(), hydrate);

    expect(emit().create).toEqual([{ collection: 'text', item: { id: 99, title: 'Draft' } }]);
    (linkRowOf(rows).item as Record<string, unknown>).title = 'Edited';
    expect(emit().create).toEqual([{ collection: 'text', item: { id: 99, title: 'Edited' } }]);
  });

  it('still emits a bare key for a link staged without edits', () => {
    const base = baselineOf(A);
    const editorB = ctx({ canUpdateCollection: () => false });
    const { emit } = staged(base, { create: [{ collection: 'text', item: 99 }], update: [], delete: [] }, editorB, hydrate);
    expect(emit().create).toEqual([{ collection: 'text', item: 99 }]);
  });
});

describe('item edits only where the user may update the item: an update permission with an item filter (#8)', () => {
  const OWN = row(1, { id: 11, title: 'Own' }, 1);
  const FOREIGN = row(2, { id: 12, title: 'Foreign' }, 2);
  /** Partial update access: only item 11 passes the item filter (keys arrive as numbers or strings) */
  const itemRules = ctx({ canUpdateItem: (collection, key) => collection === 'headline' && String(key) === '11' });
  const retitled = (source: BaselineRow, title: string) => ({ ...display(source), item: { ...source.item, title } });

  it('emits no item update for a block whose item the user may not update, while an allowed block still emits its edits', () => {
    const rows = [retitled(OWN, 'Own edited'), retitled(FOREIGN, 'Foreign edited')];
    expect(buildM2AChanges(rows, baselineOf(OWN, FOREIGN), itemRules)).toEqual({
      create: [], delete: [],
      update: [{ id: 1, collection: 'headline', item: { id: 11, title: 'Own edited' } }],
    });
  });

  it('still moves such a block: its sort is a junction field, no item update', () => {
    const rows = [retitled(FOREIGN, 'Foreign edited'), display(OWN)];
    expect(buildM2AChanges(rows, baselineOf(OWN, FOREIGN), itemRules).update).toEqual([
      { id: 2, sort: 1 },
      { id: 1, sort: 2 },
    ]);
  });

  it('links an existing item the user may not update by its key only', () => {
    const linkBaselines = new Map([['existing_1', { id: 12, title: 'Foreign' }], ['existing_2', { id: 11, title: 'Own' }]]);
    const rows = [
      display(OWN),
      { id: 'existing_1', collection: 'headline', item: { id: 12, title: 'Foreign edited' } },
      { id: 'existing_2', collection: 'headline', item: { id: 11, title: 'Own edited' } },
    ];
    expect(buildM2AChanges(rows, baselineOf(OWN), itemRules, linkBaselines).create).toEqual([
      { collection: 'headline', item: 12 },
      { collection: 'headline', item: { id: 11, title: 'Own edited' } },
    ]);
  });

  it('keeps the collection permission as the rule without an item check (access "full" or "none" as before)', () => {
    const rows = [retitled(OWN, 'Own edited'), retitled(FOREIGN, 'Foreign edited')];
    expect(buildM2AChanges(rows, baselineOf(OWN, FOREIGN), ctx()).update).toEqual([
      { id: 1, collection: 'headline', item: { id: 11, title: 'Own edited' } },
      { id: 2, collection: 'headline', item: { id: 12, title: 'Foreign edited' } },
    ]);
    expect(buildM2AChanges(rows, baselineOf(OWN, FOREIGN), ctx({ canUpdateCollection: () => false })).update).toEqual([]);
  });

  it('asks the item check about an item whose key is not known, and writes nothing when it refuses (fail closed)', () => {
    const keyless: BaselineRow = { id: 5, collection: 'headline', item: { title: 'No key' }, sort: 3, itemKey: null };
    const canUpdateItem = vi.fn((_collection: string, key: unknown) => key !== null);
    const rows = [{ id: 5, collection: 'headline', item: { title: 'Edited' } }];

    expect(buildM2AChanges(rows, baselineOf(keyless), ctx({ canUpdateItem })).update).toEqual([]);
    expect(canUpdateItem).toHaveBeenCalledWith('headline', null);
  });

  describe('a saved block a staged value pointed to another item (linkBaselines)', () => {
    /** Row 2 was loaded with item 12; a staged value points it to item 14 */
    const retargeted = { id: 2, collection: 'headline', item: { id: 14, title: 'Other edited' } };
    const linkBaselines = new Map([['2', { id: 14, title: 'Other' }]]);
    const allowing = (...keys: string[]) => ctx({ canUpdateItem: (_collection, key) => keys.includes(String(key)) });

    it('keeps the retarget by key and drops the edits of an item the user may not update', () => {
      const changes = buildM2AChanges([display(OWN), retargeted], baselineOf(OWN, FOREIGN), allowing('11', '12'), linkBaselines);
      expect(changes.update).toEqual([{ id: 2, collection: 'headline', item: 14 }]);
    });

    it('writes the edits of an item the user may update', () => {
      const changes = buildM2AChanges([display(OWN), retargeted], baselineOf(OWN, FOREIGN), allowing('14'), linkBaselines);
      expect(changes.update).toEqual([{ id: 2, collection: 'headline', item: { id: 14, title: 'Other edited' } }]);
    });

    it('keeps the staged entry as staged when the block is patched', () => {
      const hydrate = (applied: AppliedValue) => {
        const linkRow = applied.rows.find((entry) => String(entry.id) === '2')!;
        linkRow.item = { id: 14, title: 'Other' } as never;
        applied.linkBaselines.set('2', { id: 14, title: 'Other' });
      };
      const value = { create: [], update: [{ id: 2, collection: 'headline', item: 14 }], delete: [] };
      const { rows, emit } = staged(baselineOf(OWN, FOREIGN), value, allowing('11', '12'), hydrate);
      (rows[1].item as Record<string, unknown>).title = 'Other edited';

      expect(emit().update).toEqual([{ id: 2, collection: 'headline', item: 14 }]);
    });
  });

  describe('a staged value patched with the edits made since', () => {
    it('never merges edits into the staged entry of an item the user may not update', () => {
      const value = {
        create: [],
        update: [
          { id: 1, collection: 'headline', item: { id: 11, title: 'Staged own' } },
          { id: 2, collection: 'headline', item: { id: 12, title: 'Staged foreign' } },
        ],
        delete: [],
      };
      const { rows, emit } = staged(baselineOf(OWN, FOREIGN), value, itemRules);
      (rows[0].item as Record<string, unknown>).title = 'Own edited';
      (rows[1].item as Record<string, unknown>).title = 'Foreign edited';

      expect(emit().update).toEqual([
        { id: 1, collection: 'headline', item: { id: 11, title: 'Own edited' } },
        { id: 2, collection: 'headline', item: { id: 12, title: 'Staged foreign' } },
      ]);
    });

    it('keeps a staged link of an item the user may not update as staged', () => {
      const value = { create: [{ collection: 'headline', item: 12 }, { collection: 'headline', item: 11 }], update: [], delete: [] };
      const hydrate = (applied: AppliedValue) => {
        for (const link of applied.pendingLinks) {
          const linkRow = applied.rows.find((entry) => entry.id === link.rowId)!;
          const fetched = link.key === 12 ? { id: 12, title: 'Foreign' } : { id: 11, title: 'Own' };
          linkRow.item = { ...fetched } as never;
          applied.linkBaselines.set(String(link.rowId), { ...fetched });
        }
      };
      const { rows, emit } = staged(new Map(), value, itemRules, hydrate);
      for (const linkRow of rows) (linkRow.item as Record<string, unknown>).title = 'Edited';

      expect(emit().create).toEqual([
        { collection: 'headline', item: 12 },
        { collection: 'headline', item: { id: 11, title: 'Edited' } },
      ]);
    });
  });
});

describe('item keys compared with a missing key (G1-2 #9)', () => {
  const NO_TARGET: BaselineRow = { id: 7, collection: 'manual', item: null, sort: 1, itemKey: null };
  const M8: BaselineRow = { id: 8, collection: 'manual', item: { slug: 'acht', title: 'Acht' }, sort: 2, itemKey: 'acht' };
  const slugCtx = () => ctx({ getItemPrimaryKeyField: () => 'slug' });
  const base = () => baselineOf(NO_TARGET, M8);

  it('keeps a staged link to the item with the string key "null" for a block without an item', () => {
    const entry = { id: 7, collection: 'manual', item: 'null' };
    const { rows, emit } = staged(base(), { create: [], update: [entry], delete: [] }, slugCtx());
    (rows[1].item as Record<string, unknown>).title = 'Acht edited';

    const out = emit();

    expect(out.update).toEqual([entry, { id: 8, collection: 'manual', item: { slug: 'acht', title: 'Acht edited' } }]);
  });
});

describe('staged update entries Directus applies one after the other (G1-2 #3, #7, R15)', () => {
  type Item = Record<string, unknown>;
  const T7 = row(7, { id: 11, title: 'Text 11' }, 1, 'text');
  const T8 = row(8, { id: 12, title: 'Text 12' }, 2, 'text');
  const T9 = row(9, { id: 13, title: 'Text 13' }, 3, 'text');
  const base = () => baselineOf(T7, T8, T9);
  /** Applies the value, lets the editor change the shown rows and returns the next emit */
  const emitAfter = (value: unknown, edit: (rows: { id: unknown; item: unknown }[]) => void = () => {}) => {
    const { rows, emit } = staged(base(), value);
    edit(rows);
    return emit();
  };
  const editBlock9 = (rows: { id: unknown; item: unknown }[]) => {
    (rows.find((shown) => shown.id === 9)!.item as Item).title = 'Text 13 edited';
  };
  const editOf9 = { id: 9, collection: 'text', item: { id: 13, title: 'Text 13 edited' } };

  describe('entries of different blocks for the same item (#3)', () => {
    const eins = { id: 7, collection: 'text', item: { id: 22, title: 'eins' } };
    const zwei = { id: 8, collection: 'text', item: { id: 22, title: 'zwei' } };
    const drei = { id: 7, collection: 'text', item: { id: 22, title: 'drei' } };
    const value = { create: [], update: [eins, zwei, drei], delete: [] };

    it('re-emits them in their staged order after an edit of another block', () => {
      expect(emitAfter(value, editBlock9).update).toEqual([eins, zwei, drei, editOf9]);
    });

    it('re-emits them exactly as staged when nothing is edited', () => {
      expect(emitAfter(value)).toEqual(value);
    });

    it('keeps only the block with several entries as loaded and read-only; the other shows its own entry', () => {
      // Native patch: every block shows and edits its own staged entry; R8 stays read-only
      const applied = applyM2AValue(base(), value, ctx());

      expect(applied.rows.map((shown) => shown.item)).toEqual([T7.item, { id: 22, title: 'zwei' }, T9.item]);
      expect([7, 8, 9].map((id) => keepsTarget(applied, id))).toEqual([true, false, false]);
      expect(applied.pendingLinks.map((link) => link.rowId)).toEqual(['8']);
    });

    it('writes an edit of the other block into its own entry, where it is', () => {
      expect(emitAfter(value, (rows) => { (rows[1].item as Item).body = 'Body 8'; }).update)
        .toEqual([eins, { ...zwei, item: { ...zwei.item, body: 'Body 8' } }, drei]);
    });

    it('also keeps a single entry of each block in order', () => {
      const first = { id: 8, collection: 'text', item: { id: 22, title: 'erst' } };
      const second = { id: 7, collection: 'text', item: { id: 22, title: 'dann' } };

      expect(emitAfter({ create: [], update: [first, second], delete: [] }, editBlock9).update).toEqual([first, second, editOf9]);
    });

    it('keeps the order with an entry for a row the list does not show', () => {
      const unshown = { id: 99, collection: 'text', item: { id: 22, title: 'fremd' } };
      const shown = { id: 7, collection: 'text', item: { id: 22, title: 'eigen' } };

      expect(emitAfter({ create: [], update: [unshown, shown], delete: [] }, editBlock9).update).toEqual([unshown, shown, editOf9]);
    });

    it('lets entries that only link the same item stay ordinary links', () => {
      const value7 = { id: 7, collection: 'text', item: 22 };
      const value8 = { id: 8, collection: 'text', item: { id: 22 } };
      const applied = applyM2AValue(base(), { create: [], update: [value7, value8], delete: [] }, ctx());

      expect([7, 8, 9].map((id) => keepsTarget(applied, id))).toEqual([false, false, false]);
      expect(applied.pendingLinks.map((link) => link.rowId)).toEqual(['7', '8']);
    });
  });

  describe('entries of a block the same value removes (#7)', () => {
    const update = { id: 7, collection: 'text', item: { id: 11, title: 'neu' } };

    it('re-emits the entry with the removal after an edit of another block', () => {
      const value = { create: [], update: [update], delete: [7] };
      const applied = applyM2AValue(base(), value, ctx());

      expect(applied.rows.map((shown) => shown.id)).toEqual([8, 9]);
      expect(emitAfter(value, editBlock9)).toEqual({ create: [], update: [update, editOf9], delete: [7] });
    });

    it('re-emits several entries in their order', () => {
      const value = { create: [], update: [update, { id: 7, hidden_on_mobile: true }], delete: [7] };

      expect(emitAfter(value, editBlock9)).toEqual({ create: [], update: [...value.update, editOf9], delete: [7] });
    });

    it('keeps them in the staged order with entries of shown blocks for the same item', () => {
      const removed = { id: 7, collection: 'text', item: { id: 22, title: 'zuerst' } };
      const shown = { id: 8, collection: 'text', item: { id: 22, title: 'danach' } };
      const value = { create: [], update: [removed, shown], delete: [7] };

      expect(emitAfter(value, editBlock9)).toEqual({ create: [], update: [removed, shown, editOf9], delete: [7] });
    });
  });
});

describe('staged entries of several blocks touching the same item (G1-3 #3, #4, #5, (b), native patch)', () => {
  type Item = Record<string, unknown>;
  const T7 = row(7, { id: 11, title: 'Text 11' }, 1, 'text');
  const T8 = row(8, { id: 12, title: 'Text 12' }, 2, 'text');
  const T9 = row(9, { id: 13, title: 'Text 13' }, 3, 'text');
  const base = () => baselineOf(T7, T8, T9);
  /** Applies the value, lets the editor change the shown rows and returns the next emit */
  const emitAfter = (value: unknown, edit: (rows: { id: unknown; item: unknown }[]) => void = () => {}, context = ctx()) => {
    const { rows, emit } = staged(base(), value, context);
    edit(rows);
    return emit();
  };
  const shown = (rows: { id: unknown; item: unknown }[], id: unknown) => rows.find((candidate) => candidate.id === id)!;
  const editBlock = (id: unknown, title: string) => (rows: { id: unknown; item: unknown }[]) => {
    (shown(rows, id).item as Item).title = title;
  };
  const editOf9 = { id: 9, collection: 'text', item: { id: 13, title: 'Text 13 edited' } };
  const keptRows = (value: unknown) => {
    const applied = applyM2AValue(base(), value, ctx());
    return applied.rows.filter((candidate) => keepsTarget(applied, candidate.id)).map((candidate) => candidate.id);
  };

  describe('a scalar retarget and an edit of its new item (#3)', () => {
    const retarget7 = { id: 7, collection: 'text', item: 22 };
    const draft8 = { id: 8, collection: 'text', item: { id: 22, title: 'Draft' } };
    const value = { create: [], update: [retarget7, draft8], delete: [] };

    it('lets both blocks show and edit their own entry', () => {
      const applied = applyM2AValue(base(), value, ctx());

      expect(keptRows(value)).toEqual([]);
      expect(applied.pendingLinks.map((link) => link.rowId)).toEqual(['7', '8']);
    });

    it('writes what is typed into the retargeted block into its own entry, where it is', () => {
      // Native patch: the entry stays before the draft, which Directus applies after it
      expect(emitAfter(value, editBlock(7, 'latest'))).toEqual({ ...value, update: [{ ...retarget7, item: { id: 22, title: 'latest' } }, draft8] });
      expect(emitAfter(value, editBlock(9, 'Text 13 edited')).update).toEqual([retarget7, draft8, editOf9]);
    });
  });

  describe('two blocks writing into the same nested item (#4)', () => {
    const first8 = { id: 8, collection: 'text', item: { id: 12, author: { id: 5, name: 'first' } } };
    const second7 = { id: 7, collection: 'text', item: { id: 11, author: { id: 5, name: 'second' } } };
    const value = { create: [], update: [first8, second7], delete: [] };

    it('re-emits them in their staged order and lets both be edited', () => {
      // Shown in the loaded order 7, 8: an emit in that order would leave "first"
      expect(keptRows(value)).toEqual([]);
      expect(emitAfter(value, editBlock(9, 'Text 13 edited')).update).toEqual([first8, second7, editOf9]);
      expect(emitAfter(value, editBlock(7, 'Seven')).update).toEqual([first8, { ...second7, item: { ...second7.item, title: 'Seven' } }]);
    });
  });

  describe('two created links writing into the same item (#5)', () => {
    const first = { collection: 'text', item: { id: 22, title: 'first' }, sort: 2 };
    const second = { collection: 'text', item: { id: 22, title: 'second' }, sort: 1 };
    const value = { create: [first, second], update: [], delete: [] };
    const withoutSort = ({ sort: _sort, ...entry }: Record<string, unknown>) => entry;

    it('creates them in their staged order, so the item ends up with the last one', () => {
      const out = emitAfter(value, editBlock(9, 'Text 13 edited'));

      expect(out.create.map(withoutSort)).toEqual([first, second].map(withoutSort));
    });

    it('lets both be edited, each edit going into its own entry, where it is', () => {
      const applied = applyM2AValue(base(), value, ctx());
      const created = applied.rows.filter((candidate) => !base().has(String(candidate.id)));

      expect(created.map((candidate) => keepsTarget(applied, candidate.id))).toEqual([false, false]);
      expect(emitAfter(value, (rows) => { for (const candidate of created) editBlock(candidate.id, 'mine')(rows); }).create.map(withoutSort))
        .toEqual([first, second].map((entry) => withoutSort({ ...entry, item: { id: 22, title: 'mine' } })));
    });

    it('saves them in the order they are shown, although they are created in another one', () => {
      const { applied, emit } = staged(baselineOf(), value);
      // Shown by their staged sort: "second" first
      expect(applied.rows.map((candidate) => (candidate.item as Item).title)).toEqual(['second', 'first']);

      const out = emit();

      expect(out.create.map((entry) => (entry.item as Item).title)).toEqual(['first', 'second']);
      // Directus numbers creates without a sort in the order it creates them: the sorts keep the shown order
      const savedOrder = [...out.create].sort((left, right) => (left.sort as number) - (right.sort as number));
      expect(savedOrder.map((entry) => (entry.item as Item).title)).toEqual(['second', 'first']);
    });

    it('lets a discarded block link its item again like any other link', () => {
      const { rows, emit, discard } = staged(baselineOf(), value);
      const firstRow = rows.find((candidate) => (candidate.item as Item).title === 'first')!;
      firstRow.item = { id: 22 } as never; // useBlockState.discardBlock: back to the item as linked
      discard(firstRow.id);

      expect(emit().create.map(withoutSort)).toEqual([withoutSort(second), { collection: 'text', item: 22 }]);
    });
  });

  describe('a created link and another block\'s edit of the same item ((b))', () => {
    const link = { collection: 'text', item: 22 };
    const draft8 = { id: 8, collection: 'text', item: { id: 22, title: 'Draft' } };
    const value = { create: [link], update: [draft8], delete: [] };

    it('writes the edits of both blocks into their own entries, where they are (native patch)', () => {
      const applied = applyM2AValue(base(), value, ctx());
      const created = applied.rows.find((candidate) => !base().has(String(candidate.id)))!;

      expect(keptRows(value)).toEqual([]);
      expect(emitAfter(value, (rows) => { editBlock(created.id, 'mine')(rows); editBlock(8, 'also mine')(rows); })).toEqual({
        create: [{ ...link, item: { id: 22, title: 'mine' } }],
        update: [{ ...draft8, item: { id: 22, title: 'also mine' } }],
        delete: [],
      });
    });
  });
});

describe('moving a block whose kept entries set its sort (G1-2 #4)', () => {
  const T7 = row(7, { id: 11, title: 'Text 11' }, 1, 'text');
  const T8 = row(8, { id: 12, title: 'Text 12' }, 2, 'text');
  const base = () => baselineOf(T7, T8);
  const value = { create: [], update: [{ id: 7, sort: 3 }, { id: 7, hidden_on_mobile: true }], delete: [] };
  /** Order the rows load in once the update entries are saved: by sort, then key (as the API sorts) */
  const savedOrder = (update: Record<string, unknown>[]) => {
    const sorts = new Map([...base().values()].map((saved) => [saved.id, saved.sort as number]));
    for (const entry of update) if (typeof entry.sort === 'number') sorts.set(entry.id as number, entry.sort);
    return [...sorts.keys()].sort((left, right) => sorts.get(left)! - sorts.get(right)! || left - right);
  };

  it('shows the block where its entries put it and saves it there', () => {
    const { applied, emit } = staged(base(), value);

    const { update } = emit();

    expect(applied.rows.map((shown) => shown.id)).toEqual([8, 7]);
    expect(update.slice(0, 2)).toEqual(value.update);
    expect(savedOrder(update)).toEqual([8, 7]);
  });

  it('emits sort values that save the order it was dragged back to', () => {
    const { rows, emit } = staged(base(), value);
    const draggedBack = [rows[1], rows[0]];

    const { update } = emit(draggedBack);

    expect(update.slice(0, 2)).toEqual(value.update);
    expect(savedOrder(update)).toEqual([7, 8]);
  });

  it('saves a discarded block where it stays shown', () => {
    const { rows, emit, discard } = staged(base(), value);
    // useBlockState.discardBlock keeps the block where it is shown and drops its staged entries
    discard(7);

    const { update } = emit();

    expect(rows.map((shown) => shown.id)).toEqual([8, 7]);
    expect(update.filter((entry) => entry.hidden_on_mobile !== undefined)).toEqual([]);
    expect(savedOrder(update)).toEqual([8, 7]);
  });
});

describe('kept entries that give two blocks the same sort (G1-3 #7)', () => {
  // Loaded in the API's order: by sort, then key
  const T20 = row(20, { id: 120, title: 'Text 120' }, 1, 'text');
  const T10 = row(10, { id: 110, title: 'Text 110' }, 2, 'text');
  const base = () => baselineOf(T20, T10);
  const value = { create: [], update: [{ id: 20, sort: 2 }, { id: 20, flag: true }], delete: [] };
  /** Order the rows load in once the update entries are saved: by sort, then key (as the API sorts) */
  const savedOrder = (update: Record<string, unknown>[]) => {
    const sorts = new Map([...base().values()].map((saved) => [saved.id as number, saved.sort as number]));
    for (const entry of update) if (typeof entry.sort === 'number') sorts.set(entry.id as number, entry.sort);
    return [...sorts.keys()].sort((left, right) => sorts.get(left)! - sorts.get(right)! || left - right);
  };

  it('keeps the tied staged sort while nothing is moved; the API orders the tie, as natively (Codex-5 #8)', () => {
    const { applied, emit } = staged(base(), value);
    expect(applied.rows.map((shown) => shown.id)).toEqual([20, 10]);

    // Changed with ruling Codex-5 #8: an operation that moves nothing never changes a staged sort
    // (was: a sort entry for block 20 saving the order shown)
    expect(emit().update).toEqual(value.update);
  });

  it('saves the order the blocks are dragged to', () => {
    const { rows, emit } = staged(base(), value);

    const { update } = emit([rows[1], rows[0]]);

    expect(savedOrder(update)).toEqual([10, 20]);
  });

  it('keeps saved blocks with equal loaded sort values as they are', () => {
    const tied = baselineOf(row(20, { id: 120, title: 'Text 120' }, 1, 'text'), row(10, { id: 110, title: 'Text 110' }, 1, 'text'));

    expect(staged(tied, { create: [], update: [{ id: 10, hidden_on_mobile: true }], delete: [] }).emit().update)
      .toEqual([{ id: 10, hidden_on_mobile: true }]);
  });
});

describe('sort values of a staged value that tie between saved blocks', () => {
  it('keeps a staged sort that ties with a saved block while nothing is moved (Codex-5 #8)', () => {
    const base = baselineOf(row(1, { id: 11, title: 'T1' }, 1, 'text'), row(2, { id: 12, title: 'T2' }, 2, 'text'), row(3, { id: 13, title: 'T3' }, 3, 'text'));
    // The create ties with block 2: the API orders the two by key, as with the native interface
    const value = { create: [{ collection: 'text', item: { title: 'New' }, sort: 2 }], update: [], delete: [] };
    const { rows, emit } = staged(base, value);
    expect(rows.map((shown) => shown.id)).toEqual([1, 2, 'new_staged_0', 3]);

    (rows[0].item as Record<string, unknown>).title = 'T1 edited';

    // Changed with ruling Codex-5 #8: an edit that moves nothing never changes a staged sort (was: the
    // create renumbered to 3 and block 3 to 4)
    expect(emit()).toEqual({
      create: [{ collection: 'text', item: { title: 'New' }, sort: 2 }],
      update: [{ id: 1, collection: 'text', item: { id: 11, title: 'T1 edited' } }],
      delete: [],
    });
  });

  it('renumbers all blocks when a new block follows blocks without sort and no staged sort changes', () => {
    const base = baselineOf(row(1, { id: 11, title: 'T1' }, null as never, 'text'), row(2, { id: 12, title: 'T2' }, null as never, 'text'));
    const { rows, emit } = staged(base, { create: [], update: [{ id: 2, hidden_on_mobile: true }], delete: [] });
    const added = { id: 'new_1', collection: 'text', item: { title: 'New' } } as never;

    // Without sort values the API would save the new block (sort 1) before both
    expect(emit([...rows, added])).toEqual({
      create: [{ collection: 'text', item: { title: 'New' }, sort: 3 }],
      update: [{ id: 2, hidden_on_mobile: true, sort: 2 }, { id: 1, sort: 1 }],
      delete: [],
    });
  });
});

describe('staged sort values follow the native interface (Codex-5 #8)', () => {
  const T7 = row(7, { id: 11, title: 'T7' }, 1, 'text');
  const T8 = row(8, { id: 12, title: 'T8' }, 2, 'text');
  const T9 = row(9, { id: 13, title: 'T9' }, 3, 'text');
  const sortsOf = (update: Record<string, unknown>[]) =>
    Object.fromEntries(update.filter((entry) => 'sort' in entry).map((entry) => [entry.id, entry.sort]));

  it('counts an explicit null as the staged sort: a drag writes 1..n like native sortItems', () => {
    const { rows, emit } = staged(baselineOf(T7, T8, T9), { create: [], update: [{ id: 7, sort: null }], delete: [] });
    const [r7, r8, r9] = rows;

    const { update } = emit([r7, r9, r8]);

    // Not [null, 2, 3]: the API lists a null sort last, which would save [9, 8, 7]
    expect(sortsOf(update)).toEqual({ 7: 1, 9: 2, 8: 3 });
  });

  it('never changes a staged sort of another block on an edit that moves nothing', () => {
    const value = { create: [], update: [{ id: 7, sort: 2 }], delete: [] };
    const { rows, emit } = staged(baselineOf(T7, T8, T9), value);

    (rows[2].item as Record<string, unknown>).title = 'T9 edited';

    expect(emit().update).toEqual([{ id: 7, sort: 2 }, { id: 9, collection: 'text', item: { id: 13, title: 'T9 edited' } }]);
  });
});

describe('sort values below the first position (R24)', () => {
  it('never writes a sort below the first position for blocks tied before a saved block', () => {
    // Blocks 1 and 2 tie at sort 1; the staged moves give both the sort 2 of block 3, so all three tie
    const base = baselineOf(row(1, { id: 11, title: 'T1' }, 1, 'text'), row(2, { id: 12, title: 'T2' }, 1, 'text'), row(3, { id: 13, title: 'T3' }, 2, 'text'));
    const { rows, emit } = staged(base, { create: [], update: [{ id: 1, sort: 2 }, { id: 2, sort: 2 }], delete: [] });
    expect(rows.map((shown) => shown.id)).toEqual([1, 2, 3]);

    (rows[2].item as Record<string, unknown>).title = 'edited';
    const out = emit();

    const sorts = out.update.map((entry) => entry.sort).filter((sort) => sort !== undefined) as number[];
    expect(sorts.length).toBeGreaterThan(0);
    expect(sorts.every((sort) => sort >= SORT_OFFSET)).toBe(true);
  });
});

describe('ordinary blocks with the G1-2 changes (regression)', () => {
  it('patches a staged value: staged entries where they are, the edits of other blocks after them (R19)', () => {
    const C = row(4, { id: 14, title: 'C' }, 3);
    const base = baselineOf(A, B, C);
    const value = {
      create: [{ collection: 'text', item: { title: 'N' } }],
      update: [{ id: 2, collection: 'headline', item: { id: 12, title: 'B2' } }, { id: 99, sort: 5 }, { id: 4, hidden_on_mobile: true }],
      delete: [98],
    };
    const { rows, emit } = staged(base, value);
    const [a, b, c, created] = rows;
    (a.item as Record<string, unknown>).title = 'A2';

    const out = emit([b, a, created, c]);

    // Every entry as before the G1 redesign (5338b69); only their order follows the native patch
    // (R19): the staged entries keep their place, A's new entry follows them. The entries touch
    // different blocks and items, so the saved result is the same.
    expect(out).toEqual({
      create: [{ collection: 'text', item: { title: 'N' }, sort: 3 }],
      update: [
        { id: 2, sort: 1, collection: 'headline', item: { id: 12, title: 'B2' } },
        { id: 99, sort: 5 },
        { id: 4, hidden_on_mobile: true, sort: 4 },
        { id: 1, sort: 2, collection: 'headline', item: { id: 11, title: 'A2' } },
      ],
      delete: [98],
    });
  });

  it('emits for the same steps without a staged value exactly what it emitted before (51fac90)', () => {
    const C = row(4, { id: 14, title: 'C' }, 3);
    const base = baselineOf(A, B, C);

    for (const value of [undefined, null, [1, 2, 4]]) {
      const { rows, emit } = staged(base, value);
      const [a, b, c] = rows;
      (a.item as Record<string, unknown>).title = 'A2';
      const created = { id: 'new_1', collection: 'text', item: { title: 'N' } } as never;

      // Captured from 51fac90's buildM2AChanges for these steps
      expect(emit([b, a, created, c])).toEqual({
        create: [{ collection: 'text', item: { title: 'N' }, sort: 3 }],
        update: [
          { id: 2, sort: 1 },
          { id: 1, sort: 2, collection: 'headline', item: { id: 11, title: 'A2' } },
          { id: 4, sort: 4 },
        ],
        delete: [],
      });
    }
  });
});

describe('keepNewRowIds (G3 fix 2 #9)', () => {
  const base = baselineOf(A, B);
  const createOf = (title: string) => ({ collection: 'headline', item: { title } });
  const applyCreates = (...titles: string[]) =>
    applyM2AValue(base, { create: titles.map(createOf), update: [], delete: [] }, ctx());

  it('gives the rows of an identical value the ids of the new rows shown, and re-keys what belongs to them', () => {
    const shown = [display(A), display(B), { id: 'new_1', collection: 'headline', item: { title: 'One' } }, { id: 'new_2', collection: 'headline', item: { title: 'Two' } }];
    const applied = applyCreates('One', 'Two');
    const originsBefore = [...applied.origins.values()];

    keepNewRowIds(applied, shown, base);

    expect(applied.rows.map((r) => r.id)).toEqual([1, 2, 'new_1', 'new_2']);
    expect([...applied.origins.keys()]).toEqual(['new_1', 'new_2']);
    expect([...applied.origins.values()]).toEqual(originsBefore);
  });

  it('keeps the generated id of a row whose item differs from every new row shown', () => {
    const shown = [display(A), display(B), { id: 'new_1', collection: 'headline', item: { title: 'One' } }];
    const applied = applyCreates('Changed');

    keepNewRowIds(applied, shown, base);

    expect(applied.rows.map((r) => r.id)).toEqual([1, 2, 'new_staged_0']);
  });

  it('never gives a new item the id of a link, nor a shown id to two rows', () => {
    const shown = [display(A), display(B), { id: 'existing_9', collection: 'headline', item: { title: 'One' } }, { id: 'new_1', collection: 'headline', item: { title: 'Two' } }];
    const applied = applyCreates('One', 'Two', 'Two');

    keepNewRowIds(applied, shown, base);

    expect(applied.rows.map((r) => r.id)).toEqual([1, 2, 'new_staged_0', 'new_1', 'new_staged_2']);
  });
});
