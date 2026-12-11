<!-- 初版: Antigravity / Gemini 4 Neon / 2026-11-28 (#431) -->
<!--
  RawTypst ブロックの編集部品の置き場（04 §4.1）。`AppState.rawTypstEditing` があるあいだ、エディタの領域の下端に固定して出す。
  入力は `rawTypst.edit`、確定は `rawTypst.commit`、取り消しは `rawTypst.cancel` を `AppApi.run` で呼ぶ（ADR-0007）
-->
<script setup lang="ts">
import { TepstButton, TepstRawTypstEditor } from '@tepst/ui'
import { computed, useId } from 'vue'
import { useI18n } from 'vue-i18n'

import { useOpeningClickGuard } from './opening-click-guard'
import { useAppApi, useAppState } from '../bindings/app-api'
import { detectShortcutStyle, formatShortcut } from '../shortcut'

import type { RawTypstEdit, RawTypstEditorLabels } from '@tepst/ui'

const app = useAppApi()
const state = useAppState()
const { t } = useI18n()
const shortcutStyle = detectShortcutStyle()

const editing = computed(() => state.value.rawTypstEditing)
const titleId = useId()
const openingClickGuard = useOpeningClickGuard(() => editing.value?.target)

const labels = computed<RawTypstEditorLabels>(() => ({
  source: t('rawTypstEditor.source'),
  submit: t('rawTypstEditor.submit'),
}))

const handleEdit = ({ src, isComposing }: RawTypstEdit): void => {
  void app.run('rawTypst.edit', src, isComposing)
}

const handleSubmit = (): void => {
  void app.run('rawTypst.commit')
}

const handleCancel = (): void => {
  void app.run('rawTypst.cancel')
}

// 入力欄の外（取り消しのボタンなど）での Esc も取り消しにする
const handleKeydown = (event: KeyboardEvent): void => {
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari の IME 確定判定
  if (event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  handleCancel()
}
</script>

<template>
  <section
    v-if="editing !== null"
    class="raw-typst-editing-panel"
    :aria-labelledby="titleId"
    @keydown="handleKeydown"
    @mousedown.capture="openingClickGuard.handleMousedown"
    @click.capture="openingClickGuard.handleClick"
  >
    <header class="raw-typst-editing-panel__header">
      <h2 :id="titleId" class="raw-typst-editing-panel__title">{{ t('rawTypstEditor.title') }}</h2>
      <TepstButton
        variant="text"
        :icon="{ name: 'close', label: t('rawTypstEditor.cancel') }"
        :tooltip="`${t('rawTypstEditor.cancel')} (Esc)`"
        @click="handleCancel"
      />
    </header>
    <div class="raw-typst-editing-panel__editor">
      <!-- ブロックごとに作り直す（入力欄の IME の状態とフォーカスを、別のブロックに持ち越さない） -->
      <TepstRawTypstEditor
        :key="editing.target"
        :src="editing.src"
        :diagnostic-selection="editing.diagnosticSelection"
        :labels="labels"
        :submit-tooltip="`${labels.submit} (${formatShortcut('Mod-Enter', shortcutStyle)})`"
        @edit="handleEdit"
        @submit="handleSubmit"
        @cancel="handleCancel"
      />
    </div>
  </section>
</template>

<style scoped>
.raw-typst-editing-panel {
  flex: none;
  box-sizing: border-box;
  max-height: 40vh;
  padding: 0.5rem 1rem;
  overflow: auto;
  background-color: var(--tepst-sys-color-surface-container-low);
  border-block-start: 1px solid var(--tepst-sys-color-outline-variant);
}

.raw-typst-editing-panel__header {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1rem;
  align-items: center;
  justify-content: space-between;
  margin-block-end: 0.5rem;
}

.raw-typst-editing-panel__title {
  margin: 0;
  font-size: var(--tepst-sys-typescale-title-small-size);
  line-height: var(--tepst-sys-typescale-title-small-line-height);
}
</style>
