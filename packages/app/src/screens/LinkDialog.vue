<!-- 初版: Claude Code / Opus 5.5 / 2026-11-16 (#114) -->
<!--
  リンクの URL を入れるダイアログ（F-01）。開閉は AppState が持ち（`edit.openLinkDialog`・`view.closeDialog`）、
  確定で `edit.setLink` を実行する。許さない URL のときは `edit.setLink` が何もしない（エラーにしない。04 §4.2・#166）
-->
<script setup lang="ts">
import { TepstButton, TepstDialog, TepstTextField } from '@tepst/ui'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { useAppApi, useAppState } from '../bindings/app-api'

const app = useAppApi()
const state = useAppState()
const { t } = useI18n()

const isOpen = computed(() => state.value.dialog === 'link')

const url = ref('')

// 開くたびに空にする
watch(isOpen, (isNowOpen) => {
  if (isNowOpen) {
    url.value = ''
  }
})

// 空の URL のリンクは作らない（扱いは #166 で決める）
const canSubmit = computed(() => url.value.trim() !== '')

const handleClose = async (): Promise<void> => {
  await app.run('view.closeDialog')
}

const handleSubmit = async (): Promise<void> => {
  if (!canSubmit.value) {
    return
  }
  await app.run('edit.setLink', url.value)
  await app.run('view.closeDialog')
}
</script>

<template>
  <TepstDialog :open="isOpen" :title="t('dialog.link.title')" @close="handleClose">
    <TepstTextField v-model="url" :label="t('dialog.link.url')" type="url" autofocus @submit="handleSubmit" />
    <template #actions>
      <TepstButton variant="text" :icon="{ name: 'close', label: t('dialog.cancel') }" @click="handleClose" />
      <TepstButton
        :icon="{ name: 'check', label: t('dialog.link.submit') }"
        :disabled="!canSubmit"
        @click="handleSubmit"
      />
    </template>
  </TepstDialog>
</template>
