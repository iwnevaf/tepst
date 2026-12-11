<!-- 初版: Claude Code / Opus 5.5 / 2026-11-16 (#114) -->
<!--
  ツールバーのアイコンボタン（04 §5）。
  描画とツールチップは TepstButton に任せる。
-->
<script setup lang="ts">
import TepstButton from './TepstButton.vue'

import type { TepstToolbarButtonEmits, TepstToolbarButtonProps } from './tepst-toolbar-button'

// 部品ライブラリの props や属性が素通りしないように、属性を引き継がない
defineOptions({ inheritAttrs: false })

const props = withDefaults(defineProps<TepstToolbarButtonProps>(), { disabled: false, pressed: undefined })

const emit = defineEmits<TepstToolbarButtonEmits>()

const handleClick = (): void => {
  emit('click')
}
</script>

<template>
  <TepstButton
    toolbar
    variant="text"
    :icon="{ name: props.icon, label: props.label }"
    :tooltip="props.tooltip"
    :disabled="props.disabled"
    :pressed="props.pressed"
    @click="handleClick"
  />
</template>
