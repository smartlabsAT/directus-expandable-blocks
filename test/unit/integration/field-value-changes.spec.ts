import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { shallowMount, type VueWrapper } from '@vue/test-utils';
import { useApi, useStores } from '@directus/extensions-sdk';
import InterfaceComponent from '@/interface.vue';
import BlockList from '@/components/BlockList.vue';
import DeleteConfirmationDialog from '@/components/DeleteConfirmationDialog.vue';
import ItemSelectorDrawer from '@/components/ItemSelectorDrawer.vue';
import { usageKey } from '@/services/usage-service';
import {
  buildJunctionRows,
  createFakeUsageApi,
  PARENT_COLLECTION,
  PARENT_FIELD,
  PARENT_ID,
  JUNCTION_COLLECTION,
  type FakeJunctionRow
} from '../../helpers/fake-usage-api';

vi.mock('@/utils/logger-wrapper', async () =>
  (await import('../../mocks/logger-wrapper-mock')).createLoggerWrapperMock()
);

/** Long enough for mount, presets, relation resolution and the baseline request */
const SETTLE_MS = 2_000;
const BLOCK_COLLECTIONS = ['content_text'];

/**
 * @param holdBaseline - keep the junction request pending until the returned release() is called
 */
function mountInterface(
  rows: FakeJunctionRow[],
  holdBaseline = false
): { wrapper: VueWrapper; release: () => void; get: ReturnType<typeof vi.fn>; fake: ReturnType<typeof createFakeUsageApi> } {
  const fake = createFakeUsageApi({ junctionRows: rows });
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const originalGet = fake.api.get;
  fake.api.get = vi.fn(async (url: string, config?: unknown) => {
    if (holdBaseline && url === `/items/${JUNCTION_COLLECTION}`) await gate;
    return originalGet(url, config as never);
  }) as typeof fake.api.get;
  vi.mocked(useApi).mockReturnValue(fake.api as unknown as ReturnType<typeof useApi>);
  const wrapper = shallowMount(InterfaceComponent, {
    props: {
      value: rows.map((row) => row.id),
      collection: PARENT_COLLECTION,
      field: PARENT_FIELD,
      primaryKey: PARENT_ID,
      disabled: false,
      options: {}
    }
  });
  return { wrapper, release, get: fake.api.get as unknown as ReturnType<typeof vi.fn>, fake };
}

