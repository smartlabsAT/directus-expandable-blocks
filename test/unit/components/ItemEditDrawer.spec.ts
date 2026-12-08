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
    props: ['modelValue', 'fields', 'loading', 'initialValues', 'primaryKey', 'validationErrors', 'disabled'],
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

describe('ItemEditDrawer under an update permission with an item filter (#8)', () => {
  const ITEM_PERMISSIONS_URL = '/permissions/me/headline/7';
  const answer = (update: boolean) => ({ data: { data: { update: { access: update } } } });

  /** A role whose update access on the collection is `update`; the API answers GET /permissions/me with `get` */
  async function mountWithAccess(update: 'full' | 'partial', get: ReturnType<typeof vi.fn>) {
    const { useStores, useApi } = vi.mocked(await import('@directus/extensions-sdk'));
    useApi.mockReturnValueOnce({ get } as never);
    useStores.mockReturnValueOnce({
      useFieldsStore: () => ({ getFieldsForCollection: () => [{ field: 'title', meta: {} }] }),
      useCollectionsStore: () => ({ getCollection: () => ({ collection: 'headline', name: 'Headline', meta: {} }) }),
      usePermissionsStore: () => ({
        hasPermission: () => true,
        getPermission: (_collection: string, action: string) => ({ access: action === 'update' ? update : 'full', fields: ['*'] })
      }),
      useUserStore: () => ({ isAdmin: false })
    } as never);
    const wrapper = await mountDrawer();
    const form = () => wrapper.findComponent(stubs['v-form']);
    const saveButton = () => wrapper.findAllComponents(stubs['v-button']).find((button) => button.attributes('data-tooltip') === 'Save item now')!;
    const readOnlyNotice = () => wrapper.find('.read-only-notice');
    return { wrapper, form, saveButton, readOnlyNotice };
  }

  it('keeps an item of another user read-only and never saves it', async () => {
    const get = vi.fn().mockResolvedValue(answer(false));
    const { form, saveButton, readOnlyNotice } = await mountWithAccess('partial', get);

    await form().vm.$emit('update:modelValue', { title: 'Foreign edited' });
    await saveButton().trigger('click');
    await flushPromises();

    expect(get).toHaveBeenCalledWith(ITEM_PERMISSIONS_URL);
    expect(form().props('disabled')).toBe(true);
    expect(saveButton().props('disabled')).toBe(true);
    expect(readOnlyNotice().text()).toBe("Read-only: You don't have permission to update this item");
    expect(apiClient.updateItem).not.toHaveBeenCalled();
  });

  it('lets the user edit and save an item the item filter allows', async () => {
    const get = vi.fn().mockResolvedValue(answer(true));
    const { form, saveButton, readOnlyNotice } = await mountWithAccess('partial', get);

    await form().vm.$emit('update:modelValue', { title: 'Own edited' });
    expect(form().props('disabled')).toBe(false);
    expect(saveButton().props('disabled')).toBe(false);
    expect(readOnlyNotice().exists()).toBe(false);
    await saveButton().trigger('click');
    await flushPromises();

    expect(apiClient.updateItem).toHaveBeenCalledWith('headline', 7, { title: 'Own edited' });
  });

  it('keeps the form read-only without a denial while the answer is loading', async () => {
    const get = vi.fn(() => new Promise(() => {}));
    const { form, saveButton, readOnlyNotice } = await mountWithAccess('partial', get);

    await form().vm.$emit('update:modelValue', { title: 'Edited' });

    expect(form().props('disabled')).toBe(true);
    expect(saveButton().props('disabled')).toBe(true);
    expect(readOnlyNotice().exists()).toBe(false);
  });

  it('keeps the form read-only and says so when the permission could not be checked (fail closed)', async () => {
    const get = vi.fn().mockRejectedValue(new Error('Service unavailable'));
    const { form, readOnlyNotice } = await mountWithAccess('partial', get);

    expect(form().props('disabled')).toBe(true);
    expect(readOnlyNotice().text()).toBe('Read-only: The permissions of this item could not be checked');
  });

  it('[control] asks nothing per item with update access "full"', async () => {
    const get = vi.fn();
    const { form, saveButton } = await mountWithAccess('full', get);

    await form().vm.$emit('update:modelValue', { title: 'Edited' });

    expect(get).not.toHaveBeenCalled();
    expect(form().props('disabled')).toBe(false);
    expect(saveButton().props('disabled')).toBe(false);
  });
});

