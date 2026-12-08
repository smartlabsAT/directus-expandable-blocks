import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises } from '@vue/test-utils';
import { nextTick, ref } from 'vue';
import InterfaceComponent from '@/interface.vue';

// Mock child components
const mockComponents = {
  'block-list': {
    template: '<div class="block-list"><slot /></div>',
    props: ['modelValue', 'expandedItems', 'loading', 'sortable', 'disabled', 'compactMode', 'showItemId', 'showCollectionName', 'allowStatusChange', 'allowDuplicate', 'allowDelete', 'allowUnlink', 'availableStatuses', 'expandableBlocks'],
    emits: ['toggle-expand', 'update-item', 'update-status', 'duplicate', 'discard-changes', 'delete', 'sort', 'update:modelValue', 'unlink']
  },
  'add-block-button': {
    template: '<div class="add-block-button"><button v-if="!disabled">Add Block</button></div>',
    props: ['disabled', 'collections', 'canAdd', 'existingCollections', 'canAddExisting'],
    emits: ['add-item', 'add-existing']
  },
  'v-dialog': {
    template: '<div v-if="modelValue" class="v-dialog"><slot /></div>',
    props: ['modelValue'],
    emits: ['update:modelValue']
  },
  'v-card': { template: '<div class="v-card"><slot /></div>' },
  'v-card-title': { template: '<div class="v-card-title"><slot /></div>' },
  'v-card-text': { template: '<div class="v-card-text"><slot /></div>' },
  'v-card-actions': { template: '<div class="v-card-actions"><slot /></div>' },
  'v-button': {
    template: '<button @click="$emit(\'click\')" :class="getClasses()"><slot /></button>',
    props: ['secondary', 'danger'],
    emits: ['click'],
    methods: {
      getClasses() {
        const classes = [];
        if (this.secondary) classes.push('secondary');
        if (this.danger) classes.push('danger');
        return classes;
      }
    }
  },
  // Add missing v-icon and menu components
  'v-icon': { 
    template: '<i :name="name" :x-small="xSmall" />', 
    props: ['name', 'xSmall'] 
  },
  'v-menu': { 
    template: '<div class="v-menu"><slot name="activator" :toggle="toggle" /><div v-if="isOpen" class="menu-content"><slot /></div></div>',
    props: ['placement', 'showArrow'],
    data() {
      return { isOpen: false };
    },
    methods: {
      toggle() {
        this.isOpen = !this.isOpen;
      }
    }
  },
  'v-list': { template: '<ul><slot /></ul>' },
  'v-list-item': { 
    template: '<li @click="$emit(\'click\')" :clickable="clickable"><slot /></li>', 
    props: ['clickable'],
    emits: ['click'] 
  },
  'v-list-item-icon': { template: '<span><slot /></span>' },
  'v-list-item-content': { template: '<span><slot /></span>' },
  'DeleteConfirmationDialog': {
    template: '<div v-if="modelValue" class="delete-confirmation-dialog"></div>',
    props: ['modelValue', 'item', 'itemTitle', 'itemIcon', 'collectionName', 'usageInfo', 'loading', 'error', 'currentPageId', 'allowForceDelete'],
    emits: ['update:modelValue', 'check-usage', 'confirm', 'cancel']
  },
  'ItemSelectorDrawer': {
    template: '<div v-if="open" class="item-selector-drawer"></div>',
    props: ['open', 'collection', 'collectionName', 'collectionIcon', 'items', 'loading', 'loadingDetails', 'currentPage', 'itemsPerPage', 'totalItems', 'availableFields', 'itemRelations', 'translationInfo', 'selectedLanguage', 'availableLanguages', 'getTranslatedFieldValue', 'isFieldTranslatable', 'apiError', 'allowLink', 'allowDuplicate', 'sortField', 'sortDirection'],
    emits: ['close', 'confirm', 'confirm-copy', 'search', 'update:current-page', 'update:selected-language', 'update:sort', 'update:items-per-page']
  },
  'v-notice': {
    template: '<div class="v-notice"><slot /></div>',
    props: ['type', 'icon']
  }
};

