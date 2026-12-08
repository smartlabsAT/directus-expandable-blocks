import { describe, it, expect } from 'vitest';
import { hasItemUpdateRules } from '@/utils/collection-access';

/** Stores of a role whose update access on every collection is `update` */
const storesWith = (update: 'full' | 'partial' | 'none' | null, isAdmin = false) => ({
  permissionsStore: { getPermission: () => (update === null ? null : { access: update }) },
  userStore: { isAdmin },
});

describe('hasItemUpdateRules (#8)', () => {
  it('holds only for update access "partial" (an item filter), like is-action-allowed', () => {
    expect(hasItemUpdateRules(storesWith('partial'), 'headline')).toBe(true);
    expect(hasItemUpdateRules(storesWith('full'), 'headline')).toBe(false);
    expect(hasItemUpdateRules(storesWith('none'), 'headline')).toBe(false);
    expect(hasItemUpdateRules(storesWith(null), 'headline')).toBe(false);
  });

  it('never holds for an admin or without a permissions store', () => {
    expect(hasItemUpdateRules(storesWith('partial', true), 'headline')).toBe(false);
    expect(hasItemUpdateRules({ permissionsStore: null, userStore: null }, 'headline')).toBe(false);
  });
});
