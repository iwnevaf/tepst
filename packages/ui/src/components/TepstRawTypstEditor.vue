<!-- 初版: Antigravity / Gemini 4 Neon / 2026-11-28 (#431) -->
<script setup lang="ts">
import { onMounted, useTemplateRef, watch } from 'vue'
import { VTextarea } from 'vuetify/components/VTextarea'

import { toTextareaSource } from './math-source-line-endings'
import TepstButton from './TepstButton.vue'
import { useSourceTextarea } from './use-source-textarea'

import type { TepstRawTypstEditorEmits, TepstRawTypstEditorProps } from './tepst-raw-typst-editor'

defineOptions({ inheritAttrs: false })

const props = defineProps<TepstRawTypstEditorProps>()
const emit = defineEmits<TepstRawTypstEditorEmits>()

const source = useTemplateRef<InstanceType<typeof VTextarea>>('source')

const {
  inputAttrs,
  displaySource,
  textareaElement,
  handleBeforeInput,
  handleInput,
  handlePaste,
  handleCompositionStart,
  handleCompositionEnd,
  handleSubmit,
  handleKeydown,
} = useSourceTextarea({
  src: () => props.src,
  sourceRef: source,
  onEdit: (src, isComposing) => {
    emit('edit', { src, isComposing })
  },
  onSubmit: () => {
    emit('submit')
  },
  onCancel: () => {
    emit('cancel')
  },
})

const scrollToSourceOffset = (input: HTMLTextAreaElement, offset: number): void => {
  const { clientWidth, clientHeight, ownerDocument } = input
  if (clientHeight === 0 || input.scrollHeight <= clientHeight) return
  const style = ownerDocument.defaultView?.getComputedStyle(input)
  if (style === undefined) return

  // textarea は選択範囲を設定するだけでは内部をスクロールしない。同じ幅と書式で折り返した位置を測る。
  const mirror = ownerDocument.createElement('div')
  Object.assign(mirror.style, {
    position: 'fixed',
    top: '0',
    left: '0',
    visibility: 'hidden',
    boxSizing: 'border-box',
    width: `${String(clientWidth)}px`,
    padding: style.padding,
    font: style.font,
    lineHeight: style.lineHeight,
    letterSpacing: style.letterSpacing,
    tabSize: style.tabSize,
    textIndent: style.textIndent,
    whiteSpace: style.whiteSpace,
    overflowWrap: style.overflowWrap,
    wordBreak: style.wordBreak,
  })
  // 末尾が改行で終わる場合も、最後の空行の位置が測れるようにする。
  const text = ownerDocument.createTextNode(`${input.value}\u200b`)
  mirror.append(text)
  ownerDocument.body.append(mirror)
  try {
    const caret = ownerDocument.createRange()
    caret.setStart(text, offset)
    caret.collapse(true)
    const bounds = caret.getBoundingClientRect()
    const top = bounds.top - mirror.getBoundingClientRect().top
    if (top < input.scrollTop || top + bounds.height > input.scrollTop + clientHeight) {
      input.scrollTop = top - (clientHeight - bounds.height) / 2
    }
  } finally {
    mirror.remove()
  }
}

const revealDiagnosticSelection = (): void => {
  const selection = props.diagnosticSelection
  const input = textareaElement()
  if (selection === undefined || input === null) return
  input.focus()
  if (selection.range === undefined) return
  // textarea は CRLF を LF として表示するため、src の位置を表示上の位置に移す。
  const { start, end } = selection.range
  const startOffset = toTextareaSource(props.src.slice(0, start)).length
  input.setSelectionRange(startOffset, toTextareaSource(props.src.slice(0, end)).length)
  scrollToSourceOffset(input, startOffset)
}
onMounted(revealDiagnosticSelection)
watch(() => props.diagnosticSelection, revealDiagnosticSelection, { flush: 'post' })

defineExpose({
  /** 実際の `<textarea>` 要素 */
  textareaElement,
})
</script>

<template>
  <div class="tepst-raw-typst-editor" @keydown="handleKeydown">
    <VTextarea
      v-bind="inputAttrs"
      ref="source"
      class="tepst-raw-typst-editor__field"
      :model-value="displaySource"
      :label="props.labels.source"
      :rows="4"
      :spellcheck="false"
      hide-details="auto"
      variant="filled"
      color="primary"
      @beforeinput="handleBeforeInput"
      @input="handleInput"
      @paste="handlePaste"
      @compositionstart="handleCompositionStart"
      @compositionend="handleCompositionEnd"
    />
    <TepstButton
      :icon="{ name: 'check', label: props.labels.submit }"
      :tooltip="props.submitTooltip"
      @click="handleSubmit"
    />
  </div>
</template>

<style scoped>
.tepst-raw-typst-editor {
  display: grid;
  gap: 8px;
  justify-items: start;
  min-inline-size: 0;
}

.tepst-raw-typst-editor__field {
  inline-size: 100%;
}

.tepst-raw-typst-editor__field :deep(textarea) {
  resize: vertical;
  font-family: monospace;
}
</style>