describe('ItemEditDrawer answers of an older request (G4 #1)', () => {
  /** loadItemWithRelations answers only when the test resolves the request of a key */
  function deferredLoads() {
    const pending = new Map<string, (item: Record<string, unknown>) => void>();
    apiClient.loadItemWithRelations.mockImplementation((_collection: string, key: string | number) =>
      new Promise((resolve) => { pending.set(String(key), resolve); }));
    return (key: number, item: Record<string, unknown>) => pending.get(String(key))!(item);
  }
  const form = (wrapper: ReturnType<typeof mount>) => wrapper.findComponent(stubs['v-form']);
  const saveButton = (wrapper: ReturnType<typeof mount>) =>
    wrapper.findAllComponents(stubs['v-button']).find((button) => button.attributes('data-tooltip') === 'Save item now')!;

  it('shows the item opened last and saves only to it, when the item opened before answers later', async () => {
    const answer = deferredLoads();
    const wrapper = mount(ItemEditDrawer, {
      props: { modelValue: true, collection: 'headline', primaryKey: 7 },
      global: { stubs, directives: { tooltip } }
    });
    await flushPromises();
    // Closed before item 7 answered, then opened for item 8
    await wrapper.setProps({ modelValue: false });
    await wrapper.setProps({ modelValue: true, primaryKey: 8 });

    answer(8, { id: 8, title: 'Item B' });
    await flushPromises();
    answer(7, { id: 7, title: 'Item A' });
    await flushPromises();

    expect(form(wrapper).props('initialValues')).toEqual({ id: 8, title: 'Item B' });
    expect(form(wrapper).props('primaryKey')).toBe(8);
    await form(wrapper).vm.$emit('update:modelValue', { title: 'B fixed' });
    await saveButton(wrapper).trigger('click');
    await flushPromises();

    expect(apiClient.updateItem).toHaveBeenCalledTimes(1);
    expect(apiClient.updateItem).toHaveBeenCalledWith('headline', 8, { title: 'B fixed' });
  });

  it('ignores the answer of the item shown before when another item is opened in the open drawer', async () => {
    const answer = deferredLoads();
    const wrapper = mount(ItemEditDrawer, {
      props: { modelValue: true, collection: 'headline', primaryKey: 7 },
      global: { stubs, directives: { tooltip } }
    });
    await flushPromises();
    await wrapper.setProps({ primaryKey: 8 });

    answer(8, { id: 8, title: 'Item B' });
    await flushPromises();
    answer(7, { id: 7, title: 'Item A' });
    await flushPromises();

    expect(form(wrapper).props('initialValues')).toEqual({ id: 8, title: 'Item B' });
  });

  it('shows nothing of an answer that arrives after the drawer was closed', async () => {
    const answer = deferredLoads();
    const wrapper = mount(ItemEditDrawer, {
      props: { modelValue: true, collection: 'headline', primaryKey: 7 },
      global: { stubs, directives: { tooltip } }
    });
    await flushPromises();
    await wrapper.setProps({ modelValue: false });

    answer(7, { id: 7, title: 'Item A' });
    await flushPromises();

    expect(form(wrapper).exists()).toBe(false);
  });

  it('keeps the item opened last read-only when the permission of the item opened before answers later', async () => {
    const { useStores, useApi } = vi.mocked(await import('@directus/extensions-sdk'));
    const permissionAnswers = new Map<string, (update: boolean) => void>();
    const get = vi.fn((url: string) => new Promise((resolve) => {
      permissionAnswers.set(url, (update: boolean) => resolve({ data: { data: { update: { access: update } } } }));
    }));
    useApi.mockReturnValueOnce({ get } as never);
    useStores.mockReturnValueOnce({
      useFieldsStore: () => ({ getFieldsForCollection: () => [{ field: 'title', meta: {} }] }),
      useCollectionsStore: () => ({ getCollection: () => ({ collection: 'headline', name: 'Headline', meta: {} }) }),
      usePermissionsStore: () => ({
        hasPermission: () => true,
        getPermission: (_collection: string, action: string) => ({ access: action === 'update' ? 'partial' : 'full', fields: ['*'] })
      }),
      useUserStore: () => ({ isAdmin: false })
    } as never);
    apiClient.loadItemWithRelations.mockImplementation(async (_collection: string, key: number) => ({ id: key, title: `Item ${key}` }));
    const wrapper = mount(ItemEditDrawer, {
      props: { modelValue: true, collection: 'headline', primaryKey: 7 },
      global: { stubs, directives: { tooltip } }
    });
    await flushPromises();
    await wrapper.setProps({ modelValue: false });
    await wrapper.setProps({ modelValue: true, primaryKey: 8 });
    await flushPromises();

    permissionAnswers.get('/permissions/me/headline/8')!(false);
    await flushPromises();
    permissionAnswers.get('/permissions/me/headline/7')!(true);
    await flushPromises();

    expect(form(wrapper).props('initialValues')).toEqual({ id: 8, title: 'Item 8' });
    expect(form(wrapper).props('disabled')).toBe(true);
    expect(saveButton(wrapper).props('disabled')).toBe(true);
  });
});

