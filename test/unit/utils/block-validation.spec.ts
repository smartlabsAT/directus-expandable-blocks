import { describe, it, expect } from 'vitest';
import { validateBlockItem, evaluateRule } from '@/utils/block-validation';

const headline = { field: 'headline', name: 'Headline', type: 'string', schema: { default_value: null }, meta: { required: true } };
const subtitle = { field: 'subtitle', type: 'string', schema: { default_value: 'x' }, meta: { required: true } };
const items = { field: 'items', type: 'alias', meta: { required: true, special: ['o2m'] } };
const tags = { field: 'tags', type: 'json', meta: { required: true } };

describe('validateBlockItem', () => {
  it('requires a new item to submit required fields without default (native _submitted)', () => {
    expect(validateBlockItem({}, [headline], true)).toEqual([{ field: 'headline', type: 'required' }]);
  });

  it('accepts an empty string like Directus does (_nnull only)', () => {
    expect(validateBlockItem({ headline: '' }, [headline], true)).toEqual([]);
  });

  it('rejects null and empty relational arrays (native _nnull)', () => {
    expect(validateBlockItem({ headline: null }, [headline], false)).toEqual([{ field: 'headline', type: 'nnull' }]);
    expect(validateBlockItem({ items: [] }, [items], false)).toEqual([{ field: 'items', type: 'nnull' }]);
  });

  it('accepts an empty array in a non-relational field', () => {
    expect(validateBlockItem({ tags: [] }, [tags], false)).toEqual([]);
  });

  it('does not require submitting fields that have a schema default', () => {
    expect(validateBlockItem({}, [subtitle], true)).toEqual([]);
  });

  it('does not require existing items to contain every field', () => {
    expect(validateBlockItem({}, [headline], false)).toEqual([]);
  });

  it('applies the last matching condition', () => {
    const conditional = { ...headline, meta: { required: false, conditions: [{ rule: { status: { _eq: 'published' } }, required: true }] } };
    expect(validateBlockItem({ status: 'draft', headline: null }, [conditional], false)).toEqual([]);
    expect(validateBlockItem({ status: 'published', headline: null }, [conditional], false)).toEqual([{ field: 'headline', type: 'nnull' }]);
  });

  it('keeps the field setting when a matching condition does not set required', () => {
    const conditional = { ...headline, meta: { required: true, conditions: [{ rule: { status: { _eq: 'draft' } }, readonly: true }] } };
    expect(validateBlockItem({ status: 'draft', headline: null }, [conditional], false)).toEqual([{ field: 'headline', type: 'nnull' }]);
  });

  it('treats a null value as not empty in conditions, like the form that marks the field', () => {
    const conditional = { ...headline, meta: { required: false, conditions: [{ rule: { link: { _empty: true } }, required: true }] } };
    expect(validateBlockItem({ link: null, headline: null }, [conditional], false)).toEqual([]);
    expect(validateBlockItem({ link: '', headline: null }, [conditional], false)).toEqual([{ field: 'headline', type: 'nnull' }]);
  });

  it('skips fields whose condition it cannot evaluate', () => {
    const dynamic = { ...headline, meta: { required: true, conditions: [{ rule: { user: { _eq: '$CURRENT_USER' } }, required: false }] } };
    expect(validateBlockItem({ headline: null }, [dynamic], false)).toEqual([]);
  });
});

/**
 * Expected results of Directus' own validatePayload(rule, item, { requireAll: true }) - the check the
 * app's applyConditions runs - taken from @directus/utils 13.0.9 (Directus 11.11.0) and 14.0.0
 * (Directus 12.5.1), which agree on every row. Quirks included: `_null` / `_empty` ignore their
 * operand, `_empty` only matches '', `_in` compares strictly, a non-string `_contains` operand only
 * matches `true`, and `_nbetween` never matches an ascending range.
 */
