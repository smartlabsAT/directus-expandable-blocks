import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mount, flushPromises, type VueWrapper } from '@vue/test-utils';
import { nextTick, ref } from 'vue';
import InterfaceComponent from '@/interface.vue';
import DeleteConfirmationDialog from '@/components/DeleteConfirmationDialog.vue';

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

/** Usage answer of the mocked checkItemUsage: the item is used nowhere */
const NO_USAGE = {
  totalCount: 0,
  currentPageUsage: false,
  locations: [],
  canDelete: true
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
  versionLocked: ref(false),
  listTruncated: ref(false),
  relationUnavailable: ref(false),
  unprotectedFieldsNotice: {
    fields: ref([{ collection: 'content_headline', field: 'headline', path: ['Content Headline', 'Headline'] }]),
    visible: ref(false),
    dismiss: vi.fn()
  },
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
  checkItemUsage: vi.fn().mockResolvedValue(NO_USAGE),
  loadUsageTitles: vi.fn(async (usageInfo: unknown) => usageInfo),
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
    mockExpandableBlocks.versionLocked.value = false;
    mockExpandableBlocks.unprotectedFieldsNotice.visible.value = false;
    mockExpandableBlocks.listTruncated.value = false;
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

    it('shows the notice about unprotected required fields only when it is visible', async () => {
      expect(createWrapper().find('.unprotected-fields-notice').exists()).toBe(false);

      mockExpandableBlocks.unprotectedFieldsNotice.visible.value = true;
      const wrapper = createWrapper();
      expect(wrapper.find('.unprotected-fields-notice').text()).toContain('Content Headline → Headline');
    });

    it('passes comparisonMode through and keeps it undefined when the host omits it', async () => {
      const { useExpandableBlocks } = vi.mocked(await import('@/composables/useExpandableBlocks'));

      createWrapper();
      expect(useExpandableBlocks.mock.calls.at(-1)![0].comparisonMode).toBeUndefined();

      createWrapper({ comparisonMode: false });
      expect(useExpandableBlocks.mock.calls.at(-1)![0].comparisonMode).toBe(false);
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

    it('names the content version instead of a reload when the list cannot be matched in it (Fix round 1 #2)', () => {
      mockExpandableBlocks.loadFailed.value = true;
      mockExpandableBlocks.versionLocked.value = true;

      const wrapper = createWrapper();

      const notice = wrapper.find('.load-failed-notice').text();
      expect(notice).toContain('cannot be edited in this content version');
      expect(notice).not.toContain('Reload the page');
      expect(wrapper.findComponent({ name: 'block-list' }).props('disabled')).toBe(true);
    });
  });

  describe('A list cut at the server\'s QUERY_LIMIT_MAX (final review #2)', () => {
    it('says that the field cannot be edited here, without reload advice, and locks editing', () => {
      mockExpandableBlocks.loadFailed.value = true;
      mockExpandableBlocks.listTruncated.value = true;

      const wrapper = createWrapper();

      const notice = wrapper.find('.load-failed-notice').text();
      expect(notice).toContain('This field holds more blocks than the server returns at once (QUERY_LIMIT_MAX)');
      expect(notice).not.toContain('Reload the page');
      expect(wrapper.findComponent({ name: 'block-list' }).props('disabled')).toBe(true);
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

    describe('usage check (#3)', () => {
      // A is used only on this page, B on this page and in two other pages
      const usedHereOnly = {
        totalCount: 1,
        currentPageUsage: true,
        locations: [{ collection: 'pages', id: 1, field: 'content_blocks' }],
        canDelete: true
      };
      const usedInTwoOtherPages = {
        totalCount: 3,
        currentPageUsage: true,
        locations: [
          { collection: 'pages', id: 1, field: 'content_blocks' },
          { collection: 'pages', id: 50, field: 'content_blocks' },
          { collection: 'pages', id: 51, field: 'content_blocks' }
        ],
        canDelete: false
      };
      const blockA = { id: 'a', collection: 'content_text', item: { id: 1, title: 'Block A' } };
      const blockB = { id: 'b', collection: 'content_text', item: { id: 2, title: 'Block B' } };

      /** Answers the pending usage check of a block (they answer in the order the test chooses) */
      let answer: (block: { id: string }, usage: typeof NO_USAGE | typeof usedHereOnly | typeof usedInTwoOtherPages) => Promise<void>;

      beforeEach(() => {
        mockExpandableBlocks.itemToDelete.value = null;
        const pending = new Map<string, (usage: unknown) => void>();
        mockExpandableBlocks.checkItemUsage.mockImplementation((block: { id: string }) =>
          new Promise((resolve) => pending.set(block.id, resolve)));
        answer = async (block, usage) => {
          pending.get(block.id)!(usage);
          await flushPromises();
        };
      });

      afterEach(() => {
        mockExpandableBlocks.checkItemUsage.mockResolvedValue(NO_USAGE);
        mockExpandableBlocks.itemToDelete.value = null;
        mockExpandableBlocks.deleteDialog.value = false;
      });

      async function requestDelete(wrapper: VueWrapper, block: typeof blockA, index: number) {
        wrapper.findComponent({ name: 'block-list' }).vm.$emit('delete', block, index);
        await flushPromises();
      }
      const dialogOf = (wrapper: VueWrapper) => wrapper.findComponent(DeleteConfirmationDialog);
      const buttonsOf = (wrapper: VueWrapper) => dialogOf(wrapper).findAll('button').map((button) => button.text());
      const shownState = (wrapper: VueWrapper) => {
        const dialog = dialogOf(wrapper);
        return {
          open: dialog.props('modelValue'),
          target: (dialog.props('item') as { id: string } | null)?.id ?? null,
          loading: dialog.props('loading'),
          usage: dialog.props('usageInfo')
        };
      };

      it('opens the dialog at once with the check loading; "Delete permanently" cannot be confirmed before the answer', async () => {
        const wrapper = createWrapper();

        await requestDelete(wrapper, blockA, 0);

        expect(shownState(wrapper)).toEqual({ open: true, target: 'a', loading: true, usage: null });
        expect(buttonsOf(wrapper)).toEqual(['Cancel']);
        // A confirm that still arrives is refused, the dialog stays open
        dialogOf(wrapper).vm.$emit('confirm', { deleteContent: true, otherUsages: 0 });
        await flushPromises();
        expect(mockExpandableBlocks.deleteItemWithConfirmation).not.toHaveBeenCalled();
        expect(shownState(wrapper).open).toBe(true);

        await answer(blockA, usedHereOnly);
        expect(shownState(wrapper)).toEqual({ open: true, target: 'a', loading: false, usage: usedHereOnly });
      });

      it('A then B, A answers first: the dialog keeps loading for B; B\'s other usages must be acknowledged before it is deleted', async () => {
        const wrapper = createWrapper();
        await requestDelete(wrapper, blockA, 0);
        await requestDelete(wrapper, blockB, 1);

        await answer(blockA, usedHereOnly);
        expect(shownState(wrapper)).toEqual({ open: true, target: 'b', loading: true, usage: null });
        expect(buttonsOf(wrapper)).toEqual(['Cancel']);

        await answer(blockB, usedInTwoOtherPages);
        expect(shownState(wrapper)).toEqual({ open: true, target: 'b', loading: false, usage: usedInTwoOtherPages });
        const dialog = dialogOf(wrapper);
        await dialog.findAll('input[type="radio"]')[1].setValue(true);
        expect(buttonsOf(wrapper)).toEqual(['Cancel']);
        const checkboxes = dialog.findAll('input.location-checkbox');
        expect(checkboxes).toHaveLength(2);
        for (const checkbox of checkboxes) await checkbox.trigger('change');
        const confirm = dialog.findAll('button').find((button) => button.text() === 'Force Delete');
        await confirm!.trigger('click');
        // The usage is checked again before the item is deleted (R42)
        await answer(blockB, usedInTwoOtherPages);

        expect(mockExpandableBlocks.deleteItemWithConfirmation).toHaveBeenCalledTimes(1);
        expect(mockExpandableBlocks.deleteItemWithConfirmation).toHaveBeenCalledWith(
          blockB,
          1,
          expect.objectContaining({ deleteContent: true, otherUsages: 2 })
        );
      });

      it('B answers first, then A: the dialog keeps B\'s usage', async () => {
        const wrapper = createWrapper();
        await requestDelete(wrapper, blockA, 0);
        await requestDelete(wrapper, blockB, 1);

        await answer(blockB, usedInTwoOtherPages);
        await answer(blockA, usedHereOnly);

        expect(shownState(wrapper)).toEqual({ open: true, target: 'b', loading: false, usage: usedInTwoOtherPages });
        await dialogOf(wrapper).findAll('input[type="radio"]')[1].setValue(true);
        expect(buttonsOf(wrapper)).toEqual(['Cancel']);
      });

      it('shows a failed check only for the block it was made for', async () => {
        let failA: (error: Error) => void = () => {};
        mockExpandableBlocks.checkItemUsage.mockImplementationOnce(() =>
          new Promise((_resolve, reject) => { failA = reject; }));
        const wrapper = createWrapper();
        await requestDelete(wrapper, blockA, 0);
        await requestDelete(wrapper, blockB, 1);

        failA(new Error('Network Error'));
        await flushPromises();
        expect(shownState(wrapper)).toEqual({ open: true, target: 'b', loading: true, usage: null });
        expect(dialogOf(wrapper).props('error')).toBeNull();

        mockExpandableBlocks.checkItemUsage.mockImplementationOnce(() => Promise.reject(new Error('Network Error')));
        await requestDelete(wrapper, blockA, 0);
        expect(shownState(wrapper)).toEqual({ open: true, target: 'a', loading: false, usage: null });
        expect(dialogOf(wrapper).props('error')).toBe('Failed to check item usage. Please try again.');
        expect(buttonsOf(wrapper)).toEqual(['Cancel']);
      });

      it('refuses "Delete permanently" after a failed check; unassigning stays possible', async () => {
        mockExpandableBlocks.checkItemUsage.mockImplementationOnce(() => Promise.reject(new Error('Network Error')));
        const wrapper = createWrapper();
        await requestDelete(wrapper, blockA, 0);
        expect(shownState(wrapper)).toEqual({ open: true, target: 'a', loading: false, usage: null });

        dialogOf(wrapper).vm.$emit('confirm', { deleteContent: true, otherUsages: 0 });
        await flushPromises();
        expect(mockExpandableBlocks.deleteItemWithConfirmation).not.toHaveBeenCalled();
        expect(shownState(wrapper).open).toBe(true);

        dialogOf(wrapper).vm.$emit('confirm', { deleteContent: false, otherUsages: 0 });
        await flushPromises();
        expect(mockExpandableBlocks.deleteItemWithConfirmation).toHaveBeenCalledTimes(1);
        expect(mockExpandableBlocks.deleteItemWithConfirmation).toHaveBeenCalledWith(
          blockA,
          0,
          expect.objectContaining({ deleteContent: false })
        );
      });

      it('runs a double-clicked confirm once', async () => {
        let finishDelete: () => void = () => {};
        mockExpandableBlocks.deleteItemWithConfirmation.mockImplementationOnce(() =>
          new Promise<void>((resolve) => { finishDelete = resolve; }));
        const wrapper = createWrapper();
        await requestDelete(wrapper, blockA, 0);
        await answer(blockA, usedHereOnly);
        await dialogOf(wrapper).findAll('input[type="radio"]')[1].setValue(true);
        const confirm = dialogOf(wrapper).findAll('button').find((button) => button.text() === 'Delete Permanently')!;

        // Both clicks land before the dialog re-renders
        void confirm.trigger('click');
        void confirm.trigger('click');
        await flushPromises();
        // One check again before the item is deleted (R42)
        expect(mockExpandableBlocks.checkItemUsage).toHaveBeenCalledTimes(2);
        await answer(blockA, usedHereOnly);
        finishDelete();
        await flushPromises();

        expect(mockExpandableBlocks.deleteItemWithConfirmation).toHaveBeenCalledTimes(1);
        expect(mockExpandableBlocks.deleteItemWithConfirmation).toHaveBeenCalledWith(
          blockA,
          0,
          expect.objectContaining({ deleteContent: true, otherUsages: 0 })
        );
      });

      it.each([
        ['cancelled', (wrapper: VueWrapper) => dialogOf(wrapper).findAll('button')[0].trigger('click')],
        ['closed by the dialog itself (overlay)', (wrapper: VueWrapper) => {
          dialogOf(wrapper).vm.$emit('update:modelValue', false);
          return flushPromises();
        }]
      ])('stays closed when the answer arrives after it was %s while loading', async (_case, close) => {
        const wrapper = createWrapper();
        await requestDelete(wrapper, blockA, 0);

        await close(wrapper);
        await answer(blockA, usedHereOnly);

        expect(shownState(wrapper)).toEqual({ open: false, target: null, loading: false, usage: null });
        // A confirm that still arrives does nothing
        dialogOf(wrapper).vm.$emit('confirm', { deleteContent: false, otherUsages: 0 });
        await flushPromises();
        expect(mockExpandableBlocks.deleteItemWithConfirmation).not.toHaveBeenCalled();
      });

      describe('"Delete permanently" checks the usage again before the item is deleted (R42)', () => {
        const usedHereAndOnPage60 = {
          totalCount: 2,
          currentPageUsage: true,
          locations: [
            { collection: 'pages', id: 1, field: 'content_blocks' },
            { collection: 'pages', id: 60, field: 'content_blocks' }
          ],
          canDelete: false
        };

        async function confirmDeletePermanently(wrapper: VueWrapper, buttonText = 'Delete Permanently') {
          await dialogOf(wrapper).findAll('input[type="radio"]')[1].setValue(true);
          await dialogOf(wrapper).findAll('button').find((button) => button.text() === buttonText)!.trigger('click');
          await flushPromises();
        }

        it('deletes only once the new answer is the same as the one shown', async () => {
          const wrapper = createWrapper();
          await requestDelete(wrapper, blockA, 0);
          await answer(blockA, usedHereOnly);

          await confirmDeletePermanently(wrapper);
          expect(mockExpandableBlocks.checkItemUsage).toHaveBeenCalledTimes(2);
          expect(shownState(wrapper)).toEqual({ open: true, target: 'a', loading: true, usage: usedHereOnly });
          expect(buttonsOf(wrapper)).toEqual(['Cancel']);
          expect(mockExpandableBlocks.deleteItemWithConfirmation).not.toHaveBeenCalled();

          await answer(blockA, { ...usedHereOnly, locations: [...usedHereOnly.locations] });
          expect(mockExpandableBlocks.deleteItemWithConfirmation).toHaveBeenCalledTimes(1);
          expect(mockExpandableBlocks.deleteItemWithConfirmation).toHaveBeenCalledWith(
            blockA,
            0,
            expect.objectContaining({ deleteContent: true, otherUsages: 0 })
          );
          expect(shownState(wrapper).open).toBe(false);
        });

        it('deletes nothing when the item was linked elsewhere meanwhile: shows the new usage and asks again', async () => {
          const wrapper = createWrapper();
          await requestDelete(wrapper, blockA, 0);
          await answer(blockA, usedHereOnly);

          await confirmDeletePermanently(wrapper);
          await answer(blockA, usedHereAndOnPage60);

          expect(mockExpandableBlocks.deleteItemWithConfirmation).not.toHaveBeenCalled();
          expect(shownState(wrapper)).toEqual({ open: true, target: 'a', loading: false, usage: usedHereAndOnPage60 });
          expect(dialogOf(wrapper).props('recheck')).toBe('changed');
          // Back to "Unassign"; page 60 has to be acknowledged before the item can be deleted
          expect(buttonsOf(wrapper)).toEqual(['Cancel', 'Unassign']);
          await dialogOf(wrapper).findAll('input[type="radio"]')[1].setValue(true);
          expect(buttonsOf(wrapper)).toEqual(['Cancel']);
          await dialogOf(wrapper).find('input.location-checkbox').trigger('change');
          await dialogOf(wrapper).findAll('button').find((button) => button.text() === 'Force Delete')!.trigger('click');
          await flushPromises();
          await answer(blockA, usedHereAndOnPage60);

          expect(mockExpandableBlocks.deleteItemWithConfirmation).toHaveBeenCalledTimes(1);
          expect(mockExpandableBlocks.deleteItemWithConfirmation).toHaveBeenCalledWith(
            blockA,
            0,
            expect.objectContaining({ deleteContent: true, otherUsages: 1 })
          );
        });

        it('deletes nothing when the dialog is cancelled while the usage is checked again', async () => {
          const wrapper = createWrapper();
          await requestDelete(wrapper, blockA, 0);
          await answer(blockA, usedHereOnly);
          await confirmDeletePermanently(wrapper);

          await dialogOf(wrapper).findAll('button')[0].trigger('click');
          await answer(blockA, usedHereOnly);

          expect(mockExpandableBlocks.deleteItemWithConfirmation).not.toHaveBeenCalled();
          expect(shownState(wrapper)).toEqual({ open: false, target: null, loading: false, usage: null });
        });

        it('deletes nothing when the usage cannot be checked again; deleting at own risk needs its acknowledgement (Fix round 1 #3)', async () => {
          // What checkItemUsage answers when the check fails: it does not reject
          const unchecked = {
            totalCount: 0,
            currentPageUsage: false,
            locations: [],
            canDelete: true,
            hasUncheckedUsage: true,
            uncheckedReason: 'check-failed'
          };
          const wrapper = createWrapper();
          await requestDelete(wrapper, blockA, 0);
          await answer(blockA, usedHereOnly);

          await confirmDeletePermanently(wrapper);
          await answer(blockA, unchecked as unknown as typeof usedHereOnly);

          expect(mockExpandableBlocks.deleteItemWithConfirmation).not.toHaveBeenCalled();
          expect(shownState(wrapper)).toEqual({ open: true, target: 'a', loading: false, usage: unchecked });
          expect(dialogOf(wrapper).props('recheck')).toBe('unverified');
          expect(dialogOf(wrapper).text()).toContain('could not be checked again');
          expect(dialogOf(wrapper).text()).not.toContain('The usage of this item changed');

          // Own risk acknowledged and still not checkable: the delete runs
          await dialogOf(wrapper).findAll('input[type="radio"]')[1].setValue(true);
          expect(buttonsOf(wrapper)).toEqual(['Cancel']);
          await dialogOf(wrapper).find('.risk-checkbox input').setValue(true);
          await dialogOf(wrapper).findAll('button').find((button) => button.text() === 'Delete at Own Risk')!.trigger('click');
          await flushPromises();
          await answer(blockA, unchecked as unknown as typeof usedHereOnly);
          expect(mockExpandableBlocks.deleteItemWithConfirmation).toHaveBeenCalledTimes(1);
          expect(mockExpandableBlocks.deleteItemWithConfirmation).toHaveBeenCalledWith(
            blockA,
            0,
            expect.objectContaining({ deleteContent: true })
          );
        });

        it('deletes nothing when the check fails again; unassigning stays possible', async () => {
          const wrapper = createWrapper();
          await requestDelete(wrapper, blockA, 0);
          await answer(blockA, usedHereOnly);
          mockExpandableBlocks.checkItemUsage.mockImplementationOnce(() => Promise.reject(new Error('Network Error')));

          await confirmDeletePermanently(wrapper);

          expect(mockExpandableBlocks.deleteItemWithConfirmation).not.toHaveBeenCalled();
          expect(shownState(wrapper)).toEqual({ open: true, target: 'a', loading: false, usage: null });
          expect(dialogOf(wrapper).props('recheck')).toBe('unverified');
          expect(dialogOf(wrapper).props('error')).toBe('Failed to check item usage. Please try again.');
          dialogOf(wrapper).vm.$emit('confirm', { deleteContent: false, otherUsages: 0 });
          await flushPromises();
          expect(mockExpandableBlocks.deleteItemWithConfirmation).toHaveBeenCalledWith(
            blockA,
            0,
            expect.objectContaining({ deleteContent: false })
          );
        });

        it('deletes nothing when the view is left while the usage is checked again (G3 fix 2 #8)', async () => {
          const wrapper = createWrapper();
          await requestDelete(wrapper, blockA, 0);
          await answer(blockA, usedHereOnly);
          await confirmDeletePermanently(wrapper);

          // Browser Back: the interface is unmounted, then the unchanged answer arrives
          wrapper.unmount();
          await answer(blockA, usedHereOnly);

          expect(mockExpandableBlocks.deleteItemWithConfirmation).not.toHaveBeenCalled();
        });

        it('unassigns without checking again', async () => {
          const wrapper = createWrapper();
          await requestDelete(wrapper, blockA, 0);
          await answer(blockA, usedHereOnly);

          await dialogOf(wrapper).findAll('button').find((button) => button.text() === 'Unassign')!.trigger('click');
          await flushPromises();

          expect(mockExpandableBlocks.checkItemUsage).toHaveBeenCalledTimes(1);
          expect(mockExpandableBlocks.deleteItemWithConfirmation).toHaveBeenCalledWith(
            blockA,
            0,
            expect.objectContaining({ deleteContent: false })
          );
        });
      });

      it('keeps a dialog opened while the confirmed action of the previous one still runs', async () => {
        let finishDelete: () => void = () => {};
        mockExpandableBlocks.deleteItemWithConfirmation.mockImplementationOnce(() =>
          new Promise<void>((resolve) => { finishDelete = resolve; }));
        const wrapper = createWrapper();
        await requestDelete(wrapper, blockA, 0);
        await answer(blockA, usedHereOnly);
        await dialogOf(wrapper).findAll('button').find((button) => button.text() === 'Unassign')!.trigger('click');
        expect(mockExpandableBlocks.deleteItemWithConfirmation).toHaveBeenCalledWith(
          blockA,
          0,
          expect.objectContaining({ deleteContent: false })
        );

        await requestDelete(wrapper, blockB, 1);
        finishDelete();
        await flushPromises();

        expect(shownState(wrapper)).toEqual({ open: true, target: 'b', loading: true, usage: null });
        await answer(blockB, usedInTwoOtherPages);
        expect(shownState(wrapper)).toEqual({ open: true, target: 'b', loading: false, usage: usedInTwoOtherPages });
      });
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