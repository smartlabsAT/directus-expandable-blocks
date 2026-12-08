import { describe, it, expect, vi } from 'vitest';
import { defineComponent, h, nextTick, provide, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { useBlockValidation, type BlockValidationDeps } from '@/composables/useBlockValidation';

const headline = { field: 'headline', name: 'Headline', type: 'string', schema: { default_value: null }, meta: { required: true } };

function setup(rows: any[], overrides: Partial<BlockValidationDeps> = {}) {
  const updateNestedValidationErrors = vi.fn();
  const items = ref(rows);
  const validation = useBlockValidation({
    field: 'blocks',
    items,
    getItemId: (row) => String(row.id),
    isNewItem: (row) => String(row.id).startsWith('new_'),
    getOriginalItem: () => null,
    getFieldsForItem: () => [headline],
    getItemTitle: (row) => (row.item as any)?.headline || 'Untitled',
    nestedValidation: { updateNestedValidationErrors },
    ...overrides
  });
  return { items, validation, updateNestedValidationErrors };
}

describe('useBlockValidation', () => {
  it('reports a missing required field of a new block to the parent form', () => {
    const { updateNestedValidationErrors } = setup([{ id: 'new_1', collection: 'headline', item: {} }]);

    expect(updateNestedValidationErrors).toHaveBeenLastCalledWith('blocks', [{
      field: 'blocks.block-1.headline',
      type: 'required',
      nestedNames: { 'block-1': 'Block 1: Untitled', headline: 'Headline' },
      hidden: undefined,
      group: undefined
    }]);
  });

  it('exposes the errors of a block for its inline form (v-form matches collection and field)', () => {
    const row = { id: 'new_1', collection: 'headline', item: {} };
    const { validation } = setup([row]);

    expect(validation.getBlockErrors(row)).toEqual([{ collection: 'headline', field: 'headline', type: 'required' }]);
  });

  it('does not validate an existing block that was only reordered', () => {
    const rows = [
      { id: 2, collection: 'headline', item: { id: 12, headline: null } },
      { id: 1, collection: 'headline', item: { id: 11, headline: null } }
    ];
    const { updateNestedValidationErrors } = setup(rows, {
      getOriginalItem: (rowId) => rows.find((row) => String(row.id) === rowId)!.item
    });

    expect(updateNestedValidationErrors).toHaveBeenLastCalledWith('blocks', []);
  });

  it('validates an existing block whose fields were edited', () => {
    const { updateNestedValidationErrors } = setup(
      [{ id: 1, collection: 'headline', item: { id: 11, headline: null } }],
      { getOriginalItem: () => ({ id: 11, headline: 'Old' }) }
    );

    expect(updateNestedValidationErrors).toHaveBeenLastCalledWith('blocks', [
      expect.objectContaining({ field: 'blocks.block-1.headline', type: 'nnull' })
    ]);
  });

  it('only validates the fields the inline form shows (e.g. showFieldsFilter)', () => {
    const { updateNestedValidationErrors } = setup([{ id: 'new_1', collection: 'headline', item: {} }], {
      getFieldsForItem: () => []
    });

    expect(updateNestedValidationErrors).toHaveBeenLastCalledWith('blocks', []);
  });

  it('does not validate blocks the user cannot edit (their fields could never be filled in)', () => {
    const { updateNestedValidationErrors } = setup([{ id: 'new_1', collection: 'headline', item: {} }], {
      canEditRow: () => false
    });

    expect(updateNestedValidationErrors).toHaveBeenLastCalledWith('blocks', []);
  });

  it('does not validate fields the user may not write (shown read-only)', () => {
    const readOnly = { ...headline, meta: { ...headline.meta, readonly: true } };
    const { updateNestedValidationErrors } = setup([{ id: 'new_1', collection: 'headline', item: {} }], {
      getFieldsForItem: () => [readOnly]
    });

    expect(updateNestedValidationErrors).toHaveBeenLastCalledWith('blocks', []);
  });

  it('treats the defaults of a new block as filled in, also for field conditions', () => {
    const requiredWhenPublished = {
      ...headline,
      meta: { required: false, conditions: [{ rule: { status: { _eq: 'published' } }, required: true }] }
    };
    const withDefaults = setup([{ id: 'new_1', collection: 'headline', item: {} }], {
      getFieldsForItem: () => [requiredWhenPublished],
      getDefaultValues: () => ({ status: 'published' })
    });
    expect(withDefaults.updateNestedValidationErrors).toHaveBeenLastCalledWith('blocks', [
      expect.objectContaining({ field: 'blocks.block-1.headline', type: 'required' })
    ]);

    const subtitle = { field: 'subtitle', name: 'Subtitle', type: 'string', schema: { default_value: null }, meta: { required: true } };
    const filledByDefault = setup([{ id: 'new_1', collection: 'headline', item: {} }], {
      getFieldsForItem: () => [subtitle],
      getDefaultValues: () => ({ subtitle: 'From the default' })
    });
    expect(filledByDefault.updateNestedValidationErrors).toHaveBeenLastCalledWith('blocks', []);
  });

  it('updates the errors when a block is edited', async () => {
    const { items, updateNestedValidationErrors } = setup([{ id: 'new_1', collection: 'headline', item: {} }]);

    items.value = [{ id: 'new_1', collection: 'headline', item: { headline: 'Filled' } }];
    await nextTick();

    expect(updateNestedValidationErrors).toHaveBeenLastCalledWith('blocks', []);
  });

  it('reports nothing while the interface is disabled (read-only views, version comparison)', async () => {
    const enabled = ref(false);
    const { updateNestedValidationErrors } = setup([{ id: 'new_1', collection: 'headline', item: {} }], {
      isEnabled: () => enabled.value
    });

    expect(updateNestedValidationErrors).not.toHaveBeenCalled();

    enabled.value = true;
    await nextTick();
    expect(updateNestedValidationErrors).toHaveBeenLastCalledWith('blocks', [expect.objectContaining({ type: 'required' })]);

    enabled.value = false;
    await nextTick();
    expect(updateNestedValidationErrors).toHaveBeenLastCalledWith('blocks', []);
  });

  it('never clears errors another instance of the field reported', () => {
    const updateNestedValidationErrors = vi.fn();
    const Host = defineComponent({
      setup() {
        useBlockValidation({
          field: 'blocks',
          items: ref([{ id: 'new_1', collection: 'headline', item: {} }]),
          getItemId: (row) => String(row.id),
          isNewItem: () => true,
          getOriginalItem: () => null,
          getFieldsForItem: () => [headline],
          getItemTitle: () => 'Untitled',
          isEnabled: () => false
        });
        return () => h('div');
      }
    });

    mount(Host, { global: { provide: { nestedValidation: { updateNestedValidationErrors } } } }).unmount();

    expect(updateNestedValidationErrors).not.toHaveBeenCalled();
  });

  it('keeps the errors of instances apart that edit fields of the same name (nested blocks)', () => {
    // Directus' nested validation: a map per reporting key, flattened before saving
    const store: Record<string, unknown[]> = {};
    const nestedValidation = { updateNestedValidationErrors: (key: string, errors: unknown[]) => { store[key] = errors; } };
    const instance = (rows: unknown[]) => defineComponent({
      setup() {
        useBlockValidation({
          field: 'items',
          items: ref(rows as never[]),
          getItemId: (row) => String(row.id),
          isNewItem: () => true,
          getOriginalItem: () => null,
          getFieldsForItem: () => [headline],
          getItemTitle: () => 'Untitled'
        });
        return () => h('div');
      }
    });
    const First = instance([{ id: 'new_1', collection: 'headline', item: {} }]);
    const Second = instance([]);
    const Page = defineComponent({
      setup() {
        provide('nestedValidation', nestedValidation);
        return () => [h(First), h(Second)];
      }
    });

    mount(Page);

    expect(Object.values(store).flat()).toEqual([expect.objectContaining({ field: 'items.block-1.headline', type: 'required' })]);
  });

  it('names a block without title by its position only', () => {
    const { updateNestedValidationErrors } = setup([{ id: 'new_1', collection: 'headline', item: {} }], {
      getItemTitle: () => ''
    });

    expect(updateNestedValidationErrors).toHaveBeenLastCalledWith('blocks', [
      expect.objectContaining({ nestedNames: { 'block-1': 'Block 1', headline: 'Headline' } })
    ]);
  });

  it('uses the nested validation Directus provides and clears it on unmount', () => {
    const updateNestedValidationErrors = vi.fn();
    const Host = defineComponent({
      setup() {
        useBlockValidation({
          field: 'blocks',
          items: ref([{ id: 'new_1', collection: 'headline', item: {} }]),
          getItemId: (row) => String(row.id),
          isNewItem: () => true,
          getOriginalItem: () => null,
          getFieldsForItem: () => [headline],
          getItemTitle: () => 'Untitled'
        });
        return () => h('div');
      }
    });

    const wrapper = mount(Host, { global: { provide: { nestedValidation: { updateNestedValidationErrors } } } });
    expect(updateNestedValidationErrors).toHaveBeenLastCalledWith(expect.stringMatching(/^blocks:/), [expect.objectContaining({ type: 'required' })]);
    const [reportKey] = updateNestedValidationErrors.mock.calls.at(-1)!;

    wrapper.unmount();
    expect(updateNestedValidationErrors).toHaveBeenLastCalledWith(reportKey, []);
  });
});
