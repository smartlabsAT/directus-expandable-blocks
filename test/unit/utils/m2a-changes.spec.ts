import { describe, it, expect } from 'vitest';
import {
  buildM2AChanges, applyM2AValue, legacyArrayToChanges, diffItemFields,
  isEmptyChanges, mergeChanges, createEmptyChanges, collectAutoFields, withoutAutoFields,
  type BaselineRow, type ChangesContext,
} from '@/utils/m2a-changes';
import type { M2ARelationConfig } from '@/utils/m2a-relation';

const relation: M2ARelationConfig = {
  junctionCollection: 'pages_blocks', junctionPrimaryKeyField: 'id', foreignKeyField: 'pages_id',
  junctionField: 'item', collectionField: 'collection', sortField: 'sort',
  allowedCollections: ['headline', 'text'], deselectAction: 'nullify',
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

describe('buildM2AChanges', () => {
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
      expect(isEmptyChanges(applied.passthrough)).toBe(true);
    }
  });

  it('applies a staged change set from a version or draft (H5)', () => {
    const value = {
      create: [{ collection: 'text', item: { title: 'Draft block' }, sort: 0 }],
      update: [{ id: 2, collection: 'headline', item: { id: 12, title: 'B (draft)' } }],
      delete: [1],
    };
    const applied = applyM2AValue(baselineOf(A, B), value, ctx());
    expect(applied.rows.map((r) => [r.collection, (r.item as Record<string, unknown>).title])).toEqual([
      ['text', 'Draft block'], ['headline', 'B (draft)'],
    ]);
    // Re-emitting the untouched state reproduces the staged value exactly
    expect(mergeChanges(buildM2AChanges(applied.rows, baselineOf(A, B), ctx(), applied.linkBaselines), applied.passthrough, 'id'))
      .toEqual({ create: [{ collection: 'text', item: { title: 'Draft block' }, sort: 1 }], update: value.update, delete: [1] });
  });

  it('ignores the _user/_date stamps Directus 12 adds to a saved draft delta', () => {
    const stamp = { _user: 'u1', _date: '2026-10-27T10:20:12.738Z' };
    const value = {
      create: [{ collection: 'text', item: { title: 'Draft block', ...stamp }, ...stamp }],
      update: [{ id: 2, collection: 'headline', item: { id: 12, title: 'B (draft)', ...stamp }, ...stamp }, { id: 99, sort: 5, ...stamp }],
      delete: [1],
      ...stamp,
    };
    const applied = applyM2AValue(baselineOf(A, B), value, ctx());
    // A create without sort is appended
    expect(applied.rows.map((r) => r.item)).toEqual([{ id: 12, title: 'B (draft)' }, { title: 'Draft block' }]);
    expect(applied.passthrough.update).toEqual([{ id: 99, sort: 5 }]);
  });

  it('keeps entries for rows it cannot display instead of dropping them', () => {
    const value = { create: [], update: [{ id: 99, sort: 5 }], delete: [98] };
    const applied = applyM2AValue(baselineOf(A), value, ctx());
    expect(applied.passthrough).toEqual({ create: [], update: [{ id: 99, sort: 5 }], delete: [98] });
  });

  it('collects created links that need display data', () => {
    const applied = applyM2AValue(baselineOf(), { create: [{ collection: 'text', item: 77 }], update: [], delete: [] }, ctx());
    expect(applied.pendingLinks).toEqual([{ rowId: applied.rows[0].id, collection: 'text', key: 77 }]);
  });
});

