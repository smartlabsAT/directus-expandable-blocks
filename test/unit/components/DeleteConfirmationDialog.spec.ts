import { describe, it, expect, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import DeleteConfirmationDialog from '@/components/DeleteConfirmationDialog.vue';
import type { ItemUsageInfo, UsageUncheckedReason } from '@/services/RelationChecker';
import type { JunctionRecord } from '@/types';

// Mock Directus components
vi.mock('@directus/extensions-sdk', () => ({
  useApi: vi.fn(() => ({}))
}));

const mockComponents = {
  'v-dialog': {
    template: '<div class="v-dialog"><slot /></div>',
    props: ['modelValue']
  },
  'v-card': {
    template: '<div class="v-card"><slot /></div>'
  },
  'v-card-title': {
    template: '<div class="v-card-title"><slot /></div>'
  },
  'v-card-text': {
    template: '<div class="v-card-text"><slot /></div>'
  },
  'v-card-actions': {
    template: '<div class="v-card-actions"><slot /></div>'
  },
  'v-button': {
    template: '<button class="v-button" @click="$emit(\'click\')"><slot /></button>',
    props: ['secondary', 'kind', 'loading']
  },
  'v-icon': {
    template: '<span class="v-icon">{{ name }}</span>',
    props: ['name', 'color', 'small']
  },
  'v-notice': {
    template: '<div class="v-notice"><slot /></div>',
    props: ['type', 'icon']
  },
  'v-chip': {
    template: '<span class="v-chip"><slot /></span>',
    props: ['xSmall', 'outlined']
  },
  'v-divider': {
    template: '<hr class="v-divider" />'
  },
  'v-progress-circular': {
    template: '<div class="v-progress-circular" />',
    props: ['indeterminate']
  }
};

describe('DeleteConfirmationDialog', () => {
  const createWrapper = (props = {}) => {
    return mount(DeleteConfirmationDialog, {
      props: {
        modelValue: true,
        item: null,
        itemTitle: 'Test Item',
        itemIcon: 'box',
        collectionName: 'test_collection',
        usageInfo: null,
        loading: false,
        error: null,
        currentPageId: 'page-123',
        allowForceDelete: false,
        ...props
      },
      global: {
        components: mockComponents
      }
    });
  };

  const mockItem: JunctionRecord = {
    id: 'junction-1',
    collection: 'content_text',
    item: { id: 1, title: 'Test Content' }
  };

  const mockUsageInfo: ItemUsageInfo = {
    totalCount: 3,
    currentPageUsage: true,
    locations: [
      { collection: 'pages', id: 'page-123', field: 'blocks', title: 'Current Page' },
      { collection: 'pages', id: 'page-456', field: 'blocks', title: 'Another Page' },
      { collection: 'posts', id: 'post-789', field: 'content', title: 'Blog Post' }
    ],
    canDelete: false
  };

  describe('Rendering', () => {
    it('should render dialog when modelValue is true', () => {
      const wrapper = createWrapper();
      expect(wrapper.find('.v-dialog').exists()).toBe(true);
    });

    it('should display loading state', () => {
      const wrapper = createWrapper({ loading: true });
      expect(wrapper.find('.v-progress-circular').exists()).toBe(true);
      expect(wrapper.text()).toContain('Checking where this item is being used');
    });

    it('should display error state', () => {
      const wrapper = createWrapper({ 
        loading: false,
        error: 'Failed to check usage' 
      });
      expect(wrapper.find('.v-notice').exists()).toBe(true);
      expect(wrapper.text()).toContain('Failed to check usage');
    });

    it('should display item information', () => {
      const wrapper = createWrapper({ 
        item: mockItem,
        itemTitle: 'My Content Block',
        collectionName: 'Content Text',
        usageInfo: {
          totalCount: 0,
          currentPageUsage: false,
          locations: [],
          canDelete: true
        }
      });
      expect(wrapper.text()).toContain('My Content Block');
      expect(wrapper.find('.block-collection-chip').text()).toBe('Content Text');
    });

    it('should show deleted item indicator', () => {
      const deletedItem = { ...mockItem, item: null };
      const wrapper = createWrapper({ 
        item: deletedItem,
        usageInfo: {
          totalCount: 0,
          currentPageUsage: false,
          locations: [],
          canDelete: true
        }
      });
      expect(wrapper.find('.status-indicator.deleted').exists()).toBe(true);
      expect(wrapper.find('.block-display-title.deleted').exists()).toBe(true);
    });
  });

  describe('Usage Information', () => {
    it.skip('should display usage locations', () => {
      const wrapper = createWrapper({ 
        usageInfo: mockUsageInfo,
        item: mockItem 
      });
      
      expect(wrapper.text()).toContain('Used in 3 locations');
      expect(wrapper.findAll('.location-item')).toHaveLength(3);
    });

    it.skip('should highlight current page in usage list', () => {
      const wrapper = createWrapper({ 
        usageInfo: mockUsageInfo,
        item: mockItem,
        currentPageId: 'page-123'
      });
      
      const currentPageItem = wrapper.find('.location-item.current-page');
      expect(currentPageItem.exists()).toBe(true);
      expect(currentPageItem.find('.v-chip').text()).toBe('This Page');
    });

    it.skip('should show warning when item cannot be deleted', () => {
      const wrapper = createWrapper({ 
        usageInfo: mockUsageInfo,
        item: mockItem 
      });
      
      const warning = wrapper.find('.v-notice');
      expect(warning.exists()).toBe(true);
      expect(warning.text()).toContain('cannot be permanently deleted');
      expect(warning.text()).toContain('used in 2 other locations');
    });

    it('should not show warning when item can be deleted', () => {
      const canDeleteInfo = { ...mockUsageInfo, totalCount: 1, canDelete: true };
      const wrapper = createWrapper({ 
        usageInfo: canDeleteInfo,
        item: mockItem 
      });
      
      expect(wrapper.find('.v-notice').exists()).toBe(false);
    });
  });

  describe('Usage location links', () => {
    const hostileUsageInfo: ItemUsageInfo = {
      totalCount: 3,
      currentPageUsage: true,
      locations: [
        { collection: 'pages', id: 'page-123', field: 'blocks', title: 'Current Page' },
        { collection: 'pages', id: 'a/b?c#d', field: 'blocks', title: 'Hostile key' },
        { collection: '..', id: 'users', field: 'blocks', title: 'Dot collection' }
      ],
      canDelete: false
    };

    async function showLocationLinks() {
      const wrapper = createWrapper({ usageInfo: hostileUsageInfo, item: mockItem });
      await wrapper.findAll('input[type="radio"]')[1].setValue(true);
      return wrapper.findAll('a.location-link').map((link) => link.attributes('href'));
    }

    it('encodes collection and primary key in the admin links', async () => {
      expect(await showLocationLinks()).toContain('/admin/content/pages/a%2Fb%3Fc%23d');
    });

    it('renders no link for a location that cannot form a safe route', async () => {
      expect(await showLocationLinks()).toEqual([
        '/admin/content/pages/page-123',
        '/admin/content/pages/a%2Fb%3Fc%23d'
      ]);
    });
  });

  describe('Deletion Options', () => {
    it('should show deletion options when canProceed is true', () => {
      const canDeleteInfo = { ...mockUsageInfo, totalCount: 1, canDelete: true };
      const wrapper = createWrapper({ 
        usageInfo: canDeleteInfo,
        item: mockItem 
      });
      
      expect(wrapper.find('.deletion-options').exists()).toBe(true);
      expect(wrapper.findAll('.action-option')).toHaveLength(2);
    });

    it('should have unassign option selected by default', async () => {
      const canDeleteInfo = { ...mockUsageInfo, totalCount: 1, canDelete: true };
      const wrapper = createWrapper({ 
        usageInfo: canDeleteInfo,
        item: mockItem 
      });
      
      const unassignOption = wrapper.findAll('.action-option')[0];
      expect(unassignOption.classes()).toContain('selected');
    });

    it('should toggle between unassign and delete options', async () => {
      const canDeleteInfo = { ...mockUsageInfo, totalCount: 1, canDelete: true };
      const wrapper = createWrapper({ 
        usageInfo: canDeleteInfo,
        item: mockItem 
      });
      
      const deleteOption = wrapper.findAll('input[type="radio"]')[1];
      await deleteOption.setValue(true);
      
      const deleteOptionDiv = wrapper.findAll('.action-option')[1];
      expect(deleteOptionDiv.classes()).toContain('selected');
    });
  });

  describe('Events', () => {
    it('should emit cancel event when cancel button is clicked', async () => {
      const wrapper = createWrapper();
      const cancelButton = wrapper.findAll('.v-button')[0];
      
      await cancelButton.trigger('click');
      
      expect(wrapper.emitted('cancel')).toBeTruthy();
      expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false]);
    });

    it('should emit confirm event with correct options', async () => {
      const canDeleteInfo = { ...mockUsageInfo, totalCount: 1, canDelete: true };
      const wrapper = createWrapper({ 
        usageInfo: canDeleteInfo,
        item: mockItem 
      });
      
      // Select delete permanently option
      const deleteOption = wrapper.findAll('input[type="radio"]')[1];
      await deleteOption.setValue(true);
      
      // Click confirm button
      const confirmButton = wrapper.findAll('.v-button')[1];
      await confirmButton.trigger('click');
      
      expect(wrapper.emitted('confirm')?.[0]).toEqual([{
        deleteContent: true,
        otherUsages: 0
      }]);
    });

    it('should emit confirm with unassign option', async () => {
      const canDeleteInfo = { ...mockUsageInfo, totalCount: 1, canDelete: true };
      const wrapper = createWrapper({ 
        usageInfo: canDeleteInfo,
        item: mockItem 
      });
      
      // Confirm button (unassign is default)
      const confirmButton = wrapper.findAll('.v-button')[1];
      await confirmButton.trigger('click');
      
      expect(wrapper.emitted('confirm')?.[0]).toEqual([{
        deleteContent: false,
        otherUsages: 0
      }]);
    });
  });

  describe('Permanent delete', () => {
    it('reports the number of other usages with the confirmation', async () => {
      const wrapper = createWrapper({ usageInfo: { ...mockUsageInfo, canDelete: true }, item: mockItem });

      await wrapper.findAll('input[type="radio"]')[1].setValue(true);
      await wrapper.findAll('.v-button')[1].trigger('click');

      expect(wrapper.emitted('confirm')?.[0]).toEqual([{ deleteContent: true, otherUsages: 2 }]);
    });

    it('disables "Delete permanently" in a content version or draft and explains why', () => {
      const wrapper = createWrapper({
        usageInfo: { ...mockUsageInfo, totalCount: 1, canDelete: true },
        item: mockItem,
        isVersion: true
      });

      expect(wrapper.findAll('input[type="radio"]')[1].attributes('disabled')).toBeDefined();
      expect(wrapper.text()).toContain('Not available while editing a draft or version');
    });

    it.each([
      ['unsaved-changes', 'Not available while this field holds changes that are not saved yet'],
      ['not-deletable', 'Not available for this block. Unassign it here instead.'],
      ['version', 'Not available while editing a draft or version']
    ])('offers only "Unassign" when the handler names %s, explains why and never confirms a delete (R32)', async (blocker, reason) => {
      const wrapper = createWrapper({
        usageInfo: { ...mockUsageInfo, totalCount: 1, canDelete: true },
        item: mockItem,
        permanentDeleteBlocker: blocker
      });

      expect(wrapper.findAll('input[type="radio"]')[1].attributes('disabled')).toBeDefined();
      expect(wrapper.text()).toContain(reason);
      await wrapper.findAll('input[type="radio"]')[1].setValue(true);
      await wrapper.findAll('.v-button')[1].trigger('click');
      expect(wrapper.emitted('confirm')?.[0]).toEqual([{ deleteContent: false, otherUsages: 0 }]);
    });

    it('switches back to "Unassign" when "Delete permanently" becomes unavailable while it is chosen (R32)', async () => {
      const wrapper = createWrapper({ usageInfo: { ...mockUsageInfo, totalCount: 1, canDelete: true }, item: mockItem });
      await wrapper.findAll('input[type="radio"]')[1].setValue(true);
      expect(wrapper.findAll('.v-button')[1].text()).not.toBe('Unassign');

      await wrapper.setProps({ permanentDeleteBlocker: 'unsaved-changes' });

      expect(wrapper.findAll('.v-button')[1].text()).toBe('Unassign');
      expect((wrapper.findAll('input[type="radio"]')[0].element as HTMLInputElement).checked).toBe(true);
    });

    it('warns that unsaved changes of other fields can recreate the item whenever "Delete permanently" is available (Codex-8 #3)', () => {
      const note = 'Save or discard other unsaved changes of this item first - they can recreate the deleted item.';
      const available = createWrapper({ usageInfo: { ...mockUsageInfo, totalCount: 1, canDelete: true }, item: mockItem });
      expect(available.text()).toContain(note);

      const blocked = createWrapper({
        usageInfo: { ...mockUsageInfo, totalCount: 1, canDelete: true },
        item: mockItem,
        permanentDeleteBlocker: 'not-deletable'
      });
      expect(blocked.text()).not.toContain(note);
    });

    it('states that deleting permanently is immediate and independent of Save', () => {
      const wrapper = createWrapper({ usageInfo: { ...mockUsageInfo, totalCount: 1, canDelete: true }, item: mockItem });

      expect(wrapper.text()).toContain('not undoable, independent of Save');
    });
  });

  describe('Button States', () => {
    it('should show correct button text for unassign', () => {
      const canDeleteInfo = { ...mockUsageInfo, totalCount: 1, canDelete: true };
      const wrapper = createWrapper({ 
        usageInfo: canDeleteInfo,
        item: mockItem 
      });
      
      const confirmButton = wrapper.findAll('.v-button')[1];
      expect(confirmButton.text()).toBe('Unassign');
    });

    it('should show correct button text for delete', async () => {
      const canDeleteInfo = { ...mockUsageInfo, totalCount: 1, canDelete: true };
      const wrapper = createWrapper({ 
        usageInfo: canDeleteInfo,
        item: mockItem 
      });
      
      // Select delete option
      const deleteOption = wrapper.findAll('input[type="radio"]')[1];
      await deleteOption.setValue(true);
      
      const confirmButton = wrapper.findAll('.v-button')[1];
      expect(confirmButton.text()).toBe('Delete Permanently');
    });

    it('should disable confirm button when loading', () => {
      const wrapper = createWrapper({ 
        loading: true,
        item: mockItem 
      });
      
      const buttons = wrapper.findAll('.v-button');
      expect(buttons.length).toBe(1); // Only cancel button
    });

    it('starts over when a new usage check starts while it is open: no choice or acknowledgment carries over (#3)', async () => {
      const wrapper = createWrapper({ usageInfo: mockUsageInfo, item: mockItem });
      await wrapper.findAll('input[type="radio"]')[1].setValue(true);
      for (const checkbox of wrapper.findAll('input.location-checkbox')) await checkbox.trigger('change');
      expect(wrapper.findAll('.v-button')[1].text()).toBe('Force Delete');

      // Another block's check starts and answers with locations of the same keys
      const otherItem: JunctionRecord = { id: 'junction-2', collection: 'content_text', item: { id: 2, title: 'Other' } };
      await wrapper.setProps({ item: otherItem, usageInfo: null, loading: true });
      expect(wrapper.findAll('.v-button').map((button) => button.text())).toEqual(['Cancel']);
      await wrapper.setProps({ usageInfo: { ...mockUsageInfo }, loading: false });

      expect((wrapper.findAll('input[type="radio"]')[0].element as HTMLInputElement).checked).toBe(true);
      expect(wrapper.findAll('.v-button')[1].text()).toBe('Unassign');
      await wrapper.findAll('input[type="radio"]')[1].setValue(true);
      expect(wrapper.findAll('.v-button').map((button) => button.text())).toEqual(['Cancel']);
      expect(wrapper.findAll('input.location-checkbox').map((box) => (box.element as HTMLInputElement).checked))
        .toEqual([false, false]);
    });

    it.skip('should not show confirm button when canProceed is false', () => {
      const wrapper = createWrapper({ 
        usageInfo: mockUsageInfo, // canDelete is false
        item: mockItem 
      });
      
      const buttons = wrapper.findAll('.v-button');
      expect(buttons.length).toBe(1); // Only cancel button
    });
  });

  describe('Edge Cases', () => {
    it('should handle missing item gracefully', () => {
      const wrapper = createWrapper({ 
        item: null,
        itemTitle: null,
        collectionName: null,
        usageInfo: {
          totalCount: 0,
          currentPageUsage: false,
          locations: [],
          canDelete: true
        }
      });
      
      // Check that the no-item-display div is rendered with fallback text
      const noItemDisplay = wrapper.find('.no-item-display');
      expect(noItemDisplay.exists()).toBe(true);
      expect(noItemDisplay.text()).toContain('Untitled');
      expect(noItemDisplay.text()).toContain('Unknown');
    });

    it('should handle empty usage locations', () => {
      const emptyUsageInfo = {
        totalCount: 0,
        currentPageUsage: false,
        locations: [],
        canDelete: true
      };
      
      const wrapper = createWrapper({ 
        usageInfo: emptyUsageInfo,
        item: mockItem 
      });
      
      expect(wrapper.find('.location-list').exists()).toBe(false);
      expect(wrapper.find('.usage-summary').exists()).toBe(false);
    });

    it('should reset state when dialog closes', async () => {
      const canDeleteInfo = { ...mockUsageInfo, totalCount: 1, canDelete: true };
      const wrapper = createWrapper({ 
        modelValue: true,
        usageInfo: canDeleteInfo,
        item: mockItem 
      });
      
      // Select delete option
      const deleteOption = wrapper.findAll('input[type="radio"]')[1];
      if (deleteOption) {
        await deleteOption.setValue(true);
      }
      
      // Close and reopen dialog
      await wrapper.setProps({ modelValue: false });
      await wrapper.setProps({ modelValue: true });
      
      // Should reset to unassign option
      const unassignOption = wrapper.findAll('.action-option')[0];
      if (unassignOption) {
        expect(unassignOption.classes()).toContain('selected');
      }
    });
  });

  describe('Current page detection', () => {
    // pages #5 is the item being edited; expandable #5 is a different item with the same id.
    const crossCollectionUsage: ItemUsageInfo = {
      totalCount: 2,
      currentPageUsage: true,
      locations: [
        { collection: 'pages', id: 5, field: 'blocks', title: 'Current Page', junction_id: 11 },
        { collection: 'expandable', id: 5, field: 'blocks', title: 'Expandable 5', junction_id: 12 }
      ],
      canDelete: false
    };

    it('marks only the location with the same collection and id as "This Page"', async () => {
      const wrapper = createWrapper({
        usageInfo: crossCollectionUsage,
        item: mockItem,
        currentPageId: '5',
        currentPageCollection: 'pages'
      });

      await wrapper.findAll('input[type="radio"]')[1].setValue(true);

      const currentPageRows = wrapper.findAll('.location-item-with-check.current-page');
      expect(currentPageRows).toHaveLength(1);
      expect(currentPageRows[0].text()).toContain('Current Page');
      expect(wrapper.findAll('input.location-checkbox')).toHaveLength(1);
    });

    it('requires acknowledging the other collection before force delete', async () => {
      const wrapper = createWrapper({
        usageInfo: crossCollectionUsage,
        item: mockItem,
        currentPageId: 5,
        currentPageCollection: 'pages'
      });

      await wrapper.findAll('input[type="radio"]')[1].setValue(true);
      expect(wrapper.findAll('.v-button')).toHaveLength(1); // only Cancel

      await wrapper.find('input.location-checkbox').trigger('change');

      const buttons = wrapper.findAll('.v-button');
      expect(buttons).toHaveLength(2);
      expect(buttons[1].text()).toBe('Force Delete');
    });
  });

  describe('the check made when "Delete permanently" was confirmed (R42)', () => {
    it('says the usage changed and has to be confirmed again', () => {
      const wrapper = createWrapper({ usageInfo: mockUsageInfo, item: mockItem, recheck: 'changed' });

      expect(wrapper.text()).toContain('The usage of this item changed');
      expect(wrapper.text()).toContain('Nothing was deleted');
    });

    it('says the usage could not be checked again - not that it changed (Fix round 1 #3)', () => {
      const unchecked: ItemUsageInfo = {
        totalCount: 0,
        currentPageUsage: false,
        locations: [],
        canDelete: true,
        hasUncheckedUsage: true,
        uncheckedReason: 'check-failed'
      };
      const wrapper = createWrapper({ usageInfo: unchecked, item: mockItem, recheck: 'unverified' });

      expect(wrapper.text()).toContain('could not be checked again');
      expect(wrapper.text()).toContain('Nothing was deleted');
      expect(wrapper.text()).not.toContain('The usage of this item changed');
    });

    it('says nothing about it otherwise', () => {
      const wrapper = createWrapper({ usageInfo: mockUsageInfo, item: mockItem });

      expect(wrapper.text()).not.toContain('The usage of this item changed');
      expect(wrapper.text()).not.toContain('could not be checked again');
    });
  });

  describe('usages that share a junction key (G3 fix 2 #5)', () => {
    // Page 60 links the item in two fields; both junction rows have the key 7 (two junction collections)
    const twoFieldsOnAnotherPage: ItemUsageInfo = {
      totalCount: 2,
      currentPageUsage: false,
      locations: [
        { collection: 'pages', id: 60, field: 'content', title: 'Page 60', junction_id: 7 },
        { collection: 'pages', id: 60, field: 'footer', title: 'Page 60', junction_id: 7 }
      ],
      canDelete: false,
      deletedRowIndex: null
    };

    it('needs each of them acknowledged before "Force Delete"', async () => {
      const wrapper = createWrapper({ usageInfo: twoFieldsOnAnotherPage, item: mockItem, currentPageId: 5, currentPageCollection: 'pages' });
      await wrapper.findAll('input[type="radio"]')[1].setValue(true);
      const checkboxes = wrapper.findAll('input.location-checkbox');
      expect(checkboxes).toHaveLength(2);

      await checkboxes[0].trigger('change');
      expect(wrapper.findAll('.v-button')).toHaveLength(1); // only Cancel

      await checkboxes[1].trigger('change');
      expect(wrapper.findAll('.v-button')[1].text()).toBe('Force Delete');
    });
  });

  describe('another block of the same item on the page being edited (R46)', () => {
    // Block junction-1 is deleted; junction-2 on the same page links the same item
    const twiceOnThisPage: ItemUsageInfo = {
      totalCount: 2,
      currentPageUsage: true,
      locations: [
        { collection: 'pages', id: 5, field: 'blocks', title: 'Current Page', junction_id: 'junction-1' },
        { collection: 'pages', id: 5, field: 'blocks', title: 'Current Page', junction_id: 'junction-2' }
      ],
      canDelete: false,
      deletedRowIndex: 0
    };

    it('asks to acknowledge the other block before "Delete permanently"', async () => {
      const wrapper = createWrapper({ usageInfo: twiceOnThisPage, item: mockItem, currentPageId: 5, currentPageCollection: 'pages' });

      await wrapper.findAll('input[type="radio"]')[1].setValue(true);

      expect(wrapper.text()).toContain('This item is used in 1 other location');
      const rows = wrapper.findAll('.location-item-with-check');
      expect(rows.map((row) => row.find('input.location-checkbox').exists())).toEqual([false, true]);
      expect(rows[0].text()).toContain('This Block');
      expect(wrapper.findAll('.v-button')).toHaveLength(1); // only Cancel

      await wrapper.find('input.location-checkbox').trigger('change');
      const buttons = wrapper.findAll('.v-button');
      expect(buttons[1].text()).toBe('Force Delete');
      await buttons[1].trigger('click');
      expect(wrapper.emitted('confirm')![0]).toEqual([{ deleteContent: true, otherUsages: 1 }]);
    });

    it('asks to acknowledge the page itself for a block that is not saved yet', async () => {
      const usedByAnotherBlock: ItemUsageInfo = {
        totalCount: 1,
        currentPageUsage: true,
        locations: [{ collection: 'pages', id: 5, field: 'blocks', title: 'Current Page', junction_id: 'junction-2' }],
        canDelete: false,
        deletedRowIndex: null
      };
      const wrapper = createWrapper({ usageInfo: usedByAnotherBlock, item: mockItem, currentPageId: 5, currentPageCollection: 'pages' });

      await wrapper.findAll('input[type="radio"]')[1].setValue(true);

      expect(wrapper.findAll('input.location-checkbox')).toHaveLength(1);
      expect(wrapper.findAll('.v-button')).toHaveLength(1);
    });
  });

  // #72: the "Cannot verify item usage" notice used to tell every user to install
  // expandable-blocks-api, even when the API was installed and the check failed.
  describe('Unverified usage notice (#72)', () => {
    const uncheckedUsage = (reason?: UsageUncheckedReason): ItemUsageInfo => ({
      totalCount: 0,
      currentPageUsage: false,
      locations: [],
      canDelete: true,
      hasUncheckedUsage: true,
      ...(reason ? { uncheckedReason: reason } : {})
    });

    it.each([
      ['partial-access', 'Only administrators can see every place'],
      ['versions', 'A saved content version may still use it'],
      ['no-permission', 'not allowed to read every place'],
      ['check-failed', 'usage check failed'],
      ['missing-reference', 'does not reference a stored item'],
      [undefined, 'could not be checked']
    ] as const)('explains reason %s without blaming a missing extension', (reason, expectedText) => {
      const wrapper = createWrapper({ item: mockItem, usageInfo: uncheckedUsage(reason) });

      const notice = wrapper.find('.unchecked-usage-notice');
      expect(notice.text()).toContain('Cannot verify item usage');
      expect(notice.text()).toContain(expectedText);
      expect(notice.text()).not.toContain('expandable-blocks-api');
    });

    it('keeps requiring the risk acknowledgement before deleting permanently', async () => {
      const wrapper = createWrapper({ item: mockItem, usageInfo: uncheckedUsage('check-failed') });

      await wrapper.findAll('input[type="radio"]')[1].setValue(true);
      expect(wrapper.findAll('.v-button')).toHaveLength(1); // only Cancel

      await wrapper.find('.risk-checkbox input').setValue(true);
      const confirmButton = wrapper.findAll('.v-button')[1];
      expect(confirmButton.text()).toBe('Delete at Own Risk');

      await confirmButton.trigger('click');
      expect(wrapper.emitted('confirm')?.[0]).toEqual([{ deleteContent: true, otherUsages: 0 }]);
    });
  });

  describe('usage that is not verified but found places (R52, #5)', () => {
    const ownRow = { collection: 'pages', id: 'page-123', field: 'content', title: 'Home', junction_id: 10 };
    const article = { collection: 'articles', id: 3, field: 'blocks', title: 'News', junction_id: 10 };
    const partial = (locations: ItemUsageInfo['locations']): ItemUsageInfo => ({
      totalCount: locations.length,
      currentPageUsage: true,
      locations,
      canDelete: locations.length === 1,
      deletedRowIndex: 0,
      hasUncheckedUsage: true,
      uncheckedReason: 'partial-access'
    });
    const buttons = (wrapper: ReturnType<typeof createWrapper>) => wrapper.findAll('.v-button').map((button) => button.text());

    it('lists every place found with the reason, and needs the other usages and the risk acknowledged', async () => {
      const wrapper = createWrapper({ item: mockItem, usageInfo: partial([ownRow, article]), currentPageCollection: 'pages' });
      await wrapper.findAll('input[type="radio"]')[1].setValue(true);

      expect(wrapper.find('.unchecked-usage-notice').text()).toContain('Only administrators can see every place');
      expect(wrapper.findAll('.location-title').map((title) => title.text())).toEqual(['Home', 'News']);
      expect(wrapper.findAll('input.location-checkbox')).toHaveLength(1);
      expect(buttons(wrapper)).toEqual(['Cancel']);

      await wrapper.find('.risk-checkbox input').setValue(true);
      expect(buttons(wrapper)).toEqual(['Cancel']);
      await wrapper.find('input.location-checkbox').trigger('change');
      expect(buttons(wrapper)).toEqual(['Cancel', 'Delete at Own Risk']);
    });

    it('lists the block\'s own row as well and needs only the risk acknowledged when it is the only place found', async () => {
      const wrapper = createWrapper({ item: mockItem, usageInfo: partial([ownRow]), currentPageCollection: 'pages' });
      await wrapper.findAll('input[type="radio"]')[1].setValue(true);

      expect(wrapper.findAll('.location-title').map((title) => title.text())).toEqual(['Home']);
      expect(wrapper.findAll('input.location-checkbox')).toHaveLength(0);
      await wrapper.find('.risk-checkbox input').setValue(true);
      expect(buttons(wrapper)).toEqual(['Cancel', 'Delete at Own Risk']);
    });
  });

  describe('references grouped per relation (R53b)', () => {
    const ownRow = { collection: 'pages', id: 5, field: 'content', title: 'Home', junction_id: 10 };
    const GALLERY_SIZE = 20;
    const hero = { collection: 'articles', field: 'hero', locations: [{ collection: 'articles', id: 9, field: 'hero', title: 'Launch' }] };
    const gallery = {
      collection: 'gallery_items',
      field: 'gallery',
      locations: Array.from({ length: GALLERY_SIZE }, (_, index) => ({ collection: 'gallery_items', id: index + 1, field: 'gallery' }))
    };
    const withGroups = (groups: NonNullable<ItemUsageInfo['groups']>): ItemUsageInfo => ({
      totalCount: 1 + groups.reduce((count, group) => count + group.locations.length, 0),
      currentPageUsage: true,
      locations: [ownRow],
      canDelete: false,
      deletedRowIndex: 0,
      groups
    });
    const buttons = (wrapper: ReturnType<typeof createWrapper>) => wrapper.findAll('.v-button').map((button) => button.text());

    it('shows articles.hero with its title and needs its acknowledgement before deleting', async () => {
      const wrapper = createWrapper({ item: mockItem, usageInfo: withGroups([hero]), currentPageId: 5, currentPageCollection: 'pages' });
      await wrapper.findAll('input[type="radio"]')[1].setValue(true);

      expect(wrapper.text()).toContain('This item is used in 1 other location');
      expect(wrapper.find('.usage-group').text()).toContain('1 item of articles references this block in hero');
      expect(wrapper.find('.usage-group').text()).toContain('Launch');
      expect(wrapper.findAll('input.location-checkbox')).toHaveLength(1);
      expect(buttons(wrapper)).toEqual(['Cancel']);

      await wrapper.find('.usage-group input.location-checkbox').trigger('change');
      expect(buttons(wrapper)).toEqual(['Cancel', 'Force Delete']);
      await wrapper.findAll('.v-button')[1].trigger('click');
      expect(wrapper.emitted('confirm')![0]).toEqual([{ deleteContent: true, otherUsages: 1 }]);
    });

    it('asks for one acknowledgement for a 20-item child relation, not one per item', async () => {
      const wrapper = createWrapper({ item: mockItem, usageInfo: withGroups([gallery]), currentPageId: 5, currentPageCollection: 'pages' });
      await wrapper.findAll('input[type="radio"]')[1].setValue(true);

      expect(wrapper.find('.usage-group').text()).toContain(`${GALLERY_SIZE} items of gallery_items reference this block in gallery`);
      expect(wrapper.findAll('input.location-checkbox')).toHaveLength(1);

      await wrapper.find('input.location-checkbox').trigger('change');
      expect(buttons(wrapper)).toEqual(['Cancel', 'Force Delete']);
    });

    it('says "at least" for a group the server cut off', async () => {
      const cut = { ...gallery, complete: false };
      const usageInfo = { ...withGroups([cut]), hasUncheckedUsage: true, uncheckedReason: 'check-failed' as const };
      const wrapper = createWrapper({ item: mockItem, usageInfo, currentPageId: 5, currentPageCollection: 'pages' });
      await wrapper.findAll('input[type="radio"]')[1].setValue(true);

      expect(wrapper.find('.usage-group').text()).toContain(`at least ${GALLERY_SIZE} items of gallery_items reference this block in gallery`);
      expect(wrapper.findAll('input.location-checkbox')).toHaveLength(1);
    });

    it('needs every group and every other usage acknowledged', async () => {
      const article = { collection: 'articles', id: 3, field: 'blocks', title: 'News', junction_id: 11 };
      const usageInfo = { ...withGroups([hero, gallery]), locations: [ownRow, article], totalCount: 2 + 1 + GALLERY_SIZE };
      const wrapper = createWrapper({ item: mockItem, usageInfo, currentPageId: 5, currentPageCollection: 'pages' });
      await wrapper.findAll('input[type="radio"]')[1].setValue(true);

      const checkboxes = wrapper.findAll('input.location-checkbox');
      expect(checkboxes).toHaveLength(3);
      await checkboxes[0].trigger('change');
      await checkboxes[1].trigger('change');
      expect(buttons(wrapper)).toEqual(['Cancel']);
      await checkboxes[2].trigger('change');
      expect(buttons(wrapper)).toEqual(['Cancel', 'Force Delete']);
    });
  });

  describe('values that are names of object properties (G4 #6)', () => {
    const usageIn = (collection: string): ItemUsageInfo => ({
      totalCount: 1,
      currentPageUsage: false,
      locations: [{ collection, id: 3, field: 'blocks', title: 'Odd place' }],
      canDelete: false
    });

    it('shows a status named like an inherited property as it is', () => {
      const wrapper = createWrapper({ item: { ...mockItem, item: { id: 1, title: 'Test Content', status: 'constructor' } }, usageInfo: usageIn('pages') });

      expect(wrapper.find('.status-text').text()).toBe('constructor');
    });

    it('shows the default icon for a place in a collection named like an inherited property', async () => {
      const wrapper = createWrapper({ item: mockItem, usageInfo: usageIn('toString') });
      await wrapper.findAll('input[type="radio"]')[1].setValue(true);

      expect(wrapper.find('.location-icon').text()).toBe('folder');
    });
  });
});

