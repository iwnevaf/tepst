<!-- 初版: Codex / Sol 6 / 2026-11-17 (#117) -->
<script setup lang="ts">
import { TepstButton, TepstDialog } from '@tepst/ui'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { useAppApi, useAppState } from '../bindings/app-api'

const app = useAppApi()
const state = useAppState()
const { t } = useI18n()
const isOpen = computed(() => state.value.dialog === 'discard')
</script>

<template>
  <TepstDialog :open="isOpen" :title="t('dialog.discard.title')" @close="app.run('view.closeDialog')">
    <p>{{ t('dialog.discard.message') }}</p>
    <template #actions>
      <TepstButton
        variant="text"
        :icon="{ name: 'close', label: t('dialog.cancel') }"
        @click="app.run('view.closeDialog')"
      />
      <TepstButton
        variant="text"
        :icon="{ name: 'discard', label: t('dialog.discard.confirm') }"
        @click="app.run('file.confirmDiscard')"
      />
    </template>
  </TepstDialog>
</template>
