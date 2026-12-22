<script setup lang="ts">
import { useData, useRoute } from 'vitepress';
import { computed, onMounted, ref } from 'vue';
import { useText } from '../i18n';

const { isDark, page, lang } = useData();
const route = useRoute();
const t = useText();
const mounted = ref(false);
onMounted(() => { mounted.value = true; });

const other = computed(() => {
  if (page.value.isNotFound) return lang.value === 'en' ? '/' : '/en/';
  return lang.value === 'en' ? route.path.replace(/^\/en/, '') || '/' : `/en${route.path}`;
});
</script>

<template>
  <header class="site-header">
    <div class="wide-frame header-row">
      <a class="brand" :href="`${t.prefix}/`" aria-label="dsh-lark-bot">
        <img src="/logo.svg" width="34" height="34" alt="">
        <span>dsh-<b>lark</b>-bot</span>
      </a>
      <nav class="header-links" :aria-label="t.nav.label">
        <a class="wide-only" :href="`${t.prefix}/#highlights`">{{ t.nav.highlights }}</a>
        <a :href="`${t.prefix}/guide/quickstart`" :aria-current="route.path.includes('/guide/') ? 'true' : undefined">{{ t.nav.docs }}</a>
        <a class="wide-only" href="https://github.com/PlutoKeating/dsh-lark-bot">GitHub</a>
        <a :href="other" :hreflang="lang === 'en' ? 'zh-CN' : 'en'" :lang="lang === 'en' ? 'zh-CN' : 'en'">{{ t.nav.other }}</a>
        <button type="button" class="theme-switch" :aria-label="t.nav.theme" :aria-pressed="mounted && !isDark" @click="isDark = !isDark">
          <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
            <path class="sun" d="M16 12a4 4 0 1 1-8 0a4 4 0 1 1 8 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" />
            <path class="moon" d="M20.5 14.3A9 9 0 0 1 9.7 3.5a9 9 0 1 0 10.8 10.8Z" />
          </svg>
        </button>
      </nav>
    </div>
  </header>
</template>
