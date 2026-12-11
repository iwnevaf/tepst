<!-- 初版: Codex / 不明 / 2026-11-23 (#135) -->
<script setup lang="ts">
import { DOCUMENT_SETTINGS_ITEM_PATHS } from '@tepst/app-core'
import { TepstButton, TepstDialog, TepstSelect, TepstSwitch } from '@tepst/ui'
import { computed, useId } from 'vue'
import { useI18n } from 'vue-i18n'

import DocumentSettingsForm from './DocumentSettingsForm.vue'
import { useAppApi, useAppState } from '../bindings/app-api'

const app = useAppApi()
const state = useAppState()
const { t } = useI18n()

const isOpen = computed(() => state.value.dialog === 'settings')
const settings = computed(() => state.value.settings)
const documentDefaultsHeadingId = useId()
const currentDocumentHeadingId = useId()
const localeOptions = [
  { value: 'ja', label: '日本語' },
  { value: 'en', label: 'English' },
]
const themeOptions = computed(() => [
  { value: 'light', label: t('settings.light') },
  { value: 'dark', label: t('settings.dark') },
])
const syntaxOptions = [
  { value: 'typst', label: 'Typst' },
  { value: 'latex', label: 'LaTeX' },
]
const viewModeOptions = computed(() => [
  { value: 'editor', label: t('settings.editorOnly') },
  { value: 'split', label: t('settings.split') },
])

const updateLocale = (locale: string): void => {
  if (locale === 'ja' || locale === 'en') void app.run('view.updatePreferences', { locale })
}
const updateTheme = (theme: string): void => {
  if (theme === 'light' || theme === 'dark') void app.run('view.updatePreferences', { theme })
}
const updateMathSyntax = (defaultMathSyntax: string): void => {
  if (defaultMathSyntax === 'typst' || defaultMathSyntax === 'latex') {
    void app.run('view.updatePreferences', { defaultMathSyntax })
  }
}
const updateViewMode = (viewMode: string): void => {
  if (viewMode === 'editor' || viewMode === 'split') void app.run('view.updatePreferences', { viewMode })
}

const updateDocumentSettingsDialogItem = (path: string, isEnabled: boolean): void => {
  const items = settings.value.documentSettingsDialogItems
  if (items.includes(path) === isEnabled) return
  const documentSettingsDialogItems = isEnabled ? [...items, path] : items.filter((item) => item !== path)
  void app.run('view.updatePreferences', { documentSettingsDialogItems })
}

const close = (): void => {
  void app.run('view.closeDialog')
}
</script>

<template>
  <TepstDialog :open="isOpen" :title="t('settings.title')" wide @close="close">
    <template v-if="isOpen">
      <section class="settings-dialog__section">
        <h2>{{ t('settings.application') }}</h2>
        <div class="settings-dialog__preferences">
          <TepstSelect
            :label="t('settings.language')"
            :model-value="settings.locale"
            :options="localeOptions"
            @update:model-value="updateLocale"
          />
          <TepstSelect
            :label="t('settings.theme')"
            :model-value="settings.theme"
            :options="themeOptions"
            @update:model-value="updateTheme"
          />
          <TepstSelect
            :label="t('settings.defaultMathSyntax')"
            :model-value="settings.defaultMathSyntax"
            :options="syntaxOptions"
            @update:model-value="updateMathSyntax"
          />
          <TepstSelect
            :label="t('settings.viewMode')"
            :model-value="settings.viewMode"
            :options="viewModeOptions"
            @update:model-value="updateViewMode"
          />
        </div>
      </section>
      <section
        v-if="state.isSettingsReady"
        class="settings-dialog__section"
        :aria-labelledby="documentDefaultsHeadingId"
      >
        <h2 :id="documentDefaultsHeadingId">{{ t('settings.documentDefaults') }}</h2>
        <fieldset class="settings-dialog__confirmation">
          <legend>{{ t('settings.confirmDocumentSettings') }}</legend>
          <TepstSwitch
            v-for="path in DOCUMENT_SETTINGS_ITEM_PATHS"
            :key="path"
            :label="t(`dialog.documentSettingsMismatch.item.${path}`)"
            :model-value="settings.documentSettingsDialogItems.includes(path)"
            @update:model-value="updateDocumentSettingsDialogItem(path, $event)"
          />
        </fieldset>
        <DocumentSettingsForm is-default />
      </section>
      <section class="settings-dialog__section" :aria-labelledby="currentDocumentHeadingId">
        <h2 :id="currentDocumentHeadingId">{{ t('settings.currentDocument') }}</h2>
        <DocumentSettingsForm />
      </section>
    </template>
    <template #actions>
      <TepstButton variant="text" :icon="{ name: 'close', label: t('menu.view.closeDialog') }" @click="close" />
    </template>
  </TepstDialog>
</template>

<style scoped>
.settings-dialog__section + .settings-dialog__section {
  margin-top: 1.5rem;
}

.settings-dialog__section > h2 {
  margin: 0 0 0.75rem;
  font-size: var(--tepst-sys-typescale-title-medium-size);
  font-weight: var(--tepst-sys-typescale-title-medium-weight);
  line-height: var(--tepst-sys-typescale-title-medium-line-height);
}

.settings-dialog__preferences {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
  gap: 0.75rem;
}

.settings-dialog__confirmation {
  display: grid;
  gap: 0.5rem;
  margin: 0 0 1rem;
  padding: 0;
  border: 0;
}

.settings-dialog__confirmation > legend {
  margin-bottom: 0.25rem;
}
</style>
