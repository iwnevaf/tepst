<!-- 初版: Claude Code / Opus 5.5 / 2026-11-24 (#319) -->
<!--
  画面内のメニュー（04 §5.6）。AppApi の表示データに画面用のショートカットの表記を付けて
  packages/ui の TepstMenuBar に渡す。
-->
<script setup lang="ts">
import { TepstMenuBar } from '@tepst/ui'
import { shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { useAppApi, useAppState } from '../bindings/app-api'
import { detectShortcutStyle, formatShortcut } from '../shortcut'

import type { NativeMenuEntry } from '@tepst/app-core'
import type { TepstMenu, TepstMenuEntry } from '@tepst/ui'

const emit = defineEmits<{ openChange: [index: number, open: boolean] }>()
const app = useAppApi()
const state = useAppState()
const { locale, t } = useI18n()
const shortcutStyle = detectShortcutStyle()

const formatEntry = (entry: NativeMenuEntry): TepstMenuEntry => {
  if (entry.type === 'submenu') return { ...entry, items: entry.items.map(formatEntry) }
  if (entry.type === 'item' && entry.shortcut !== undefined) {
    return { ...entry, shortcut: formatShortcut(entry.shortcut, shortcutStyle) }
  }
  return entry
}

const menus = shallowRef<readonly TepstMenu[]>([])
watch(
  [state, locale],
  () => {
    menus.value = app.describeMenu(t).map(({ label, items }) => ({ label, items: items.map(formatEntry) }))
  },
  { immediate: true },
)
</script>

<template>
  <TepstMenuBar
    :label="t('menu.bar.label')"
    :menus="menus"
    @select="app.selectMenuItem"
    @open-change="(index, open) => emit('openChange', index, open)"
  />
</template>
