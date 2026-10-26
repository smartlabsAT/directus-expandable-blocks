import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import ItemSelectorTable from '@/components/ItemSelectorTable.vue';

// A no-op tooltip directive so the template's v-tooltip usages resolve during mount.
const tooltip = { mounted() {}, updated() {}, unmounted() {} };

function createWrapper(props = {}) {
  return mount(ItemSelectorTable, {
    props: {
      items: [],
      selectedItems: [],
      displayFields: [],
      ...props,
    },
    global: {
      directives: { tooltip },
      stubs: {
        FieldDisplay: true,
        UsagePopover: true,
        ColumnWidthPopover: true,
        'v-icon': true,
        'v-chip': true,
        'v-button': true,
        'v-checkbox': true,
      },
    },
  });
}

describe('ItemSelectorTable.vue', () => {
  // Regression test for the broken expose: the reset was declared via a bare
  // parenthesized object literal instead of defineExpose(), so a parent
  // template ref (ItemSelectorDrawer.vue) received `undefined` for
  // resetAllColumnWidths and the column-width reset silently threw.
  it('exposes resetAllColumnWidths to parent components via defineExpose', () => {
    const wrapper = createWrapper();

    // wrapper.vm.$.exposed reflects exactly what a parent template ref sees:
    // null when defineExpose was never called, the exposed object otherwise.
    const exposed = wrapper.vm.$.exposed;

    expect(exposed).not.toBeNull();
    expect(typeof exposed?.resetAllColumnWidths).toBe('function');
  });
});
