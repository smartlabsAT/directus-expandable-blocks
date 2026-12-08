/**
 * Required-field validation for staged block items, mirroring the Directus app's validateItem
 * (11.11 / 12.5.1): a new item must submit every required field that has no schema default
 * (`_submitted`, reported as 'required') and no required field may be null (`_nnull`, reported as
 * 'nnull'; an empty relational list counts as null). Field conditions are applied first, like the
 * app's applyConditions. The API does not enforce `meta.required`, so this is the only gate.
 *
 * Conditions are judged by a small filter evaluator that mirrors Directus' validatePayload, quirks
 * included, so a field is required exactly where the block's form marks it required. A rule it
 * cannot judge (unsupported operator, relational path, dynamic variable such as $CURRENT_USER or
 * $NOW) makes the field "unknown" and it is skipped: a save is never blocked on a rule this
 * extension cannot evaluate.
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Joi.string() accepts only non-empty strings */
function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

/** Strings Joi.number() converts (its number coerce) */
const NUMERIC_STRING = /^\s*[+-]?(?:(?:\d+(?:\.\d*)?)|(?:\.\d+))(?:e[+-]?\d+)?\s*$/i;
/** Strings Joi.date() reads as a timestamp */
const TIMESTAMP_STRING = /^[+-]?\d+(\.\d+)?$/;
const BLANK_STRING = /^\s*$/;

/** The value as Joi.number() converts it; undefined when Joi rejects it */
function toJoiNumber(value: unknown): number | undefined {
  let number: number | undefined;
  if (typeof value === 'number') number = value;
  else if (typeof value === 'string' && NUMERIC_STRING.test(value)) number = parseFloat(value);
  return number !== undefined && Number.isFinite(number) && Math.abs(number) <= Number.MAX_SAFE_INTEGER ? number : undefined;
}

/** The value as Joi.date() converts it (milliseconds); undefined when Joi rejects it */
function toJoiDate(value: unknown): number | undefined {
  let date: Date | undefined;
  if (value instanceof Date) date = value;
  else if (typeof value === 'number' && Number.isFinite(value)) date = new Date(value);
  else if (typeof value === 'string' && !BLANK_STRING.test(value)) date = new Date(TIMESTAMP_STRING.test(value) ? parseFloat(value) : value);
  const time = date?.getTime();
  return time === undefined || Number.isNaN(time) ? undefined : time;
}

type Operator = (value: unknown, operand: unknown) => boolean | undefined;
type TextMatch = (text: string, operand: string) => boolean;

const startsWith: TextMatch = (text, operand) => text.startsWith(operand);
const endsWith: TextMatch = (text, operand) => text.endsWith(operand);
const includes: TextMatch = (text, operand) => text.includes(operand);
const ignoringCase = (match: TextMatch): TextMatch => (text, operand) => match(text.toLowerCase(), operand.toLowerCase());

/** `_eq`: the operand or - Directus adds it, filter values arrive as strings - its number/string counterpart */
function equalsOperand(value: unknown, operand: unknown): boolean | undefined {
  if (isPlainObject(operand) || Array.isArray(operand)) return undefined; // Joi compares deeply; not mirrored
  const candidates: unknown[] = [operand];
  if (typeof operand === 'number') candidates.push(String(operand));
  else if (operand !== null && operand !== '' && typeof operand !== 'boolean' && !Number.isNaN(Number(operand))) candidates.push(Number(operand));
  return candidates.includes(value);
}

/** `_in` / `_nin` compare strictly (Joi valid / invalid) */
function listContains(value: unknown, operand: unknown): boolean | undefined {
  return Array.isArray(operand) && operand.length > 0 ? operand.includes(value) : undefined;
}

/** String operators: Directus turns a non-string operand into "the value is true" */
function textOperator(match: TextMatch, negate = false): Operator {
  return (value, operand) => {
    if (typeof operand !== 'string') return value === true;
    return isText(value) && match(value, operand) !== negate;
  };
}

/** `_contains` and its variants also match lists: (not) one entry of the list contains the operand */
function containsOperator(match: TextMatch, negate = false): Operator {
  return (value, operand) => {
    if (typeof operand !== 'string') return value === true;
    if (isText(value)) return match(value, operand) !== negate;
    if (!Array.isArray(value)) return false;
    return value.some((entry) => isText(entry) && match(entry, operand)) !== negate;
  };
}

/**
 * `_gt` / `_gte` / `_lt` / `_lte`: a number comparison when the operand is numeric, otherwise a
 * date comparison - as in Directus
 */
