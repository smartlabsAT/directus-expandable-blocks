import { describe, it, expect } from 'vitest';
import { createRequestSlots } from '@/utils/request-slots';

/** A task that runs until it is released, counting the tasks running at the same time */
function trackedTasks() {
  let running = 0;
  let peak = 0;
  const releases: Array<() => void> = [];
  const started: number[] = [];
  const task = (id: number) => async (): Promise<number> => {
    running++;
    peak = Math.max(peak, running);
    started.push(id);
    await new Promise<void>((resolve) => releases.push(resolve));
    running--;
    return id;
  };
  return { task, releases, started, peak: () => peak };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('createRequestSlots', () => {
  it('runs at most the given number of tasks at the same time, the others in the order started', async () => {
    const withSlot = createRequestSlots(2);
    const { task, releases, started, peak } = trackedTasks();

    const results = [1, 2, 3, 4, 5].map((id) => withSlot(task(id)));
    await flush();
    expect(started).toEqual([1, 2]);

    while (releases.length > 0) {
      releases.shift()!();
      await flush();
    }

    expect(await Promise.all(results)).toEqual([1, 2, 3, 4, 5]);
    expect(started).toEqual([1, 2, 3, 4, 5]);
    expect(peak()).toBe(2);
  });

  it('frees the slot of a task that fails', async () => {
    const withSlot = createRequestSlots(1);
    const failing = withSlot(() => Promise.reject(new Error('down')));
    const next = withSlot(() => Promise.resolve('ok'));

    await expect(failing).rejects.toThrow('down');
    await expect(next).resolves.toBe('ok');
  });
});
