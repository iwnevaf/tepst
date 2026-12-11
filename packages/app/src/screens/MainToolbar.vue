<!-- 初版: Codex / GPT-6.2 Sol / 2026-11-20 (#298) -->
<script setup lang="ts">
import { TepstToolbarGroup, TepstToolbarMenu } from '@tepst/ui'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { TOOLBAR_GROUPS } from './toolbar-layout'
import ToolbarActionButton from './ToolbarActionButton.vue'
import { useActionInfo, useAppApi, useAppState } from '../bindings/app-api'

const emit = defineEmits<{ menuOpenChange: [open: boolean] }>()
const app = useAppApi()
const state = useAppState()
const { t } = useI18n()
const openRecentInfo = useActionInfo('file.openRecent')
const recentItems = computed(() => state.value.recentFiles.map(({ id, name }) => ({ id, label: name })))
</script>

<template>
  <div class="main-toolbar" role="group" :aria-label="t('toolbar.label')">
    <TepstToolbarGroup v-for="group in TOOLBAR_GROUPS" :key="group.labelKey" :label="t(group.labelKey)">
      <template v-for="action in group.actions" :key="action.id">
        <ToolbarActionButton :action="action" />
        <TepstToolbarMenu
          v-if="action.id === 'file.open' && recentItems.length > 0"
          :label="t('toolbar.recentFiles')"
          icon="recent"
          :items="recentItems"
          :disabled="!openRecentInfo.canRun"
          @select="app.run('file.openRecent', $event)"
          @open-change="emit('menuOpenChange', $event)"
        />
      </template>
    </TepstToolbarGroup>
  </div>
</template>

<style scoped>
.main-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  gap: 0.125rem 0;
  padding: 0.25rem;
  color: var(--tepst-sys-color-on-surface);
  background: var(--tepst-sys-color-surface-container);
  border-block-end: 1px solid var(--tepst-sys-color-outline-variant);
}
</style>
