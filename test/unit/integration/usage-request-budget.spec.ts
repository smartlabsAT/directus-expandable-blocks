import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { shallowMount, type VueWrapper } from '@vue/test-utils';
import { useApi, useStores } from '@directus/extensions-sdk';
import InterfaceComponent from '@/interface.vue';
import BlockList from '@/components/BlockList.vue';
import { getUsageService } from '@/services/usage-service';
import { USAGE_RETRY_DEFAULT_DELAY_MS } from '@/services/usage-service';
import type { DirectusApiInstance } from '@/services/api-client.types';
import { logWarn } from '@/utils/logger-wrapper';
import {
  buildJunctionRows,
  createFakeUsageApi,
  provideFakeRelations,
  requestedItemKeys,
  PARENT_COLLECTION,
  PARENT_FIELD,
  PARENT_ID,
  type FakeJunctionRow,
  type FakeUsageApiOptions
} from '../../helpers/fake-usage-api';

vi.mock('@/utils/logger-wrapper', async () =>
  (await import('../../mocks/logger-wrapper-mock')).createLoggerWrapperMock()
);

/** Size of the page from the live finding. */
const BLOCK_COUNT = 99;
const BLOCK_COLLECTIONS = ['content_text', 'content_image', 'content_video'];
/** M2A fields of the Smartlabs data model that can hold the block collections (relevance evaluation, section 8) */
const M2A_FIELD_COUNT = 12;
/** Longer than interface.vue's usage debounce (1000 ms) plus the 429 back-off. */
const SETTLE_MS = 5_000;
const ADDED_ITEM_ID = 1000;

type Fake = ReturnType<typeof createFakeUsageApi>;

async function mountPage(
  options: FakeUsageApiOptions = {},
  user: { admin?: boolean } = {}
): Promise<{ fake: Fake; wrapper: VueWrapper; rows: FakeJunctionRow[] }> {
  const rows = options.junctionRows ?? buildJunctionRows(BLOCK_COUNT, BLOCK_COLLECTIONS);
  const fake = createFakeUsageApi({ ...options, junctionRows: rows });
  provideFakeRelations(fake, onTestFinished, user);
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
  await vi.advanceTimersByTimeAsync(SETTLE_MS);
  return { fake, wrapper, rows };
}

function blockList(wrapper: VueWrapper) {
  return wrapper.findComponent(BlockList);
}

/** M2A fields `parent_<n>.blocks` besides the page's own field */
const otherM2AFields = (count: number) => Array.from({ length: count }, (_, index) => ({ collection: `parent_${index}`, field: 'blocks' }));

