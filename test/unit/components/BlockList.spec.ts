import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
// import { ref } from 'vue';
import BlockList from '@/components/BlockList.vue';

// Mock vuedraggable
vi.mock('vuedraggable', () => ({
  default: {
    name: 'draggable',
    props: ['modelValue', 'disabled', 'itemKey', 'handle', 'animation'],
    emits: ['update:modelValue', 'end'],
    template: `<div class="draggable">
      <div v-for="(element, index) in modelValue" :key="element.id">
        <slot name="item" :element="element" :index="index" />
      </div>
    </div>`
  }
}));

// Mock child components
const mockComponents = {
  'block-item': {
    template: '<div class="block-item"><slot name="header" /><slot name="nested-blocks" /></div>',
    props: ['item', 'isExpanded', 'loading', 'fields', 'disabled', 'compactMode', 'canRead', 'canUpdate', 'readOnlyReason', 'usageData', 'validationErrors', 'primaryKeyField', 'isNew'],
    emits: ['toggle-expand', 'update-item']
  },
  'block-header': {
    template: '<div class="block-header"><slot name="status" /><slot name="actions" /></div>',
    props: ['sortable', 'disabled', 'collectionIcon', 'isNew', 'isDirty', 'title', 'collectionName', 'showItemId', 'showCollectionName', 'itemId', 'isExpanded', 'usageCount', 'usageData', 'hasAnyUsageIndicator', 'canRead', 'hasErrors'],
    emits: ['toggle-expand']
  },
  'block-status': {
    template: '<div class="block-status"></div>',
    props: ['hasStatus', 'compactMode', 'currentStatus', 'statusLabel', 'statuses', 'allowChange'],
    emits: ['update-status']
  },
  'block-actions': {
    template: '<div class="block-actions"></div>',
    props: ['allowDuplicate', 'allowDelete', 'isDirty', 'isDeleted', 'isNew', 'restricted', 'disabled'],
    emits: ['duplicate', 'discard-changes', 'delete', 'unlink']
  },
  'nested-blocks': {
    template: '<div class="nested-blocks"></div>',
    props: ['blocks', 'title']
  },
  'v-notice': {
    template: '<div class="v-notice"><slot /></div>',
    props: ['type']
  }
};

// Mock expandableBlocks instance
const mockExpandableBlocks = {
  getItemId: vi.fn((item) => item.id),
  getActualItemId: vi.fn((item) => item.item?.id || 'new'),
  isNewItem: vi.fn((item) => !item.item?.id),
  isBlockDirty: vi.fn(() => false),
  isDeletedItem: vi.fn((item) => item && item.item === null),
  isRestrictedItem: vi.fn(() => false),
  getBlockErrors: vi.fn(() => []),
  getItemTitle: vi.fn((item) => item.item?.title || 'Untitled'),
  getCollectionName: vi.fn((item) => {
    const groups = [
      { collection: 'content_text', name: 'Text Block' },
      { collection: 'content_image', name: 'Image Block' }
    ];
    const group = groups.find(g => g.collection === item.collection);
    return group?.name || item.collection;
  }),
  getCollectionIcon: vi.fn((item) => {
    const icons = { content_text: 'text_format', content_image: 'image' };
    return icons[item.collection] || 'box';
  }),
  getFieldsForItem: vi.fn((_item) => []),
  hasStatusField: vi.fn(() => false),
  getItemStatus: vi.fn(() => 'published'),
  getStatusLabel: vi.fn((status) => status),
  hasNestedM2A: vi.fn(() => false),
  getM2AFields: vi.fn(() => ({})),
  formatFieldName: vi.fn((name) => name),
  canReadItem: vi.fn(() => true),
  canUpdateItem: vi.fn(() => true),
  canEditItem: vi.fn(() => true),
  canEditStatus: vi.fn(() => true),
  canCreateItem: vi.fn(() => true),
  canDeleteItem: vi.fn(() => true),
  hasClearTarget: vi.fn(() => true),
  getBlockUsageData: vi.fn(() => null),
  hasAnyUsageIndicator: false
};

