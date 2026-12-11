<!-- 初版: Antigravity / Gemini 4 Neon / 2026-11-20 (#133) -->
<!--
  オン / オフを切り替えるスイッチ（MD3 の Switch）。Vuetify の VSwitch で作る（#365）。
  props・emits は Tepst で必要な分だけを自前で定義し、Vuetify の VSwitch の props は外に出さない（ADR-0007）。
-->
<script setup lang="ts">
import { VSwitch } from 'vuetify/components/VSwitch'

import type { TepstSwitchEmits, TepstSwitchProps } from './tepst-switch'

defineOptions({ inheritAttrs: false })

const props = withDefaults(defineProps<TepstSwitchProps>(), { disabled: false })

const emit = defineEmits<TepstSwitchEmits>()

const handleUpdate = (value: unknown): void => {
  emit('update:modelValue', value === true)
}
</script>

<template>
  <!-- VSwitch は中の `<input type="checkbox">` に role を付けないので、支援技術にスイッチと伝えるため role="switch" を渡す（input に付く） -->
  <VSwitch
    :model-value="props.modelValue"
    :label="props.label"
    :disabled="props.disabled"
    role="switch"
    color="primary"
    density="compact"
    hide-details
    inset
    @update:model-value="handleUpdate"
  />
</template>
