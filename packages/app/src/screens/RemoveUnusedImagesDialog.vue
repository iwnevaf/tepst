<!-- 初版: Claude Code / Opus 5.5 / 2026-12-04 (#503) -->
<script setup lang="ts">
import { TepstButton, TepstDialog } from '@tepst/ui'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { formatBytes } from './format-bytes'
import { useAppApi, useAppState } from '../bindings/app-api'

const app = useAppApi()
const state = useAppState()
const { t } = useI18n()
const isOpen = computed(() => state.value.dialog === 'removeUnusedImages')
const message = computed(() => {
  const summary = state.value.unusedImages
  return summary === null
    ? ''
    : t('dialog.removeUnusedImages.message', {
        count: summary.count,
        size: formatBytes(summary.totalBytes, t),
      })
})
</script>

<template>
  <TepstDialog :open="isOpen" :title="t('dialog.removeUnusedImages.title')" @close="app.run('view.closeDialog')">
    <p>{{ message }}</p>
    <p>{{ t('dialog.removeUnusedImages.note') }}</p>
    <template #actions>
      <TepstButton
        variant="text"
        :icon="{ name: 'close', label: t('dialog.cancel') }"
        @click="app.run('view.closeDialog')"
      />
      <TepstButton
        variant="text"
        :icon="{ name: 'discard', label: t('dialog.removeUnusedImages.confirm') }"
        @click="app.run('file.confirmRemoveUnusedImages')"
      />
    </template>
  </TepstDialog>
</template>
