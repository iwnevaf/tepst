<!-- 初版: Codex / 不明 / 2026-11-27 (#305) -->
<script setup lang="ts">
import { TepstContextMenu } from '@tepst/ui'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { useAppApi, useAppState } from '../bindings/app-api'
import { detectShortcutStyle, formatShortcut } from '../shortcut'

import type { EditorContextMenu } from '@tepst/app-core'
import type { TepstContextMenuProps } from '@tepst/ui'

const props = defineProps<{ readonly menu: EditorContextMenu | null }>()
const emit = defineEmits<{ close: [] }>()
const app = useAppApi()
const state = useAppState()
const { t } = useI18n()
const style = detectShortcutStyle()

const position = computed<TepstContextMenuProps['position']>(() => {
  const point = props.menu?.point
  return point === undefined ? null : [point.left, point.top]
})

const items = computed<TepstContextMenuProps['items']>(() => {
  // 選択や履歴が更新されたら Action の状態を取り直す。
  if (props.menu === null || state.value.dialog !== null || state.value.mathEditing !== null) return []
  const entries: TepstContextMenuProps['items'][number][] = []
  for (const group of props.menu.groups) {
    if (entries.length > 0) entries.push({ type: 'separator' })
    for (const id of group) {
      const info = app.describe(id)
      entries.push({
        type: 'item',
        id,
        label: t(info.labelKey),
        disabled: !info.canRun,
        checked: info.pressed,
        shortcut: info.shortcut === undefined ? undefined : formatShortcut(info.shortcut, style),
      })
    }
  }
  return entries
})

const select = (id: string): void => {
  const action = props.menu?.groups.flat().find((candidate) => candidate === id)
  if (action === undefined || !app.describe(action).canRun) return
  void app.run(action)
  emit('close')
}
</script>

<template>
  <TepstContextMenu
    :label="t('menu.editorContext')"
    :items="items"
    :position="position"
    @close="emit('close')"
    @select="select"
  />
</template>
