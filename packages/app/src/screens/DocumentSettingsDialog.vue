<!-- 初版: Antigravity / Gemini 4 Neon / 2026-11-20 (#133) -->
<!--
  文書全体の設定を開くダイアログ（F-02）。中身は設定画面（F-12）の「ドキュメント設定」と共有する
  `DocumentSettingsForm` である。開閉は AppState が持つ（`format.openDocumentSettings`・`view.closeDialog`）。
-->
<script setup lang="ts">
import { TepstButton, TepstDialog } from '@tepst/ui'
import { computed, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'

import DocumentSettingsForm from './DocumentSettingsForm.vue'
import { useAppApi, useAppState } from '../bindings/app-api'

const app = useAppApi()
const state = useAppState()
const { t } = useI18n()

interface DocumentSettingsFormHandle {
  readonly canSubmit: boolean
  readonly submit: () => Promise<void>
}

const formRef = useTemplateRef<DocumentSettingsFormHandle>('formRef')
const isOpen = computed(() => state.value.dialog === 'documentSettings')
const canSubmit = computed(() => formRef.value?.canSubmit ?? false)

const handleClose = async (): Promise<void> => {
  await app.run('view.closeDialog')
}

const handleApply = async (): Promise<void> => {
  await formRef.value?.submit()
}
</script>

<template>
  <TepstDialog :open="isOpen" :title="t('dialog.documentSettings.title')" wide @close="handleClose">
    <DocumentSettingsForm v-if="isOpen" ref="formRef" hide-actions @applied="handleClose" />
    <template #actions>
      <TepstButton variant="text" :icon="{ name: 'close', label: t('dialog.cancel') }" @click="handleClose" />
      <TepstButton
        :icon="{ name: 'check', label: t('documentSettings.apply') }"
        :disabled="!canSubmit"
        @click="handleApply"
      />
    </template>
  </TepstDialog>
</template>
