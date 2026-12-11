<!-- 初版: Claude Code / Opus 5.5 / 2026-12-02 (#494) -->
<!--
  図の編集パネル（04 §4.3.1）。`AppState.figureEditing` があるあいだ、エディタの領域の下端に固定して出す（RawTypstEditingPanel.vue と同じ置き場）。
  入力は `figure.edit`、確定は `figure.commit`、取り消しは `figure.cancel`、キャプションの追加は `figure.addCaption` を `AppApi.run` で呼ぶ（ADR-0007）。
  キーボードだけで操作できる: 開くと幅の選択欄にフォーカスし、Tab で項目を移り、% の欄の Enter・Ctrl/⌘+Enter で確定、Esc で取り消す
-->
<script setup lang="ts">
import { MAX_FIGURE_WIDTH_PERCENT } from '@tepst/app-core'
import { TepstButton, TepstSelect, TepstTextField } from '@tepst/ui'
import { computed, useId } from 'vue'
import { useI18n } from 'vue-i18n'

import { useOpeningClickGuard } from './opening-click-guard'
import { useActionInfo, useAppApi, useAppState } from '../bindings/app-api'
import { detectShortcutStyle, formatShortcut } from '../shortcut'

import type { TepstSelectOption } from '@tepst/ui'

const app = useAppApi()
const state = useAppState()
const { t } = useI18n()
const shortcutStyle = detectShortcutStyle()

const editing = computed(() => state.value.figureEditing)
const titleId = useId()
const openingClickGuard = useOpeningClickGuard(() => editing.value?.target)
const commitInfo = useActionInfo('figure.commit')
const addCaptionInfo = useActionInfo('figure.addCaption')

const widthModeOptions = computed<TepstSelectOption[]>(() => {
  const current = editing.value
  const options: TepstSelectOption[] = [
    { value: 'natural', label: t('figureEditor.widthMode.natural') },
    { value: 'relative', label: t('figureEditor.widthMode.relative') },
  ]
  // 開いたときの値（mm・pt など）は、そのときだけ選べる。幅を変えない限り、その値を保つ
  if (current?.initial.widthMode === 'kept' && current.initialWidth !== null) {
    options.push({ value: 'kept', label: t('figureEditor.widthMode.kept', { width: current.initialWidth }) })
  }
  return options
})

const alignOptions = computed<TepstSelectOption[]>(() => [
  { value: 'left', label: t('figureEditor.alignOption.left') },
  { value: 'center', label: t('figureEditor.alignOption.center') },
  { value: 'right', label: t('figureEditor.alignOption.right') },
])

// 変換中は誤りを出さない（打っている途中の文字で警告しない）
const widthError = computed(() => {
  const current = editing.value
  if (current === null || current.isComposing || current.widthError === null) return undefined
  return t(`figureEditor.widthError.${current.widthError}`, { max: MAX_FIGURE_WIDTH_PERCENT })
})

let isPercentComposing = false

const handleWidthMode = (widthMode: string): void => {
  void app.run('figure.edit', { widthMode }, false)
}

const handleAlign = (align: string): void => {
  void app.run('figure.edit', { align }, false)
}

const handlePercent = (percent: string): void => {
  void app.run('figure.edit', { percent }, isPercentComposing)
}

const handleCompositionStart = (): void => {
  isPercentComposing = true
}

// 変換の確定は、最後の入力の後に来ることがある。確定した値を変換中でないものとして渡し直す
const handleCompositionEnd = (event: CompositionEvent): void => {
  isPercentComposing = false
  const target = event.target
  if (target instanceof HTMLInputElement) void app.run('figure.edit', { percent: target.value }, false)
}

const handleSubmit = (): void => {
  if (commitInfo.value.canRun) void app.run('figure.commit')
}

const handleCancel = (): void => {
  void app.run('figure.cancel')
}

const handleAddCaption = (): void => {
  void app.run('figure.addCaption')
}

// 入力欄の外での Esc も取り消しにし、Ctrl/⌘+Enter はどこからでも確定にする（RawTypst の編集と同じ）
const handleKeydown = (event: KeyboardEvent): void => {
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari の IME 確定判定
  if (event.isComposing || event.keyCode === 229) return
  if (event.key === 'Escape') {
    // 開いている選択欄のメニューを閉じる Esc では、パネルを閉じない
    const target = event.target
    if (target instanceof Element && target.closest('[aria-expanded="true"]') !== null) return
    event.preventDefault()
    handleCancel()
    return
  }
  const isMod = shortcutStyle === 'mac' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
  if (event.key === 'Enter' && isMod && !event.altKey && !event.shiftKey) {
    event.preventDefault()
    handleSubmit()
  }
}
</script>

<template>
  <section
    v-if="editing !== null"
    class="figure-editing-panel"
    :aria-labelledby="titleId"
    @keydown="handleKeydown"
    @mousedown.capture="openingClickGuard.handleMousedown"
    @click.capture="openingClickGuard.handleClick"
  >
    <header class="figure-editing-panel__header">
      <h2 :id="titleId" class="figure-editing-panel__title">{{ t('figureEditor.title') }}</h2>
      <TepstButton
        variant="text"
        :icon="{ name: 'close', label: t('figureEditor.cancel') }"
        :tooltip="`${t('figureEditor.cancel')} (Esc)`"
        @click="handleCancel"
      />
    </header>
    <!-- 図ごとに作り直す（入力欄の IME の状態とフォーカスを、別の図に持ち越さない） -->
    <div :key="editing.target" class="figure-editing-panel__fields">
      <div class="figure-editing-panel__field">
        <TepstSelect
          :model-value="editing.value.widthMode"
          :label="t('figureEditor.width')"
          :options="widthModeOptions"
          autofocus
          @update:model-value="handleWidthMode"
        />
      </div>
      <div v-if="editing.value.widthMode === 'relative'" class="figure-editing-panel__field">
        <TepstTextField
          :model-value="editing.value.percent"
          :label="t('figureEditor.percent')"
          :hint="t('figureEditor.percentHint', { max: MAX_FIGURE_WIDTH_PERCENT })"
          :error="widthError"
          type="text"
          autocomplete="off"
          :aria-invalid="widthError === undefined ? undefined : 'true'"
          @update:model-value="handlePercent"
          @compositionstart="handleCompositionStart"
          @compositionend="handleCompositionEnd"
          @submit="handleSubmit"
        />
      </div>
      <div class="figure-editing-panel__field">
        <TepstSelect
          :model-value="editing.value.align"
          :label="t('figureEditor.align')"
          :options="alignOptions"
          @update:model-value="handleAlign"
        />
      </div>
    </div>
    <footer class="figure-editing-panel__actions">
      <TepstButton variant="text" :disabled="!addCaptionInfo.canRun" @click="handleAddCaption">
        {{ t('figureEditor.addCaption') }}
      </TepstButton>
      <TepstButton
        :disabled="!commitInfo.canRun"
        :tooltip="`${t('figureEditor.submit')} (${formatShortcut('Mod-Enter', shortcutStyle)})`"
        @click="handleSubmit"
      >
        {{ t('figureEditor.submit') }}
      </TepstButton>
    </footer>
  </section>
</template>

<style scoped>
.figure-editing-panel {
  flex: none;
  box-sizing: border-box;
  max-height: 40vh;
  padding: 0.5rem 1rem;
  overflow: auto;
  background-color: var(--tepst-sys-color-surface-container-low);
  border-block-start: 1px solid var(--tepst-sys-color-outline-variant);
}

.figure-editing-panel__header,
.figure-editing-panel__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1rem;
  align-items: center;
  justify-content: space-between;
}

.figure-editing-panel__header {
  margin-block-end: 0.5rem;
}

.figure-editing-panel__actions {
  justify-content: flex-end;
  margin-block-start: 0.5rem;
}

.figure-editing-panel__title {
  margin: 0;
  font-size: var(--tepst-sys-typescale-title-small-size);
  line-height: var(--tepst-sys-typescale-title-small-line-height);
}

.figure-editing-panel__fields {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1rem;
  align-items: flex-start;
}

.figure-editing-panel__field {
  flex: 1 1 12rem;
  min-width: 0;
}
</style>
