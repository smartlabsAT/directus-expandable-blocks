import { describe, it, expect, vi, afterEach } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { useApi } from '@directus/extensions-sdk';
import UsagePopover from '@/components/UsagePopover.vue';
import { getUsageService } from '@/services/usage-service';
import type { DirectusApiInstance } from '@/services/api-client.types';
import { createNativeUsageApi } from '../../helpers/fake-usage-api';

// A no-op tooltip directive so the template's v-tooltip usages resolve during mount.
const tooltip = { mounted() {}, updated() {}, unmounted() {} };

/**
 * Stub that renders its default slot and forwards native clicks as component clicks.
 * `emits` keeps the parent's listener off the root element, as in the real components.
 */
function clickable(className: string) {
  return { emits: ['click'], template: `<div class="${className}" @click="$emit('click', $event)"><slot /></div>` };
}

function mountPopover(item: Record<string, unknown>, collection = 'pages') {
  return mount(UsagePopover, {
    props: {
      itemRelations: [{ collection, field: 'blocks', count: 1, items: [item] }],
    },
    global: {
      directives: { tooltip },
      stubs: {
        'v-menu': { template: '<div><slot name="activator" :toggle="() => {}" /><slot /></div>' },
        'v-list': clickable('v-list'),
        'v-list-item': clickable('v-list-item'),
        'v-list-item-content': clickable('v-list-item-content'),
        'v-list-item-title': clickable('v-list-item-title'),
        'v-list-item-icon': true,
        'v-list-item-subtitle': true,
        'v-button': { emits: ['click'], template: `<button @click="$emit('click', $event)"><slot /></button>` },
        'v-icon': true,
        'v-chip': true,
        'v-divider': true,
      },
    },
  });
}

async function clickOpenInNewTab(wrapper: ReturnType<typeof mountPopover>) {
  await wrapper.find('button.usage-item-link').trigger('click');
}

describe('UsagePopover.vue open in new tab', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('opens a same-origin edit_url without opener and referrer', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);

    await clickOpenInNewTab(mountPopover({ id: 7, edit_url: '/admin/content/pages/7' }));

    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(
      `${window.location.origin}/admin/content/pages/7`,
      '_blank',
      'noopener,noreferrer',
    );
  });

  it.each(['javascript:alert(document.cookie)', 'https://evil.example/login', '//evil.example/login'])(
    'falls back to the admin route for the untrusted edit_url %j',
    async (editUrl) => {
      const open = vi.spyOn(window, 'open').mockImplementation(() => null);

      await clickOpenInNewTab(mountPopover({ id: 7, edit_url: editUrl }));

      expect(open).toHaveBeenCalledWith(
        `${window.location.origin}/admin/content/pages/7`,
        '_blank',
        'noopener,noreferrer',
      );
    },
  );

  it('encodes collection and primary key of the fallback route', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);

    await clickOpenInNewTab(mountPopover({ id: 'a/b?c' }));

    expect(open).toHaveBeenCalledWith(
      `${window.location.origin}/admin/content/pages/a%2Fb%3Fc`,
      '_blank',
      'noopener,noreferrer',
    );
  });

  it('opens nothing when no safe route can be built', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);

    await clickOpenInNewTab(mountPopover({ id: 7 }, '..'));

    expect(open).not.toHaveBeenCalled();
  });
});

describe('UsagePopover.vue with primary key 0 (G4 #3)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('offers to open a place whose primary key is 0', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);

    await clickOpenInNewTab(mountPopover({ id: 0 }));

    expect(open).toHaveBeenCalledWith(`${window.location.origin}/admin/content/pages/0`, '_blank', 'noopener,noreferrer');
  });
});