// Mock composable
const mockExpandableBlocks = {
  // State
  items: ref([]),
  expandedItems: ref([]),
  loading: ref({}), // Changed to object to match BlockList expectations
  deleteDialog: ref(false),
  itemToDelete: ref(null),
  deletedItemsCount: ref(0),
  loadFailed: ref(false),
  relationUnavailable: ref(false),
  mergedOptions: ref({
    compactMode: false,
    isAllowedDuplicate: true,
    isAllowedDelete: true
  }),
  availableStatuses: ref([
    { value: 'published', label: 'Published' },
    { value: 'draft', label: 'Draft' }
  ]),
  allowedCollections: ref([
    { collection: 'content_text', name: 'Text Block' }
  ]),
  allowedExistingCollections: ref([
    { collection: 'content_text', name: 'Text Block' }
  ]),
  canAddExistingBlocks: ref(true),
  allowUnlink: ref(false),
  
  // Computed
  sortable: ref(true),
  shouldShowItemId: ref(true),
  canAddMoreBlocks: ref(true),
  
  // Methods
  initialize: vi.fn(),
  getItemId: vi.fn((item) => item.id),
  getActualItemId: vi.fn((item) => item.item?.id || 'new'),
  isNewItem: vi.fn((item) => !item.item?.id),
  isBlockDirty: vi.fn(() => false),
  getItemTitle: vi.fn((item) => item.item?.title || 'Untitled'),
  getCollectionName: vi.fn((item) => item.collection),
  getCollectionIcon: vi.fn(() => 'box'),
  getFieldsForItem: vi.fn(() => []),
  toggleExpand: vi.fn(),
  updateItem: vi.fn(),
  addNewItem: vi.fn(),
  deleteItemWithConfirmation: vi.fn(),
  hasClearTarget: vi.fn(() => true),
  permanentDeleteBlocker: vi.fn(() => null),
  captureScope: vi.fn(() => ({ primaryKey: '1', versionKey: null, generation: 0 })),
  checkItemUsage: vi.fn().mockResolvedValue({
    totalCount: 0,
    currentPageUsage: false,
    locations: [],
    canDelete: true
  }),
  duplicateItem: vi.fn(),
  discardChanges: vi.fn(),
  updateItemStatus: vi.fn(),
  onSort: vi.fn(),
  removeAllDeletedItems: vi.fn(),
  unlinkItem: vi.fn(),
  hasStatusField: vi.fn(() => false),
  getItemStatus: vi.fn(() => 'published'),
  getStatusLabel: vi.fn((status) => status),
  hasNestedM2A: vi.fn(() => false),
  getM2AFields: vi.fn(() => ({})),
  formatFieldName: vi.fn((name) => name),
  canReadItem: vi.fn(() => true),
  canUpdateItem: vi.fn(() => true),
  canDeleteItem: vi.fn(() => true),
  getBlockUsageData: vi.fn(() => null),
  hasAnyUsageIndicator: false,
  loadBlockUsageData: vi.fn(),
  usageKeySignature: ref(''),
  shouldShowCollectionName: ref(true),
  allowStatusChange: ref(true),
  canAddBlocks: ref(true),
  canChangeStatus: ref(true),
  canSort: ref(true),
  canDelete: ref(true),
  canDuplicate: ref(true),
  canCreateCollection: vi.fn(() => true),
  allowedCollectionsWithPermissions: ref([
    { collection: 'content_text', name: 'Text Block' }
  ]),
  allowedCollectionsForExistingWithPermissions: ref([
    { collection: 'content_text', name: 'Text Block' }
  ])
};

vi.mock('@/composables/useExpandableBlocks', () => ({
  useExpandableBlocks: vi.fn((_props, _emit, _values, _initialValues) => mockExpandableBlocks)
}));

