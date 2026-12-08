/**
 * Bounded concurrency for API requests: at most `max` tasks run at the same time, the others wait in
 * the order they were started. A finishing task - also one that fails - hands its slot over to the
 * next waiting one.
 */
export type RequestSlots = <T>(task: () => Promise<T>) => Promise<T>;

/** Runs tasks with at most `max` of them in flight (one limiter per caller that shares the budget) */
export function createRequestSlots(max: number): RequestSlots {
  let active = 0;
  const waiting: Array<() => void> = [];

  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active < max) {
      active++;
    } else {
      // The releasing task hands its slot over directly (no increment here)
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next) {
        next();
      } else {
        active--;
      }
    }
  };
}