describe('UsagePopover.vue usage that is no list (G4 #6)', () => {
  it('counts nothing instead of failing for usage that is not a list', () => {
    const wrapper = mount(UsagePopover, {
      // e.g. the inherited Object.prototype.constructor of a plain usage map
      props: { itemRelations: Object as never },
      global: { directives: { tooltip }, stubs: { 'v-menu': { template: '<div><slot name="activator" :toggle="() => {}" /></div>' }, 'v-chip': { template: '<span class="usage-chip"><slot /></span>' }, 'v-icon': true } },
    });

    expect(wrapper.find('.usage-chip').text()).toBe('0');
  });
});

describe('UsagePopover.vue places found and their titles', () => {
  const pages = (complete?: boolean) => ({
    collection: 'pages',
    field: 'content',
    count: 2,
    items: [{ id: 5, collection: 'pages', field: 'content' }, { id: 6, collection: 'pages', field: 'content' }],
    ...(complete === undefined ? {} : { complete })
  });

  function mountWithChip(itemRelations: unknown[]) {
    return mount(UsagePopover, {
      props: { itemRelations: itemRelations as never },
      global: {
        directives: { tooltip },
        stubs: {
          'v-menu': { template: '<div><slot name="activator" :toggle="() => {}" /><slot /></div>' },
          'v-chip': { emits: ['click'], template: '<span class="usage-chip" @click="$emit(\'click\', $event)"><slot /></span>' },
          'v-list': clickable('v-list'),
          'v-list-item': clickable('v-list-item'),
          'v-list-item-content': clickable('v-list-item-content'),
          'v-list-item-title': clickable('v-list-item-title'),
          'v-list-item-icon': true,
          'v-list-item-subtitle': true,
          'v-button': true,
          'v-icon': true,
          'v-divider': true,
        },
      },
    });
  }

  it('shows the places found of usage that is not complete as "at least" (R52)', () => {
    const wrapper = mountWithChip([pages(false)]);

    expect(wrapper.find('.usage-chip').text()).toBe('2+');
    expect(wrapper.text()).toContain('This item is used at least in:');
  });

  it('shows complete usage as it is', () => {
    const wrapper = mountWithChip([pages(true)]);

    expect(wrapper.find('.usage-chip').text()).toBe('2');
    expect(wrapper.text()).toContain('This item is used in:');
  });

  it('loads the titles of the places when it is opened, once; a place without one keeps its key', async () => {
    const fake = createNativeUsageApi({
      relations: [],
      tables: { pages: [{ id: 5, title: 'Home' }] },
      displayTemplates: { pages: '{{title}}' }
    });
    getUsageService(fake.api as unknown as DirectusApiInstance, fake.schema);
    vi.mocked(useApi).mockReturnValueOnce(fake.api as never);
    const wrapper = mountWithChip([pages()]);
    expect(fake.titleGets()).toHaveLength(0);

    await wrapper.find('.usage-chip').trigger('click');
    await flushPromises();
    await wrapper.find('.usage-chip').trigger('click');
    await flushPromises();

    expect(fake.titleGets()).toHaveLength(1);
    expect(wrapper.findAll('.usage-item-title').map((title) => title.text())).toEqual(['Home', '#6']);
  });

  it('loads titles again when the places it lists change', async () => {
    const fake = createNativeUsageApi({
      relations: [],
      tables: { pages: [{ id: 5, title: 'Home' }, { id: 7, title: 'Contact' }] },
      displayTemplates: { pages: '{{title}}' }
    });
    getUsageService(fake.api as unknown as DirectusApiInstance, fake.schema);
    vi.mocked(useApi).mockReturnValueOnce(fake.api as never);
    const wrapper = mountWithChip([pages()]);
    await wrapper.find('.usage-chip').trigger('click');
    await flushPromises();

    const moved = { ...pages(), count: 3, items: [...pages().items, { id: 7, collection: 'pages', field: 'content' }] };
    await wrapper.setProps({ itemRelations: [moved] as never });
    await wrapper.find('.usage-chip').trigger('click');
    await flushPromises();

    expect(fake.titleGets()).toHaveLength(2);
    expect(wrapper.findAll('.usage-item-title').map((title) => title.text())).toEqual(['Home', '#6', 'Contact']);
  });
});
