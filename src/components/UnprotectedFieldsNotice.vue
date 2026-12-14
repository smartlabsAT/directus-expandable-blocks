<template>
  <v-notice type="warning" icon="shield" class="unprotected-fields-notice">
    <div class="unprotected-fields-content">
      <p>
        These required block fields are not protected when publishing or while hidden. Set them to NOT NULL in the
        data model (fill in empty values first):
      </p>
      <ul>
        <li v-for="field in fields" :key="`${field.collection}.${field.field}`">{{ field.path.join(' → ') }}</li>
      </ul>
      <div class="unprotected-fields-actions">
        <a :href="GUIDE_URL" target="_blank" rel="noopener noreferrer">How to protect required fields</a>
        <v-button small secondary @click="emit('dismiss')">Don't show again</v-button>
      </div>
    </div>
  </v-notice>
</template>

<script setup lang="ts">
import type { UnprotectedRequiredField } from '../utils/unprotected-required-fields';

/** README section with the NOT NULL steps */
const GUIDE_URL = 'https://github.com/smartlabsAT/directus-expandable-blocks#protecting-required-block-fields';

defineProps<{
  fields: UnprotectedRequiredField[];
}>();

const emit = defineEmits<{
  (event: 'dismiss'): void;
}>();
</script>

<style scoped>
.unprotected-fields-notice {
  margin-bottom: 16px;
}

.unprotected-fields-content p {
  margin: 0 0 8px;
}

.unprotected-fields-content ul {
  margin: 0 0 12px;
  padding-left: 20px;
}

.unprotected-fields-actions {
  display: flex;
  align-items: center;
  gap: 16px;
}

.unprotected-fields-actions a {
  color: inherit;
  text-decoration: underline;
}
</style>