const DIRECTUS_OPERATOR_RESULTS: Array<[string, unknown, unknown, boolean]> = [
  ["_eq", "a", "a", true],
  ["_eq", "a", "b", false],
  ["_eq", 5, "5", true],
  ["_eq", "5", 5, true],
  ["_eq", 5, 5, true],
  ["_eq", 0, "", false],
  ["_eq", 1, true, false],
  ["_eq", true, true, true],
  ["_eq", null, null, true],
  ["_eq", "", "", true],
  ["_eq", true, "true", false],
  ["_eq", 0, false, false],
  ["_eq", " 5 ", 5, false],
  ["_eq", 5, " 5 ", true],
  ["_neq", "a", "b", true],
  ["_neq", "a", "a", false],
  ["_neq", 5, "5", false],
  ["_neq", 0, "", true],
  ["_neq", null, null, false],
  ["_neq", null, "x", true],
  ["_in", "a", ["a", "b"], true],
  ["_in", "c", ["a", "b"], false],
  ["_in", 1, ["1", "2"], false],
  ["_in", "1", [1, 2], false],
  ["_in", null, [null], true],
  ["_in", null, ["a"], false],
  ["_nin", "c", ["a", "b"], true],
  ["_nin", "a", ["a", "b"], false],
  ["_nin", 1, ["1", "2"], true],
  ["_nin", null, ["a"], true],
  ["_null", null, true, true],
  ["_null", "x", true, false],
  ["_null", "x", false, false],
  ["_null", null, false, true],
  ["_nnull", "x", true, true],
  ["_nnull", null, true, false],
  ["_nnull", null, false, false],
  ["_nnull", "x", false, true],
  ["_empty", "", true, true],
  ["_empty", null, true, false],
  ["_empty", [], true, false],
  ["_empty", "x", true, false],
  ["_empty", "x", false, false],
  ["_empty", "", false, true],
  ["_nempty", "x", true, true],
  ["_nempty", "", true, false],
  ["_nempty", null, true, true],
  ["_nempty", [], true, true],
  ["_nempty", "", false, false],
  ["_contains", "hello", "ell", true],
  ["_contains", "hello", "x", false],
  ["_contains", ["abc", "d"], "b", true],
  ["_contains", ["a", "b"], "a", true],
  ["_contains", ["x"], "a", false],
  ["_contains", [], "a", false],
  ["_contains", 5, "5", false],
  ["_contains", "", "", false],
  ["_contains", "abc", "", true],
  ["_contains", true, 5, true],
  ["_contains", "a5", 5, false],
  ["_contains", null, "a", false],
  ["_contains", "Hello", "h", false],
  ["_icontains", "Hello", "h", true],
  ["_icontains", "hello", "X", false],
  ["_icontains", ["ABC"], "b", true],
  ["_icontains", true, null, true],
  ["_icontains", "", "", false],
  ["_ncontains", "hello", "x", true],
  ["_ncontains", "hello", "ell", false],
  ["_ncontains", ["abc"], "b", false],
  ["_ncontains", ["abc", 1], "x", true],
  ["_ncontains", [], "x", true],
  ["_ncontains", 5, "x", false],
  ["_ncontains", "", "x", false],
  ["_ncontains", null, "x", false],
  ["_ncontains", true, 5, true],
  ["_ncontains", "a", 5, false],
  ["_starts_with", "hello", "he", true],
  ["_starts_with", "hello", "lo", false],
  ["_starts_with", 5, "5", false],
  ["_starts_with", "", "x", false],
  ["_starts_with", true, 5, true],
  ["_starts_with", "5a", 5, false],
  ["_starts_with", "Hello", "he", false],
  ["_starts_with", "a.b", "a.", true],
  ["_starts_with", "axb", "a.", false],
  ["_nstarts_with", "hello", "x", true],
  ["_nstarts_with", "hello", "he", false],
  ["_nstarts_with", "", "", false],
  ["_nstarts_with", 5, "x", false],
  ["_nstarts_with", true, 1, true],
  ["_istarts_with", "Hello", "he", true],
  ["_istarts_with", "hello", "x", false],
  ["_nistarts_with", "Hello", "he", false],
  ["_nistarts_with", "hello", "x", true],
  ["_nistarts_with", null, "x", false],
  ["_ends_with", "hello", "lo", true],
  ["_ends_with", "hello", "he", false],
  ["_ends_with", 5, "5", false],
  ["_ends_with", true, 5, true],
  ["_ends_with", "a\nlo", "lo", true],
  ["_ends_with", "lo\n", "lo", false],
  ["_nends_with", "hello", "x", true],
  ["_nends_with", "hello", "lo", false],
  ["_nends_with", null, "x", false],
  ["_iends_with", "HELLO", "lo", true],
  ["_iends_with", "hello", "x", false],
  ["_niends_with", "HELLO", "lo", false],
  ["_niends_with", "hello", "x", true],
  ["_gt", 5, 3, true],
  ["_gt", 3, 3, false],
  ["_gt", "5", 3, true],
  ["_gt", 5, "3", true],
  ["_gt", null, 3, false],
  ["_gt", "", 3, false],
  ["_gt", " 5 ", 3, true],
  ["_gt", "5px", 3, false],
  ["_gt", true, 0, false],
  ["_gt", "1e3", 999, true],
  ["_gt", [5], 3, false],
  ["_gt", "2024-02-01", "2024-01-01", true],
  ["_gt", "2023-02-01", "2024-01-01", false],
  ["_gt", "2024-01-01T10:00:00", "2024-01-01", true],
  ["_gt", 1706745600000, "2024-01-01", true],
  ["_gt", "x", "2024-01-01", false],
  ["_gt", null, "2024-01-01", false],
  ["_gte", 3, 3, true],
  ["_gte", 2, 3, false],
  ["_gte", "2024-01-01", "2024-01-01", true],
  ["_lt", 2, 3, true],
  ["_lt", 3, 3, false],
  ["_lt", "2023-12-31", "2024-01-01", true],
  ["_lte", 3, 3, true],
  ["_lte", 4, 3, false],
  ["_lte", "3", 3, true],
  ["_between", 5, [1, 10], true],
  ["_between", 1, [1, 10], true],
  ["_between", 10, [1, 10], true],
  ["_between", 11, [1, 10], false],
  ["_between", "5", [1, 10], true],
  ["_between", 5, ["1", "10"], true],
  ["_between", "2024-06-01", ["2024-01-01", "2024-12-31"], true],
  ["_between", "2025-06-01", ["2024-01-01", "2024-12-31"], false],
  ["_between", null, [1, 10], false],
  ["_nbetween", 11, [1, 10], false],
  ["_nbetween", 0, [1, 10], false],
  ["_nbetween", 5, [1, 10], false],
  ["_nbetween", 5, [10, 1], true],
  ["_nbetween", "2025-06-01", ["2024-01-01", "2024-12-31"], false],
  ["_submitted", "x", true, true],
  ["_submitted", null, true, true],
];