describe('usage requests of a 99-block page', () => {
  let wrapper: VueWrapper | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    wrapper?.unmount();
    wrapper = undefined;
    vi.useRealTimers();
  });

  it('checks the usage of all blocks with one request per M2A field that can hold them - not per block or collection', async () => {
    const page = await mountPage({ extraFields: otherM2AFields(M2A_FIELD_COUNT - 1) });
    wrapper = page.wrapper;

    expect(page.fake.usageGets()).toHaveLength(M2A_FIELD_COUNT);
    expect(page.fake.usageGets().every((request) => requestedItemKeys(request.config).length === BLOCK_COUNT)).toBe(true);
    expect(page.fake.extensionRequests()).toHaveLength(0);
    expect(page.fake.tooManyRequests()).toHaveLength(0);
    expect(page.fake.nativeContentGets()).toHaveLength(0);
  });

  it('checks blocks of a collection keyed by another field than id like the others (no "unsupported key" anymore)', async () => {
    const SLUG_COLLECTION = BLOCK_COLLECTIONS[2];
    const rows = buildJunctionRows(BLOCK_COLLECTIONS.length * 2, BLOCK_COLLECTIONS).map((row) =>
      row.collection === SLUG_COLLECTION ? { ...row, item: { slug: `block-${row.id}`, title: row.item!.title } as never } : row
    );
    const fake = createFakeUsageApi({ junctionRows: rows });
    provideFakeRelations(fake, onTestFinished);
    const withRelations = vi.mocked(useStores).getMockImplementation()!;
    vi.mocked(useStores).mockImplementation(() => {
      const stores = withRelations() as Record<string, () => Record<string, unknown>>;
      return {
        ...stores,
        useFieldsStore: () => ({
          ...stores.useFieldsStore(),
          getPrimaryKeyFieldForCollection: (collection: string) => ({ field: collection === SLUG_COLLECTION ? 'slug' : 'id' })
        })
      } as never;
    });
    try {
      vi.mocked(useApi).mockReturnValue(fake.api as unknown as ReturnType<typeof useApi>);
      wrapper = shallowMount(InterfaceComponent, {
        props: { value: rows.map((row) => row.id), collection: PARENT_COLLECTION, field: PARENT_FIELD, primaryKey: PARENT_ID, disabled: false, options: {} }
      });
      await vi.advanceTimersByTimeAsync(SETTLE_MS);

      expect(fake.usageGets()).toHaveLength(1);
      expect(requestedItemKeys(fake.usageGets()[0].config)).toEqual(expect.arrayContaining(['block-3', 'block-6']));
    } finally {
      vi.mocked(useStores).mockImplementation(withRelations);
    }
  });

  it('shows the "used in other places" data for a shared block', async () => {
    const page = await mountPage({
      usageByKey: {
        'content_text:1': [
          { id: PARENT_ID, collection: PARENT_COLLECTION, field: PARENT_FIELD },
          { id: 7, collection: PARENT_COLLECTION, field: PARENT_FIELD }
        ]
      }
    });
    wrapper = page.wrapper;
    const blocks = blockList(wrapper).props('expandableBlocks');

    expect(blocks.getBlockUsageData(page.rows[0])).toMatchObject({ usageCount: 1, externalCount: 1, internalCount: 0 });
    expect(blocks.getBlockUsageData(page.rows[1])).toBeNull();
  });

  it('shows the places found for a role without admin access as "at least" - not as complete (R52)', async () => {
    const page = await mountPage({
      usageByKey: {
        'content_text:1': [
          { id: PARENT_ID, collection: PARENT_COLLECTION, field: PARENT_FIELD },
          { id: 7, collection: PARENT_COLLECTION, field: PARENT_FIELD }
        ]
      }
    }, { admin: false });
    wrapper = page.wrapper;
    const blocks = blockList(wrapper).props('expandableBlocks');

    expect(blocks.getBlockUsageData(page.rows[0])).toMatchObject({ usageCount: 1, externalCount: 1, complete: false });
    expect(blocks.getBlockUsageData(page.rows[1])).toBeNull();
    expect(page.fake.usageGets()).toHaveLength(1);
  });

  it('shows a usage in another collection\'s M2A field (Codex counterexample)', async () => {
    const page = await mountPage({
      usageByKey: {
        'content_text:1': [
          { id: PARENT_ID, collection: PARENT_COLLECTION, field: PARENT_FIELD },
          { id: 3, collection: 'articles', field: 'blocks' }
        ]
      }
    });
    wrapper = page.wrapper;
    const blocks = blockList(wrapper).props('expandableBlocks');

    expect(blocks.getBlockUsageData(page.rows[0])).toMatchObject({
      usageCount: 1,
      externalLocations: [expect.objectContaining({ collection: 'articles', id: 3, field: 'blocks' })]
    });
  });

  it('does not reload usage when the item set is unchanged (reorder)', async () => {
    const page = await mountPage();
    wrapper = page.wrapper;
    const fetchUsage = vi.spyOn(getUsageService(page.fake.api as unknown as DirectusApiInstance), 'fetchUsage');

    const items = blockList(wrapper).props('modelValue') as FakeJunctionRow[];
    await blockList(wrapper).vm.$emit('update:modelValue', [...items].reverse());
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(fetchUsage).not.toHaveBeenCalled();
    expect(page.fake.usageGets()).toHaveLength(1);
  });

  it('requests only the added item when the item set changes', async () => {
    const page = await mountPage();
    wrapper = page.wrapper;

    const items = blockList(wrapper).props('modelValue') as FakeJunctionRow[];
    const added: FakeJunctionRow = {
      id: ADDED_ITEM_ID,
      collection: 'content_text',
      item: { id: ADDED_ITEM_ID, title: 'Added' },
      pages_id: PARENT_ID,
      sort: ADDED_ITEM_ID
    };
    await blockList(wrapper).vm.$emit('update:modelValue', [...items, added]);
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(page.fake.usageGets()).toHaveLength(2);
    expect(requestedItemKeys(page.fake.usageGets().at(-1)?.config)).toEqual([String(ADDED_ITEM_ID)]);
  });

  it('reports unverified usage (no fake "0") when the API stays rate-limited', async () => {
    const page = await mountPage({ forced429Count: Number.POSITIVE_INFINITY });
    wrapper = page.wrapper;
    const blocks = blockList(wrapper).props('expandableBlocks');

    // One request plus one retry for the page's M2A field, no request per block
    expect(page.fake.usageGets()).toHaveLength(2);
    expect(page.fake.nativeContentGets()).toHaveLength(0);
    expect(logWarn).toHaveBeenCalledTimes(1);
    expect(blocks.getBlockUsageData(page.rows[0])).toBeNull();
    expect(USAGE_RETRY_DEFAULT_DELAY_MS).toBeLessThan(SETTLE_MS);
  });

  it('refreshes usage once after the page was saved', async () => {
    const page = await mountPage();
    wrapper = page.wrapper;

    // After a save Directus hands the field back as the saved key array (here a reordered one, as after
    // saving a drag-and-drop change). Any external value change reloads the blocks and refreshes usage once;
    // a save that leaves the key array unchanged needs no reload.
    await wrapper.setProps({ value: page.rows.map((row) => row.id).reverse() });
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(page.fake.usageGets()).toHaveLength(2);
    expect(page.fake.tooManyRequests()).toHaveLength(0);
  });
});
