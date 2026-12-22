<script setup lang="ts">
import { useText } from '../i18n';

const t = useText();
const pages = [['about', 'About Us'], ['privacy', 'Privacy Policy'], ['terms', 'Terms and Conditions']];
</script>

<template>
  <footer class="site-footer">
    <nav class="wide-frame" :aria-label="t.footer" lang="en">
      <a v-for="[path, label] in pages" :key="path" :href="`${t.prefix}/${path}`">{{ label }}</a>
    </nav>
  </footer>
</template>
