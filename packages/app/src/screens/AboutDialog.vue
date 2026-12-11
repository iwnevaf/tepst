<!-- 初版: Antigravity / Gemini 4 Neon / 2026-11-26 (#147) -->
<!--
  バージョン情報と第三者ライセンス一覧を表示するダイアログ（07 §4・04 §5.1）。
  開閉は AppState が持ち（`help.about`・`view.closeDialog`）、ライセンス一覧は開いたときに遅延読み込みする。
-->
<script setup lang="ts">
import { SELECTABLE_CLASS, TepstButton, TepstDialog, TepstTextField } from '@tepst/ui'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { useAppApi, useAppState } from '../bindings/app-api'

import type { LicenseEntry, ThirdPartyLicenses } from '@tepst/app-core'

const app = useAppApi()
const state = useAppState()
const { t } = useI18n()

const isOpen = computed(() => state.value.dialog === 'about')
const query = ref('')
const licenses = ref<ThirdPartyLicenses | null>(null)
const isLoading = ref(false)
const hasError = ref(false)
const isAppLicenseExpanded = ref(false)
const expandedKeys = ref<Set<string>>(new Set())
let isUnmounted = false
let activeRequestId = 0

onBeforeUnmount(() => {
  isUnmounted = true
})

const ensureLoaded = async (): Promise<void> => {
  if (licenses.value !== null || isLoading.value) return
  const requestId = ++activeRequestId
  isLoading.value = true
  hasError.value = false
  try {
    const loaded = await app.loadThirdPartyLicenses()
    if (!isUnmounted && requestId === activeRequestId) {
      licenses.value = loaded
    }
  } catch {
    if (!isUnmounted && requestId === activeRequestId) {
      hasError.value = true
    }
  } finally {
    if (!isUnmounted && requestId === activeRequestId) {
      isLoading.value = false
    }
  }
}

watch(isOpen, (isNowOpen) => {
  if (!isNowOpen) return
  query.value = ''
  isAppLicenseExpanded.value = false
  expandedKeys.value = new Set()
  void ensureLoaded()
})

const matchesQuery = (entry: LicenseEntry, normalizedQuery: string): boolean =>
  entry.name.toLowerCase().includes(normalizedQuery) ||
  entry.license.toLowerCase().includes(normalizedQuery) ||
  (entry.copyright?.toLowerCase().includes(normalizedQuery) ?? false) ||
  (entry.authors?.toLowerCase().includes(normalizedQuery) ?? false)

const filterEntries = (entries: readonly LicenseEntry[], normalizedQuery: string): readonly LicenseEntry[] =>
  normalizedQuery === '' ? entries : entries.filter((entry) => matchesQuery(entry, normalizedQuery))

const sections = computed(() => {
  const data = licenses.value
  if (data === null) return []
  const normalizedQuery = query.value.trim().toLowerCase()
  return [
    {
      id: 'fonts',
      titleKey: 'dialog.about.sections.fonts',
      entries: filterEntries(data.fonts, normalizedQuery),
    },
    {
      id: 'rust',
      titleKey: 'dialog.about.sections.rust',
      entries: filterEntries(data.rust, normalizedQuery),
    },
    {
      id: 'npm',
      titleKey: 'dialog.about.sections.npm',
      entries: filterEntries(data.npm, normalizedQuery),
    },
  ] as const
})

const hasAnyMatch = computed(() => sections.value.some((section) => section.entries.length > 0))

const entryKey = (sectionId: string, entry: LicenseEntry): string => `${sectionId}:${entry.name}@${entry.version}`

const handleAppLicenseToggle = (event: Event): void => {
  if (event.currentTarget instanceof HTMLDetailsElement) {
    isAppLicenseExpanded.value = event.currentTarget.open
  }
}

const handleEntryToggle = (key: string, event: Event): void => {
  if (!(event.currentTarget instanceof HTMLDetailsElement)) return
  const next = new Set(expandedKeys.value)
  if (event.currentTarget.open) {
    next.add(key)
  } else {
    next.delete(key)
  }
  expandedKeys.value = next
}

const textsOf = (ids: readonly string[]): readonly string[] => {
  const map = licenses.value?.licenseTexts
  if (map === undefined) return []
  return ids.map((id) => map[id]).filter((text): text is string => text !== undefined)
}

const close = (): void => {
  void app.run('view.closeDialog')
}
</script>

<template>
  <TepstDialog :open="isOpen" :title="t('dialog.about.title')" wide @close="close">
    <template v-if="isOpen">
      <section class="about-dialog__app">
        <p class="about-dialog__app-name">Tepst</p>
        <p :class="['about-dialog__meta', SELECTABLE_CLASS]">
          {{ t('dialog.about.version', { version: app.appVersion }) }}
        </p>
        <p :class="['about-dialog__meta', SELECTABLE_CLASS]">
          {{ t('dialog.about.license', { license: licenses?.app.license ?? 'MIT' }) }}
          <template v-if="licenses !== null"> — {{ licenses.app.copyright }}</template>
        </p>
        <details
          v-if="licenses !== null && licenses.licenseTexts[licenses.app.licenseTextId] !== undefined"
          class="about-dialog__details"
          @toggle="handleAppLicenseToggle"
        >
          <summary>{{ t('dialog.about.viewLicenseText') }}</summary>
          <pre v-if="isAppLicenseExpanded" :class="['about-dialog__license-text', SELECTABLE_CLASS]">{{
            licenses.licenseTexts[licenses.app.licenseTextId]
          }}</pre>
        </details>
      </section>

      <section class="about-dialog__third-party">
        <h2>{{ t('dialog.about.thirdPartyTitle') }}</h2>
        <TepstTextField v-model="query" :label="t('dialog.about.search')" />

        <p v-if="isLoading" class="about-dialog__status" role="status">{{ t('dialog.about.loading') }}</p>
        <p v-else-if="hasError" class="about-dialog__status" role="alert">{{ t('dialog.about.loadFailed') }}</p>
        <template v-else-if="licenses !== null">
          <p v-if="!hasAnyMatch" class="about-dialog__status">{{ t('dialog.about.empty') }}</p>
          <template v-for="section in sections" :key="section.id">
            <section v-if="section.entries.length > 0" class="about-dialog__section">
              <h3>{{ t(section.titleKey, { count: section.entries.length }) }}</h3>
              <ul class="about-dialog__list">
                <li v-for="entry in section.entries" :key="entryKey(section.id, entry)" class="about-dialog__entry">
                  <div :class="['about-dialog__entry-header', SELECTABLE_CLASS]">
                    <strong>{{ entry.name }}</strong>
                    <span v-if="entry.version !== ''"> {{ entry.version }}</span>
                    <span> — {{ entry.license }}</span>
                  </div>
                  <p v-if="entry.copyright !== undefined" :class="['about-dialog__entry-meta', SELECTABLE_CLASS]">
                    {{ entry.copyright }}
                  </p>
                  <p v-if="entry.authors !== undefined" :class="['about-dialog__entry-meta', SELECTABLE_CLASS]">
                    {{ entry.authors }}
                  </p>
                  <p v-if="entry.repository !== undefined" :class="['about-dialog__entry-meta', SELECTABLE_CLASS]">
                    {{ entry.repository }}
                  </p>
                  <details
                    v-if="entry.licenseTextIds.length > 0"
                    :open="expandedKeys.has(entryKey(section.id, entry))"
                    class="about-dialog__details"
                    @toggle="handleEntryToggle(entryKey(section.id, entry), $event)"
                  >
                    <summary>{{ t('dialog.about.viewLicenseText') }}</summary>
                    <template v-if="expandedKeys.has(entryKey(section.id, entry))">
                      <pre
                        v-for="(text, index) in textsOf(entry.licenseTextIds)"
                        :key="index"
                        :class="['about-dialog__license-text', SELECTABLE_CLASS]"
                        >{{ text }}</pre>
                    </template>
                  </details>
                </li>
              </ul>
            </section>
          </template>
        </template>
      </section>
    </template>
    <template #actions>
      <TepstButton variant="text" :icon="{ name: 'close', label: t('menu.view.closeDialog') }" @click="close" />
    </template>
  </TepstDialog>
</template>

<style scoped>
.about-dialog__app {
  margin-bottom: 1.25rem;
}

.about-dialog__app-name {
  margin: 0 0 0.25rem;
  font-size: var(--tepst-sys-typescale-title-large-size);
  font-weight: var(--tepst-sys-typescale-title-large-weight);
  line-height: var(--tepst-sys-typescale-title-large-line-height);
}

.about-dialog__meta {
  margin: 0.125rem 0;
  color: var(--tepst-sys-color-on-surface-variant);
}

.about-dialog__third-party > h2 {
  margin: 0 0 0.75rem;
  font-size: var(--tepst-sys-typescale-title-medium-size);
  font-weight: var(--tepst-sys-typescale-title-medium-weight);
  line-height: var(--tepst-sys-typescale-title-medium-line-height);
}

.about-dialog__section {
  margin-top: 1rem;
}

.about-dialog__section > h3 {
  margin: 0 0 0.5rem;
  font-size: var(--tepst-sys-typescale-title-small-size);
  font-weight: var(--tepst-sys-typescale-title-small-weight);
  line-height: var(--tepst-sys-typescale-title-small-line-height);
}

.about-dialog__list {
  padding: 0;
  margin: 0;
  list-style: none;
}

.about-dialog__entry {
  padding: 0.5rem 0;
  border-top: 1px solid var(--tepst-sys-color-outline-variant);
}

.about-dialog__entry-header {
  overflow-wrap: anywhere;
}

.about-dialog__entry-meta {
  margin: 0.125rem 0 0;
  font-size: var(--tepst-sys-typescale-body-small-size);
  line-height: var(--tepst-sys-typescale-body-small-line-height);
  color: var(--tepst-sys-color-on-surface-variant);
  overflow-wrap: anywhere;
}

.about-dialog__details {
  margin-top: 0.25rem;
}

.about-dialog__details > summary {
  cursor: pointer;
  font-size: var(--tepst-sys-typescale-body-small-size);
  color: var(--tepst-sys-color-primary);
}

.about-dialog__license-text {
  max-height: 14rem;
  padding: 0.5rem;
  margin: 0.375rem 0 0;
  overflow: auto;
  font-size: var(--tepst-sys-typescale-body-small-size);
  line-height: var(--tepst-sys-typescale-body-small-line-height);
  white-space: pre-wrap;
  background-color: var(--tepst-sys-color-surface-container);
  border-radius: var(--tepst-sys-shape-corner-small);
}

.about-dialog__status {
  margin: 0.75rem 0 0;
  color: var(--tepst-sys-color-on-surface-variant);
}
</style>
