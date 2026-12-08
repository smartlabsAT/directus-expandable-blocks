import { describe, it, expect, afterEach } from 'vitest';
import { defineComponent, h, nextTick, Teleport, type Component } from 'vue';
import { mount, type VueWrapper } from '@vue/test-utils';
import BlockActions from '@/components/BlockActions.vue';
import BlockStatus from '@/components/BlockStatus.vue';
import AddBlockButton from '@/components/AddBlockButton.vue';

/**
 * Stand-in for the core v-menu: like the real component (11.x and 12.x) it renders the
 * activator in place and teleports the default slot into a popper outside the
 * component tree - attributes on <v-menu> never reach the teleported content.
 */
const TeleportingMenu = defineComponent({
  name: 'v-menu',
  props: { fullHeight: Boolean, placement: String, showArrow: Boolean },
  data: () => ({ active: false }),
  render() {
    return h('div', { class: 'v-menu' }, [
      this.$slots.activator?.({ toggle: () => (this.active = !this.active) }),
      h(Teleport, { to: 'body' }, this.active ? [h('div', { class: 'v-menu-popper' }, [h('div', { class: 'v-menu-content' }, this.$slots.default?.())])] : []),
    ]);
  },
});

const passthrough = (tag: string, className: string) =>
  defineComponent({ inheritAttrs: true, render() { return h(tag, { class: className }, this.$slots.default?.()); } });

const stubs = {
  'v-menu': TeleportingMenu,
  'v-list': passthrough('ul', 'v-list'),
  'v-list-item': passthrough('li', 'v-list-item'),
  'v-list-item-icon': passthrough('div', 'v-list-item-icon'),
  'v-list-item-content': passthrough('div', 'v-list-item-content'),
  'v-divider': passthrough('hr', 'v-divider'),
  'v-icon': passthrough('i', 'v-icon'),
  'v-button': defineComponent({ emits: ['click'], render() { return h('button', { class: 'v-button', onClick: (e: Event) => this.$emit('click', e) }, this.$slots.default?.()); } }),
};

const surfaces: Array<{ name: string; component: Component; props: Record<string, unknown>; activator: string; namespace: string }> = [
  {
    name: 'BlockActions',
    component: BlockActions,
    props: { allowDuplicate: true, allowDelete: true, isDirty: false, isDeleted: false, isNew: false },
    activator: '.v-button',
    namespace: 'eb-block-actions-menu',
  },
  {
    name: 'BlockStatus',
    component: BlockStatus,
    props: { hasStatus: true, compactMode: false, currentStatus: 'draft', statusLabel: 'Draft', statuses: [{ value: 'draft', label: 'Draft' }] },
    activator: '.status-display',
    namespace: 'eb-status-menu',
  },
  {
    name: 'AddBlockButton',
    component: AddBlockButton,
    props: {
      disabled: false,
      canAdd: true,
      collections: [{ collection: 'a', name: 'A' }, { collection: 'b', name: 'B' }],
      collectionsForExisting: [],
    },
    activator: '.add-block-button',
    namespace: 'eb-add-block-menu',
  },
];

describe('teleported menu surfaces', () => {
  let wrapper: VueWrapper | null = null;

  afterEach(() => {
    wrapper?.unmount();
    wrapper = null;
    document.body.innerHTML = '';
  });

  it.each(surfaces)('$name: teleported content is wrapped in the $namespace class', async ({ component, props, activator, namespace }) => {
    wrapper = mount(component, { attachTo: document.body, props, global: { components: stubs, directives: { tooltip: {} } } });

    await wrapper.find(activator).trigger('click');
    await nextTick();

    expect(document.body.querySelector(`.v-menu-popper .v-menu-content > .${namespace}`)).not.toBeNull();
  });

  it.each(surfaces)('$name: teleported content carries the component scope id', async ({ component, props, activator, namespace }) => {
    wrapper = mount(component, { attachTo: document.body, props, global: { components: stubs, directives: { tooltip: {} } } });

    await wrapper.find(activator).trigger('click');
    await nextTick();

    const scopeId = (component as { __scopeId?: string }).__scopeId;
    const surface = document.body.querySelector(`.v-menu-popper .${namespace}`);

    expect(scopeId).toMatch(/^data-v-[0-9a-f]{8}$/);
    expect(surface?.hasAttribute(scopeId!)).toBe(true);
    // The core wrapper is not ours: no rule of the extension may target it.
    expect(document.body.querySelector('.v-menu-popper .v-menu-content')?.hasAttribute(scopeId!)).toBe(false);
  });

  it.each(surfaces)('$name: menu sizes to its content (full-height replaces the removed global override)', ({ component, props }) => {
    wrapper = mount(component, { props, global: { components: stubs, directives: { tooltip: {} } } });

    const menus = wrapper.findAllComponents({ name: 'v-menu' });
    expect(menus.length).toBeGreaterThan(0);
    menus.forEach((menu) => expect(menu.props('fullHeight')).toBe(true));
  });
});