describe('ItemEditDrawer when a save answers after another item was opened', () => {
  const form = (wrapper: ReturnType<typeof mount>) => wrapper.findComponent(stubs['v-form']);
  const saveButton = (wrapper: ReturnType<typeof mount>) =>
    wrapper.findAllComponents(stubs['v-button']).find((button) => button.attributes('data-tooltip') === 'Save item now')!;

  /** Saves item 7 (the save stays open), closes the drawer, opens item 8 and edits it */
  async function saveThenOpenAnother(save: Promise<unknown>) {
    apiClient.loadItemWithRelations.mockImplementation(async (_collection: string, key: number) => ({ id: key, title: `Item ${key}` }));
    apiClient.updateItem.mockReturnValueOnce(save);
    const wrapper = mount(ItemEditDrawer, {
      props: { modelValue: true, collection: 'headline', primaryKey: 7 },
      global: { stubs, directives: { tooltip } }
    });
    await flushPromises();
    await form(wrapper).vm.$emit('update:modelValue', { title: 'A edited' });
    await saveButton(wrapper).trigger('click');
    await flushPromises();
    await wrapper.setProps({ modelValue: false });
    await wrapper.setProps({ modelValue: true, primaryKey: 8 });
    await flushPromises();
    await form(wrapper).vm.$emit('update:modelValue', { title: 'B edited' });
    return wrapper;
  }

  it('keeps the edits of the item opened later and its drawer open when the earlier save succeeds', async () => {
    let succeed: (value: unknown) => void = () => {};
    const wrapper = await saveThenOpenAnother(new Promise((resolve) => { succeed = resolve; }));

    succeed({});
    await flushPromises();

    expect(apiClient.updateItem).toHaveBeenCalledWith('headline', 7, { title: 'A edited' });
    expect(wrapper.emitted('saved')).toEqual([[{ collection: 'headline', key: 7 }]]);
    expect(wrapper.emitted('update:model-value')).toBeUndefined();
    expect(form(wrapper).props('modelValue')).toEqual({ title: 'B edited' });
    expect(form(wrapper).props('primaryKey')).toBe(8);
  });

  it('shows no validation errors of the earlier item on the item opened later when the earlier save fails', async () => {
    let fail: (error: unknown) => void = () => {};
    const wrapper = await saveThenOpenAnother(new Promise((_resolve, reject) => { fail = reject; }));

    fail(Object.assign(new Error('Validation failed'), { response: { data: { errors: [{ field: 'title', type: 'unique' }] } } }));
    await flushPromises();

    expect(form(wrapper).props('validationErrors')).toEqual([]);
    expect(form(wrapper).props('modelValue')).toEqual({ title: 'B edited' });
  });
});

