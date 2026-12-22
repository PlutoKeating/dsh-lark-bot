<script setup lang="ts">
import { ref } from 'vue';
import { useText } from '../i18n';

const props = defineProps<{ command: string }>();
const t = useText();
const copied = ref(false);

async function copy(): Promise<void> {
  await navigator.clipboard.writeText(props.command);
  copied.value = true;
  setTimeout(() => { copied.value = false; }, 1800);
}
</script>

<template>
  <div class="command">
    <code>{{ command }}</code>
    <button type="button" :aria-label="`${t.close.copy}: ${command}`" @click="copy"><span aria-live="polite">{{ copied ? t.close.copied : t.close.copy }}</span></button>
  </div>
</template>
