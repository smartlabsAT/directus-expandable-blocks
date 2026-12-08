import { describe, it, expect, vi, afterEach } from 'vitest';
import { defineComponent, h, nextTick, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { useElementBlockSize } from '@/composables/useElementBlockSize';

/** Shape of the ResizeObserver entries the composable reads. */
interface FakeEntry {
  borderBoxSize: Array<{ blockSize: number; inlineSize: number }>;
}

type Callback = (entries: FakeEntry[]) => void;

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  observed: Element[] = [];
  disconnected = false;

  constructor(public callback: Callback) {
    FakeResizeObserver.instances.push(this);
  }

  observe(element: Element): void {
    this.observed.push(element);
  }

  disconnect(): void {
    this.disconnected = true;
  }

  emit(blockSize: number): void {
    this.callback([{ borderBoxSize: [{ blockSize, inlineSize: 0 }] }]);
  }
}

function mountProbe(show = ref(true)) {
  let blockSize = ref(0);
  const Probe = defineComponent({
    setup() {
      const target = ref<HTMLElement | null>(null);
      blockSize = useElementBlockSize(target);
      return () => (show.value ? h('div', { ref: target, class: 'bar' }) : h('span'));
    },
  });
  const wrapper = mount(Probe);
  return { wrapper, blockSize: () => blockSize.value, show };
}

describe('useElementBlockSize', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeResizeObserver.instances = [];
  });

  it('observes the element and reports its border-box block size', async () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const { wrapper, blockSize } = mountProbe();
    await nextTick();

    const observer = FakeResizeObserver.instances[0];
    expect(observer.observed[0]).toBe(wrapper.find('.bar').element);

    observer.emit(64);
    expect(blockSize()).toBe(64);
  });

  it('disconnects the observer when the component unmounts while the element is rendered', async () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const { wrapper } = mountProbe();
    await nextTick();
    const observer = FakeResizeObserver.instances[0];
    expect(observer.disconnected).toBe(false);

    wrapper.unmount();

    expect(observer.disconnected).toBe(true);
  });

  it('resets to 0 and disconnects when the element disappears or the component unmounts', async () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const { wrapper, blockSize, show } = mountProbe();
    await nextTick();
    FakeResizeObserver.instances[0].emit(64);

    show.value = false;
    await nextTick();
    await nextTick();
    expect(blockSize()).toBe(0);
    expect(FakeResizeObserver.instances[0].disconnected).toBe(true);

    wrapper.unmount();
  });
});
