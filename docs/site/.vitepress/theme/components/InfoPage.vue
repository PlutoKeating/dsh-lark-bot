<script setup lang="ts">
import { useData } from 'vitepress';
import { useText } from '../i18n';

const { page } = useData();
const t = useText();
</script>

<template>
  <div class="info">
    <div class="info-head">
      <a :href="`${t.prefix}/`" :aria-label="t.home"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M11 1 4 8l7 7" stroke="currentColor" stroke-width="1.5" fill="none" /></svg></a>
      <h1>{{ page.title }}</h1>
    </div>
    <nav class="info-crumbs" :aria-label="t.crumbs">
      <a :href="`${t.prefix}/`">{{ t.home }}</a><span aria-hidden="true">›</span><span aria-current="page">{{ page.title }}</span>
    </nav>
    <article class="info-body"><Content /></article>
  </div>
</template>
