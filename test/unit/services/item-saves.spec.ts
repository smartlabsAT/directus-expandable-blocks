import { describe, it, expect, vi } from 'vitest';
import { notifyItemSaved, onItemSaved } from '@/services/item-saves';

describe('item saves (G4 fix 2 #4)', () => {
  it('tells every listener of the same API instance, not those of another one', () => {
    const api = {};
    const first = vi.fn();
    const second = vi.fn();
    const otherSession = vi.fn();
    onItemSaved(api, first);
    onItemSaved(api, second);
    onItemSaved({}, otherSession);

    notifyItemSaved(api, 'headline', 11);

    expect(first).toHaveBeenCalledWith('headline', 11);
    expect(second).toHaveBeenCalledWith('headline', 11);
    expect(otherSession).not.toHaveBeenCalled();
  });

  it('tells a listener nothing once it stopped listening, also when it stops while it is told', () => {
    const api = {};
    const stopped = vi.fn();
    const stop = onItemSaved(api, stopped);
    const stopsItself = vi.fn(() => stopListening());
    const stopListening = onItemSaved(api, stopsItself);
    const after = vi.fn();
    onItemSaved(api, after);

    stop();
    notifyItemSaved(api, 'headline', 11);
    notifyItemSaved(api, 'headline', 12);

    expect(stopped).not.toHaveBeenCalled();
    expect(stopsItself).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledTimes(2);
  });

  it('listens to nothing without an API instance', () => {
    const listener = vi.fn();
    const stop = onItemSaved(undefined, listener);

    notifyItemSaved(undefined, 'headline', 11);
    stop();

    expect(listener).not.toHaveBeenCalled();
  });
});

