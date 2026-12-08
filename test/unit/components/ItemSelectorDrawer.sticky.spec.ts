import { describe, it, expect, vi, afterEach } from 'vitest';
import { nextTick } from 'vue';
import { mount, type VueWrapper } from '@vue/test-utils';
import ItemSelectorDrawer from '@/components/ItemSelectorDrawer.vue';

vi.mock('@/utils/logger-wrapper', () => {
  const scoped = { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), log: vi.fn(), info: vi.fn() };
  return { logger: scoped, logDebug: vi.fn(), logError: vi.fn(), logWarn: vi.fn(), createScopedLogger: vi.fn(() => scoped) };
});

/** ResizeObserver whose callback the test can trigger. */
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  constructor(public callback: (entries: Array<{ borderBoxSize: Array<{ blockSize: number; inlineSize: number }> }>) => void) {
    FakeResizeObserver.instances.push(this);
  }
  observe(): void {}
  disconnect(): void {}
}

const MEASURED_INFO_BAR_SIZE = 64;

function mountDrawer(): VueWrapper {
  return mount(ItemSelectorDrawer, {
    attachTo: document.body,
    props: { open: true, collection: 'pages', items: [], totalItems: 0, currentPage: 1, itemsPerPage: 25 },
    global: {
      components: {
        'v-drawer': {
          props: ['modelValue'],
          template: '<article class="v-drawer" v-if="modelValue"><slot /><slot name="actions" /></article>',
        },
      },
      stubs: {
        ItemSearchPanel: true,
        FieldSettingsMenu: true,
        ItemSelectorTable: true,
        ItemEditDrawer: true,
        'v-pagination': true,
        'v-notice': true,
        'v-button': true,
        'v-icon': true,
      },
      directives: { tooltip: {} },
    },
  });
}

describe('ItemSelectorDrawer sticky layout', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeResizeObserver.instances = [];
    document.body.innerHTML = '';
  });

  it('exposes the measured search info bar size to the sticky table header', async () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const wrapper = mountDrawer();
    await nextTick();

    FakeResizeObserver.instances[0].callback([{ borderBoxSize: [{ blockSize: MEASURED_INFO_BAR_SIZE, inlineSize: 0 }] }]);
    await nextTick();

    const body = wrapper.find('.drawer-collection-body').element as HTMLElement;
    expect(body.style.getPropertyValue('--eb-search-info-bar-block-size')).toBe(`${MEASURED_INFO_BAR_SIZE}px`);
    wrapper.unmount();
  });
});
