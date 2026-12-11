<!-- 初版: Claude Code / Opus 5.5 / 2026-11-16 (#114) -->
<!--
  ツールバーの中のボタンのまとまり（04 §5）。グループの名前は読み上げ用に持つ。
  Vuetify に当たる部品が無いので、トークンを使って自前で作る（ADR-0007 の「書き方の自由度を残す」）。
-->
<script setup lang="ts">
import type { TepstToolbarGroupProps, TepstToolbarGroupSlots } from './tepst-toolbar-group'

defineOptions({ inheritAttrs: false })

const props = defineProps<TepstToolbarGroupProps>()

defineSlots<TepstToolbarGroupSlots>()
</script>

<template>
  <div class="tepst-toolbar-group" role="group" :aria-label="props.label">
    <slot />
  </div>
</template>

<style scoped>
.tepst-toolbar-group {
  display: flex;
  flex-wrap: wrap;
  gap: 0.125rem;
  align-items: center;
  max-inline-size: 100%;
  padding-inline: 0.25rem;
  border-inline-end: 1px solid var(--tepst-sys-color-outline-variant);
}

.tepst-toolbar-group:last-child {
  border-inline-end: none;
}
</style>
