import { describe, it, expect } from 'vitest';
import { defineComponent, h, nextTick, reactive } from 'vue';
import { mount } from '@vue/test-utils';
import { canReport, useValidationScope, type ValidationScopeProps } from '@/composables/useValidationScope';

describe('canReport', () => {
  it.each([
    // [disabled, comparisonMode, parentReports, expected]
    [false, false, null, true], // editing form, Directus 12
    [true, false, null, true], // collaboration lock (disabled, not comparison)
    [false, true, null, false], // comparison dialog
    [true, true, null, false],
    [false, undefined, null, true], // Directus 11: no comparisonMode -> !disabled
    [true, undefined, null, false],
    [false, false, false, false], // nested in a non-reporting ancestor
    [true, false, true, true], // nested on a modern host, ancestor reports, form locked
    [true, undefined, true, false] // nested on Directus 11.11 (no lock exists there): disabled means read-only
  ] as const)('canReport(disabled=%s, comparisonMode=%s, parent=%s) is %s', (disabled, comparisonMode, parent, expected) => {
    expect(canReport({ disabled, comparisonMode }, parent)).toBe(expected);
  });

  it('does not report in non-editable views (comparison via translations, revisions)', () => {
    expect(canReport({ disabled: false, comparisonMode: false, nonEditable: true }, null)).toBe(false);
    expect(canReport({ disabled: false, comparisonMode: undefined, nonEditable: true }, null)).toBe(false);
  });
});

describe('useValidationScope', () => {
  it('reports at the top level when used outside a component', () => {
    const scope = useValidationScope({ disabled: false, comparisonMode: false });

    expect(scope.isTopLevel).toBe(true);
    expect(scope.reports.value).toBe(true);
  });

  it("a nested instance inherits the ancestor's decision", async () => {
    const parentProps = reactive<ValidationScopeProps>({ disabled: false, comparisonMode: true });
    let parentScope: ReturnType<typeof useValidationScope> | undefined;
    let childScope: ReturnType<typeof useValidationScope> | undefined;

    const Child = defineComponent({
      setup() {
        childScope = useValidationScope({ disabled: false, comparisonMode: false });
        return () => h('div');
      }
    });

    const Parent = defineComponent({
      setup() {
        parentScope = useValidationScope(parentProps);
        return () => h(Child);
      }
    });

    mount(Parent);

    expect(parentScope!.isTopLevel).toBe(true);
    expect(childScope!.isTopLevel).toBe(false);
    expect(childScope!.reports.value).toBe(false);

    parentProps.comparisonMode = false;
    await nextTick();

    expect(childScope!.reports.value).toBe(true);
  });
});