describe('ItemEditDrawer while a save runs (G4 fix 2 #5)', () => {
  const form = (wrapper: ReturnType<typeof mount>) => wrapper.findComponent(stubs['v-form']);
  const saveButton = (wrapper: ReturnType<typeof mount>) =>
    wrapper.findAllComponents(stubs['v-button']).find((button) => button.attributes('data-tooltip') === 'Save item now')!;

  async function mountItem(key: number) {
    apiClient.loadItemWithRelations.mockImplementation(async (_collection: string, itemKey: number) => ({ id: itemKey, title: `Item ${itemKey}` }));
    const wrapper = mount(ItemEditDrawer, {
      props: { modelValue: true, collection: 'headline', primaryKey: key },
      global: { stubs, directives: { tooltip } }
    });
    await flushPromises();
    return wrapper;
  }

  it('keeps the form read-only until the save answered, so nothing typed meanwhile is lost', async () => {
    let succeed: (value: unknown) => void = () => {};
    apiClient.updateItem.mockReturnValueOnce(new Promise((resolve) => { succeed = resolve; }));
    const wrapper = await mountItem(7);
    await form(wrapper).vm.$emit('update:modelValue', { title: 'eins' });
    await saveButton(wrapper).trigger('click');
    await flushPromises();

    expect(form(wrapper).props('disabled')).toBe(true);
    expect(saveButton(wrapper).props('loading')).toBe(true);

    succeed({});
    await flushPromises();
    expect(wrapper.emitted('update:model-value')).toEqual([[false]]);
  });

  it('keeps the saving state of the item opened later when the save of the item before answers', async () => {
    let succeedA: (value: unknown) => void = () => {};
    apiClient.updateItem
      .mockReturnValueOnce(new Promise((resolve) => { succeedA = resolve; }))
      .mockReturnValueOnce(new Promise(() => {}));
    const wrapper = await mountItem(7);
    await form(wrapper).vm.$emit('update:modelValue', { title: 'A edited' });
    await saveButton(wrapper).trigger('click');
    await flushPromises();
    await wrapper.setProps({ modelValue: false });
    await wrapper.setProps({ modelValue: true, primaryKey: 8 });
    await flushPromises();

    // The item opened later is not blocked by the save of the item before
    expect(form(wrapper).props('disabled')).toBe(false);
    await form(wrapper).vm.$emit('update:modelValue', { title: 'B edited' });
    await saveButton(wrapper).trigger('click');
    await flushPromises();
    succeedA({});
    await flushPromises();

    expect(apiClient.updateItem).toHaveBeenLastCalledWith('headline', 8, { title: 'B edited' });
    expect(saveButton(wrapper).props('loading')).toBe(true);
    expect(form(wrapper).props('disabled')).toBe(true);
  });
});

