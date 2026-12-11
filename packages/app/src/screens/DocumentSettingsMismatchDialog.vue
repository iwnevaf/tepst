<!-- 初版: Claude Code / Haiku 5.5 / 2026-11-23 (#353) -->
<script setup lang="ts">
import { TepstButton, TepstDialog } from '@tepst/ui'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { useAppApi, useAppState } from '../bindings/app-api'

const app = useAppApi()
const state = useAppState()
const { t } = useI18n()
const isOpen = computed(() => state.value.dialog === 'documentSettingsMismatch')
// 違う項目のパス。文言は i18n のキー（dialog.documentSettingsMismatch.item.<パス>）から引く
const items = computed(() => state.value.documentSettingsMismatch)
</script>

<template>
  <TepstDialog :open="isOpen" :title="t('dialog.documentSettingsMismatch.title')" @close="app.run('view.closeDialog')">
    <p>{{ t('dialog.documentSettingsMismatch.message') }}</p>
    <ul>
      <li v-for="path in items" :key="path">{{ t(`dialog.documentSettingsMismatch.item.${path}`) }}</li>
    </ul>
    <template #actions>
      <TepstButton variant="text" @click="app.run('view.closeDialog')">
        {{ t('dialog.documentSettingsMismatch.keep') }}
      </TepstButton>
      <TepstButton variant="text" @click="app.run('format.applyAppDocumentSettings')">
        {{ t('dialog.documentSettingsMismatch.apply') }}
      </TepstButton>
    </template>
  </TepstDialog>
</template>
