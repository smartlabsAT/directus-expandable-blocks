import { describe, it, expect } from 'vitest';
import { mount } from '@vue/test-utils';
import UnprotectedFieldsNotice from '@/components/UnprotectedFieldsNotice.vue';

const stubs = {
  'v-notice': { template: '<div class="v-notice"><slot /></div>' },
  'v-button': { template: '<button class="v-button" @click="$emit(\'click\')"><slot /></button>', emits: ['click'] }
};

const fields = [
  { collection: 'content_headline', field: 'headline', path: ['Content Headline', 'Headline'] },
  {
    collection: 'content_headline_translations',
    field: 'description',
    path: ['Content Headline', 'Translations', 'Description']
  }
];

function mountNotice() {
  return mount(UnprotectedFieldsNotice, { props: { fields }, global: { stubs } });
}

describe('UnprotectedFieldsNotice', () => {
  it('lists every unprotected field by its path', () => {
    const items = mountNotice().findAll('li').map((item) => item.text());

    expect(items).toEqual(['Content Headline → Headline', 'Content Headline → Translations → Description']);
  });

  it('links to the README section on protecting required fields', () => {
    const link = mountNotice().find('a');

    expect(link.attributes('href')).toBe(
      'https://github.com/smartlabsAT/directus-expandable-blocks#protecting-required-block-fields'
    );
    expect(link.attributes('target')).toBe('_blank');
    expect(link.attributes('rel')).toBe('noopener noreferrer');
    expect(link.text()).toBe('How to protect required fields');
  });

  it('explains what to do', () => {
    expect(mountNotice().text()).toContain(
      'These required block fields are not protected when publishing or while hidden. Set them to NOT NULL in the data model (fill in empty values first):'
    );
  });

  it('emits dismiss on "Don\'t show again"', async () => {
    const wrapper = mountNotice();
    const button = wrapper.find('.v-button');

    expect(button.text()).toBe("Don't show again");
    await button.trigger('click');
    expect(wrapper.emitted('dismiss')).toHaveLength(1);
  });
});
