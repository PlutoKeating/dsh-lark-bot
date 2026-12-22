<script setup lang="ts">
import { useText } from '../i18n';

const t = useText();
</script>

<template>
  <figure class="stage">
    <div class="chat" role="group" :aria-label="t.chat.label">
      <div class="chat-head">{{ t.chat.name }}</div>
      <div class="chat-body">
        <p class="bubble mine">{{ t.chat.ask }}</p>
        <p class="bubble">{{ t.chat.first }}</p>
        <details class="process">
          <summary>{{ t.chat.cardOne.title }}</summary>
          <ul><li v-for="[tool, arg] in t.chat.cardOne.steps" :key="arg">✅ <b>{{ tool }}</b> <code>{{ arg }}</code></li></ul>
        </details>
        <p class="bubble">{{ t.chat.second }}</p>
        <div class="mine-group">
          <p class="bubble mine">{{ t.chat.interject }}</p>
          <small>{{ t.chat.received }}</small>
        </div>
        <details class="process" open>
          <summary>{{ t.chat.cardTwo.title }}</summary>
          <ul><li v-for="[tool, arg] in t.chat.cardTwo.steps" :key="arg">✅ <b>{{ tool }}</b> <code>{{ arg }}</code></li></ul>
        </details>
        <p class="bubble">{{ t.chat.last }}</p>
      </div>
    </div>
    <figcaption>{{ t.chat.note }}</figcaption>
  </figure>
</template>
