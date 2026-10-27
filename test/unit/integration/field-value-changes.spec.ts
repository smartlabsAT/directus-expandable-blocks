import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { shallowMount, type VueWrapper } from '@vue/test-utils';
import { useApi } from '@directus/extensions-sdk';
import InterfaceComponent from '@/interface.vue';
import BlockList from '@/components/BlockList.vue';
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
): { wrapper: VueWrapper; release: () => void; get: ReturnType<typeof vi.fn> } {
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
  return { wrapper, release, get: fake.api.get as unknown as ReturnType<typeof vi.fn> };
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

  it('applies a version delta that arrives after the blocks were loaded', async () => {
    const rows = buildJunctionRows(3, BLOCK_COLLECTIONS);
    wrapper = mountInterface(rows).wrapper;
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    await wrapper.setProps({ value: { create: [], update: [], delete: [rows[2].id] } });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    const shown = wrapper.findComponent(BlockList).props('modelValue') as FakeJunctionRow[];
    expect(shown.map((row) => row.id)).toEqual([rows[0].id, rows[1].id]);
  });
});
