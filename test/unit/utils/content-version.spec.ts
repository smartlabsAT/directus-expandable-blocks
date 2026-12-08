import { describe, it, expect } from 'vitest';
import { isFirstDraftSave, UNSAVED_VERSION_ID } from '@/utils/content-version';

describe('isFirstDraftSave', () => {
  it('is the unsaved draft replaced by a saved record', () => {
    expect(isFirstDraftSave(UNSAVED_VERSION_ID, 'draft-1')).toBe(true);
    expect(isFirstDraftSave(UNSAVED_VERSION_ID, 7)).toBe(true);
  });

  it('is no other change of the record', () => {
    expect(isFirstDraftSave('draft-1', 'draft-2')).toBe(false);
    expect(isFirstDraftSave(UNSAVED_VERSION_ID, UNSAVED_VERSION_ID)).toBe(false);
    expect(isFirstDraftSave(UNSAVED_VERSION_ID, null)).toBe(false);
    expect(isFirstDraftSave(null, 'draft-1')).toBe(false);
    expect(isFirstDraftSave('draft-1', UNSAVED_VERSION_ID)).toBe(false);
  });
});
