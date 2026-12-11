<!-- 初版: Codex / Sol 6.1 / 2026-11-17 (#136) -->
<script setup lang="ts">
import { PALETTE_ACTION_IDS } from '@tepst/app-core'
import { TepstCommandPalette } from '@tepst/ui'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import { useActionInfo, useAppApi, useAppState } from '../bindings/app-api'
import { detectShortcutStyle, formatShortcut } from '../shortcut'

const app = useAppApi()
const state = useAppState()
const { t } = useI18n()
const query = ref('')
const actionInfos = PALETTE_ACTION_IDS.map((id) => ({ id, info: useActionInfo(id) }))
// 表示名と ASCII の名前（Action の ID）のどちらでも検索できる。大文字小文字と全角半角は区別しない。
const matches = (text: string, search: string): boolean => text.normalize('NFKC').toLocaleLowerCase().includes(search)
const items = computed(() => {
  // Action の利用可否はエディタの選択範囲などの状態に依存する。
  const search = query.value.trim().normalize('NFKC').toLocaleLowerCase()
  return actionInfos
    .map(({ id, info: currentInfo }) => {
      const info = currentInfo.value
      return {
        id,
        name: id,
        label: t(info.labelKey),
        disabled: !info.canRun,
        ...(info.shortcut === undefined ? {} : { shortcut: formatShortcut(info.shortcut, detectShortcutStyle()) }),
      }
    })
    .filter((item) => matches(item.label, search) || matches(item.name, search))
})
const close = async (): Promise<void> => {
  await app.run('view.closeCommandPalette')
}
const select = async (id: string): Promise<void> => {
  const action = PALETTE_ACTION_IDS.find((candidate) => candidate === id)
  if (action === undefined) return
  await close()
  await app.run(action)
}
</script>
<template>
  <TepstCommandPalette
    :open="state.commandPaletteOpen"
    :title="t('palette.title')"
    :search-label="t('palette.search')"
    :empty-label="t('palette.empty')"
    :unavailable-label="t('palette.unavailable')"
    :close-label="t('palette.close')"
    :items="items"
    @search="query = $event"
    @close="close"
    @select="select"
  />
</template>
