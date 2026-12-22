<script setup lang="ts">
import { useText, type Cell } from '../i18n';
import ArrowIcon from './ArrowIcon.vue';

defineProps<{ cells: Cell[] }>();
const t = useText();
</script>

<template>
  <div class="rail">
    <a v-for="cell in cells" :key="cell.title" class="cell" :href="`${t.prefix}${cell.href}`">
      <h3>{{ cell.title }}<ArrowIcon /></h3>
      <p>{{ cell.text }}</p>
    </a>
  </div>
</template>