describe('ItemEditDrawer reopened for the item whose save still runs (G4 fix 2 #4)', () => {
  it('checks the permission of the item again after the save and stays read-only until it is known', async () => {
    const { useStores, useApi } = vi.mocked(await import('@directus/extensions-sdk'));
    const answers: Array<(update: boolean) => void> = [];
    const get = vi.fn(() => new Promise((resolve) => {
      answers.push((update: boolean) => resolve({ data: { data: { update: { access: update } } } }));
    }));
    useApi.mockReturnValueOnce({ get } as never);
    useStores.mockReturnValueOnce({
      useFieldsStore: () => ({ getFieldsForCollection: () => [{ field: 'title', meta: {} }] }),
      useCollectionsStore: () => ({ getCollection: () => ({ collection: 'headline', name: 'Headline', meta: {} }) }),
      usePermissionsStore: () => ({
        hasPermission: () => true,
        getPermission: (_collection: string, action: string) => ({ access: action === 'update' ? 'partial' : 'full', fields: ['*'] })
      }),
      useUserStore: () => ({ isAdmin: false })
    } as never);
    apiClient.loadItemWithRelations.mockImplementation(async () => ({ id: 7, title: 'Draft' }));
    let commit: (value: unknown) => void = () => {};
    apiClient.updateItem.mockReturnValueOnce(new Promise((resolve) => { commit = resolve; }));
    const wrapper = mount(ItemEditDrawer, {
      props: { modelValue: true, collection: 'headline', primaryKey: 7 },
      global: { stubs, directives: { tooltip } }
    });
    await flushPromises();
    answers[0](true);
    await flushPromises();
    const form = () => wrapper.findComponent(stubs['v-form']);
    // Publishes the draft: the item filter of the role passes drafts only
    await form().vm.$emit('update:modelValue', { status: 'published' });
    await wrapper.findAllComponents(stubs['v-button']).find((button) => button.attributes('data-tooltip') === 'Save item now')!.trigger('click');
    await flushPromises();
    // Closed while the save runs, opened again for the same item; its answer arrives before the commit
    await wrapper.setProps({ modelValue: false });
    await wrapper.setProps({ modelValue: true });
    await flushPromises();
    answers[1](true);
    await flushPromises();
    expect(form().props('disabled')).toBe(false);

    commit({});
    await flushPromises();

    expect(get).toHaveBeenCalledTimes(3);
    expect(form().props('disabled')).toBe(true);
    answers[2](false);
    await flushPromises();
    expect(form().props('disabled')).toBe(true);
    expect(wrapper.find('.read-only-notice').text()).toBe("Read-only: You don't have permission to update this item");
  });
});

describe('ItemEditDrawer with primary key 0 (G4 #3)', () => {
  it('loads, shows and saves the item whose key is 0', async () => {
    apiClient.loadItemWithRelations.mockResolvedValue({ id: 0, title: 'Zero' });
    const wrapper = mount(ItemEditDrawer, {
      props: { modelValue: true, collection: 'headline', primaryKey: 0 },
      global: { stubs, directives: { tooltip } }
    });
    await flushPromises();
    const form = wrapper.findComponent(stubs['v-form']);

    expect(apiClient.loadItemWithRelations).toHaveBeenCalledWith('headline', 0, ['*']);
    expect(form.props('initialValues')).toEqual({ id: 0, title: 'Zero' });
    await form.vm.$emit('update:modelValue', { title: 'Zero edited' });
    await wrapper.find('.v-button[data-tooltip]').trigger('click');
    await flushPromises();

    expect(apiClient.updateItem).toHaveBeenCalledWith('headline', 0, { title: 'Zero edited' });
  });

  it('asks for the update permission of the item whose key is 0 under an item filter', async () => {
    const { useStores, useApi } = vi.mocked(await import('@directus/extensions-sdk'));
    const get = vi.fn().mockResolvedValue({ data: { data: { update: { access: true } } } });
    useApi.mockReturnValueOnce({ get } as never);
    useStores.mockReturnValueOnce({
      useFieldsStore: () => ({ getFieldsForCollection: () => [{ field: 'title', meta: {} }] }),
      useCollectionsStore: () => ({ getCollection: () => ({ collection: 'headline', name: 'Headline', meta: {} }) }),
      usePermissionsStore: () => ({
        hasPermission: () => true,
        getPermission: (_collection: string, action: string) => ({ access: action === 'update' ? 'partial' : 'full', fields: ['*'] })
      }),
      useUserStore: () => ({ isAdmin: false })
    } as never);
    apiClient.loadItemWithRelations.mockResolvedValue({ id: 0, title: 'Zero' });
    const wrapper = mount(ItemEditDrawer, {
      props: { modelValue: true, collection: 'headline', primaryKey: 0 },
      global: { stubs, directives: { tooltip } }
    });
    await flushPromises();

    expect(get).toHaveBeenCalledWith('/permissions/me/headline/0');
    expect(wrapper.findComponent(stubs['v-form']).props('disabled')).toBe(false);
  });
});
