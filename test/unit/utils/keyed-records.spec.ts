import { describe, it, expect } from 'vitest';
import { computed, reactive } from 'vue';
import { createKeyedRecord, ownValue } from '@/utils/keyed-records';

describe('keyed records (G4 #6)', () => {
  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty'])('finds no entry for the inherited name %j', (key) => {
    expect(ownValue({}, key)).toBeUndefined();
  });

  it('finds an own entry, also by a numeric key', () => {
    expect(ownValue({ constructor: 'own', 7: 'seven' }, 'constructor')).toBe('own');
    expect(ownValue({ 7: 'seven' }, 7)).toBe('seven');
  });

  it('finds nothing without a map or a key', () => {
    expect(ownValue(null, 'a')).toBeUndefined();
    expect(ownValue({ null: 'x', undefined: 'y' }, null)).toBeUndefined();
    expect(ownValue({ null: 'x', undefined: 'y' }, undefined)).toBeUndefined();
  });

  it('keeps "__proto__" as an entry of its own instead of changing the prototype', () => {
    const record = createKeyedRecord<string[]>();
    record['__proto__'] = ['usage'];
    record.constructor = ['other'];

    expect(Object.keys(record).sort()).toEqual(['__proto__', 'constructor']);
    expect(ownValue(record, '__proto__')).toEqual(['usage']);
    expect(ownValue(record, 'toString')).toBeUndefined();
  });

  it('is reactive: a computed that found no entry follows one added later', () => {
    const record = reactive<Record<string, boolean>>({});
    const loading = computed(() => ownValue(record, 'row-1') === true);

    expect(loading.value).toBe(false);
    record['row-1'] = true;
    expect(loading.value).toBe(true);
  });
});
