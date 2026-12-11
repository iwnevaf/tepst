<!-- 初版: Codex / GPT-6.2 Sol / 2026-11-20 (#298) -->
<script setup lang="ts">
import { TepstToolbarButton } from '@tepst/ui'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { useActionInfo, useAppApi } from '../bindings/app-api'
import { detectShortcutStyle, formatShortcut } from '../shortcut'

import type { ToolbarAction } from './toolbar-layout'

const props = defineProps<{ readonly action: ToolbarAction }>()

const app = useAppApi()
const { t } = useI18n()
const info = useActionInfo(props.action.id)
const shortcutStyle = detectShortcutStyle()
const label = computed(() => t(info.value.labelKey))
const tooltip = computed(() => {
  const { shortcut } = info.value
  return shortcut === undefined ? label.value : `${label.value} (${formatShortcut(shortcut, shortcutStyle)})`
})
</script>

<template>
  <TepstToolbarButton
    :label="label"
    :icon="props.action.icon"
    :tooltip="tooltip"
    :disabled="!info.canRun"
    :pressed="info.pressed"
    @click="app.run(props.action.id)"
  />
</template>