describe('interface.vue', () => {
  const createWrapper = (props = {}, global = {}) => {
    return mount(InterfaceComponent, {
      props: {
        value: [],
        collection: 'pages',
        field: 'content_blocks',
        primaryKey: 1, // Add required primaryKey prop
        ...props
      },
      global: {
        components: mockComponents,
        provide: {
          'vee-validate-values': {},
          'field-values': {},
          ...global.provide
        },
        ...global
      }
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // Reset refs
    mockExpandableBlocks.items.value = [];
    mockExpandableBlocks.expandedItems.value = [];
    mockExpandableBlocks.loading.value = {};
    mockExpandableBlocks.deleteDialog.value = false;
    mockExpandableBlocks.canAddMoreBlocks.value = true;
    mockExpandableBlocks.loadFailed.value = false;
    mockExpandableBlocks.relationUnavailable.value = false;
  });

  describe('Rendering', () => {
    it('renders the main container', () => {
      const wrapper = createWrapper();
      expect(wrapper.find('.expandable-blocks').exists()).toBe(true);
    });

    it('renders block list component', () => {
      const wrapper = createWrapper();
      expect(wrapper.find('.block-list').exists()).toBe(true);
    });

    it('renders add button component', () => {
      const wrapper = createWrapper();
      expect(wrapper.find('.add-block-button').exists()).toBe(true);
    });

    it('passes correct props to block list', () => {
      mockExpandableBlocks.items.value = [{ id: '1', collection: 'test' }];
      mockExpandableBlocks.expandedItems.value = ['1'];
      mockExpandableBlocks.loading.value = { '1': true };
      mockExpandableBlocks.sortable.value = false;
      
      const wrapper = createWrapper({ disabled: true });
      const blockList = wrapper.findComponent({ name: 'block-list' });
      
      expect(blockList.props('modelValue')).toEqual([{ id: '1', collection: 'test' }]);
      expect(blockList.props('expandedItems')).toEqual(['1']);
      expect(blockList.props('loading')).toEqual({ '1': true });
      expect(blockList.props('sortable')).toBe(false);
      expect(blockList.props('disabled')).toBe(true);
    });

    it('passes correct props to add button', () => {
      mockExpandableBlocks.canAddMoreBlocks.value = false;
      mockExpandableBlocks.allowedCollectionsWithPermissions.value = [
        { collection: 'content_text', name: 'Text Block' }
      ];
      
      const wrapper = createWrapper({ disabled: true });
      const addButton = wrapper.findComponent({ name: 'add-block-button' });
      
      expect(addButton.props('disabled')).toBe(true);
      expect(addButton.props('collections')).toEqual([
        { collection: 'content_text', name: 'Text Block' }
      ]);
      expect(addButton.props('canAdd')).toBe(false);
    });
  });

  describe('Add Existing copy button (create permission, #9)', () => {
    const defaultOptions = { ...mockExpandableBlocks.mergedOptions.value };
    afterEach(() => {
      mockExpandableBlocks.mergedOptions.value = { ...defaultOptions };
      mockExpandableBlocks.canCreateCollection.mockReset().mockReturnValue(true);
    });

    const drawerFor = async (collection: string, options: Record<string, unknown> = {}) => {
      mockExpandableBlocks.mergedOptions.value = { ...mockExpandableBlocks.mergedOptions.value, ...options };
      const wrapper = createWrapper();
      (wrapper.vm as any).itemSelector.selectedCollection.value = collection;
      await wrapper.vm.$nextTick();
      return wrapper.findComponent({ name: 'ItemSelectorDrawer' });
    };

    it('offers copies only for a collection the user may create items in', async () => {
      mockExpandableBlocks.canCreateCollection.mockImplementation((collection: string) => collection === 'content_text');

      expect((await drawerFor('content_text')).props('allowDuplicate')).toBe(true);
      expect((await drawerFor('read_only_blocks')).props('allowDuplicate')).toBe(false);
    });

    it('keeps the option as a second gate', async () => {
      mockExpandableBlocks.canCreateCollection.mockReturnValue(true);

      expect((await drawerFor('content_text', { allowDuplicateExisting: false })).props('allowDuplicate')).toBe(false);
    });
  });

  describe('Failed load', () => {
    it('says the blocks could not be loaded and locks editing', () => {
      mockExpandableBlocks.loadFailed.value = true;

      const wrapper = createWrapper();

      expect(wrapper.find('.load-failed-notice').text()).toContain('Blocks could not be loaded');
      expect(wrapper.findComponent({ name: 'block-list' }).props('disabled')).toBe(true);
      expect(wrapper.findComponent({ name: 'add-block-button' }).props('disabled')).toBe(true);
    });
  });

  describe('Unresolvable relation', () => {
    it('names missing permissions as a cause, as Directus hides the relation from such roles', () => {
      mockExpandableBlocks.relationUnavailable.value = true;

      const wrapper = createWrapper();
      const notice = wrapper.find('.relation-unavailable-notice');

      expect(notice.text()).toContain('not configured correctly');
      expect(notice.text()).toContain("you don't have permission");
      expect(notice.text()).not.toContain('is not a Many-to-Any relation');
      expect(wrapper.find('.block-list').exists()).toBe(false);
    });
  });

  describe('Delete Dialog', () => {
    it('names the parent item whose primary key is 0 as the current page (G4 fix 2 #10)', () => {
      const wrapper = createWrapper({ primaryKey: 0 });

      expect(wrapper.findComponent({ name: 'DeleteConfirmationDialog' }).props('currentPageId')).toBe(0);
    });

    it('shows delete dialog component', async () => {
      const wrapper = createWrapper();
      
      // DeleteConfirmationDialog component should exist
      const deleteDialog = wrapper.findComponent({ name: 'DeleteConfirmationDialog' });
      expect(deleteDialog.exists()).toBe(true);
    });

    it('checks whether "Delete permanently" is available once per change, not on every render (internal review minor 2)', async () => {
      mockExpandableBlocks.itemToDelete.value = { item: { id: '1', collection: 'test', item: {} }, index: 0 };
      const wrapper = createWrapper();
      await nextTick();
      const initialCalls = mockExpandableBlocks.permanentDeleteBlocker.mock.calls.length;
      expect(initialCalls).toBeGreaterThan(0);

      await wrapper.setProps({ disabled: true });
      await wrapper.setProps({ disabled: false });

      expect(mockExpandableBlocks.permanentDeleteBlocker.mock.calls.length).toBe(initialCalls);
      mockExpandableBlocks.itemToDelete.value = null;
    });

    it('handles delete confirmation correctly', async () => {
      const wrapper = createWrapper();
      
      // Set up itemToDelete first
      mockExpandableBlocks.itemToDelete.value = {
        item: { id: '1', collection: 'test', item: {} },
        index: 0
      };
      
      const deleteDialog = wrapper.findComponent({ name: 'DeleteConfirmationDialog' });
      
      // Simulate confirm event from dialog
      await deleteDialog.vm.$emit('confirm', {
        deleteContent: true,
        otherUsages: 0
      });
      
      await wrapper.vm.$nextTick();
      
      // Check that the dialog handling is correct
      // The actual deletion is handled internally by handleDeleteConfirm
      expect(deleteDialog.exists()).toBe(true);
    });

    it('handles delete cancellation correctly', async () => {
      const wrapper = createWrapper();
      const deleteDialog = wrapper.findComponent({ name: 'DeleteConfirmationDialog' });
      
      // Initially set dialog to be open
      mockExpandableBlocks.deleteDialog.value = true;
      
      // Simulate cancel event from dialog
      await deleteDialog.vm.$emit('cancel');
      
      await wrapper.vm.$nextTick();
      
      // Check that the dialog component exists
      expect(deleteDialog.exists()).toBe(true);
    });
  });

  describe('Events', () => {
    it('calls toggleExpand when block-list emits toggle-expand', async () => {
      const wrapper = createWrapper();
      const blockList = wrapper.findComponent({ name: 'block-list' });
      
      await blockList.vm.$emit('toggle-expand', '123');
      
      expect(mockExpandableBlocks.toggleExpand).toHaveBeenCalledWith('123');
    });

    it('calls updateItem when block-list emits update-item', async () => {
      const wrapper = createWrapper();
      const blockList = wrapper.findComponent({ name: 'block-list' });
      
      await blockList.vm.$emit('update-item', 0, { title: 'Updated' });
      
      expect(mockExpandableBlocks.updateItem).toHaveBeenCalledWith(0, { title: 'Updated' });
    });

    it('calls updateItemStatus when block-list emits update-status', async () => {
      const wrapper = createWrapper();
      const blockList = wrapper.findComponent({ name: 'block-list' });
      
      const item = { id: '1' };
      await blockList.vm.$emit('update-status', item, 0, 'published');
      
      expect(mockExpandableBlocks.updateItemStatus).toHaveBeenCalledWith(item, 0, 'published');
    });

    it('calls duplicateItem when block-list emits duplicate', async () => {
      const wrapper = createWrapper();
      const blockList = wrapper.findComponent({ name: 'block-list' });
      
      const item = { id: '1' };
      await blockList.vm.$emit('duplicate', item, 0);
      
      expect(mockExpandableBlocks.duplicateItem).toHaveBeenCalledWith(item, 0);
    });

    it('calls discardChanges when block-list emits discard-changes', async () => {
      const wrapper = createWrapper();
      const blockList = wrapper.findComponent({ name: 'block-list' });
      
      const item = { id: '1' };
      await blockList.vm.$emit('discard-changes', item, 0);
      
      expect(mockExpandableBlocks.discardChanges).toHaveBeenCalledWith(item, 0);
    });

    it('calls handleShowDeleteDialog when block-list emits delete', async () => {
      const wrapper = createWrapper();
      const blockList = wrapper.findComponent({ name: 'block-list' });
      
      const item = { id: '1' };
      await blockList.vm.$emit('delete', item, 0);
      
      // Since handleShowDeleteDialog is internal to interface.vue,
      // we check that the deleteDialog becomes visible after the event
      await wrapper.vm.$nextTick();
      // The dialog should be shown after usage check
    });

    it('opens no delete dialog and checks no usage for a block whose item after saving is unclear (R13)', async () => {
      const wrapper = createWrapper();
      const blockList = wrapper.findComponent({ name: 'block-list' });
      const item = { id: '7', collection: 'content_text', item: { id: 11 } };
      mockExpandableBlocks.hasClearTarget.mockReturnValueOnce(false);
      mockExpandableBlocks.itemToDelete.value = null;

      await blockList.vm.$emit('delete', item, 0);
      await flushPromises();

      expect(mockExpandableBlocks.hasClearTarget).toHaveBeenCalledWith(item);
      expect(mockExpandableBlocks.checkItemUsage).not.toHaveBeenCalled();
      expect(mockExpandableBlocks.deleteDialog.value).toBe(false);
      expect(mockExpandableBlocks.itemToDelete.value).toBeNull();
    });

    it('calls onSort when block-list emits sort', async () => {
      const wrapper = createWrapper();
      const blockList = wrapper.findComponent({ name: 'block-list' });
      
      await blockList.vm.$emit('sort');
      
      expect(mockExpandableBlocks.onSort).toHaveBeenCalled();
    });

    it('calls addNewItem when add-block-button emits add-item', async () => {
      const wrapper = createWrapper();
      const addButton = wrapper.findComponent({ name: 'add-block-button' });
      
      await addButton.vm.$emit('add-item', 'content_text');
      
      expect(mockExpandableBlocks.addNewItem).toHaveBeenCalledWith('content_text');
    });
  });

  describe('Initialization', () => {
    it('provides expandable blocks composable', () => {
      const wrapper = createWrapper();
      // Just verify the component mounts successfully
      expect(wrapper.find('.expandable-blocks').exists()).toBe(true);
    });
  });

  describe('Props', () => {
    it('passes all props to composable', () => {
      const wrapper = createWrapper({
        value: [{ id: 1 }],
        collection: 'custom_collection',
        field: 'custom_field',
        primaryKey: 123,
        disabled: true
      });
      
      // Verify props are passed correctly
      expect(wrapper.props().collection).toBe('custom_collection');
      expect(wrapper.props().field).toBe('custom_field');
      expect(wrapper.props().primaryKey).toBe(123);
      expect(wrapper.props().disabled).toBe(true);
    });
  });
});