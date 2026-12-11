<!-- 初版: Claude Code / claude-opus-5-5 / 2026-10-31 (#25) -->
<!-- アプリのルート。状態の購読をここで 1 回だけ行い、画面に渡す（ADR-0002） -->
<script setup lang="ts">
import { useTepstThemeClasses } from '@tepst/ui'
import { watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { provideAppState, useAppApi } from './bindings/app-api'
import MainScreen from './screens/MainScreen.vue'

const state = provideAppState()
const app = useAppApi()
const themeClasses = useTepstThemeClasses(() => state.value.settings.theme)
const { locale, t } = useI18n()
watch(
  () => state.value.settings.locale,
  (language) => {
    locale.value = language
    globalThis.document.documentElement.lang = language
  },
  { immediate: true },
)
watch(
  [state, locale],
  () => {
    app.updateNativeMenu(t)
  },
  { immediate: true },
)
// 本文の NodeView の文言（図の「読み込み中」など。#492）。言語を切り替えたら、表示中の図の文言も替える
watch(
  locale,
  () => {
    app.updateEditorLabels(t)
  },
  { immediate: true },
)
</script>

<template>
  <MainScreen :class="themeClasses" />
</template>
