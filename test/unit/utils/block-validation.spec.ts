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

  it('skips fields whose condition it cannot evaluate', () => {
    const dynamic = { ...headline, meta: { required: true, conditions: [{ rule: { user: { _eq: '$CURRENT_USER' } }, required: false }] } };
    expect(validateBlockItem({ headline: null }, [dynamic], false)).toEqual([]);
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

  it('returns undefined for unsupported rules', () => {
    expect(evaluateRule({ a: { _regex: 'x' } }, { a: 'x' })).toBeUndefined();
    expect(evaluateRule({ a: { _eq: '$NOW' } }, { a: 'x' })).toBeUndefined();
    expect(evaluateRule({ $version: { _eq: 'draft' } }, { a: 'x' })).toBeUndefined();
    expect(evaluateRule({ author: { name: { _eq: 'x' } } }, { author: 1 })).toBeUndefined();
  });
});
