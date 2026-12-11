<!-- 初版: Claude Code / Opus 5.5 / 2026-11-16 (#114) -->
<!--
  1 行の入力欄（MD3 の Text field の Filled）。
  props は Tepst で必要な分だけを自前で定義し、Vuetify の VTextField の props は外に出さない（ADR-0007）。
-->
<script setup lang="ts">
import { computed, useAttrs, useTemplateRef } from 'vue'
import { VTextField } from 'vuetify/components/VTextField'

import type { TepstTextFieldEmits, TepstTextFieldProps } from './tepst-text-field'

defineOptions({ inheritAttrs: false })

const props = withDefaults(defineProps<TepstTextFieldProps>(), { type: 'text', autofocus: false })

const emit = defineEmits<TepstTextFieldEmits>()

// 外から受け取って `<input>` に渡すのは、アクセシビリティと IME に関わる属性だけに絞る。Vuetify の props（variant・density など）は外に出さない（ADR-0007）。
const attrs = useAttrs()
const inputAttrs = computed(() =>
  Object.fromEntries(
    Object.entries(attrs).filter(([key]) =>
      /^(id|role|autocomplete|aria-[\w-]+|onComposition(start|update|end))$/.test(key),
    ),
  ),
)

const field = useTemplateRef<InstanceType<typeof VTextField>>('field')

// 呼び出し側が、入力欄そのもの（`<input>`）を扱えるようにする（フォーカスの固定など）。
defineExpose({
  /** 実際の `<input>` 要素 */
  inputElement: (): HTMLInputElement | null => {
    const root: unknown = field.value?.$el
    return root instanceof HTMLElement ? root.querySelector('input') : null
  },
})

const handleUpdate = (value: string): void => {
  emit('update:modelValue', value)
}

const handleKeydown = (event: KeyboardEvent): void => {
  // IME の変換を確定する Enter では送らない（04 §6）。Safari は確定の Enter を isComposing=false・keyCode 229 で出すので、keyCode も見る
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- 確定の Enter を見分ける手段が keyCode の 229 しか無いブラウザがある
  if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) {
    event.preventDefault()
    emit('submit')
  }
}
</script>

<template>
  <!-- `inputAttrs`（id・role・autocomplete・aria-*・composition 系のイベント）は、Vuetify が `<input>` に付ける -->
  <VTextField
    v-bind="inputAttrs"
    ref="field"
    :model-value="props.modelValue"
    :label="props.label"
    :type="props.type"
    :hint="props.hint"
    :error-messages="props.error ?? null"
    :persistent-hint="props.hint !== undefined && props.error === undefined"
    :autofocus="props.autofocus"
    hide-details="auto"
    variant="filled"
    color="primary"
    @update:model-value="handleUpdate"
    @keydown="handleKeydown"
  />
</template>