describe('field value changes', () => {
  let wrapper: VueWrapper | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    wrapper?.unmount();
    wrapper = undefined;
    vi.useRealTimers();
  });

  it('applies a version delta that arrives while the blocks are still loading (H5)', async () => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    const mounted = mountInterface(rows, true);
    wrapper = mounted.wrapper;
    // The interface is now waiting for its baseline request
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    // Directus 12 renders the form with the main item first and swaps in the version's raw delta
    // as soon as the versions are loaded - while the interface is still loading its blocks
    await wrapper.setProps({ value: { create: [], update: [], delete: [rows[0].id] } });
    mounted.release();
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    const shown = wrapper.findComponent(BlockList).props('modelValue') as FakeJunctionRow[];
    expect(shown.map((row) => row.id)).toEqual([rows[1].id, rows[2].id]);
  });

  it('does not reload when Directus 12 echoes a saved draft with version stamps', async () => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    const mounted = mountInterface(rows);
    wrapper = mounted.wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    // Unlink a block: the interface emits a change set
    const list = wrapper.findComponent(BlockList);
    list.vm.$emit('unlink', (list.props('modelValue') as FakeJunctionRow[])[2], 2);
    await vi.advanceTimersByTimeAsync(10);
    const emitted = wrapper.emitted('input')!.at(-1)![0] as Record<string, unknown>;
    const baselineRequests = () => mounted.get.mock.calls.filter(([url]) => url === `/items/${JUNCTION_COLLECTION}`).length;
    const before = baselineRequests();

    // The draft autosave hands the saved delta back, stamped with _user/_date
    const stamp = { _user: 'u1', _date: '2026-10-27T10:20:12.738Z' };
    await wrapper.setProps({ value: { ...emitted, ...stamp } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(baselineRequests()).toBe(before);
  });

  it('loads the blocks once when Directus hands over an equal value again while they load', async () => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    const mounted = mountInterface(rows, true);
    wrapper = mounted.wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    // The form re-renders and passes a new array with the same keys
    await wrapper.setProps({ value: rows.map((row) => row.id) });
    mounted.release();
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    const baselineRequests = mounted.get.mock.calls.filter(([url]) => url === `/items/${JUNCTION_COLLECTION}`).length;
    expect(baselineRequests).toBe(1);
  });

  it('never writes into the old item of a block a pasted value points to another item (#1)', async () => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    wrapper = mountInterface(rows).wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const oldItemKey = rows[0].item!.id;
    const retarget = { id: rows[0].id, collection: rows[0].collection, item: { id: 22, title: 'für 22' } };

    await wrapper.setProps({ value: { create: [], update: [retarget], delete: [] } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);
    expect((list.props('modelValue') as FakeJunctionRow[])[0].item).toMatchObject({ id: 22, title: 'für 22' });

    list.vm.$emit('update-item', 1, { title: 'Block 2 edited' });
    await vi.advanceTimersByTimeAsync(10);

    const emitted = wrapper.emitted('input')!.at(-1)![0] as { update: Record<string, any>[] };
    expect(emitted.update).toContainEqual(retarget);
    expect(emitted.update.filter((entry) => entry.item?.id === oldItemKey || entry.item === oldItemKey)).toEqual([]);
  });

  it('re-emits several staged entries for one saved block unchanged and in order (C3)', async () => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    wrapper = mountInterface(rows).wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const entries = [
      { id: rows[0].id, collection: rows[0].collection, item: { id: 22, title: 'für 22' } },
      { id: rows[0].id, collection: rows[0].collection, item: { id: rows[0].item!.id, body: 'für 1' } }
    ];

    await wrapper.setProps({ value: { create: [], update: entries, delete: [] } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);
    const shown = list.props('modelValue') as FakeJunctionRow[];
    const blocks = list.props('expandableBlocks') as { canEditItem: (row: FakeJunctionRow) => boolean };
    expect(blocks.canEditItem(shown[0])).toBe(false);

    list.vm.$emit('update-item', 1, { title: 'Block 2 edited' });
    await vi.advanceTimersByTimeAsync(10);

    const emitted = wrapper.emitted('input')!.at(-1)![0] as { update: Record<string, any>[] };
    expect(emitted.update.filter((entry) => entry.id === rows[0].id)).toEqual(entries);
  });

  describe('a block whose item after saving is unclear (R13)', () => {
    type Blocks = {
      hasClearTarget: (row: FakeJunctionRow) => boolean;
      usageKeySignature: { value: string };
      deleteItemWithConfirmation: (row: FakeJunctionRow, index: number, options: { deleteContent: boolean }) => Promise<void>;
    };

    it.each([
      ['another collection without an item key (R9)', (rows: FakeJunctionRow[]) => [{ id: rows[0].id, collection: 'content_image' }]],
      ['a collection of null (R9, Codex-5 #2)', (rows: FakeJunctionRow[]) => [{ id: rows[0].id, collection: null }]],
      ['several entries, the last to another item (R8)', (rows: FakeJunctionRow[]) => [
        { id: rows[0].id, collection: rows[0].collection, item: { id: rows[0].item!.id, title: 'edited' } },
        { id: rows[0].id, collection: rows[0].collection, item: 22 }
      ]]
    ])('with %s never has the item it shows deleted, checked or copied', async (_case, stagedFor) => {
      const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
      const mounted = mountInterface(rows);
      wrapper = mounted.wrapper;
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      await wrapper.setProps({ value: { create: [], update: stagedFor(rows), delete: [] } });
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const list = wrapper.findComponent(BlockList);
      const shown = list.props('modelValue') as FakeJunctionRow[];
      const blocks = list.props('expandableBlocks') as Blocks;
      expect(blocks.hasClearTarget(shown[0])).toBe(false);
      expect(blocks.hasClearTarget(shown[1])).toBe(true);
      // No usage is shown for the item the block shows, as before for the others
      expect(blocks.usageKeySignature.value.split('|')).toEqual([
        usageKey({ collection: rows[1].collection, id: rows[1].item!.id }),
        usageKey({ collection: rows[2].collection, id: rows[2].item!.id })
      ]);
      const requestsBefore = mounted.fake.requests.length;

      // "Delete Everywhere" -> dialog -> "Delete permanently", and the same handlers called directly
      list.vm.$emit('delete', shown[0], 0);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const dialog = wrapper.findComponent(DeleteConfirmationDialog);
      expect(dialog.props('modelValue')).toBe(false);
      dialog.vm.$emit('confirm', { deleteContent: true, otherUsages: 0 });
      await blocks.deleteItemWithConfirmation(shown[0], 0, { deleteContent: true });
      list.vm.$emit('duplicate', shown[0], 0);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);

      expect(mounted.fake.requests.slice(requestsBefore)).toEqual([]);
      expect((list.props('modelValue') as FakeJunctionRow[]).map((row) => row.id)).toEqual(rows.map((row) => row.id));
    });
  });

  it('never loads or deletes an item a value points a block to outside the allowed collections; it can only be unassigned (Codex-6 #1)', async () => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    const mounted = mountInterface(rows);
    wrapper = mounted.wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const entry = { id: rows[0].id, collection: 'archive', item: 22 };

    await wrapper.setProps({ value: { create: [], update: [entry], delete: [] } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(mounted.fake.requests.filter((request) => request.url.startsWith('/items/archive'))).toEqual([]);

    const list = wrapper.findComponent(BlockList);
    const shown = list.props('modelValue') as FakeJunctionRow[];
    const blocks = list.props('expandableBlocks') as {
      hasClearTarget: (row: FakeJunctionRow) => boolean;
      canEditItem: (row: FakeJunctionRow) => boolean;
      deleteItemWithConfirmation: (row: FakeJunctionRow, index: number, options: { deleteContent: boolean }) => Promise<void>;
    };
    expect([blocks.hasClearTarget(shown[0]), blocks.canEditItem(shown[0])]).toEqual([false, false]);
    const requestsBefore = mounted.fake.requests.length;

    // "Delete Everywhere" opens no dialog, and the handler called directly deletes nothing
    list.vm.$emit('delete', shown[0], 0);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(wrapper.findComponent(DeleteConfirmationDialog).props('modelValue')).toBe(false);
    await blocks.deleteItemWithConfirmation(shown[0], 0, { deleteContent: true });
    list.vm.$emit('duplicate', shown[0], 0);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(mounted.fake.requests.slice(requestsBefore).filter((request) => request.method !== 'GET' || request.url.startsWith('/items/archive'))).toEqual([]);

    // Unassigning it is staged like for any other block; the entry is passed on as it came in
    list.vm.$emit('unlink', shown[0], 0);
    await vi.advanceTimersByTimeAsync(10);
    expect(wrapper.emitted('input')!.at(-1)![0]).toEqual({ create: [], update: [entry], delete: [rows[0].id] });
  });

  describe('"Delete permanently" only on a clean field (R32)', () => {
    /** Block 1 shows content_text/1; block 2 is the block the staged value touches */
    const textAnd = (second: Partial<FakeJunctionRow>) => {
      const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
      rows[1] = { ...rows[1], ...second };
      return rows;
    };
    const deletes = (mounted: ReturnType<typeof mountInterface>, from = 0) =>
      mounted.fake.requests.slice(from).filter((request) => request.method === 'DELETE').map((request) => request.url);
    const baselineRequests = (mounted: ReturnType<typeof mountInterface>) =>
      mounted.get.mock.calls.filter(([url]) => url === `/items/${JUNCTION_COLLECTION}`).length;

    it.each([
      ['two updates of another block, the first naming the item and its collection (Codex-6 #2)',
        textAnd({ collection: 'content_image', item: { id: 30, title: 'Image 30' } }),
        [{ id: 2, collection: 'content_text', item: { id: 1, title: 'Draft' } }, { id: 2, item: 22 }]],
      ['another block of the item pointed elsewhere by several updates (Codex-6 #3)',
        textAnd({ item: { id: 1, title: 'Block 1' } }),
        [{ id: 2, collection: 'content_text', item: 22 }, { id: 2, note: 'keep' }]],
      ['a nested write of the item inside another block (Codex-6 #4)',
        textAnd({}),
        [{ id: 2, collection: 'content_text', item: { id: 22, sections: { create: [{ collection: 'content_text', item: { id: 1, title: 'kept' } }], update: [], delete: [] } } }]]
    ])('offers only "Unassign" and deletes nothing for %s', async (_case, rows, update) => {
      const mounted = mountInterface(rows);
      wrapper = mounted.wrapper;
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      await wrapper.setProps({ value: { create: [], update, delete: [] } });
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const list = wrapper.findComponent(BlockList);
      list.vm.$emit('delete', (list.props('modelValue') as FakeJunctionRow[])[0], 0);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const dialog = wrapper.findComponent(DeleteConfirmationDialog);
      expect([dialog.props('modelValue'), dialog.props('permanentDeleteBlocker')]).toEqual([true, 'unsaved-changes']);
      const requestsBefore = mounted.fake.requests.length;
      const emitsBefore = wrapper.emitted('input')?.length ?? 0;

      // A confirm that still asks for it is refused
      dialog.vm.$emit('confirm', { deleteContent: true, otherUsages: 0 });
      await vi.advanceTimersByTimeAsync(SETTLE_MS);

      expect(deletes(mounted, requestsBefore)).toEqual([]);
      expect(wrapper.emitted('input')?.length ?? 0).toBe(emitsBefore);
    });

    it('is not offered while another block holds an unsaved nested edit pointing to the item (Codex-7 #1)', async () => {
      const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
      const mounted = mountInterface(rows);
      wrapper = mounted.wrapper;
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const list = wrapper.findComponent(BlockList);
      // No staged value: block 2 gets an o2m child whose m2o "featured" points to the item of block 1
      list.vm.$emit('update-item', 1, { cards: [{ id: 5, featured: { id: rows[0].item!.id, title: 'Block 1' } }] });
      await vi.advanceTimersByTimeAsync(10);
      const edited = wrapper.emitted('input')!.at(-1)![0];
      list.vm.$emit('delete', (list.props('modelValue') as FakeJunctionRow[])[0], 0);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const dialog = wrapper.findComponent(DeleteConfirmationDialog);
      expect([dialog.props('modelValue'), dialog.props('permanentDeleteBlocker')]).toEqual([true, 'unsaved-changes']);
      const requestsBefore = mounted.fake.requests.length;
      const emitsBefore = wrapper.emitted('input')!.length;

      dialog.vm.$emit('confirm', { deleteContent: true, otherUsages: 0 });
      await vi.advanceTimersByTimeAsync(SETTLE_MS);

      expect(deletes(mounted, requestsBefore)).toEqual([]);
      expect(wrapper.emitted('input')!.length).toBe(emitsBefore);
      expect(wrapper.emitted('input')!.at(-1)![0]).toEqual(edited);
    });

    it('deletes the item on a clean field and emits only the removal of its block - nothing else changes (Codex-7 #1)', async () => {
      const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
      const mounted = mountInterface(rows);
      wrapper = mounted.wrapper;
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const list = wrapper.findComponent(BlockList);
      const before = JSON.parse(JSON.stringify(list.props('modelValue'))) as FakeJunctionRow[];
      list.vm.$emit('delete', before[0], 0);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const dialog = wrapper.findComponent(DeleteConfirmationDialog);
      expect([dialog.props('modelValue'), dialog.props('permanentDeleteBlocker')]).toEqual([true, null]);

      dialog.vm.$emit('confirm', { deleteContent: true, otherUsages: 0 });
      await vi.advanceTimersByTimeAsync(SETTLE_MS);

      expect(deletes(mounted)).toEqual([`/items/${rows[0].collection}/${rows[0].item!.id}`]);
      expect(wrapper.emitted('input')).toHaveLength(1);
      expect(wrapper.emitted('input')![0][0]).toEqual({ create: [], update: [], delete: [rows[0].id] });
      expect(list.props('modelValue')).toEqual(before.slice(1));
    });

    describe('the dialog offers it exactly when the handler deletes', () => {
      it.each([
        ['a clean field', (rows: FakeJunctionRow[]) => rows, async () => {}, null],
        ['an unsaved edit of another block', (rows: FakeJunctionRow[]) => rows, async (list: VueWrapper) => {
          list.vm.$emit('update-item', 1, { title: 'Block 2 edited' });
        }, 'unsaved-changes'],
        ['a staged value', (rows: FakeJunctionRow[]) => rows, async (_list: VueWrapper, mounted: VueWrapper) => {
          await mounted.setProps({ value: { create: [], update: [{ id: 2, collection: 'content_text', item: { id: 2, title: 'Draft' } }], delete: [] } });
        }, 'unsaved-changes'],
        ['a staged value whose only entry was discarded (Codex-7 #9)', (rows: FakeJunctionRow[]) => rows, async (list: VueWrapper, mounted: VueWrapper) => {
          await mounted.setProps({ value: { create: [], update: [{ id: 2, collection: 'content_text', item: { id: 2, title: 'Draft' } }], delete: [] } });
          await vi.advanceTimersByTimeAsync(SETTLE_MS);
          list.vm.$emit('discard-changes', (list.props('modelValue') as FakeJunctionRow[])[1], 1);
        }, null],
        ['a block of a collection the relation no longer allows', (rows: FakeJunctionRow[]) => [{ ...rows[0], collection: 'archive' }, ...rows.slice(1)],
          async () => {}, 'not-deletable']
      ])('%s', async (_case, rowsFor, act, expected) => {
        const rows = rowsFor(buildJunctionRows(3, BLOCK_COLLECTIONS));
        const mounted = mountInterface(rows);
        wrapper = mounted.wrapper;
        await vi.advanceTimersByTimeAsync(SETTLE_MS);
        const list = wrapper.findComponent(BlockList);
        await act(list as unknown as VueWrapper, wrapper);
        await vi.advanceTimersByTimeAsync(SETTLE_MS);
        list.vm.$emit('delete', (list.props('modelValue') as FakeJunctionRow[])[0], 0);
        await vi.advanceTimersByTimeAsync(SETTLE_MS);
        const dialog = wrapper.findComponent(DeleteConfirmationDialog);
        expect([dialog.props('modelValue'), dialog.props('permanentDeleteBlocker')]).toEqual([true, expected]);

        dialog.vm.$emit('confirm', { deleteContent: true, otherUsages: 0 });
        await vi.advanceTimersByTimeAsync(SETTLE_MS);

        expect(deletes(mounted)).toEqual(expected === null ? [`/items/${rows[0].collection}/${rows[0].item!.id}`] : []);
      });
    });

    it('emits nothing for a value that arrived while the item was deleted, warns and loads the blocks again (Codex-6 #5, R32)', async () => {
      const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
      const mounted = mountInterface(rows);
      wrapper = mounted.wrapper;
      let finishDelete: () => void = () => {};
      const deleted = new Promise<void>((resolve) => { finishDelete = resolve; });
      const originalDelete = mounted.fake.api.delete;
      mounted.fake.api.delete = vi.fn(async (url: string) => {
        await deleted;
        return originalDelete(url);
      }) as typeof originalDelete;
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const list = wrapper.findComponent(BlockList);
      list.vm.$emit('delete', (list.props('modelValue') as FakeJunctionRow[])[0], 0);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const dialog = wrapper.findComponent(DeleteConfirmationDialog);
      expect([dialog.props('modelValue'), dialog.props('permanentDeleteBlocker')]).toEqual([true, null]);

      dialog.vm.$emit('confirm', { deleteContent: true, otherUsages: 0 });
      await vi.advanceTimersByTimeAsync(10);
      // While the DELETE is pending, an external value of the same parent arrives
      const external = { create: [], update: [{ id: rows[1].id, collection: rows[1].collection, item: { id: rows[1].item!.id, title: 'Block 2 external' } }], delete: [] };
      await wrapper.setProps({ value: external });
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const loadsBefore = baselineRequests(mounted);
      finishDelete();
      await vi.advanceTimersByTimeAsync(SETTLE_MS);

      expect(deletes(mounted)).toEqual([`/items/${rows[0].collection}/${rows[0].item!.id}`]);
      // Nothing is emitted over the value the parent form holds now; the blocks are loaded again with it
      expect(wrapper.emitted('input')).toBeUndefined();
      expect(baselineRequests(mounted)).toBe(loadsBefore + 1);
    });
  });

  it('keeps a block whose staged collection is null read-only and writes nothing into its old item (Codex-5 #2)', async () => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    wrapper = mountInterface(rows).wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const entry = { id: rows[0].id, collection: null };

    await wrapper.setProps({ value: { create: [], update: [entry], delete: [] } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);
    const blocks = list.props('expandableBlocks') as { canEditItem: (row: FakeJunctionRow) => boolean };
    const shown = list.props('modelValue') as FakeJunctionRow[];
    expect(shown.map((row) => blocks.canEditItem(row))).toEqual([false, true, true]);

    list.vm.$emit('update-item', 0, { title: 'typed' });
    list.vm.$emit('update-item', 1, { title: 'Block 2 edited' });
    await vi.advanceTimersByTimeAsync(10);

    const emitted = wrapper.emitted('input')!.at(-1)![0] as { update: Record<string, unknown>[] };
    expect(emitted.update).toEqual([
      entry,
      { id: rows[1].id, collection: rows[1].collection, item: { id: rows[1].item!.id, title: 'Block 2 edited' } }
    ]);
  });

  it.each([
    ['another collection (R9)', (rows: FakeJunctionRow[]) => ({ id: rows[0].id, collection: 'content_image' })],
    ['another item that loads', (rows: FakeJunctionRow[]) => ({ id: rows[0].id, collection: rows[0].collection, item: 22 })]
  ])('deletes nothing when a value points the block of an open delete dialog to %s (G1-3 #1, R16)', async (_case, stagedFor) => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    const mounted = mountInterface(rows);
    wrapper = mounted.wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);
    list.vm.$emit('delete', (list.props('modelValue') as FakeJunctionRow[])[0], 0);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const dialog = wrapper.findComponent(DeleteConfirmationDialog);
    expect(dialog.props('modelValue')).toBe(true);

    // Before the user confirms, an external value reloads the same junction row with another target
    await wrapper.setProps({ value: { create: [], update: [stagedFor(rows)], delete: [] } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const requestsBefore = mounted.fake.requests.length;
    const emitsBefore = wrapper.emitted('input')?.length ?? 0;
    dialog.vm.$emit('confirm', { deleteContent: true, otherUsages: 0 });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(mounted.fake.requests.slice(requestsBefore).filter((request) => request.method === 'DELETE')).toEqual([]);
    expect(wrapper.emitted('input')?.length ?? 0).toBe(emitsBefore);
    expect((list.props('modelValue') as FakeJunctionRow[]).map((row) => row.id)).toEqual(rows.map((row) => row.id));
  });

  it('deletes nothing permanently while a staged value writes the item, so saving cannot create it again (Codex-5 #4, R32)', async () => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    const mounted = mountInterface(rows);
    wrapper = mounted.wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const draft = { id: rows[0].id, collection: rows[0].collection, item: { id: rows[0].item!.id, title: 'Entwurf' } };
    await wrapper.setProps({ value: { create: [], update: [draft], delete: [] } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);
    list.vm.$emit('delete', (list.props('modelValue') as FakeJunctionRow[])[0], 0);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const dialog = wrapper.findComponent(DeleteConfirmationDialog);
    expect(dialog.props('modelValue')).toBe(true);
    const requestsBefore = mounted.fake.requests.length;
    const emitsBefore = wrapper.emitted('input')?.length ?? 0;

    dialog.vm.$emit('confirm', { deleteContent: true, otherUsages: 0 });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    // R32: "Delete permanently" is refused while the field holds a staged value - nothing deleted or emitted
    expect(mounted.fake.requests.slice(requestsBefore).filter((request) => request.method === 'DELETE')).toEqual([]);
    expect(wrapper.emitted('input')?.length ?? 0).toBe(emitsBefore);
  });

  it('treats another block of an item deleted permanently as a deleted reference that writes nothing into it (R28)', async () => {
    // Junctions 1 and 2 both use the same item; no staged value
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    rows[1] = { ...rows[1], item: { ...rows[0].item! } };
    const mounted = mountInterface(rows);
    wrapper = mounted.wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);
    list.vm.$emit('delete', (list.props('modelValue') as FakeJunctionRow[])[0], 0);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    wrapper.findComponent(DeleteConfirmationDialog).vm.$emit('confirm', { deleteContent: true, otherUsages: 1 });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    expect(mounted.fake.requests.filter((request) => request.method === 'DELETE').map((request) => request.url))
      .toEqual([`/items/${rows[0].collection}/${rows[0].item!.id}`]);

    const shown = list.props('modelValue') as FakeJunctionRow[];
    const blocks = list.props('expandableBlocks') as {
      isDeletedItem: (row: FakeJunctionRow) => boolean;
      hasClearTarget: (row: FakeJunctionRow) => boolean;
      canEditItem: (row: FakeJunctionRow) => boolean;
    };
    expect(shown.map((row) => row.id)).toEqual([rows[1].id, rows[2].id]);
    expect([blocks.isDeletedItem(shown[0]), blocks.hasClearTarget(shown[0]), blocks.canEditItem(shown[0])]).toEqual([true, false, false]);
    expect(blocks.isDeletedItem(shown[1])).toBe(false);

    // An edit that still arrives for the block never writes the deleted item (Directus would create it again)
    list.vm.$emit('update-item', 0, { title: 'typed' });
    await vi.advanceTimersByTimeAsync(10);
    expect(wrapper.emitted('input')!.at(-1)![0]).toEqual({ create: [], update: [], delete: [rows[0].id] });
  });

  it('does not unassign the block of an open delete dialog once a value points it to another collection (Codex-5 #6, R27)', async () => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    wrapper = mountInterface(rows).wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);
    list.vm.$emit('delete', (list.props('modelValue') as FakeJunctionRow[])[0], 0);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const dialog = wrapper.findComponent(DeleteConfirmationDialog);
    expect(dialog.props('modelValue')).toBe(true);

    // The same parent loads a value pointing the row to another collection: the block still shows its
    // old item (R9), but is saved pointing elsewhere
    await wrapper.setProps({ value: { create: [], update: [{ id: rows[0].id, collection: 'content_image' }], delete: [] } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const emitsBefore = wrapper.emitted('input')?.length ?? 0;
    dialog.vm.$emit('confirm', { deleteContent: false, otherUsages: 0 });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(wrapper.emitted('input')?.length ?? 0).toBe(emitsBefore);
    expect((list.props('modelValue') as FakeJunctionRow[]).map((row) => row.id)).toEqual(rows.map((row) => row.id));
  });

  it('does nothing for a confirm that arrives after the delete dialog or the item drawer was closed (fail closed)', async () => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    const mounted = mountInterface(rows);
    wrapper = mounted.wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);
    list.vm.$emit('delete', (list.props('modelValue') as FakeJunctionRow[])[0], 0);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const dialog = wrapper.findComponent(DeleteConfirmationDialog);
    dialog.vm.$emit('cancel');
    await vi.advanceTimersByTimeAsync(10);
    const requestsBefore = mounted.fake.requests.length;
    const emitsBefore = wrapper.emitted('input')?.length ?? 0;

    dialog.vm.$emit('confirm', { deleteContent: false, otherUsages: 0 });
    wrapper.findComponent(ItemSelectorDrawer).vm.$emit('confirm', [{ id: 99, title: 'New' }]);
    wrapper.findComponent(ItemSelectorDrawer).vm.$emit('confirm-copy', [{ id: 98, title: 'New' }]);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(mounted.fake.requests.slice(requestsBefore)).toEqual([]);
    expect(wrapper.emitted('input')?.length ?? 0).toBe(emitsBefore);
    expect((list.props('modelValue') as FakeJunctionRow[]).map((row) => row.id)).toEqual(rows.map((row) => row.id));
  });

  it('writes what is typed into a retargeted block into its own staged entry, where it is (G1-3 #3, native patch)', async () => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    wrapper = mountInterface(rows).wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const entries = [
      { id: rows[0].id, collection: rows[0].collection, item: 22 },
      { id: rows[1].id, collection: rows[1].collection, item: { id: 22, title: 'Draft' } }
    ];

    await wrapper.setProps({ value: { create: [], update: entries, delete: [] } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);
    const blocks = list.props('expandableBlocks') as { canEditItem: (row: FakeJunctionRow) => boolean };
    const shown = list.props('modelValue') as FakeJunctionRow[];
    // Like the native interface, each block shows and edits its own staged entry
    expect(shown.slice(0, 2).map((row) => blocks.canEditItem(row))).toEqual([true, true]);

    list.vm.$emit('update-item', 0, { title: 'latest' });
    list.vm.$emit('update-item', 2, { title: 'Block 3 edited' });
    await vi.advanceTimersByTimeAsync(10);

    // The edit goes into the retargeted block's entry, which Directus applies before the draft's
    const emitted = wrapper.emitted('input')!.at(-1)![0] as { update: Record<string, unknown>[] };
    expect(emitted.update).toEqual([
      { ...entries[0], item: { id: 22, title: 'latest' } },
      entries[1],
      { id: rows[2].id, collection: rows[2].collection, item: { id: rows[2].item!.id, title: 'Block 3 edited' } }
    ]);
  });

  it('emits the edits made after a staged value in the order they were made, and keeps a removed block\'s edit (Codex-5 #1, #3)', async () => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    wrapper = mountInterface(rows).wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const draft = { id: rows[2].id, collection: rows[2].collection, item: { id: rows[2].item!.id, title: 'Draft' } };
    await wrapper.setProps({ value: { create: [], update: [draft], delete: [] } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);
    const edit = (index: number) =>
      ({ id: rows[index].id, collection: rows[index].collection, item: { id: rows[index].item!.id, title: `Block ${index + 1} edited` } });

    list.vm.$emit('update-item', 1, { title: 'Block 2 edited' });
    list.vm.$emit('update-item', 0, { title: 'Block 1 edited' });
    await vi.advanceTimersByTimeAsync(10);
    const ordered = wrapper.emitted('input')!.at(-1)![0] as { update: Record<string, unknown>[] };
    expect(ordered.update).toEqual([draft, edit(1), edit(0)]);

    list.vm.$emit('unlink', (list.props('modelValue') as FakeJunctionRow[])[1], 1);
    await vi.advanceTimersByTimeAsync(10);
    const removed = wrapper.emitted('input')!.at(-1)![0] as { update: Record<string, unknown>[]; delete: unknown[] };
    expect(removed.update).toEqual([draft, edit(1), edit(0)]);
    expect(removed.delete).toEqual([rows[1].id]);
  });

  it('shows and edits blocks whose JSON fields hold an "id", and emits their entries in staged order (Codex-4 #6)', async () => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    wrapper = mountInterface(rows).wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const entries = [
      { id: rows[1].id, collection: rows[1].collection, item: { id: rows[1].item!.id, settings: { id: 'banner', color: 'blue' } } },
      { id: rows[0].id, collection: rows[0].collection, item: { id: rows[0].item!.id, settings: { id: 'banner', color: 'pink' } } }
    ];

    await wrapper.setProps({ value: { create: [], update: entries, delete: [] } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);
    const blocks = list.props('expandableBlocks') as { canEditItem: (row: FakeJunctionRow) => boolean };
    const shown = list.props('modelValue') as FakeJunctionRow[];
    expect(shown.slice(0, 2).map((row) => (row.item as Record<string, unknown>).settings)).toEqual([
      { id: 'banner', color: 'pink' },
      { id: 'banner', color: 'blue' }
    ]);
    expect(shown.slice(0, 2).map((row) => blocks.canEditItem(row))).toEqual([true, true]);

    list.vm.$emit('update-item', 0, { title: 'Block 1 edited' });
    await vi.advanceTimersByTimeAsync(10);

    const emitted = wrapper.emitted('input')!.at(-1)![0] as { update: Record<string, unknown>[] };
    expect(emitted.update).toEqual([entries[0], { ...entries[1], item: { ...entries[1].item, title: 'Block 1 edited' } }]);
  });

  it('writes a fresh edit of a block after a staged write of the same item, so it wins (Codex-4 #4)', async () => {
    const rows = buildJunctionRows(2, BLOCK_COLLECTIONS);
    // Both blocks show the same item
    rows[1].item = { id: rows[0].item!.id, title: rows[0].item!.title };
    wrapper = mountInterface(rows).wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const draft = { id: rows[1].id, collection: rows[1].collection, item: { id: rows[0].item!.id, title: 'Draft' } };

    await wrapper.setProps({ value: { create: [], update: [draft], delete: [] } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);
    list.vm.$emit('update-item', 0, { title: 'latest' });
    await vi.advanceTimersByTimeAsync(10);

    const emitted = wrapper.emitted('input')!.at(-1)![0] as { update: Record<string, unknown>[] };
    expect(emitted.update).toEqual([draft, { id: rows[0].id, collection: rows[0].collection, item: { id: rows[0].item!.id, title: 'latest' } }]);
  });

  describe('a block of a deleted item a staged value points to another one (G1-2 #2)', () => {
    type Blocks = {
      isDeletedItem: (row: FakeJunctionRow) => boolean;
      isRestrictedItem: (row: FakeJunctionRow) => boolean;
      isBlockDirty: (rowId: string) => boolean;
      deletedItemsCount: { value: number };
      removeAllDeletedItems: () => void;
    };

    async function mountRepaired() {
      const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
      // The item of the first block was deleted: an admin reads every item, so it counts as deleted
      rows[0].item = null;
      const mounted = mountInterface(rows);
      wrapper = mounted.wrapper;
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const entries = [
        { id: rows[0].id, collection: rows[0].collection, item: 22 },
        { id: rows[0].id, hidden_on_mobile: true }
      ];
      await wrapper.setProps({ value: { create: [], update: entries, delete: [] } });
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const list = wrapper.findComponent(BlockList);
      return { rows, entries, list, blocks: list.props('expandableBlocks') as Blocks };
    }

    it('is no deleted reference, stays on "Remove All Deleted References" and keeps both entries', async () => {
      const { rows, entries, list, blocks } = await mountRepaired();
      const shown = list.props('modelValue') as FakeJunctionRow[];
      expect(blocks.isDeletedItem(shown[0])).toBe(false);
      expect(blocks.deletedItemsCount.value).toBe(0);

      blocks.removeAllDeletedItems();
      list.vm.$emit('update-item', 1, { title: 'Block 2 edited' });
      await vi.advanceTimersByTimeAsync(10);

      expect((list.props('modelValue') as FakeJunctionRow[]).map((row) => row.id)).toEqual(rows.map((row) => row.id));
      const emitted = wrapper!.emitted('input')!.at(-1)![0] as { update: Record<string, unknown>[]; delete: unknown[] };
      expect(emitted.update.filter((entry) => entry.id === rows[0].id)).toEqual(entries);
      expect(emitted.delete).toEqual([]);
    });

    it('can be discarded back to the deleted reference', async () => {
      const { rows, list, blocks } = await mountRepaired();
      const shown = list.props('modelValue') as FakeJunctionRow[];
      // Neither deleted nor restricted, and changed: the block menu offers "Discard Changes"
      expect(blocks.isDeletedItem(shown[0])).toBe(false);
      expect(blocks.isRestrictedItem(shown[0])).toBe(false);
      expect(blocks.isBlockDirty(String(rows[0].id))).toBe(true);

      list.vm.$emit('discard-changes', shown[0], 0);
      await vi.advanceTimersByTimeAsync(10);

      expect(blocks.isDeletedItem((list.props('modelValue') as FakeJunctionRow[])[0])).toBe(true);
      expect(blocks.deletedItemsCount.value).toBe(1);
    });
  });

  it('keeps a block pointed to an item that cannot be loaded read-only and emits its bare link (G1-3 #2)', async () => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    const mounted = mountInterface(rows);
    wrapper = mounted.wrapper;
    // No item has the key 99 (or this user cannot read it): loading it returns nothing
    const loadItems = mounted.get.getMockImplementation()!;
    mounted.get.mockImplementation(async (url: string, config?: unknown) =>
      url === '/items/content_text' ? { status: 200, statusText: '', data: { data: [] } } : loadItems(url, config)
    );
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const retarget = { id: rows[0].id, collection: rows[0].collection, item: 99 };

    await wrapper.setProps({ value: { create: [], update: [retarget], delete: [] } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);
    const shown = list.props('modelValue') as FakeJunctionRow[];
    const blocks = list.props('expandableBlocks') as {
      canEditItem: (row: FakeJunctionRow) => boolean;
      hasClearTarget: (row: FakeJunctionRow) => boolean;
    };
    expect(blocks.hasClearTarget(shown[0])).toBe(false);
    expect(blocks.canEditItem(shown[0])).toBe(false);

    // Fields of an item that was never loaded are never written, even when an edit arrives
    list.vm.$emit('update-item', 0, { title: 'hello' });
    await vi.advanceTimersByTimeAsync(10);

    const emitted = wrapper.emitted('input')!.at(-1)![0] as { update: Record<string, unknown>[] };
    expect(emitted.update.filter((entry) => entry.id === rows[0].id)).toEqual([retarget]);
  });

  it('re-emits a new item staged for a saved block unchanged and shows it read-only (R5)', async () => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    wrapper = mountInterface(rows).wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const oldItemKey = rows[0].item!.id;
    const newItem = { id: rows[0].id, collection: rows[0].collection, item: { title: 'neu' } };

    await wrapper.setProps({ value: { create: [], update: [newItem], delete: [] } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);
    const shown = list.props('modelValue') as FakeJunctionRow[];
    const blocks = list.props('expandableBlocks') as { canEditItem: (row: FakeJunctionRow) => boolean };
    expect(shown[0].item).toEqual({ title: 'neu' });
    expect(blocks.canEditItem(shown[0])).toBe(false);
    expect(blocks.canEditItem(shown[1])).toBe(true);

    list.vm.$emit('update-item', 1, { title: 'Block 2 edited' });
    await vi.advanceTimersByTimeAsync(10);

    const emitted = wrapper.emitted('input')!.at(-1)![0] as { update: Record<string, any>[] };
    expect(emitted.update).toContainEqual(newItem);
    expect(emitted.update.filter((entry) => entry.item?.id === oldItemKey || entry.item === oldItemKey)).toEqual([]);
  });

  it('drops a new item staged for a saved block when the block is discarded (R5)', async () => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    wrapper = mountInterface(rows).wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const staged = { id: rows[0].id, collection: rows[0].collection, item: { title: 'neu' } };
    await wrapper.setProps({ value: { create: [], update: [staged], delete: [] } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);

    list.vm.$emit('discard-changes', (list.props('modelValue') as FakeJunctionRow[])[0], 0);
    await vi.advanceTimersByTimeAsync(10);

    expect((list.props('modelValue') as FakeJunctionRow[])[0].item).toEqual(rows[0].item);
    const emitted = wrapper.emitted('input')!.at(-1)![0] as { update: Record<string, unknown>[] } | undefined;
    expect(emitted?.update.filter((entry) => entry.id === rows[0].id) ?? []).toEqual([]);
  });

  it('applies a version delta that arrives after the blocks were loaded', async () => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    wrapper = mountInterface(rows).wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    await wrapper.setProps({ value: { create: [], update: [], delete: [rows[2].id] } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    const shown = wrapper.findComponent(BlockList).props('modelValue') as FakeJunctionRow[];
    expect(shown.map((row) => row.id)).toEqual([rows[0].id, rows[1].id]);
  });

  it('re-emits the staged edits of a linked item the user may not update (#6)', async () => {
    const defaultStores = vi.mocked(useStores).getMockImplementation()!;
    vi.mocked(useStores).mockImplementation(() => ({
      ...defaultStores(),
      usePermissionsStore: () => ({
        permissions: [],
        hasPermission: vi.fn((collection: string, action: string) => !(collection === 'content_image' && action === 'update'))
      })
    }) as ReturnType<typeof defaultStores>);
    const rows = buildJunctionRows(2, BLOCK_COLLECTIONS);
    wrapper = mountInterface(rows).wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    const staged = { create: [{ collection: 'content_image', item: { id: 99, title: 'Draft' } }], update: [], delete: [] };
    await wrapper.setProps({ value: staged });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);
    const shown = list.props('modelValue') as FakeJunctionRow[];
    const blocks = list.props('expandableBlocks') as { canEditItem: (row: FakeJunctionRow) => boolean };
    expect(shown[2].item).toMatchObject({ id: 99, title: 'Draft' });
    expect(blocks.canEditItem(shown[2])).toBe(false);

    list.vm.$emit('update-item', 0, { title: 'Block 1 by B' });
    await vi.advanceTimersByTimeAsync(10);

    const emitted = wrapper.emitted('input')!.at(-1)![0] as { create: Record<string, any>[] };
    expect(emitted.create).toEqual([{ collection: 'content_image', item: { id: 99, title: 'Draft' } }]);
  });

  it('keeps a staged link to an item the user cannot see read-only and emits it as staged (G1-2 #6)', async () => {
    const defaultStores = vi.mocked(useStores).getMockImplementation()!;
    vi.mocked(useStores).mockImplementation(() => ({
      ...defaultStores(),
      usePermissionsStore: () => ({
        permissions: [],
        // May create but not update content_image items
        hasPermission: vi.fn((collection: string, action: string) => !(collection === 'content_image' && action === 'update'))
      })
    }) as ReturnType<typeof defaultStores>);
    const rows = buildJunctionRows(2, BLOCK_COLLECTIONS);
    const mounted = mountInterface(rows);
    wrapper = mounted.wrapper;
    // A read filter hides the linked item: loading it returns nothing
    const loadItems = mounted.get.getMockImplementation()!;
    mounted.get.mockImplementation(async (url: string, config?: unknown) =>
      url === '/items/content_image' ? { status: 200, statusText: '', data: { data: [] } } : loadItems(url, config)
    );
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    const staged = { create: [{ collection: 'content_image', item: { id: 'private', title: 'Foreign draft' } }], update: [], delete: [] };
    await wrapper.setProps({ value: staged });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);
    const shown = list.props('modelValue') as FakeJunctionRow[];
    const blocks = list.props('expandableBlocks') as {
      canEditItem: (row: FakeJunctionRow) => boolean;
      hasClearTarget: (row: FakeJunctionRow) => boolean;
    };
    expect(shown[2].item).toEqual({ id: 'private', title: 'Foreign draft' });
    expect(blocks.canEditItem(shown[2])).toBe(false);
    expect(blocks.hasClearTarget(shown[2])).toBe(false);

    // Even a changed key arriving for the block is never emitted: the staged object stays as it is
    list.vm.$emit('update-item', 2, { id: 'neu' });
    list.vm.$emit('update-item', 0, { title: 'Block 1 by B' });
    await vi.advanceTimersByTimeAsync(10);

    const emitted = wrapper.emitted('input')!.at(-1)![0] as { create: Record<string, any>[] };
    expect(emitted.create).toEqual(staged.create);
  });

  it('drops the kept staged edits of a linked item when the block is discarded (#6)', async () => {
    const defaultStores = vi.mocked(useStores).getMockImplementation()!;
    vi.mocked(useStores).mockImplementation(() => ({
      ...defaultStores(),
      usePermissionsStore: () => ({
        permissions: [],
        hasPermission: vi.fn((collection: string, action: string) => !(collection === 'content_image' && action === 'update'))
      })
    }) as ReturnType<typeof defaultStores>);
    const rows = buildJunctionRows(2, BLOCK_COLLECTIONS);
    wrapper = mountInterface(rows).wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const staged = { create: [{ collection: 'content_image', item: { id: 99, title: 'Draft' } }], update: [], delete: [] };
    await wrapper.setProps({ value: staged });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);

    list.vm.$emit('discard-changes', (list.props('modelValue') as FakeJunctionRow[])[2], 2);
    await vi.advanceTimersByTimeAsync(10);

    const emitted = wrapper.emitted('input')!.at(-1)![0] as { create: Record<string, any>[] };
    expect(emitted.create).toEqual([{ collection: 'content_image', item: 99 }]);
  });

  it('lets a block hidden by a read filter drop a staged collection change (G1-3 #8)', async () => {
    const defaultStores = vi.mocked(useStores).getMockImplementation()!;
    onTestFinished(() => { vi.mocked(useStores).mockImplementation(defaultStores); });
    vi.mocked(useStores).mockImplementation(() => ({
      ...defaultStores(),
      useUserStore: () => ({ isAdmin: false }),
      usePermissionsStore: () => ({
        permissions: [],
        hasPermission: vi.fn(() => true),
        // Item rules filter what this user reads of content_text
        getPermission: vi.fn(() => ({ access: 'partial' }))
      })
    }) as ReturnType<typeof defaultStores>);
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    rows[0].item = null;
    wrapper = mountInterface(rows).wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const staged = { id: rows[0].id, collection: 'content_image' };
    await wrapper.setProps({ value: { create: [], update: [staged], delete: [] } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);
    const list = wrapper.findComponent(BlockList);
    const blocks = list.props('expandableBlocks') as {
      isRestrictedItem: (row: FakeJunctionRow) => boolean;
      isBlockDirty: (rowId: string) => boolean;
    };
    const shown = list.props('modelValue') as FakeJunctionRow[];
    expect(blocks.isRestrictedItem(shown[0])).toBe(true);
    expect(blocks.isBlockDirty(String(rows[0].id))).toBe(true);

    list.vm.$emit('discard-changes', shown[0], 0);
    await vi.advanceTimersByTimeAsync(10);

    expect(blocks.isBlockDirty(String(rows[0].id))).toBe(false);
    const emitted = wrapper.emitted('input')!.at(-1)![0] as { update: Record<string, unknown>[] } | undefined;
    expect(emitted?.update.filter((entry) => entry.id === rows[0].id) ?? []).toEqual([]);
  });
  describe('an update permission with an item filter (#8)', () => {
    const PERMISSIONS_ME = '/permissions/me/';
    /** The item of the first block passes the item filter of the role, the others do not */
    const OWN_ITEM_PERMISSIONS = `${PERMISSIONS_ME}${BLOCK_COLLECTIONS[0]}/1`;

    /** A role with the given update access on the block collection (read and create: full) */
    function withUpdateAccess(update: 'full' | 'partial'): void {
      const defaultStores = vi.mocked(useStores).getMockImplementation()!;
      onTestFinished(() => { vi.mocked(useStores).mockImplementation(defaultStores); });
      const permissions: Record<string, { access: string; fields: string[] }> = {
        read: { access: 'full', fields: ['*'] },
        create: { access: 'full', fields: ['*'] },
        update: { access: update, fields: ['*'] }
      };
      vi.mocked(useStores).mockImplementation(() => ({
        ...defaultStores(),
        useUserStore: () => ({ isAdmin: false }),
        usePermissionsStore: () => ({
          permissions: [],
          hasPermission: vi.fn((_collection: string, action: string) => (permissions[action]?.access ?? 'none') !== 'none'),
          getPermission: vi.fn((_collection: string, action: string) => permissions[action] ?? null)
        })
      }) as ReturnType<typeof defaultStores>);
    }

    /** Mounts the list; GET /permissions/me/:collection/:pk answers like Directus for that role */
    function mountWithItemPermissions(rows: FakeJunctionRow[], allowed: string[] = [OWN_ITEM_PERMISSIONS]) {
      const mounted = mountInterface(rows);
      const loadItems = mounted.get.getMockImplementation()!;
      mounted.get.mockImplementation(async (url: string, config?: unknown) =>
        url.startsWith(PERMISSIONS_ME)
          ? { status: 200, statusText: '', data: { data: { update: { access: allowed.includes(url) } } } }
          : loadItems(url, config)
      );
      const permissionRequests = () => mounted.get.mock.calls.map(([url]) => String(url)).filter((url) => url.startsWith(PERMISSIONS_ME));
      return { ...mounted, permissionRequests };
    }

    it('keeps the block of another user read-only and never writes its item', async () => {
      withUpdateAccess('partial');
      const rows = buildJunctionRows(2, BLOCK_COLLECTIONS);
      const mounted = mountWithItemPermissions(rows);
      wrapper = mounted.wrapper;
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const list = wrapper.findComponent(BlockList);
      const shown = list.props('modelValue') as FakeJunctionRow[];
      const blocks = list.props('expandableBlocks') as { canEditItem: (row: FakeJunctionRow) => boolean };

      expect(mounted.permissionRequests().sort()).toEqual([OWN_ITEM_PERMISSIONS, `${PERMISSIONS_ME}${BLOCK_COLLECTIONS[0]}/2`]);
      expect(blocks.canEditItem(shown[0])).toBe(true);
      expect(blocks.canEditItem(shown[1])).toBe(false);

      list.vm.$emit('update-item', 0, { title: 'Own edited' });
      list.vm.$emit('update-item', 1, { title: 'Foreign edited' });
      await vi.advanceTimersByTimeAsync(10);

      const emitted = wrapper.emitted('input')!.at(-1)![0] as { update: Record<string, unknown>[] };
      expect(emitted.update).toEqual([{ id: rows[0].id, collection: rows[0].collection, item: { id: rows[0].item!.id, title: 'Own edited' } }]);
    });

    it('asks for an item linked through Add Existing and writes its edits only where the user may update it', async () => {
      withUpdateAccess('partial');
      const rows = buildJunctionRows(1, BLOCK_COLLECTIONS);
      const allowedLink = `${PERMISSIONS_ME}${BLOCK_COLLECTIONS[0]}/10`;
      const mounted = mountWithItemPermissions(rows, [OWN_ITEM_PERMISSIONS, allowedLink]);
      wrapper = mounted.wrapper;
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const list = wrapper.findComponent(BlockList);
      const blocks = list.props('expandableBlocks') as {
        canEditItem: (row: FakeJunctionRow) => boolean;
        addExistingItems: (collection: string, items: Record<string, unknown>[]) => void;
      };

      blocks.addExistingItems(BLOCK_COLLECTIONS[0], [{ id: 9, title: 'Foreign' }, { id: 10, title: 'Own' }]);
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const shown = list.props('modelValue') as FakeJunctionRow[];

      expect(mounted.permissionRequests()).toEqual(
        expect.arrayContaining([`${PERMISSIONS_ME}${BLOCK_COLLECTIONS[0]}/9`, allowedLink])
      );
      expect(blocks.canEditItem(shown[1])).toBe(false);
      expect(blocks.canEditItem(shown[2])).toBe(true);

      list.vm.$emit('update-item', 1, { title: 'Foreign edited' });
      list.vm.$emit('update-item', 2, { title: 'Own edited' });
      await vi.advanceTimersByTimeAsync(10);

      const emitted = wrapper.emitted('input')!.at(-1)![0] as { create: Record<string, unknown>[] };
      expect(emitted.create).toEqual([
        { collection: BLOCK_COLLECTIONS[0], item: 9 },
        { collection: BLOCK_COLLECTIONS[0], item: { id: 10, title: 'Own edited' } }
      ]);
    });

    it('checks an item saved in the selector\'s edit drawer again and writes no edit the new answer forbids (G4 #2)', async () => {
      withUpdateAccess('partial');
      const rows = buildJunctionRows(1, BLOCK_COLLECTIONS);
      const allowed = [OWN_ITEM_PERMISSIONS];
      const mounted = mountWithItemPermissions(rows, allowed);
      wrapper = mounted.wrapper;
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const list = wrapper.findComponent(BlockList);
      const blocks = list.props('expandableBlocks') as { canEditItem: (row: FakeJunctionRow) => boolean };
      const shown = list.props('modelValue') as FakeJunctionRow[];
      expect(blocks.canEditItem(shown[0])).toBe(true);

      // Saved as published in the selector: the item filter of the role passes drafts only
      allowed.length = 0;
      wrapper.findComponent(ItemSelectorDrawer).vm.$emit('item-saved', { collection: BLOCK_COLLECTIONS[0], key: rows[0].item!.id });
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      list.vm.$emit('update-item', 0, { title: 'Edited after the save' });
      await vi.advanceTimersByTimeAsync(10);

      expect(mounted.permissionRequests()).toEqual([OWN_ITEM_PERMISSIONS, OWN_ITEM_PERMISSIONS]);
      expect(blocks.canEditItem(shown[0])).toBe(false);
      const emitted = wrapper.emitted('input')?.at(-1)?.[0] as { update?: Record<string, unknown>[] } | undefined;
      expect(emitted?.update ?? []).toEqual([]);
    });

    describe('a save in the selector while its item has unsaved changes (R51)', () => {
      const allowed = (update: boolean) => ({ status: 200, statusText: '', data: { data: { update: { access: update } } } });

      /** Two blocks the role may update; GET /permissions/me answers from `answers` (pending ones stay open) */
      async function mountTwoBlocks() {
        withUpdateAccess('partial');
        const notifications = { add: vi.fn() };
        const withAccess = vi.mocked(useStores).getMockImplementation()!;
        vi.mocked(useStores).mockImplementation(() => ({ ...withAccess(), useNotificationsStore: () => notifications }) as ReturnType<typeof withAccess>);
        const rows = buildJunctionRows(2, BLOCK_COLLECTIONS);
        const mounted = mountInterface(rows);
        wrapper = mounted.wrapper;
        const loadItems = mounted.get.getMockImplementation()!;
        /** Answers an open lookup: true/false as the API does, an Error as a failed request */
        const answers: Array<(update: boolean | Error) => void> = [];
        const permissionAnswers: Array<boolean | undefined> = [true, true];
        mounted.get.mockImplementation(async (url: string, config?: unknown) => {
          if (!url.startsWith(PERMISSIONS_ME)) return loadItems(url, config);
          const next = permissionAnswers.shift();
          return next !== undefined
            ? allowed(next)
            : new Promise((resolve, reject) => { answers.push((update) => (update instanceof Error ? reject(update) : resolve(allowed(update)))); });
        });
        await vi.advanceTimersByTimeAsync(SETTLE_MS);
        const list = wrapper.findComponent(BlockList);
        const lastEmitted = () => wrapper!.emitted('input')!.at(-1)![0] as { update: Array<{ id: number; item: Record<string, unknown> }> };
        /** Directus hands the emitted value back to the field */
        const echo = async () => {
          await wrapper!.setProps({ value: lastEmitted() });
          await vi.advanceTimersByTimeAsync(SETTLE_MS);
        };
        const saveInSelector = async () => {
          wrapper!.findComponent(ItemSelectorDrawer).vm.$emit('item-saved', { collection: BLOCK_COLLECTIONS[0], key: rows[0].item!.id });
          await vi.advanceTimersByTimeAsync(10);
        };
        const baselineRequests = () => mounted.get.mock.calls.filter(([url]) => url === `/items/${JUNCTION_COLLECTION}`).length;
        return { rows, list, lastEmitted, echo, saveInSelector, answers, notifications, baselineRequests };
      }

      it('keeps emitting the edits of an item while it is checked again, and after it is allowed again', async () => {
        const { rows, list, lastEmitted, echo, saveInSelector, answers, baselineRequests } = await mountTwoBlocks();
        list.vm.$emit('update-item', 0, { title: 'A edited' });
        await vi.advanceTimersByTimeAsync(10);
        await echo();
        const loads = baselineRequests();

        await saveInSelector();
        list.vm.$emit('update-item', 1, { title: 'B edited' });
        await vi.advanceTimersByTimeAsync(10);
        const editedBoth = [
          { id: rows[0].id, collection: rows[0].collection, item: { id: rows[0].item!.id, title: 'A edited' } },
          { id: rows[1].id, collection: rows[1].collection, item: { id: rows[1].item!.id, title: 'B edited' } }
        ];
        expect(lastEmitted().update).toEqual(editedBoth);
        await echo();

        answers[0](true);
        await vi.advanceTimersByTimeAsync(SETTLE_MS);
        expect(lastEmitted().update).toEqual(editedBoth);
        expect(baselineRequests()).toBe(loads);
      });

      it('keeps emitting the edits of an item whose re-check failed, keeps it read-only and says only why (R51b)', async () => {
        const { rows, list, lastEmitted, echo, saveInSelector, answers, notifications } = await mountTwoBlocks();
        list.vm.$emit('update-item', 0, { title: 'A edited' });
        await vi.advanceTimersByTimeAsync(10);
        await echo();

        await saveInSelector();
        answers[0](new Error('Service unavailable'));
        await vi.advanceTimersByTimeAsync(SETTLE_MS);
        list.vm.$emit('update-item', 1, { title: 'B edited' });
        await vi.advanceTimersByTimeAsync(10);

        expect(lastEmitted().update).toEqual([
          { id: rows[0].id, collection: rows[0].collection, item: { id: rows[0].item!.id, title: 'A edited' } },
          { id: rows[1].id, collection: rows[1].collection, item: { id: rows[1].item!.id, title: 'B edited' } }
        ]);
        const blocks = list.props('expandableBlocks') as { canEditItem: (row: FakeJunctionRow) => boolean };
        const shown = list.props('modelValue') as FakeJunctionRow[];
        expect(shown[0].item).toEqual({ ...rows[0].item, title: 'A edited' });
        expect(blocks.canEditItem(shown[0])).toBe(false);
        const warnings = notifications.add.mock.calls.map(([notification]) => notification).filter((notification) => notification.type === 'warning');
        expect(warnings).toEqual([expect.objectContaining({ title: 'Some blocks are read-only' })]);
      });

      it('removes the edits of an item it may no longer update from what it emits, says so, and re-adds nothing when it is allowed again', async () => {
        const { rows, list, lastEmitted, echo, saveInSelector, answers, notifications, baselineRequests } = await mountTwoBlocks();
        list.vm.$emit('update-item', 0, { title: 'A edited' });
        list.vm.$emit('update-item', 1, { title: 'B edited' });
        await vi.advanceTimersByTimeAsync(10);
        await echo();
        const loads = baselineRequests();
        const emits = wrapper!.emitted('input')!.length;
        const editedB = { id: rows[1].id, collection: rows[1].collection, item: { id: rows[1].item!.id, title: 'B edited' } };

        // Published in the selector: the item filter of the role passes drafts only
        await saveInSelector();
        answers[0](false);
        await vi.advanceTimersByTimeAsync(SETTLE_MS);

        expect(wrapper!.emitted('input')!.length).toBe(emits + 1);
        // Only A's edits are withdrawn: B's unsaved edits stay
        expect(lastEmitted().update).toEqual([editedB]);
        const shown = list.props('modelValue') as FakeJunctionRow[];
        expect(shown[0].item).toEqual(rows[0].item);
        expect(notifications.add).toHaveBeenCalledWith(expect.objectContaining({
          type: 'warning',
          text: `${rows[0].item!.title} can no longer be edited by you; its unsaved changes were removed so the page can be saved.`
        }));
        await echo();
        expect(baselineRequests()).toBe(loads);

        // Allowed again (e.g. back to draft): nothing removed comes back
        await saveInSelector();
        answers[1](true);
        await vi.advanceTimersByTimeAsync(SETTLE_MS);
        expect(wrapper!.emitted('input')!.length).toBe(emits + 1);
        list.vm.$emit('update-item', 1, { title: 'B edited again' });
        await vi.advanceTimersByTimeAsync(10);
        expect(lastEmitted().update).toEqual([{ ...editedB, item: { ...editedB.item, title: 'B edited again' } }]);
      });
    });

    it('sends no queued permission request once the field is gone (G4 fix 2 #6)', async () => {
      withUpdateAccess('partial');
      const rows = buildJunctionRows(13, BLOCK_COLLECTIONS);
      const mounted = mountInterface(rows);
      wrapper = mounted.wrapper;
      const loadItems = mounted.get.getMockImplementation()!;
      const pending: Array<() => void> = [];
      mounted.get.mockImplementation(async (url: string, config?: unknown) =>
        url.startsWith(PERMISSIONS_ME)
          ? new Promise((resolve) => { pending.push(() => resolve({ status: 200, statusText: '', data: { data: { update: { access: true } } } })); })
          : loadItems(url, config)
      );
      const permissionRequests = () => mounted.get.mock.calls.filter(([url]) => String(url).startsWith(PERMISSIONS_ME)).length;
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      expect(permissionRequests()).toBe(4);

      wrapper.unmount();
      wrapper = undefined;
      pending.forEach((answer) => answer());
      await vi.advanceTimersByTimeAsync(SETTLE_MS);

      expect(permissionRequests()).toBe(4);
    });

    it('[control] with update access "full" asks nothing per item and emits every edit as before', async () => {
      withUpdateAccess('full');
      const rows = buildJunctionRows(2, BLOCK_COLLECTIONS);
      const mounted = mountWithItemPermissions(rows);
      wrapper = mounted.wrapper;
      await vi.advanceTimersByTimeAsync(SETTLE_MS);
      const list = wrapper.findComponent(BlockList);

      list.vm.$emit('update-item', 0, { title: 'Own edited' });
      list.vm.$emit('update-item', 1, { title: 'Foreign edited' });
      await vi.advanceTimersByTimeAsync(10);

      expect(mounted.permissionRequests()).toEqual([]);
      const emitted = wrapper.emitted('input')!.at(-1)![0] as { update: Record<string, unknown>[] };
      expect(emitted.update).toEqual([
        { id: rows[0].id, collection: rows[0].collection, item: { id: rows[0].item!.id, title: 'Own edited' } },
        { id: rows[1].id, collection: rows[1].collection, item: { id: rows[1].item!.id, title: 'Foreign edited' } }
      ]);
    });
  });
});
