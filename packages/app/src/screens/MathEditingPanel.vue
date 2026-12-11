<!-- 初版: Claude Code / Opus 5.5 / 2026-11-20 (#285) -->
<!--
  数式の編集部品の置き場（04 §4.4）。`AppState.mathEditing` があるあいだ、エディタの領域の下端に固定して出す。
  入力は `math.edit`、確定は `math.commit`、取り消しは `math.cancel` を `AppApi.run` で呼ぶ（ADR-0007）。
  開く場所をノードのそばにしなかった理由は 04 §4.4 に書いた
-->
<script setup lang="ts">
import { mathSourceEditor, TepstButton } from '@tepst/ui'
import { computed, ref, useId, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { useOpeningClickGuard } from './opening-click-guard'
import { useAppApi, useAppState } from '../bindings/app-api'
import { detectShortcutStyle, formatShortcut } from '../shortcut'

import type { MathPreviewState, MathSyntax } from '@tepst/app-core'
import type { MathEdit, MathSourceEditorLabels, MathSourcePreview } from '@tepst/ui'

const app = useAppApi()
const state = useAppState()
const { t } = useI18n()
const shortcutStyle = detectShortcutStyle()

const editing = computed(() => state.value.mathEditing)
const titleId = useId()
const openingClickGuard = useOpeningClickGuard(() => editing.value?.target)

const SYNTAX_KEYS: Readonly<Record<MathSyntax, string>> = {
  typst: 'mathEditor.syntax.typst',
  latex: 'mathEditor.syntax.latex',
  'latex-gui': 'mathEditor.syntax.latexGui',
}

const title = computed(() =>
  editing.value?.mode === 'display' ? t('mathEditor.titleDisplay') : t('mathEditor.titleInline'),
)

const labels = computed<MathSourceEditorLabels>(() => ({
  source: t('mathEditor.source'),
  submit: t('mathEditor.submit'),
  preview: t('mathEditor.preview'),
  // IME の変換中は組版を呼ばない（04 §4.4）ので、組版中とは書かない
  previewPending:
    editing.value?.isComposing === true ? t('mathEditor.previewComposing') : t('mathEditor.previewPending'),
  previewFailed: t('mathEditor.previewFailed'),
}))

/**
 * app-core の組版の状態を部品の形にする。空の式（`none`）は何も出さない。
 * 入力の直後に直前の結果を残すかは app-core が決める。`pending` の間は画像を出さない（04 §4.4）
 */
const toPreview = (preview: MathPreviewState): MathSourcePreview | undefined => {
  switch (preview.status) {
    case 'none':
      return undefined
    case 'pending':
      return { type: 'pending' }
    case 'rendered':
      return { type: 'rendered', svg: preview.svg }
    case 'failed':
      return {
        type: 'failed',
        // `COMPILE` は部品の「組版できませんでした」と同じ意味なので重ねない。診断はステータスバーと同じく補足を続ける
        messages: [
          ...(preview.errorCode === null || preview.errorCode === 'COMPILE' ? [] : [t(`error.${preview.errorCode}`)]),
          ...preview.diagnostics.map((diagnostic) => [diagnostic.message, ...diagnostic.hints].join(' — ')),
        ],
      }
  }
}

/** 部品の props。結果が無いときは `preview` を渡さない（`exactOptionalPropertyTypes`） */
const previewProps = computed(() => {
  const preview = editing.value === null ? undefined : toPreview(editing.value.preview)
  return preview === undefined ? {} : { preview }
})

/**
 * 組版を待つ間（`pending`）は、直前の部品の高さを保つ。部品は古い画像を出さない（契約）ので、そのままだと
 * パネルが「画像 → 1 行の文言 → 画像」と縮んで伸び、本文の領域の高さとスクロールが揺れる（PR #293 のレビュー S1）。
 * DOM が替わる前（`flush: 'pre'`）に測る。別の式を開いたときは保たない
 */
const editorBox = useTemplateRef<HTMLElement>('editorBox')
const heldHeight = ref<number | undefined>()
watch(
  () => [editing.value?.target, editing.value?.preview.status] as const,
  ([target, status], [previousTarget, previousStatus]) => {
    if (target !== previousTarget || status !== 'pending') {
      heldHeight.value = undefined
    } else if (previousStatus !== 'pending') {
      const height = editorBox.value?.getBoundingClientRect().height
      heldHeight.value = height === undefined || height <= 0 ? undefined : height
    }
  },
  { flush: 'pre' },
)
const editorBoxStyle = computed(() =>
  heldHeight.value === undefined ? {} : { minBlockSize: `${String(heldHeight.value)}px` },
)

const handleEdit = ({ src, syntax, isComposing }: MathEdit): void => {
  void app.run('math.edit', { src, syntax }, isComposing)
}

const handleSubmit = (): void => {
  void app.run('math.commit')
}

const handleCancel = (): void => {
  void app.run('math.cancel')
}

// 入力欄の外（取り消しのボタンなど）での Esc も取り消しにする。入力欄の中の Esc は部品が扱い、ここへは来ない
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
    class="math-editing-panel"
    :aria-labelledby="titleId"
    @keydown="handleKeydown"
    @mousedown.capture="openingClickGuard.handleMousedown"
    @click.capture="openingClickGuard.handleClick"
  >
    <header class="math-editing-panel__header">
      <h2 :id="titleId" class="math-editing-panel__title">{{ title }}</h2>
      <span class="math-editing-panel__syntax">{{
        t('mathEditor.syntaxLabel', { syntax: t(SYNTAX_KEYS[editing.value.syntax]) })
      }}</span>
      <TepstButton
        variant="text"
        :icon="{ name: 'close', label: t('mathEditor.cancel') }"
        :tooltip="`${t('mathEditor.cancel')} (Esc)`"
        @click="handleCancel"
      />
    </header>
    <div ref="editorBox" class="math-editing-panel__editor" :style="editorBoxStyle">
      <!-- 式ごとに作り直す（入力欄の IME の状態とフォーカスを、別の式に持ち越さない） -->
      <component
        :is="mathSourceEditor.component"
        :key="editing.target"
        :src="editing.value.src"
        :syntax="editing.value.syntax"
        :labels="labels"
        :submit-tooltip="`${labels.submit} (${formatShortcut('Mod-Enter', shortcutStyle)})`"
        v-bind="previewProps"
        @edit="handleEdit"
        @submit="handleSubmit"
        @cancel="handleCancel"
      />
    </div>
  </section>
</template>

<style scoped>
.math-editing-panel {
  flex: none;
  box-sizing: border-box;
  max-height: 40vh;
  padding: 0.5rem 1rem;
  overflow: auto;
  background-color: var(--tepst-sys-color-surface-container-low);
  border-block-start: 1px solid var(--tepst-sys-color-outline-variant);
}

.math-editing-panel__header {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem 1rem;
  align-items: center;
  margin-block-end: 0.5rem;
}

.math-editing-panel__title {
  margin: 0;
  font-size: var(--tepst-sys-typescale-title-small-size);
  line-height: var(--tepst-sys-typescale-title-small-line-height);
}

.math-editing-panel__syntax {
  flex: 1 1 auto;
  font-size: var(--tepst-sys-typescale-body-small-size);
  color: var(--tepst-sys-color-on-surface-variant);
}
</style>
