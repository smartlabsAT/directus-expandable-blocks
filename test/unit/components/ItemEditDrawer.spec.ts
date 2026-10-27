import { describe, it, expect, vi, beforeEach } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import ItemEditDrawer from '@/components/ItemEditDrawer.vue';

vi.mock('@directus/extensions-sdk', () => ({
  useApi: vi.fn(() => ({})),
  useStores: vi.fn(() => ({
    useFieldsStore: () => ({
      getFieldsForCollection: () => [{ field: 'title', name: 'Title', type: 'string', meta: { required: true }, schema: { default_value: null } }]
    }),
    useCollectionsStore: () => ({ getCollection: () => ({ collection: 'headline', name: 'Headline', meta: {} }) })
  }))
}));

const { apiClient } = vi.hoisted(() => ({
  apiClient: {
    loadItemWithRelations: vi.fn(),
    updateItem: vi.fn()
  }
}));
vi.mock('@/services/api-client', () => ({ createApiClient: vi.fn(() => apiClient) }));

beforeEach(() => {
  apiClient.loadItemWithRelations.mockReset().mockResolvedValue({ id: 7, title: 'Shared headline' });
  apiClient.updateItem.mockReset().mockResolvedValue({});
});

const stubs = {
  'v-drawer': { template: '<div class="v-drawer"><slot name="actions" /><slot /></div>', props: ['modelValue', 'title', 'icon'] },
  'v-button': { template: '<button class="v-button"><slot /></button>', props: ['icon', 'secondary', 'disabled', 'loading', 'kind'] },
  'v-icon': { template: '<i class="v-icon" />', props: ['name'] },
  'v-notice': { template: '<div class="v-notice" :data-type="type"><slot /></div>', props: ['type', 'icon'] },
  'v-form': {
    template: '<form class="v-form" />',
    props: ['modelValue', 'fields', 'loading', 'initialValues', 'primaryKey', 'validationErrors'],
    emits: ['update:modelValue']
  },
  'v-progress-circular': { template: '<div class="v-progress-circular" />' },
  'v-dialog': { template: '<div class="v-dialog"><slot /></div>', props: ['modelValue'] },
  'v-sheet': { template: '<div class="v-sheet"><slot /></div>' }
};

const tooltip = {
  mounted(el: HTMLElement, binding: { value: string }) {
    el.setAttribute('data-tooltip', binding.value);
  }
};

async function mountDrawer() {
  const wrapper = mount(ItemEditDrawer, {
    props: { modelValue: true, collection: 'headline', primaryKey: 7 },
    global: { stubs, directives: { tooltip } }
  });
  await flushPromises();
  return wrapper;
}

describe('ItemEditDrawer', () => {
  it('says that saving updates the item immediately everywhere it is used', async () => {
    const wrapper = await mountDrawer();

    const notice = wrapper.find('.eb-item-edit-drawer .v-notice[data-type="warning"]');
    expect(notice.exists()).toBe(true);
    expect(notice.text()).toContain('Saving here updates this item immediately everywhere it is used');
    expect(notice.text()).toContain("independent of this page's Save and drafts");
  });

  it('does not save an item whose required field was cleared', async () => {
    const wrapper = await mountDrawer();
    const form = wrapper.findComponent(stubs['v-form']);

    await form.vm.$emit('update:modelValue', { title: null });
    await wrapper.find('.v-button[data-tooltip]').trigger('click');
    await flushPromises();

    expect(apiClient.updateItem).not.toHaveBeenCalled();
    expect(form.props('validationErrors')).toEqual([{ collection: 'headline', field: 'title', type: 'nnull' }]);
  });

  it('saves valid edits', async () => {
    const wrapper = await mountDrawer();

    await wrapper.findComponent(stubs['v-form']).vm.$emit('update:modelValue', { title: 'New title' });
    await wrapper.find('.v-button[data-tooltip]').trigger('click');
    await flushPromises();

    expect(apiClient.updateItem).toHaveBeenCalledWith('headline', 7, { title: 'New title' });
  });

  it('labels the save button "Save item now"', async () => {
    const wrapper = await mountDrawer();

    expect(wrapper.find('.v-button[data-tooltip]').attributes('data-tooltip')).toBe('Save item now');
  });
});

describe('ItemEditDrawer field permissions', () => {
  it('hides fields the user may not read and shows fields outside the update permission read-only', async () => {
    const { useStores } = vi.mocked(await import('@directus/extensions-sdk'));
    useStores.mockReturnValueOnce({
      useFieldsStore: () => ({
        getFieldsForCollection: () => [{ field: 'title', meta: {} }, { field: 'body', meta: {} }, { field: 'secret', meta: {} }]
      }),
      useCollectionsStore: () => ({ getCollection: () => ({ collection: 'headline', name: 'Headline', meta: {} }) }),
      usePermissionsStore: () => ({
        hasPermission: () => true,
        getPermission: (_collection: string, action: string) =>
          action === 'read' ? { access: 'full', fields: ['id', 'title', 'body'] } : { access: 'full', fields: ['title'] }
      }),
      useUserStore: () => ({ isAdmin: false })
    } as never);

    const wrapper = await mountDrawer();
    const fields = wrapper.findComponent(stubs['v-form']).props('fields') as Array<{ field: string; meta?: { readonly?: boolean } }>;

    expect(fields.map((field) => [field.field, !!field.meta?.readonly])).toEqual([['title', false], ['body', true]]);
  });
});
