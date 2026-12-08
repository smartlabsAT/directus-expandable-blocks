import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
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
  EXTENSION_LIMITER_LIMIT,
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
/** One /detail request per collection plus one health probe per session. */
const MAX_EXTENSION_REQUESTS_ON_OPEN = BLOCK_COLLECTIONS.length + 1;
/** Longer than interface.vue's usage debounce (1000 ms) plus the 429 back-off. */
const SETTLE_MS = 5_000;
/** Budget left in the limiter window when other tabs already used most of it. */
const NEARLY_EXHAUSTED_BUDGET = 5;
const ADDED_ITEM_ID = 1000;

type Fake = ReturnType<typeof createFakeUsageApi>;

async function mountPage(options: FakeUsageApiOptions = {}): Promise<{ fake: Fake; wrapper: VueWrapper; rows: FakeJunctionRow[] }> {
  const rows = options.junctionRows ?? buildJunctionRows(BLOCK_COUNT, BLOCK_COLLECTIONS);
  const fake = createFakeUsageApi({ ...options, junctionRows: rows });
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

  it('loads usage with one request per collection and no 429', async () => {
    const page = await mountPage();
    wrapper = page.wrapper;

    expect(page.fake.detailPosts()).toHaveLength(BLOCK_COLLECTIONS.length);
    expect(page.fake.healthGets()).toHaveLength(1);
    expect(page.fake.extensionRequests().length).toBeLessThanOrEqual(MAX_EXTENSION_REQUESTS_ON_OPEN);
    expect(page.fake.tooManyRequests()).toHaveLength(0);
    expect(page.fake.nativeContentGets()).toHaveLength(0);
  });

  it('never sends blocks of a collection keyed by another field than id to the usage API (G4 #8)', async () => {
    const SLUG_COLLECTION = BLOCK_COLLECTIONS[2];
    const defaultStores = vi.mocked(useStores).getMockImplementation()!;
    vi.mocked(useStores).mockImplementation(() => {
      const stores = defaultStores() as Record<string, () => Record<string, unknown>>;
      return {
        ...stores,
        useFieldsStore: () => ({
          ...stores.useFieldsStore(),
          getPrimaryKeyFieldForCollection: (collection: string) => ({ field: collection === SLUG_COLLECTION ? 'slug' : 'id' })
        })
      } as never;
    });
    try {
      const rows = buildJunctionRows(BLOCK_COLLECTIONS.length * 2, BLOCK_COLLECTIONS).map((row) =>
        row.collection === SLUG_COLLECTION ? { ...row, item: { slug: `block-${row.id}`, title: row.item!.title } as never } : row
      );
      const page = await mountPage({ junctionRows: rows });
      wrapper = page.wrapper;

      expect(page.fake.detailPosts().map((request) => request.url).sort()).toEqual(
        BLOCK_COLLECTIONS.filter((collection) => collection !== SLUG_COLLECTION).map((collection) => `/expandable-blocks-api/${collection}/detail`).sort()
      );
    } finally {
      vi.mocked(useStores).mockImplementation(defaultStores);
    }
  });

  it('stays within a nearly exhausted limiter window', async () => {
    const page = await mountPage({ limiterLimit: NEARLY_EXHAUSTED_BUDGET });
    wrapper = page.wrapper;

    expect(page.fake.tooManyRequests()).toHaveLength(0);
    expect(MAX_EXTENSION_REQUESTS_ON_OPEN).toBeLessThan(EXTENSION_LIMITER_LIMIT);
  });

  it('shows the "used in other places" data for a shared block', async () => {
    const page = await mountPage({
      usageByKey: {
        'content_text:1': [
          { id: PARENT_ID, collection: PARENT_COLLECTION, field: 'content' },
          { id: 7, collection: PARENT_COLLECTION, field: 'content' }
        ]
      }
    });
    wrapper = page.wrapper;
    const blocks = blockList(wrapper).props('expandableBlocks');

    expect(blocks.getBlockUsageData(page.rows[0])).toMatchObject({ usageCount: 1, externalCount: 1, internalCount: 0 });
    expect(blocks.getBlockUsageData(page.rows[1])).toBeNull();
  });

  it('does not reload usage when the item set is unchanged (reorder)', async () => {
    const page = await mountPage();
    wrapper = page.wrapper;
    const fetchUsage = vi.spyOn(getUsageService(page.fake.api as unknown as DirectusApiInstance), 'fetchUsage');

    const items = blockList(wrapper).props('modelValue') as FakeJunctionRow[];
    await blockList(wrapper).vm.$emit('update:modelValue', [...items].reverse());
    await vi.advanceTimersByTimeAsync(SETTLE_MS);

    expect(fetchUsage).not.toHaveBeenCalled();
    expect(page.fake.detailPosts()).toHaveLength(BLOCK_COLLECTIONS.length);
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

    expect(page.fake.detailPosts()).toHaveLength(BLOCK_COLLECTIONS.length + 1);
    expect(page.fake.detailPosts().at(-1)?.body.ids).toEqual([ADDED_ITEM_ID]);
  });

  it('reports unverified usage (no fake "0") when the API stays rate-limited', async () => {
    const page = await mountPage({ forced429Count: Number.POSITIVE_INFINITY });
    wrapper = page.wrapper;
    const blocks = blockList(wrapper).props('expandableBlocks');

    // One request plus one retry per collection, no native fallback per block
    expect(page.fake.detailPosts()).toHaveLength(2 * BLOCK_COLLECTIONS.length);
    expect(page.fake.nativeContentGets()).toHaveLength(0);
    expect(logWarn).toHaveBeenCalledTimes(BLOCK_COLLECTIONS.length);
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

    expect(page.fake.detailPosts()).toHaveLength(2 * BLOCK_COLLECTIONS.length);
    expect(page.fake.tooManyRequests()).toHaveLength(0);
  });
});
