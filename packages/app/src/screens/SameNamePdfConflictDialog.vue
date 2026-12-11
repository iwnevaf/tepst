<!-- 初版: Claude Code / Opus 5.5 / 2026-12-08 (#556) -->
<script setup lang="ts">
import { TepstButton, TepstDialog } from '@tepst/ui'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { useAppApi, useAppState } from '../bindings/app-api'

const app = useAppApi()
const state = useAppState()
const { t } = useI18n()
const isOpen = computed(() => state.value.dialog === 'sameNamePdfConflict')
const message = computed(() => {
  const conflict = state.value.sameNamePdfConflict
  return conflict === null ? '' : t('dialog.sameNamePdfConflict.message', { fileName: conflict.fileName })
})
</script>

<template>
  <TepstDialog :open="isOpen" :title="t('dialog.sameNamePdfConflict.title')" @close="app.run('view.closeDialog')">
    <p>{{ message }}</p>
    <p>{{ t('dialog.sameNamePdfConflict.note') }}</p>
    <template #actions>
      <TepstButton
        variant="text"
        :icon="{ name: 'close', label: t('dialog.cancel') }"
        @click="app.run('view.closeDialog')"
      />
      <TepstButton
        variant="text"
        :icon="{ name: 'saveAs', label: t('dialog.sameNamePdfConflict.saveAs') }"
        @click="app.run('file.exportConflictingPdfAs')"
      />
      <TepstButton
        variant="text"
        :icon="{ name: 'exportPdf', label: t('dialog.sameNamePdfConflict.overwrite') }"
        @click="app.run('file.overwriteSameNamePdf')"
      />
    </template>
  </TepstDialog>
</template>
