import { onBeforeUnmount, ref, watch, type Ref } from 'vue';

/**
 * Tracks the rendered block size (border-box height in horizontal writing modes) of an
 * element, so that stacked sticky elements can be offset without hard-coded pixels.
 *
 * @param target - Template ref of the observed element (null while not rendered)
 * @returns Reactive block size in CSS pixels; 0 while the element is not rendered
 */
export function useElementBlockSize(target: Ref<HTMLElement | null>): Ref<number> {
  const blockSize = ref(0);
  let observer: ResizeObserver | null = null;

  function disconnect(): void {
    observer?.disconnect();
    observer = null;
  }

  watch(
    target,
    (element) => {
      disconnect();

      if (!element) {
        blockSize.value = 0;
        return;
      }

      blockSize.value = element.getBoundingClientRect().height;

      observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (!entry) return;
        blockSize.value = entry.borderBoxSize?.[0]?.blockSize ?? entry.target.getBoundingClientRect().height;
      });
      observer.observe(element, { box: 'border-box' });
    },
    { immediate: true, flush: 'post' },
  );

  onBeforeUnmount(disconnect);

  return blockSize;
}