/** Logical groups: like validatePayload, only the first key of each filter object is checked */
const DIRECTUS_RULE_RESULTS: Array<[Record<string, unknown>, Record<string, unknown>, boolean]> = [
  [{"a": {"_eq": 1}, "b": {"_eq": 2}}, {"a": 1, "b": 3}, true],
  [{"a": {"_eq": 1}, "b": {"_eq": 2}}, {"a": 2, "b": 2}, false],
  [{"a": {"_gt": 1, "_lt": 3}}, {"a": 5}, true],
  [{"a": {"_lt": 3, "_gt": 1}}, {"a": 5}, false],
  [{"_and": [{"a": {"_eq": 1}}], "b": {"_eq": 2}}, {"a": 1, "b": 3}, true],
  [{"_and": [{"a": {"_eq": 1}, "b": {"_eq": 2}}]}, {"a": 1, "b": 3}, true],
  [{"_or": [{"a": {"_eq": 1}}, {"b": {"_eq": 2}}]}, {"a": 0, "b": 2}, true],
  [{"_or": [{"a": {"_eq": 1}}, {"b": {"_eq": 2}}]}, {"a": 0, "b": 0}, false],
  [{"_and": [{"a": {"_eq": 1}}, {"_or": [{"b": {"_null": true}}, {"b": {"_gt": 3}}]}]}, {"a": 1, "b": 5}, true],
  [{"_and": []}, {"a": 1}, true],
  [{"_or": []}, {"a": 1}, true],
  [{"a": {"_eq": 1}}, {}, false],
];

describe('evaluateRule mirrors Directus (validatePayload with requireAll)', () => {
  it.each(DIRECTUS_OPERATOR_RESULTS)('%s: %j against %j -> %s', (operator, value, operand, expected) => {
    expect(evaluateRule({ field: { [operator]: operand } }, { field: value })).toBe(expected);
  });

  it.each(DIRECTUS_RULE_RESULTS)('%j on %j -> %s', (rule, item, expected) => {
    expect(evaluateRule(rule, item)).toBe(expected);
  });
});

describe('evaluateRule', () => {
  it('supports logical groups and common operators', () => {
    expect(evaluateRule({ _and: [{ a: { _in: [1, 2] } }, { _or: [{ b: { _null: true } }, { b: { _gt: 3 } }] }] }, { a: 2, b: 5 })).toBe(true);
    expect(evaluateRule({ a: { _between: [1, 3] } }, { a: 4 })).toBe(false);
  });

  it('never matches a field the item does not contain (native requireAll)', () => {
    expect(evaluateRule({ a: { _null: true } }, {})).toBe(false);
  });

  it('decides a group by any entry it can judge, like the app would', () => {
    const unknown = { b: { _eq: '$CURRENT_USER' } };
    expect(evaluateRule({ _or: [{ a: { _eq: 1 } }, unknown] }, { a: 1, b: 'x' })).toBe(true);
    expect(evaluateRule({ _and: [{ a: { _eq: 2 } }, unknown] }, { a: 1, b: 'x' })).toBe(false);
    expect(evaluateRule({ _and: [{ a: { _eq: 1 } }, unknown] }, { a: 1, b: 'x' })).toBeUndefined();
  });

  it('returns undefined for unsupported rules', () => {
    expect(evaluateRule({ a: { _regex: 'x' } }, { a: 'x' })).toBeUndefined();
    expect(evaluateRule({ a: { _eq: '$NOW' } }, { a: 'x' })).toBeUndefined();
    expect(evaluateRule({ $version: { _eq: 'draft' } }, { a: 'x' })).toBeUndefined();
    expect(evaluateRule({ author: { name: { _eq: 'x' } } }, { author: 1 })).toBeUndefined();
  });
});
