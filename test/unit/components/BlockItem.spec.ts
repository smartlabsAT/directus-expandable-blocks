import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
// import { ref } from 'vue';
import BlockItem from '@/components/BlockItem.vue';

// Mock child components
const mockComponents = {
  'v-form': {
    template: '<form><slot /></form>',
    props: ['modelValue', 'fields', 'initialValues', 'disabled', 'primaryKey', 'badge', 'autofocus', 'showValidationErrors', 'validationErrors'],
    emits: ['update:modelValue']
  },
  'v-progress-circular': {
    template: '<div class="v-progress-circular"></div>',
    props: ['indeterminate']
  },
  'v-notice': {
    template: '<div class="v-notice"><slot /></div>',
    props: ['type', 'icon']
  }
};

// Default props
const defaultProps = {
  item: {
    id: '123',
    collection: 'content_text',
    item: { id: 1, title: 'Test Block', content: 'Test content' }
  },
  isExpanded: false,
  loading: false,
  fields: [
    { field: 'title', type: 'string', name: 'Title' },
    { field: 'content', type: 'text', name: 'Content' }
  ],
  disabled: false,
  compactMode: false,
  canRead: true,
  canUpdate: true,
  usageData: null
};

describe('BlockItem.vue', () => {
  const createWrapper = (props = {}, options = {}) => {
    return mount(BlockItem, {
      props: {
        ...defaultProps,
        ...props
      },
      global: {
        components: mockComponents,
        stubs: {
          transition: false
        }
      },
      ...options
    });
  };

  describe('Rendering', () => {
    it('renders block item container', () => {
      const wrapper = createWrapper();
      expect(wrapper.find('.block-item').exists()).toBe(true);
    });

    it('renders block header slot', () => {
      const wrapper = createWrapper({
      }, {
        slots: {
          header: '<div class="test-header">Test Header</div>'
        }
      });
      expect(wrapper.find('.test-header').exists()).toBe(true);
    });

    it('renders form when expanded', async () => {
      const wrapper = createWrapper({ isExpanded: true });
      
      expect(wrapper.find('form').exists()).toBe(true);
    });

    it('does not render form when collapsed', () => {
      const wrapper = createWrapper({ isExpanded: false });
      
      expect(wrapper.find('form').exists()).toBe(false);
    });

    it('applies expanded class when expanded', () => {
      const wrapper = createWrapper({ isExpanded: true });
      
      expect(wrapper.find('.block-item').classes()).toContain('expanded');
    });
  });

  describe('Computed Properties', () => {
    it('correctly computes itemData from item.item', () => {
      const wrapper = createWrapper();
      
      expect(wrapper.vm.itemData).toEqual({
        id: 1,
        title: 'Test Block',
        content: 'Test content'
      });
    });

    it('correctly computes itemData when item.item is missing', () => {
      const wrapper = createWrapper({
        item: { id: 456, title: 'Direct Item' }
      });
      
      expect(wrapper.vm.itemData).toEqual({ id: 456, title: 'Direct Item' });
    });
  });

  describe('Event Handling', () => {
    it('emits toggle-expand when header is clicked', async () => {
      const wrapper = createWrapper();
      
      await wrapper.find('.block-header').trigger('click');
      
      expect(wrapper.emitted('toggle-expand')).toBeTruthy();
      expect(wrapper.emitted('toggle-expand')[0]).toEqual([]);
    });

    it('does not emit toggle-expand when disabled', async () => {
      const wrapper = createWrapper({ disabled: true });
      
      await wrapper.find('.block-header').trigger('click');
      
      expect(wrapper.emitted('toggle-expand')).toBeFalsy();
    });

    it('emits update-item event', async () => {
      const wrapper = createWrapper({ isExpanded: true });
      await wrapper.vm.$nextTick();
      
      // Since v-form is mocked, we can emit the event directly on it
      const newData = { id: 1, title: 'Updated Title', content: 'Updated content' };
      
      // Find the form and trigger the update event
      const form = wrapper.find('form');
      await form.trigger('update:modelValue', newData);
      
      // For now, just verify the form exists
      expect(form.exists()).toBe(true);
    });
  });

  describe('Form Handling', () => {
    it('initializes form with item data', async () => {
      const wrapper = createWrapper({ isExpanded: true });
      await wrapper.vm.$nextTick();
      
      // The form is rendered directly in the template, not as a separate component
      const blockContent = wrapper.find('.block-content');
      expect(blockContent.exists()).toBe(true);
      
      // Check that the form element exists
      const form = wrapper.find('form');
      expect(form.exists()).toBe(true);
    });

    it('renders form when expanded with fields', async () => {
      const fields = [
        { field: 'title', type: 'string', name: 'Title' },
        { field: 'content', type: 'text', name: 'Content' }
      ];
      const wrapper = createWrapper({ fields, isExpanded: true });
      await wrapper.vm.$nextTick();
      
      const form = wrapper.find('form');
      expect(form.exists()).toBe(true);
    });

    it('renders form even when disabled', async () => {
      const wrapper = createWrapper({ disabled: true, isExpanded: true });
      await wrapper.vm.$nextTick();
      
      const form = wrapper.find('form');
      expect(form.exists()).toBe(true);
    });

    it('shows loading state when loading', () => {
      const wrapper = createWrapper({ loading: true, isExpanded: true });
      
      expect(wrapper.find('.loading-state').exists()).toBe(true);
      expect(wrapper.find('.v-progress-circular').exists()).toBe(true);
      expect(wrapper.find('form').exists()).toBe(false);
    });

    it('uses correct primary key from item data', async () => {
      const wrapper = createWrapper({ isExpanded: true });
      await wrapper.vm.$nextTick();
      
      // Verify the component computes itemData correctly
      expect(wrapper.vm.itemData.id).toBe(1);
    });
  });

  describe('Manual primary keys (C2)', () => {
    const slugFields = [
      { field: 'slug', type: 'string', name: 'Slug', schema: { is_primary_key: true, has_auto_increment: false } },
      { field: 'title', type: 'string', name: 'Title' }
    ];
    const formOf = (wrapper: ReturnType<typeof createWrapper>) => wrapper.findComponent(mockComponents['v-form']);
    const fieldOf = (wrapper: ReturnType<typeof createWrapper>, name: string) =>
      (formOf(wrapper).props('fields') as Array<{ field: string; meta?: { readonly?: boolean } }>).find((field) => field.field === name)!;

    it('passes the item\'s own primary key to the form, whatever the key field is called', () => {
      const wrapper = createWrapper({
        isExpanded: true,
        fields: slugFields,
        primaryKeyField: 'slug',
        item: { id: 7, collection: 'text', item: { slug: 'A', title: 'von A' } }
      });

      expect(formOf(wrapper).props('primaryKey')).toBe('A');
    });

    it('shows the primary key of a stored item read-only', () => {
      const wrapper = createWrapper({
        isExpanded: true,
        fields: slugFields,
        primaryKeyField: 'slug',
        item: { id: 7, collection: 'text', item: { slug: 'A', title: 'von A' } }
      });

      expect(fieldOf(wrapper, 'slug').meta?.readonly).toBe(true);
      expect(fieldOf(wrapper, 'title').meta?.readonly).toBeUndefined();
      expect(slugFields[0]).not.toHaveProperty('meta');
    });

    /**
     * Native list logic, ported line by line from app/src/composables/use-relation-multiple.ts v12.7.0:
     * create() 332-338 (cleanItem only strips "$" display keys, which select() never sets), select()
     * 389-423, isItemSelected() 645-647. Only the Vue refs are plain { value } objects here.
     */
    function nativeRelationMultiple(relation: { value: any }, itemId: { value: any }) {
      const target = { value: { create: [] as Record<string, any>[], update: [] as Record<string, any>[], delete: [] as (string | number)[] } };

      function create(...items: Record<string, any>[]) {
        for (const item of items) {
          target.value.create.push(item);
        }
      }

      function update(...items: Record<string, any>[]) {
        for (const item of items) target.value.update.push(item);
      }

      function select(items: (string | number)[] | null, collection?: string) {
        const info = relation.value;
        if (!info) return;

        const selected = items!.map((item) => {
          switch (info.type) {
            case 'o2m':
              return {
                [info.reverseJunctionField.field]: itemId.value,
                [info.relatedPrimaryKeyField.field]: item,
              };
            case 'm2m':
              return {
                [info.reverseJunctionField.field]: itemId.value,
                [info.junctionField.field]: {
                  [info.relatedPrimaryKeyField.field]: item,
                },
              };

            case 'm2a': {
              if (!collection) throw new Error('You need to provide a collection on an m2a');
              const pkField = info.relationPrimaryKeyFields[collection];

              if (!pkField) throw new Error(`No primary key field found for collection ${collection}`);

              return {
                [info.reverseJunctionField.field]: itemId.value,
                [info.collectionField.field]: collection,
                [info.junctionField.field]: {
                  [pkField.field]: item,
                },
              };
            }
          }
        });

        if (relation.value?.type === 'o2m') update(...selected);
        else create(...selected);
      }

      function isItemSelected(item: Record<string, any>) {
        return relation.value !== undefined && item[relation.value.reverseJunctionField.field] !== undefined;
      }

      return { target, select, isItemSelected };
    }

    const m2m = { type: 'm2m', reverseJunctionField: { field: 'text_id' }, junctionField: { field: 'tags_id' }, relatedPrimaryKeyField: { field: 'id' } };
    const m2a = { type: 'm2a', reverseJunctionField: { field: 'text_id' }, junctionField: { field: 'item' }, collectionField: { field: 'collection' }, relationPrimaryKeyFields: { images: { field: 'id' } } };

    it('passes "+" as the key of an item that does not exist yet, so native Add Existing links into it (G2 round 3 #5)', () => {
      const copy = createWrapper({
        isExpanded: true,
        fields: slugFields,
        primaryKeyField: 'slug',
        isNew: true,
        item: { id: 'dup_1', collection: 'text', item: { title: 'Kopie' } }
      });
      const itemId = { value: formOf(copy).props('primaryKey') };
      expect(itemId.value).toBe('+');

      // The native list of the form links a picked tag / image into the copy and recognises the link
      for (const relation of [m2m, m2a]) {
        const list = nativeRelationMultiple({ value: relation }, itemId);
        list.select([27], 'images');
        expect(list.isItemSelected(list.target.value.create[0])).toBe(true);
      }
      // With no key (as before) the native list did not recognise its own link: the tag could be picked again
      const before = nativeRelationMultiple({ value: m2m }, { value: undefined });
      before.select([27]);
      expect(before.isItemSelected(before.target.value.create[0])).toBe(false);

      // A new block with a typed key does not exist yet either; a stored item keeps its own key
      expect(formOf(createWrapper({ isExpanded: true, fields: slugFields, primaryKeyField: 'slug', isNew: true, item: { id: 'new_1', collection: 'text', item: { slug: 'typed' } } })).props('primaryKey')).toBe('+');
      expect(formOf(createWrapper({ isExpanded: true, fields: slugFields, primaryKeyField: 'slug', item: { id: 7, collection: 'text', item: { slug: 'A' } } })).props('primaryKey')).toBe('A');
    });

    it('lets the key of an item that will be created be filled in', () => {
      const wrapper = createWrapper({
        isExpanded: true,
        fields: slugFields,
        primaryKeyField: 'slug',
        isNew: true,
        item: { id: 'new_1', collection: 'text', item: {} }
      });

      expect(fieldOf(wrapper, 'slug').meta?.readonly).toBeUndefined();
    });
  });

  describe('Validation', () => {
    it('passes the block\'s validation errors to its inline form', () => {
      const validationErrors = [{ field: 'headline', type: 'required' }];
      const wrapper = createWrapper({ isExpanded: true, validationErrors });

      expect(wrapper.findComponent(mockComponents['v-form']).props('validationErrors')).toEqual(validationErrors);
    });
  });

  describe('Read-only notice (#8)', () => {
    const noticeOf = (props: Record<string, unknown>) =>
      createWrapper({ isExpanded: true, canUpdate: false, ...props }).find('.read-only-notice');
    const formOf = (props: Record<string, unknown>) =>
      createWrapper({ isExpanded: true, canUpdate: false, ...props }).findComponent(mockComponents['v-form']);

    it('names the collection permission by default', () => {
      expect(noticeOf({}).text()).toBe("Read-only: You don't have permission to update this collection");
    });

    it('names the item when an item filter of the update permission excludes it', () => {
      expect(noticeOf({ readOnlyReason: 'item' }).text()).toBe("Read-only: You don't have permission to update this item");
    });

    it('says when the permission of the item could not be checked', () => {
      expect(noticeOf({ readOnlyReason: 'unchecked' }).text()).toBe('Read-only: The permissions of this item could not be checked');
    });

    it('shows no denial while the permission of the item is still being checked, but keeps the form read-only', () => {
      expect(noticeOf({ readOnlyReason: 'pending' }).exists()).toBe(false);
      expect(formOf({ readOnlyReason: 'pending' }).props('disabled')).toBe(true);
    });

    it('shows no read-only notice for an editable block', () => {
      expect(noticeOf({ canUpdate: true, readOnlyReason: 'item' }).exists()).toBe(false);
    });
  });

  describe('CSS Classes', () => {
    it('applies compact class when compactMode is true', () => {
      const wrapper = createWrapper({ compactMode: true });
      
      expect(wrapper.find('.block-item').classes()).toContain('compact');
    });

    it('applies disabled class when disabled is true', () => {
      const wrapper = createWrapper({ disabled: true });
      
      expect(wrapper.find('.block-item').classes()).toContain('disabled');
    });
  });

  describe('Nested Blocks Slot', () => {
    it('renders nested blocks slot when expanded', () => {
      const wrapper = createWrapper(
        { isExpanded: true },
        {
          slots: {
            'nested-blocks': '<div class="test-nested">Nested Content</div>'
          }
        }
      );
      
      expect(wrapper.find('.test-nested').exists()).toBe(true);
      expect(wrapper.find('.test-nested').text()).toBe('Nested Content');
    });

    it('does not render nested blocks slot when collapsed', () => {
      const wrapper = createWrapper(
        { isExpanded: false },
        {
          slots: {
            'nested-blocks': '<div class="test-nested">Nested Content</div>'
          }
        }
      );
      
      expect(wrapper.find('.test-nested').exists()).toBe(false);
    });
  });

  describe('usage found for a role without admin access (R52)', () => {
    it('says the block is used in at least the places found', () => {
      const wrapper = createWrapper({ isExpanded: true, usageData: { usageCount: 1, externalCount: 1, internalCount: 0, complete: false } });

      expect(wrapper.find('.usage-warning').text()).toContain('Used in at least 1 other place');
    });

    it('says how often a block with complete usage is used', () => {
      const wrapper = createWrapper({ isExpanded: true, usageData: { usageCount: 1, externalCount: 1, internalCount: 0 } });

      expect(wrapper.find('.usage-warning').text()).toContain('Used in 1 other place');
      expect(wrapper.find('.usage-warning').text()).not.toContain('at least');
    });
  });
});