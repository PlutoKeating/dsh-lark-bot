<script setup lang="ts">
import { useData } from 'vitepress';
import DocPage from './components/DocPage.vue';
import HomePage from './components/HomePage.vue';
import InfoPage from './components/InfoPage.vue';
import SiteFooter from './components/SiteFooter.vue';
import SiteHeader from './components/SiteHeader.vue';
import { useText } from './i18n';

const { page, frontmatter } = useData();
const t = useText();
</script>

<template>
  <a class="skip" href="#main">{{ t.skip }}</a>
  <SiteHeader />
  <main id="main">
    <section v-if="page.isNotFound" class="hero frame">
      <h1 class="display">{{ t.missing.title }}</h1>
      <p class="lead">{{ t.missing.text }}</p>
      <div class="actions"><a class="button-solid" :href="`${t.prefix}/`">{{ t.home }}</a></div>
    </section>
    <HomePage v-else-if="frontmatter.layout === 'home'" />
    <InfoPage v-else-if="frontmatter.layout === 'info'" />
    <DocPage v-else />
  </main>
  <SiteFooter />
</template>
