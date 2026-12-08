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

  it('marks rows selected by the configured primary key field', async () => {
    const hero = { slug: 'hero', title: 'Hero' };
    const wrapper = createWrapper({ items: [hero, { slug: 'footer' }], selectedItems: ['hero'], primaryKeyField: 'slug' });
    const rows = wrapper.findAll('.item-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].classes()).toContain('is-selected');
    expect(rows[1].classes()).not.toContain('is-selected');
  });

  it('defaults the primary key field to id', () => {
    const wrapper = createWrapper({ items: [{ id: 3 }, { id: 4 }], selectedItems: [4] });
    const rows = wrapper.findAll('.item-row');
    expect(rows[0].classes()).not.toContain('is-selected');
    expect(rows[1].classes()).toContain('is-selected');
  });

  describe('keys that are names of object properties (G4 #6)', () => {
    const KEYS = ['constructor', '__proto__', 'toString'];
    const items = KEYS.map((slug) => ({ slug, title: slug }));

    it('shows no usage for them when the usage map has no entry of its own', () => {
      const wrapper = createWrapper({ items, primaryKeyField: 'slug', itemRelations: {} });

      expect(wrapper.findAll('.item-row')).toHaveLength(KEYS.length);
      expect(wrapper.findAllComponents({ name: 'UsagePopover' })).toHaveLength(0);
      expect(wrapper.findAll('.item-row.has-relations')).toHaveLength(0);
    });

    it('shows the usage of an entry of their own', () => {
      const usage = [{ collection: 'pages', count: 1, items: [] }];
      const relations: Record<string, unknown> = Object.create(null);
      relations.constructor = usage;
      const wrapper = createWrapper({ items, primaryKeyField: 'slug', itemRelations: relations });

      const popovers = wrapper.findAllComponents({ name: 'UsagePopover' });
      expect(popovers).toHaveLength(1);
      expect(popovers[0].props('itemRelations')).toEqual(usage);
      expect(wrapper.findAll('.item-row.has-relations')).toHaveLength(1);
    });
  });
});
