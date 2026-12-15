import { computed, getCurrentInstance, inject, provide, type ComputedRef, type InjectionKey } from 'vue';

/** The props Directus passes to an interface that decide whether it reports block errors */
export interface ValidationScopeProps {
  disabled?: boolean;
  /** Passed by Directus 11.14+ and 12.0+ (`comparison-mode`); absent on older hosts */
  comparisonMode?: boolean;
  /** Passed as `non-editable`; true in comparison and revision views */
  nonEditable?: boolean;
}

interface ValidationScopeContext {
  reports: ComputedRef<boolean>;
}

/** Scope of the nearest Expandable Blocks ancestor (nested instances in a block's inline form) */
const VALIDATION_SCOPE_KEY: InjectionKey<ValidationScopeContext> = Symbol('expandable-blocks-validation-scope');

/**
 * Whether an instance reports its block errors to Directus' nested validation.
 *
 * Read-only renderings must not report: comparison and revision views (`nonEditable`, and
 * `comparisonMode` where the host passes it). A disabled form keeps reporting on hosts that pass
 * `comparisonMode`: Directus gives the interface one `disabled` for the collaboration lock, a
 * disabled parent form (read mode, no update permission), a read-only field (also through a
 * condition) and an inactive batch field, without the reason. Only the lock can hold new or
 * edited blocks - read mode, read-only permissions and batch fields report nothing - and a field
 * made read-only by a condition after a block was staged keeps blocking, like Directus' own
 * required check. Hosts without `comparisonMode` (Directus 11.11) have no collaboration lock, so
 * there a disabled form is read-only and does not report.
 *
 * A nested instance reports only when its Expandable Blocks ancestor does: the inner form passes
 * `comparisonMode: false` because it has no comparison context of its own.
 */
export function canReport(props: ValidationScopeProps, parentReports: boolean | null): boolean {
  const ownRule =
    !props.nonEditable && (props.comparisonMode === undefined ? !props.disabled : !props.comparisonMode);
  return (parentReports ?? true) && ownRule;
}

/**
 * Reporting decision of this instance, shared with nested instances. Without a component
 * instance (a composable called directly) there is no ancestor and nothing is provided.
 */
export function useValidationScope(props: ValidationScopeProps): {
  reports: ComputedRef<boolean>;
  isTopLevel: boolean;
} {
  const hasInstance = getCurrentInstance() !== null;
  const parent = hasInstance ? inject(VALIDATION_SCOPE_KEY, null) : null;
  const reports = computed(() => canReport(props, parent ? parent.reports.value : null));

  if (hasInstance) provide(VALIDATION_SCOPE_KEY, { reports });

  return { reports, isTopLevel: parent === null };
}
