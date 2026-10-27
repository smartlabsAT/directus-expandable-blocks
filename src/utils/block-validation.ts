/**
 * Required-field validation for staged block items, mirroring the Directus app's validateItem
 * (11.11 / 12.5.1): a new item must submit every required field that has no schema default
 * (`_submitted`, reported as 'required') and no required field may be null (`_nnull`, reported as
 * 'nnull'; an empty relational list counts as null). Field conditions are applied first, like the
 * app's applyConditions. The API does not enforce `meta.required`, so this is the only gate.
 *
 * Conditions are judged by a small filter evaluator. A rule it cannot judge (unsupported operator,
 * relational path, dynamic variable such as $CURRENT_USER or $NOW) makes the field "unknown" and it
 * is skipped: a save is never blocked on a rule this extension cannot evaluate.
 */

interface FieldConditionLike {
  rule?: Record<string, unknown> | null;
  required?: boolean | null;
  [setting: string]: unknown;
}

export interface ValidatableField {
  field: string;
  name?: string;
  type?: string;
  schema?: { default_value?: unknown } | null;
  meta?: {
    required?: boolean | null;
    conditions?: FieldConditionLike[] | null;
    hidden?: boolean | null;
    readonly?: boolean | null;
    group?: string | null;
    special?: string[] | null;
  } | null;
}

/** 'required': not submitted on a new item; 'nnull': submitted as null (Directus' error types) */
export interface BlockValidationError {
  field: string;
  type: 'required' | 'nnull';
}

/** Field type of relational alias fields (o2m, m2m, m2a, files, translations) */
const ALIAS_FIELD_TYPE = 'alias';

/** Dynamic filter variables ($CURRENT_USER, $NOW, $version, ...) and keys starting with one */
const DYNAMIC_VARIABLE_PREFIX = '$';

function isDynamic(value: unknown): boolean {
  return typeof value === 'string' && value.startsWith(DYNAMIC_VARIABLE_PREFIX);
}

function isEmptyValue(value: unknown): boolean {
  return value === null || value === undefined || value === '' || (Array.isArray(value) && value.length === 0);
}

function contains(value: unknown, operand: unknown): boolean {
  if (typeof value === 'string') return value.includes(String(operand));
  if (Array.isArray(value)) return value.includes(operand);
  return false;
}

type Operator = (value: unknown, operand: unknown) => boolean | undefined;

/** Loose equality on purpose: filter values arrive as strings for numeric fields */
const OPERATORS: Record<string, Operator> = {
  _eq: (value, operand) => value == operand,
  _neq: (value, operand) => value != operand,
  _in: (value, operand) => (Array.isArray(operand) ? operand.some((entry) => entry == value) : undefined),
  _nin: (value, operand) => (Array.isArray(operand) ? !operand.some((entry) => entry == value) : undefined),
  _null: (value, operand) => (operand ? value === null : value !== null),
  _nnull: (value, operand) => (operand ? value !== null : value === null),
  _empty: (value, operand) => (operand ? isEmptyValue(value) : !isEmptyValue(value)),
  _nempty: (value, operand) => (operand ? !isEmptyValue(value) : isEmptyValue(value)),
  _contains: (value, operand) => contains(value, operand),
  _ncontains: (value, operand) => !contains(value, operand),
  _starts_with: (value, operand) => typeof value === 'string' && value.startsWith(String(operand)),
  _ends_with: (value, operand) => typeof value === 'string' && value.endsWith(String(operand)),
  _gt: (value, operand) => (value as number) > (operand as number),
  _gte: (value, operand) => (value as number) >= (operand as number),
  _lt: (value, operand) => (value as number) < (operand as number),
  _lte: (value, operand) => (value as number) <= (operand as number),
  _between: (value, operand) =>
    Array.isArray(operand) && operand.length === 2
      ? (value as number) >= (operand[0] as number) && (value as number) <= (operand[1] as number)
      : undefined,
  _nbetween: (value, operand) =>
    Array.isArray(operand) && operand.length === 2
      ? (value as number) < (operand[0] as number) || (value as number) > (operand[1] as number)
      : undefined,
};

/**
 * Whether an item matches a filter rule: true/false when the rule can be judged, undefined for
 * unsupported operators, relational paths and dynamic variables. Like the app (requireAll), a
 * condition on a field the item does not contain never matches.
 */
export function evaluateRule(rule: Record<string, unknown>, item: Record<string, unknown>): boolean | undefined {
  const results: boolean[] = [];

  for (const [key, condition] of Object.entries(rule)) {
    if (key === '_and' || key === '_or') {
      if (!Array.isArray(condition)) return undefined;
      const nested = condition.map((entry) => evaluateRule(entry as Record<string, unknown>, item));
      if (nested.includes(undefined)) return undefined;
      results.push(key === '_and' ? nested.every(Boolean) : nested.some(Boolean));
      continue;
    }

    if (isDynamic(key) || !condition || typeof condition !== 'object' || Array.isArray(condition)) return undefined;

    for (const [operator, operand] of Object.entries(condition as Record<string, unknown>)) {
      const evaluate = OPERATORS[operator];
      if (!evaluate || isDynamic(operand) || (Array.isArray(operand) && operand.some(isDynamic))) return undefined;
      const value = item[key];
      const outcome = value === undefined ? false : evaluate(value, operand);
      if (outcome === undefined) return undefined;
      results.push(outcome);
    }
  }

  return results.every(Boolean);
}

/** Effective `required` after field conditions (last match wins), undefined when not judgeable */
function effectiveRequired(field: ValidatableField, item: Record<string, unknown>): boolean | undefined {
  const base = field.meta?.required === true;
  const conditions = field.meta?.conditions;
  if (!Array.isArray(conditions) || conditions.length === 0) return base;

  for (const condition of [...conditions].reverse()) {
    // The app ignores rules that do not have exactly one top-level key
    if (!condition.rule || Object.keys(condition.rule).length !== 1) continue;
    const matches = evaluateRule(condition.rule, item);
    if (matches === undefined) return undefined;
    if (matches) return typeof condition.required === 'boolean' ? condition.required : base;
  }

  return base;
}

/**
 * Required-field errors of one block item
 * @param item - The item as it will be saved (loaded values with the staged edits applied)
 * @param fields - Fields to check (only those the editor can fill in)
 * @param isNew - The item will be created (required fields without default must be submitted)
 */
export function validateBlockItem(
  item: Record<string, unknown>,
  fields: ValidatableField[],
  isNew: boolean,
): BlockValidationError[] {
  const errors: BlockValidationError[] = [];

  for (const field of fields) {
    if (effectiveRequired(field, item) !== true) continue;

    const value = item[field.field];
    const hasDefault = field.schema?.default_value !== null && field.schema?.default_value !== undefined;

    if (value === undefined) {
      if (isNew && !hasDefault) errors.push({ field: field.field, type: 'required' });
      continue;
    }

    const isEmptyRelation = field.type === ALIAS_FIELD_TYPE && Array.isArray(value) && value.length === 0;
    if (value === null || isEmptyRelation) errors.push({ field: field.field, type: 'nnull' });
  }

  return errors;
}