describe('BlockList.vue', () => {
  const createWrapper = (props = {}) => {
    return mount(BlockList, {
      global: {
        components: mockComponents
      },
      props: {
        modelValue: [],
        expandedItems: [],
        loading: {},
        sortable: true,
        disabled: false,
        compactMode: false,
        showItemId: false,
        showCollectionName: true,
        allowStatusChange: true,
        allowDuplicate: true,
        allowDelete: true,
        allowUnlink: false,
        availableStatuses: [],
        expandableBlocks: mockExpandableBlocks,
        ...props
      }
    });
  };

  describe('Rendering', () => {
    it('renders block list container', () => {
      const wrapper = createWrapper();
      expect(wrapper.find('.block-list').exists()).toBe(true);
    });

    it('shows empty state when no items', () => {
      const wrapper = createWrapper({ modelValue: [] });
      
      expect(wrapper.find('.empty-state').exists()).toBe(true);
      expect(wrapper.text()).toContain('No blocks yet');
    });

    it('renders draggable component when items exist', () => {
      const modelValue = [
        { id: '1', collection: 'content_text', item: { id: 1, title: 'Block 1' } },
        { id: '2', collection: 'content_text', item: { id: 2, title: 'Block 2' } }
      ];
      const wrapper = createWrapper({ modelValue });
      
      expect(wrapper.find('.draggable').exists()).toBe(true);
    });

    it('renders block items for each item', () => {
      const modelValue = [
        { id: '1', collection: 'content_text', item: { id: 1, title: 'Block 1' } },
        { id: '2', collection: 'content_image', item: { id: 2, title: 'Block 2' } }
      ];
      
      const wrapper = createWrapper({ modelValue });
      
      const blockItems = wrapper.findAllComponents({ name: 'block-item' });
      expect(blockItems).toHaveLength(2);
    });
  });

  describe('Draggable Configuration', () => {
    it('enables dragging when sortable and not disabled', () => {
      const modelValue = [{ id: '1', collection: 'content_text', item: {} }];
      const wrapper = createWrapper({ modelValue, sortable: true, disabled: false });
      const draggable = wrapper.findComponent({ name: 'draggable' });
      
      expect(draggable.props('disabled')).toBe(false);
    });

    it('disables dragging when not sortable', () => {
      const modelValue = [{ id: '1', collection: 'content_text', item: {} }];
      const wrapper = createWrapper({ modelValue, sortable: false, disabled: false });
      const draggable = wrapper.findComponent({ name: 'draggable' });
      
      expect(draggable.props('disabled')).toBe(true);
    });

    it('disables dragging when component is disabled', () => {
      const modelValue = [{ id: '1', collection: 'content_text', item: {} }];
      const wrapper = createWrapper({ modelValue, sortable: true, disabled: true });
      const draggable = wrapper.findComponent({ name: 'draggable' });
      
      expect(draggable.props('disabled')).toBe(true);
    });

    it('uses correct drag handle', () => {
      const modelValue = [{ id: '1', collection: 'content_text', item: {} }];
      const wrapper = createWrapper({ modelValue });
      const draggable = wrapper.findComponent({ name: 'draggable' });
      
      expect(draggable.props('handle')).toBe('.drag-handle');
    });

    it('sets animation duration', () => {
      const modelValue = [{ id: '1', collection: 'content_text', item: {} }];
      const wrapper = createWrapper({ modelValue });
      const draggable = wrapper.findComponent({ name: 'draggable' });
      
      expect(draggable.props('animation')).toBe(200);
    });
  });

  describe('Event Handling', () => {
    it('emits sort event on drag end', async () => {
      const modelValue = [
        { id: '1', collection: 'content_text', item: {} },
        { id: '2', collection: 'content_text', item: {} }
      ];
      
      const wrapper = createWrapper({ modelValue });
      const draggable = wrapper.findComponent({ name: 'draggable' });
      
      await draggable.vm.$emit('end');
      
      expect(wrapper.emitted('sort')).toBeTruthy();
    });

    it('updates when modelValue changes', async () => {
      const wrapper = createWrapper({ 
        modelValue: [{ id: '1', collection: 'content_text', item: {} }]
      });
      
      // Verify initial state
      expect(wrapper.findAllComponents({ name: 'block-item' })).toHaveLength(1);
      
      // Update modelValue
      await wrapper.setProps({
        modelValue: [
          { id: '1', collection: 'content_text', item: {} },
          { id: '2', collection: 'content_text', item: {} }
        ]
      });
      
      expect(wrapper.findAllComponents({ name: 'block-item' })).toHaveLength(2);
    });
  });

  describe('per-row loading state', () => {
    it('shows a block as loading when its row key is set in the reactive loading map after mount', async () => {
      const { reactive, nextTick } = await import('vue');
      const loading = reactive<Record<string, boolean>>({});
      const wrapper = createWrapper({
        modelValue: [{ id: '1', collection: 'content_text', item: { id: 1, title: 'Block' } }],
        loading
      });
      expect(wrapper.findComponent({ name: 'block-item' }).props('loading')).toBe(false);

      // Like setLoadingState: the map is changed in place
      loading['1'] = true;
      await nextTick();

      expect(wrapper.findComponent({ name: 'block-item' }).props('loading')).toBe(true);
    });
  });

  describe('row keys that are names of object properties (G4 #6)', () => {
    it('loads no block whose row key is only inherited by the loading map', () => {
      const wrapper = createWrapper({
        modelValue: [{ id: 'constructor', collection: 'content_text', item: { id: 1, title: 'Odd key' } }],
        loading: {}
      });

      expect(wrapper.findComponent({ name: 'block-item' }).props('loading')).toBe(false);
    });
  });

  describe('Props Passing', () => {
    it('passes correct props to BlockItem', () => {
      const modelValue = [
        { id: '1', collection: 'content_text', item: { title: 'Test' } }
      ];
      const expandedItems = ['1'];
      const loading = { '1': false };
      
      // Mock expandableBlocks to return expected values
      const customExpandableBlocks = {
        ...mockExpandableBlocks,
        getFieldsForItem: vi.fn(() => [{ field: 'title', type: 'string' }])
      };
      
      const wrapper = createWrapper({ 
        modelValue,
        expandedItems,
        loading,
        disabled: false,
        compactMode: true,
        expandableBlocks: customExpandableBlocks
      });
      
      const blockItem = wrapper.findComponent({ name: 'block-item' });
      
      expect(blockItem.props('item')).toEqual(modelValue[0]);
      expect(blockItem.props('isExpanded')).toBe(true);
      expect(blockItem.props('loading')).toBe(false);
      expect(blockItem.props('fields')).toEqual([{ field: 'title', type: 'string' }]);
      expect(blockItem.props('disabled')).toBe(false);
      expect(blockItem.props('compactMode')).toBe(true);
    });

    it('tells BlockItem the primary key field of the block collection and whether its item will be created (C2)', () => {
      const modelValue = [
        { id: '1', collection: 'content_text', item: { slug: 'a', title: 'Stored' } },
        { id: 'existing_1', collection: 'content_text', item: { slug: 'b', title: 'Linked' } },
        { id: 'new_1', collection: 'content_text', item: { title: 'New' } }
      ];
      const wrapper = createWrapper({
        modelValue,
        expandableBlocks: {
          ...mockExpandableBlocks,
          isNewItem: vi.fn((item) => /^(new_|existing_)/.test(item.id)),
          getItemPrimaryKeyField: vi.fn(() => 'slug')
        }
      });

      const blockItems = wrapper.findAllComponents({ name: 'block-item' });
      expect(blockItems.map((blockItem) => blockItem.props('primaryKeyField'))).toEqual(['slug', 'slug', 'slug']);
      expect(blockItems.map((blockItem) => blockItem.props('isNew'))).toEqual([false, false, true]);
    });

    it('tells BlockItem why a block is read-only (#8), and names the collection for older instances', () => {
      const modelValue = [
        { id: '1', collection: 'content_text', item: { id: 11, title: 'Foreign' } },
        { id: '2', collection: 'content_text', item: { id: 12, title: 'Checking' } }
      ];
      const reasons: Record<string, string> = { '1': 'item', '2': 'pending' };
      const withReasons = createWrapper({
        modelValue,
        expandableBlocks: { ...mockExpandableBlocks, canEditItem: vi.fn(() => false), readOnlyReason: vi.fn((item) => reasons[item.id]) }
      });
      const older = createWrapper({ modelValue, expandableBlocks: { ...mockExpandableBlocks, canEditItem: vi.fn(() => false) } });

      expect(withReasons.findAllComponents({ name: 'block-item' }).map((blockItem) => blockItem.props('readOnlyReason'))).toEqual(['item', 'pending']);
      expect(older.findAllComponents({ name: 'block-item' }).map((blockItem) => blockItem.props('readOnlyReason'))).toEqual(['collection', 'collection']);
    });

    it('offers only Unassign and Discard for a block whose item after saving is unclear (R13)', () => {
      const modelValue = [
        { id: '7', collection: 'content_text', item: { id: 11, title: 'Shown, but the row points to image 11 once saved' } },
        { id: '8', collection: 'content_text', item: { id: 12, title: 'Ordinary' } }
      ];
      const wrapper = createWrapper({
        modelValue,
        expandableBlocks: { ...mockExpandableBlocks, hasClearTarget: vi.fn((item) => item.id !== '7') }
      });

      const actions = wrapper.findAllComponents({ name: 'block-actions' });
      expect(actions.map((blockActions) => blockActions.props('allowDuplicate'))).toEqual([false, true]);
      expect(actions.map((blockActions) => blockActions.props('allowDelete'))).toEqual([false, true]);
    });

    it('handles missing fields gracefully', () => {
      const modelValue = [
        { id: '1', collection: 'unknown_collection', item: {} }
      ];
      
      const wrapper = createWrapper({ modelValue });
      const blockItem = wrapper.findComponent({ name: 'block-item' });
      
      // expandableBlocks.getFieldsForItem should return empty array by default
      expect(blockItem.props('fields')).toEqual([]);
    });

    it('emits events from block items correctly', async () => {
      const modelValue = [
        { id: '1', collection: 'content_text', item: { title: 'Test' } }
      ];
      
      const wrapper = createWrapper({ modelValue });
      const blockItem = wrapper.findComponent({ name: 'block-item' });
      
      // Test toggle-expand event
      await blockItem.vm.$emit('toggle-expand', '1');
      expect(wrapper.emitted('toggle-expand')).toBeTruthy();
      expect(wrapper.emitted('toggle-expand')[0]).toEqual(['1']);
      
      // Test update-item event
      const updateData = { title: 'Updated' };
      await blockItem.vm.$emit('update-item', updateData);
      expect(wrapper.emitted('update-item')).toBeTruthy();
      expect(wrapper.emitted('update-item')[0]).toEqual([0, updateData]);
    });
  });

  describe('Restricted rows and disabled state', () => {
    const hiddenRow = { id: '17', collection: 'headline', item: null };

    it('renders a row hidden by read permissions like a row without read access', () => {
      const wrapper = createWrapper({
        modelValue: [hiddenRow],
        expandableBlocks: {
          ...mockExpandableBlocks,
          hasStatusField: vi.fn(() => true),
          isDeletedItem: vi.fn(() => false),
          isRestrictedItem: vi.fn(() => true)
        }
      });

      expect(wrapper.findComponent({ name: 'block-item' }).props('canRead')).toBe(false);
      expect(wrapper.findComponent({ name: 'block-header' }).props('canRead')).toBe(false);
      expect(wrapper.findComponent({ name: 'block-status' }).props('allowChange')).toBe(false);
      const actions = wrapper.findComponent({ name: 'block-actions' });
      expect(actions.props('restricted')).toBe(true);
      expect(actions.props('allowDuplicate')).toBe(false);
      expect(actions.props('allowDelete')).toBe(false);
    });

    it.each([
      ['shows the changed marker and offers Discard for a hidden row with a staged change', true],
      ['shows neither for a hidden row without one', false],
    ])('%s (G1-3 #8)', (_case, staged) => {
      const wrapper = createWrapper({
        modelValue: [hiddenRow],
        expandableBlocks: {
          ...mockExpandableBlocks,
          isNewItem: vi.fn(() => false),
          isBlockDirty: vi.fn(() => staged),
          isDeletedItem: vi.fn(() => false),
          isRestrictedItem: vi.fn(() => true)
        }
      });

      expect(wrapper.findComponent({ name: 'block-header' }).props('isDirty')).toBe(staged);
      const actions = wrapper.findComponent({ name: 'block-actions' });
      expect(actions.props('restricted')).toBe(true);
      expect(actions.props('isDirty')).toBe(staged);
    });

    it('disables the block actions and status changes while the list is disabled', () => {
      const wrapper = createWrapper({
        modelValue: [{ id: '1', collection: 'content_text', item: { id: 1, title: 'Block 1' } }],
        disabled: true,
        expandableBlocks: { ...mockExpandableBlocks, hasStatusField: vi.fn(() => true) }
      });

      expect(wrapper.findComponent({ name: 'block-actions' }).props('disabled')).toBe(true);
      expect(wrapper.findComponent({ name: 'block-status' }).props('allowChange')).toBe(false);
    });
  });

  describe('Edit permission', () => {
    it('lets the form of a new block follow the create permission, not the update permission', () => {
      const wrapper = createWrapper({
        modelValue: [{ id: 'new_1', collection: 'headline', item: {} }],
        expandableBlocks: { ...mockExpandableBlocks, canUpdateItem: vi.fn(() => false), canEditItem: vi.fn(() => true) }
      });

      expect(wrapper.findComponent({ name: 'block-item' }).props('canUpdate')).toBe(true);
    });
  });

  describe('Discard changes', () => {
    it('is not offered for a new block, which has no saved state to return to', () => {
      const wrapper = createWrapper({
        modelValue: [{ id: 'new_1', collection: 'content_text', item: { title: 'New' } }],
        expandableBlocks: { ...mockExpandableBlocks, isBlockDirty: vi.fn(() => true) }
      });

      expect(wrapper.findComponent({ name: 'block-actions' }).props('isDirty')).toBe(false);
    });

    it('is offered for an edited block that was linked from Add Existing', () => {
      const wrapper = createWrapper({
        modelValue: [{ id: 'existing_1', collection: 'content_text', item: { id: 5, title: 'Linked' } }],
        expandableBlocks: { ...mockExpandableBlocks, isBlockDirty: vi.fn(() => true), isNewItem: vi.fn(() => true) }
      });

      expect(wrapper.findComponent({ name: 'block-actions' }).props('isDirty')).toBe(true);
    });
  });

  describe('Duplicate permission', () => {
    it('offers duplicating only to roles that may create items of the collection', () => {
      const wrapper = createWrapper({
        modelValue: [{ id: '1', collection: 'content_text', item: { id: 1, title: 'Block 1' } }],
        expandableBlocks: { ...mockExpandableBlocks, canUpdateItem: vi.fn(() => true), canCreateItem: vi.fn(() => false) }
      });

      expect(wrapper.findComponent({ name: 'block-actions' }).props('allowDuplicate')).toBe(false);
    });
  });

  describe('Status permission', () => {
    it('offers the status change only where the status field is writable', () => {
      const wrapper = createWrapper({
        modelValue: [{ id: '1', collection: 'content_text', item: { id: 1, title: 'Block 1' } }],
        expandableBlocks: { ...mockExpandableBlocks, hasStatusField: vi.fn(() => true), canEditStatus: vi.fn(() => false) }
      });

      expect(wrapper.findComponent({ name: 'block-status' }).props('allowChange')).toBe(false);
    });
  });

  describe('Validation', () => {
    it('passes each block\'s validation errors to its form and header', () => {
      const errors = [{ field: 'headline', type: 'required' }];
      const wrapper = createWrapper({
        modelValue: [{ id: 'new_1', collection: 'headline', item: {} }],
        expandableBlocks: { ...mockExpandableBlocks, getBlockErrors: vi.fn(() => errors) }
      });

      expect(wrapper.findComponent({ name: 'block-item' }).props('validationErrors')).toEqual(errors);
      expect(wrapper.findComponent({ name: 'block-header' }).props('hasErrors')).toBe(true);
    });
  });

  describe('Empty State', () => {
    it('shows empty state when disabled is false and no items', () => {
      const wrapper = createWrapper({ modelValue: [], disabled: false });
      
      expect(wrapper.find('.empty-state').exists()).toBe(true);
      expect(wrapper.text()).toContain('No blocks yet');
    });
    
    it('does not show empty state when disabled', () => {
      const wrapper = createWrapper({ modelValue: [], disabled: true });
      
      expect(wrapper.find('.empty-state').exists()).toBe(false);
    });
  });
});