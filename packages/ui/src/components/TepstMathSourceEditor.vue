<!-- 初版: Codex / GPT-6.2 Sol / 2026-11-19 (#283) -->
<script setup lang="ts">
import { useTemplateRef } from 'vue'
import { VTextarea } from 'vuetify/components/VTextarea'

import TepstButton from './TepstButton.vue'
import { useSourceTextarea } from './use-source-textarea'
import { SELECTABLE_CLASS } from '../tokens/css'

import type { TepstMathSourceEditorEmits, TepstMathSourceEditorProps } from './tepst-math-source-editor'

defineOptions({ inheritAttrs: false })

const props = defineProps<TepstMathSourceEditorProps>()
const emit = defineEmits<TepstMathSourceEditorEmits>()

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
    emit('edit', { src, syntax: props.syntax, isComposing })
  },
  onSubmit: () => {
    emit('submit')
  },
  onCancel: () => {
    emit('cancel')
  },
})

// 呼び出し側が、入力欄そのもの（`<textarea>`）を扱えるようにする。
defineExpose({
  /** 実際の `<textarea>` 要素 */
  textareaElement,
})
</script>

<template>
  <div class="tepst-math-source-editor" @keydown="handleKeydown">
    <!-- `inputAttrs`（id・role・autocomplete・aria-*・composition 系のイベント）は、Vuetify が `<textarea>` に付ける -->
    <VTextarea
      v-bind="inputAttrs"
      ref="source"
      class="tepst-math-source-editor__field"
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
    <div class="tepst-math-source-editor__result">
      <img
        v-if="props.preview?.type === 'rendered'"
        class="tepst-math-source-editor__preview"
        :src="`data:image/svg+xml;charset=utf-8,${encodeURIComponent(props.preview.svg)}`"
        :alt="props.src.trim() ? props.src : props.labels.preview"
      />
      <p v-else-if="props.preview?.type === 'pending'">{{ props.labels.previewPending }}</p>
      <!-- 失敗の内容が入る前からライブリージョンを置く -->
      <div aria-live="polite" aria-atomic="true">
        <template v-if="props.preview?.type === 'failed'">
          <p class="tepst-math-source-editor__error">{{ props.labels.previewFailed }}</p>
          <ul v-if="props.preview.messages.length > 0" :class="SELECTABLE_CLASS">
            <li v-for="(message, index) in props.preview.messages" :key="index">{{ message }}</li>
          </ul>
        </template>
      </div>
    </div>
    <TepstButton
      :icon="{ name: 'check', label: props.labels.submit }"
      :tooltip="props.submitTooltip"
      @click="handleSubmit"
    />
  </div>
</template>

<style scoped>
.tepst-math-source-editor {
  display: grid;
  gap: 8px;
  justify-items: start;
  min-inline-size: 0;
}

.tepst-math-source-editor__field {
  inline-size: 100%;
}

.tepst-math-source-editor__field :deep(textarea) {
  resize: vertical;
  font-family: monospace;
}

.tepst-math-source-editor__preview {
  display: block;
  max-inline-size: 100%;
  filter: var(--tepst-sys-math-image-filter);
}

.tepst-math-source-editor__error {
  color: var(--tepst-sys-color-error);
}
</style>