function comparison(compare: (value: number, limit: number) => boolean): Operator {
  return (value, operand) => {
    if (operand instanceof Date || Number.isNaN(Number(operand))) {
      const limit = toJoiDate(operand);
      if (limit === undefined) return undefined;
      const time = toJoiDate(value);
      return time !== undefined && compare(time, limit);
    }
    const number = toJoiNumber(value);
    return number !== undefined && compare(number, Number(operand));
  };
}

function isSafeNumber(entry: unknown): boolean {
  const number = Number(entry instanceof Date ? NaN : entry);
  return !Number.isNaN(number) && Math.abs(number) <= Number.MAX_SAFE_INTEGER;
}

/**
 * `_between` (inclusive) / `_nbetween`. Directus builds `_nbetween` as "less than the first AND
 * greater than the second" value, so it never matches an ascending range; mirrored on purpose.
 */
function rangeOperator(inside: boolean): Operator {
  return (value, operand) => {
    if (!Array.isArray(operand) || operand.length < 2) return undefined;
    const numeric = operand.every(isSafeNumber);
    const low = numeric ? Number(operand[0]) : toJoiDate(operand[0]);
    const high = numeric ? Number(operand[1]) : toJoiDate(operand[1]);
    if (low === undefined || high === undefined) return undefined;
    const current = numeric ? toJoiNumber(value) : toJoiDate(value);
    if (current === undefined) return false;
    return inside ? current >= low && current <= high : current < low && current > high;
  };
}

/** Directus' filter operators as its validatePayload judges them (requireAll: missing values never match) */
const OPERATORS: Record<string, Operator> = {
  _eq: (value, operand) => equalsOperand(value, operand),
  _neq: (value, operand) => {
    const equals = equalsOperand(value, operand);
    return equals === undefined ? undefined : !equals;
  },
  _in: (value, operand) => listContains(value, operand),
  _nin: (value, operand) => {
    const contained = listContains(value, operand);
    return contained === undefined ? undefined : !contained;
  },
  // `_null` / `_empty` and their negations ignore the operand; "empty" is only ''
  _null: (value) => value === null,
  _nnull: (value) => value !== null,
  _empty: (value) => value === '',
  _nempty: (value) => value !== '',
  _contains: containsOperator(includes),
  _icontains: containsOperator(ignoringCase(includes)),
  _ncontains: containsOperator(includes, true),
  _starts_with: textOperator(startsWith),
  _nstarts_with: textOperator(startsWith, true),
  _istarts_with: textOperator(ignoringCase(startsWith)),
  _nistarts_with: textOperator(ignoringCase(startsWith), true),
  _ends_with: textOperator(endsWith),
  _nends_with: textOperator(endsWith, true),
  _iends_with: textOperator(ignoringCase(endsWith)),
  _niends_with: textOperator(ignoringCase(endsWith), true),
  _gt: comparison((value, limit) => value > limit),
  _gte: comparison((value, limit) => value >= limit),
  _lt: comparison((value, limit) => value < limit),
  _lte: comparison((value, limit) => value <= limit),
  _between: rangeOperator(true),
  _nbetween: rangeOperator(false),
  _submitted: () => true,
};

/**
 * Whether an item matches a filter rule, judged like Directus' validatePayload with requireAll:
 * true/false when the rule can be judged, undefined for unsupported operators (e.g. `_regex`),
 * relational paths, dynamic variables and malformed operands. Like Directus, only the first key of
 * each filter object and the first operator of a field count; a field the item does not contain
 * never matches. A group is decided as soon as one known entry decides it.
 */
export function evaluateRule(rule: Record<string, unknown>, item: Record<string, unknown>): boolean | undefined {
  const [key] = Object.keys(rule);
  if (key === undefined) return undefined;
  const condition = rule[key];

  if (key === '_and' || key === '_or') {
    if (!Array.isArray(condition)) return undefined;
    // An empty group matches (validatePayload reports no errors for it)
    if (condition.length === 0) return true;
    const results = condition.map((entry) => (isPlainObject(entry) ? evaluateRule(entry, item) : undefined));
    const decisive = key === '_or';
    if (results.includes(decisive)) return decisive;
    return results.includes(undefined) ? undefined : !decisive;
  }

  if (isDynamic(key) || !isPlainObject(condition)) return undefined;
  const [operator] = Object.keys(condition);
  const evaluate = operator === undefined ? undefined : OPERATORS[operator];
  if (!evaluate) return undefined;
  const operand = condition[operator];
  if (isDynamic(operand) || (Array.isArray(operand) && operand.some(isDynamic))) return undefined;

  const value = Object.prototype.hasOwnProperty.call(item, key) ? item[key] : undefined;
  return value === undefined ? false : evaluate(value, operand);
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
