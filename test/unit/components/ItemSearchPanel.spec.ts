import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import ItemSearchPanel from '@/components/ItemSearchPanel.vue';

// Minimal stand-ins for the Directus app components used by the panel and the tag input
const stubs = {
  'v-chip': {
    template: '<span class="v-chip" @click="$emit(\'click\')"><slot /></span>',
    emits: ['click']
  },
  'v-icon': { template: '<i />' },
  'v-progress-circular': { template: '<div />' }
};

const tooltip = {};

describe('ItemSearchPanel.vue', () => {
  it('marks the default logical operator of the tag search as active', async () => {
    const wrapper = mount(ItemSearchPanel, {
      props: { searchQuery: '', showHelp: true },
      global: { stubs, directives: { tooltip } }
    });

    // Switch to the (alpha) tag search, which exposes `defaultLogicalOp`
    await wrapper.find('.alpha-badge').trigger('click');

    const andButton = wrapper.find('.logical-operator-button.and-button');
    expect(andButton.classes()).not.toContain('active');

    await andButton.trigger('click');

    expect(wrapper.find('.logical-operator-button.and-button').classes()).toContain('active');
    expect(wrapper.find('.logical-operator-button.or-button').classes()).not.toContain('active');
  });
});