describe('re-emitting a version (M2)', () => {
  /** Change set the interface emits for the displayed state, unchanged by the editor */
  const reEmit = (baseline: Map<string, BaselineRow>, value: unknown) => {
    const applied = applyM2AValue(baseline, value, ctx());
    return mergeChanges(buildM2AChanges(applied.rows, baseline, ctx(), applied.linkBaselines), applied.passthrough, 'id');
  };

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
    const applied = applyM2AValue(baselineOf(A, B), value, readOnly);

    // Shown in the (read-only) block and emitted again unchanged
    expect((applied.rows[1].item as Record<string, unknown>).title).toBe('B by an editor who may update it');
    expect(mergeChanges(buildM2AChanges(applied.rows, baselineOf(A, B), readOnly, applied.linkBaselines), applied.passthrough, 'id')).toEqual(value);
  });

  it('keeps junction fields the interface does not edit', () => {
    const value = {
      create: [{ collection: 'text', item: { title: 'Staged' }, hidden_on_mobile: true }],
      update: [{ id: 2, hidden_on_mobile: true }],
      delete: [],
    };
    expect(reEmit(baselineOf(A, B), value)).toEqual(value);
  });

  it('drops what it kept for a block once the block is removed', () => {
    const value = { create: [], update: [{ id: 3, collection: 'headline', item: { id: 5003, title: 'Edited' } }], delete: [] };
    const applied = applyM2AValue(baselineOf(A, HIDDEN, B), value, ctx());
    const remaining = applied.rows.filter((displayRow) => displayRow.id !== 3);
    expect(mergeChanges(buildM2AChanges(remaining, baselineOf(A, HIDDEN, B), ctx()), applied.passthrough, 'id'))
      .toEqual({ create: [], update: [], delete: [3] });
  });
});

describe('legacyArrayToChanges', () => {
  it('converts a legacy full array with the semantics the API applied to it', () => {
    const legacy = [2, { id: 1, collection: 'headline', item: { id: 11, title: 'A edited', translations: [28, 29] }, sort: 1 },
      { collection: 'text', item: { title: 'new' }, sort: 2 }];
    expect(legacyArrayToChanges(legacy, baselineOf(A, B), ctx())).toEqual({
      create: [{ collection: 'text', item: { title: 'new' }, sort: 2 }],
      update: [{ id: 1, sort: 1, collection: 'headline', item: { id: 11, title: 'A edited' } }],
      delete: [],
    });
  });

  it('deletes baseline rows the legacy array no longer lists', () => {
    expect(legacyArrayToChanges([{ id: 2, item: 12 }], baselineOf(A, B), ctx()).delete).toEqual([1]);
  });
});

describe('diffItemFields / mergeChanges', () => {
  it('compares deeply and keeps nested change sets', () => {
    const delta = { create: [{ languages_code: 'de' }], update: [], delete: [] };
    expect(diffItemFields({ id: 1, tags: ['a'], translations: [1] }, { id: 1, tags: ['a'], translations: delta }))
      .toEqual({ translations: delta });
  });

  it('merges passthrough entries without duplicating keys', () => {
    const a = { create: [], update: [{ id: 1, sort: 1 }], delete: [3] };
    const b = { create: [], update: [{ id: 1, sort: 9 }, { id: 7, sort: 2 }], delete: [3, 4] };
    expect(mergeChanges(a, b, 'id')).toEqual({ create: [], update: [{ id: 1, sort: 1 }, { id: 7, sort: 2 }], delete: [3, 4] });
    expect(mergeChanges(createEmptyChanges(), createEmptyChanges(), 'id')).toEqual(createEmptyChanges());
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

  it('leaves them out at every level of a change set', () => {
    const value = {
      create: [{ collection: 'headline', item: { title: 'New', date_created: 'x', translations: { create: [{ text: 'a', date_created: 'x' }], update: [], delete: [] } } }],
      update: [{ id: 1, collection: 'headline', item: { id: 11, title: 'A2', date_updated: 'x' } }],
      delete: [2],
    };

    expect(withoutAutoFields(value, new Set(['date_created', 'date_updated']))).toEqual({
      create: [{ collection: 'headline', item: { title: 'New', translations: { create: [{ text: 'a' }], update: [], delete: [] } } }],
      update: [{ id: 1, collection: 'headline', item: { id: 11, title: 'A2' } }],
      delete: [2],
    });
  });
});
