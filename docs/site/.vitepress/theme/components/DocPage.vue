<script setup lang="ts">
import { onContentUpdated, useRoute } from 'vitepress';
import { computed, onMounted, onUnmounted, ref } from 'vue';
import { useText } from '../i18n';
import ArrowIcon from './ArrowIcon.vue';

const t = useText();
const route = useRoute();
const current = computed(() => route.path.split('/').at(-1)?.replace(/\.html$/, ''));
const pages = computed(() => t.value.docs.groups.flatMap((group) => group.items));
const position = computed(() => pages.value.findIndex(([slug]) => slug === current.value));
const previous = computed(() => pages.value[position.value - 1]);
const next = computed(() => pages.value[position.value + 1]);
const link = (slug: string): string => `${t.value.prefix}/guide/${slug}`;

const article = ref<HTMLElement>();
const menu = ref<HTMLDetailsElement>();
const outline = ref<Array<{ id: string; text: string }>>([]);
const active = ref<string>();

function track(): void {
  const passed = outline.value.filter(({ id }) => document.getElementById(id)!.getBoundingClientRect().top < 140);
  active.value = (passed.at(-1) ?? outline.value[0])?.id;
}

onContentUpdated(() => {
  if (menu.value) menu.value.open = false;
  outline.value = [...article.value!.querySelectorAll('h2')].map((heading) => ({
    id: heading.id,
    text: heading.firstChild!.textContent!.trim(),
  }));
  track();
});
onMounted(() => addEventListener('scroll', track, { passive: true }));
onUnmounted(() => removeEventListener('scroll', track));
</script>

<template>
  <div class="docs">
    <nav class="docs-side" :aria-label="t.docs.menu">
      <div class="sticky">
        <template v-for="group in t.docs.groups" :key="group.title">
          <p>{{ group.title }}</p>
          <a v-for="[slug, label] in group.items" :key="slug" :href="link(slug)" :aria-current="slug === current ? 'page' : undefined">{{ label }}</a>
        </template>
      </div>
    </nav>
    <div class="docs-main">
      <details ref="menu" class="docs-menu">
        <summary>{{ t.docs.menu }}</summary>
        <a v-for="[slug, label] in pages" :key="slug" :href="link(slug)" :aria-current="slug === current ? 'page' : undefined">{{ label }}</a>
      </details>
      <article ref="article" class="prose"><Content /></article>
      <nav class="pager">
        <a v-if="previous" class="link-arrow back" :href="link(previous[0])"><ArrowIcon />{{ previous[1] }}</a>
        <a v-if="next" class="link-arrow next" :href="link(next[0])">{{ next[1] }}<ArrowIcon /></a>
      </nav>
    </div>
    <nav class="docs-outline" :aria-label="t.docs.outline">
      <div v-if="outline.length" class="sticky">
        <p>{{ t.docs.outline }}</p>
        <a v-for="item in outline" :key="item.id" :href="`#${item.id}`" :class="{ active: item.id === active }">{{ item.text }}</a>
      </div>
    </nav>
  </div>
</template>
