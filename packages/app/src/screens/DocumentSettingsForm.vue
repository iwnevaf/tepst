<!-- 初版: Antigravity / Gemini 4 Neon / 2026-11-20 (#133) -->
<!--
  文書全体の設定（`DocumentSettings`。05 §2）を編集する共通フォーム。
  書式設定のダイアログ（F-02）と設定画面の「ドキュメント設定」（F-12）の両方で同じ部品を使う。
-->
<script setup lang="ts">
import {
  BUNDLED_CJK_FONTS,
  BUNDLED_LATIN_FONTS,
  COMMON_PAPER_SIZES,
  DOCUMENT_LANGS,
  HEADING_NUMBERING_PRESETS,
  MATH_TRAILING_PUNCTUATION_OPTIONS,
  isSameDocumentSettings,
  isValidColumns,
  isValidDocumentSettings,
  isValidFirstLineIndent,
  isValidHeadingNumbering,
  isValidLang,
  isValidLeading,
  isValidMargin,
  isValidPaper,
  isValidTextSize,
  isValidTrailingPunctuation,
  joinTextFonts,
  splitTextFonts,
} from '@tepst/app-core'
import { TepstButton, TepstSelect, TepstSwitch, TepstTextField } from '@tepst/ui'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { useAppApi, useAppState } from '../bindings/app-api'

import type { DocumentSettings, PageOrientation } from '@tepst/app-core'
import type { TepstSelectOption } from '@tepst/ui'

const props = withDefaults(defineProps<{ readonly hideActions?: boolean; readonly isDefault?: boolean }>(), {
  hideActions: false,
  isDefault: false,
})

const emit = defineEmits<{ applied: [] }>()

const app = useAppApi()
const state = useAppState()
const { t } = useI18n()

const latinFont = ref('')
const cjkFont = ref('')
const textSize = ref('')
const textLeading = ref('')
const textLang = ref('')
const textJustify = ref(true)
const hasFirstLineIndent = ref(false)
const firstLineIndent = ref('')
const paper = ref('')
const orientation = ref<PageOrientation>('portrait')
const columnsText = ref('1')
const marginTop = ref('')
const marginBottom = ref('')
const marginLeft = ref('')
const marginRight = ref('')
const headingNumbering = ref('')
const trailingPunctuation = ref<string[]>([])

const settings = computed(() =>
  props.isDefault ? state.value.settings.defaultDocumentSettings : state.value.documentSettings,
)
const initialFonts = computed(() => splitTextFonts(settings.value.text.font))

const syncFromSettings = (settings: DocumentSettings): void => {
  const { latin, cjk } = splitTextFonts(settings.text.font)
  latinFont.value = latin
  cjkFont.value = cjk
  textSize.value = settings.text.size
  textLeading.value = settings.text.leading
  textLang.value = settings.text.lang
  textJustify.value = settings.text.justify
  hasFirstLineIndent.value = settings.text.firstLineIndent !== undefined
  firstLineIndent.value = settings.text.firstLineIndent ?? ''
  paper.value = settings.page.paper
  orientation.value = settings.page.orientation
  columnsText.value = String(settings.page.columns)
  marginTop.value = settings.page.margin.top
  marginBottom.value = settings.page.margin.bottom
  marginLeft.value = settings.page.margin.left
  marginRight.value = settings.page.margin.right
  headingNumbering.value = settings.heading.numbering ?? ''
  trailingPunctuation.value = [...settings.math.trailingPunctuation]
}

watch(settings, syncFromSettings, { immediate: true })

const withCurrentOption = (options: readonly TepstSelectOption[], current: string): TepstSelectOption[] =>
  current !== '' && !options.some((option) => option.value === current)
    ? [...options, { value: current, label: current }]
    : [...options]

const latinFontOptions = computed(() =>
  withCurrentOption(
    BUNDLED_LATIN_FONTS.map((font) => ({ value: font, label: font })),
    latinFont.value,
  ),
)

const cjkFontOptions = computed(() => {
  const base: TepstSelectOption[] = BUNDLED_CJK_FONTS.map((font) => ({ value: font, label: font }))
  const withNone: TepstSelectOption[] =
    initialFonts.value.cjk === '' ? [{ value: '', label: t('documentSettings.cjkFontNone') }, ...base] : base
  return withCurrentOption(withNone, cjkFont.value)
})

const paperOptions = computed(() =>
  withCurrentOption(
    COMMON_PAPER_SIZES.map((name) => ({ value: name, label: t(`documentSettings.paperNames.${name}`) })),
    paper.value,
  ),
)

const orientationOptions = computed<TepstSelectOption[]>(() => [
  { value: 'portrait', label: t('documentSettings.orientations.portrait') },
  { value: 'landscape', label: t('documentSettings.orientations.landscape') },
])

const langOptions = computed(() =>
  withCurrentOption(
    DOCUMENT_LANGS.map((code) => ({ value: code, label: t(`documentSettings.langs.${code}`) })),
    textLang.value,
  ),
)

const headingNumberingOptions = computed(() =>
  withCurrentOption(
    HEADING_NUMBERING_PRESETS.map((preset) => ({
      value: preset,
      label: preset === '' ? t('documentSettings.headingNumberingNone') : preset,
    })),
    headingNumbering.value,
  ),
)

const INTEGER_TEXT_RE = /^\d+$/

const parsedColumns = computed(() => {
  const trimmed = columnsText.value.trim()
  return INTEGER_TEXT_RE.test(trimmed) ? Number(trimmed) : Number.NaN
})

const sizeError = computed(() =>
  isValidTextSize(textSize.value.trim()) ? undefined : t('documentSettings.errors.size'),
)
const leadingError = computed(() =>
  isValidLeading(textLeading.value.trim()) ? undefined : t('documentSettings.errors.leading'),
)
const marginTopError = computed(() =>
  isValidMargin(marginTop.value.trim()) ? undefined : t('documentSettings.errors.margin'),
)
const marginBottomError = computed(() =>
  isValidMargin(marginBottom.value.trim()) ? undefined : t('documentSettings.errors.margin'),
)
const marginLeftError = computed(() =>
  isValidMargin(marginLeft.value.trim()) ? undefined : t('documentSettings.errors.margin'),
)
const marginRightError = computed(() =>
  isValidMargin(marginRight.value.trim()) ? undefined : t('documentSettings.errors.margin'),
)
const columnsError = computed(() =>
  isValidColumns(parsedColumns.value) ? undefined : t('documentSettings.errors.columns'),
)
const paperError = computed(() => (isValidPaper(paper.value) ? undefined : t('documentSettings.errors.paper')))
const langError = computed(() => (isValidLang(textLang.value) ? undefined : t('documentSettings.errors.lang')))
const firstLineIndentError = computed(() =>
  !hasFirstLineIndent.value || isValidFirstLineIndent(firstLineIndent.value.trim())
    ? undefined
    : t('documentSettings.errors.firstLineIndent'),
)
const trailingPunctuationError = computed(() =>
  isValidTrailingPunctuation(trailingPunctuation.value) ? undefined : t('documentSettings.errors.trailingPunctuation'),
)

const PUNCTUATION_KEYS: Readonly<Record<(typeof MATH_TRAILING_PUNCTUATION_OPTIONS)[number], string>> = {
  ',': 'comma',
  '.': 'period',
  ';': 'semicolon',
  ':': 'colon',
  '，': 'fullwidthComma',
  '．': 'fullwidthPeriod',
  '、': 'ideographicComma',
  '。': 'ideographicPeriod',
}

const toggleTrailingPunctuation = (
  ch: (typeof MATH_TRAILING_PUNCTUATION_OPTIONS)[number],
  isEnabled: boolean,
): void => {
  const selected = new Set(trailingPunctuation.value)
  if (isEnabled) {
    selected.add(ch)
  } else {
    selected.delete(ch)
  }
  trailingPunctuation.value = MATH_TRAILING_PUNCTUATION_OPTIONS.filter((candidate) => selected.has(candidate))
}

const handleFirstLineIndentToggle = (isEnabled: boolean): void => {
  hasFirstLineIndent.value = isEnabled
  if (isEnabled && firstLineIndent.value.trim() === '') {
    firstLineIndent.value = '1em'
  }
}

// 選択欄の値はそのまま保持し、前後に空白のある既存の見出し番号（`"1.1 "` など）を書き換えない
const normalizedNumbering = computed(() => (headingNumbering.value === '' ? undefined : headingNumbering.value))
const headingNumberingError = computed(() =>
  isValidHeadingNumbering(normalizedNumbering.value) ? undefined : t('documentSettings.errors.headingNumbering'),
)

const draftSettings = computed<DocumentSettings>(() => {
  const current = settings.value
  // フォント欄を触っていないときは元の配列をそのまま保ち、既存文書の並びや 3 要素以上の指定を壊さない
  const isFontUnchanged = latinFont.value === initialFonts.value.latin && cjkFont.value === initialFonts.value.cjk
  return {
    page: {
      paper: paper.value,
      orientation: orientation.value,
      margin: {
        top: marginTop.value.trim(),
        bottom: marginBottom.value.trim(),
        left: marginLeft.value.trim(),
        right: marginRight.value.trim(),
      },
      columns: isValidColumns(parsedColumns.value) ? parsedColumns.value : current.page.columns,
    },
    text: {
      font: isFontUnchanged ? [...current.text.font] : joinTextFonts(latinFont.value, cjkFont.value),
      size: textSize.value.trim(),
      lang: textLang.value,
      leading: textLeading.value.trim(),
      justify: textJustify.value,
      ...(hasFirstLineIndent.value ? { firstLineIndent: firstLineIndent.value.trim() } : {}),
    },
    heading: normalizedNumbering.value === undefined ? {} : { numbering: normalizedNumbering.value },
    math: { trailingPunctuation: [...trailingPunctuation.value] },
    template: current.template,
    plugins: [...current.plugins],
  }
})

const isValid = computed(
  () =>
    sizeError.value === undefined &&
    leadingError.value === undefined &&
    firstLineIndentError.value === undefined &&
    trailingPunctuationError.value === undefined &&
    marginTopError.value === undefined &&
    marginBottomError.value === undefined &&
    marginLeftError.value === undefined &&
    marginRightError.value === undefined &&
    columnsError.value === undefined &&
    isValidDocumentSettings(draftSettings.value),
)

const isDirty = computed(() => !isSameDocumentSettings(settings.value, draftSettings.value))

const canSubmit = computed(() => isValid.value && isDirty.value)

const handleOrientationUpdate = (value: string): void => {
  if (value === 'portrait' || value === 'landscape') {
    orientation.value = value
  }
}

const handleSubmit = async (): Promise<void> => {
  if (!canSubmit.value) {
    return
  }
  const target = draftSettings.value
  if (props.isDefault) {
    await app.run('view.updatePreferences', { defaultDocumentSettings: target })
  } else {
    await app.run('format.updateDocumentSettings', target)
  }
  // 変換中や検証失敗で反映されなかった場合は applied を出さない
  if (isSameDocumentSettings(settings.value, target)) {
    emit('applied')
  }
}

defineExpose({ canSubmit, submit: handleSubmit })
</script>

<template>
  <form class="document-settings-form" @submit.prevent="handleSubmit">
    <section class="document-settings-form__section">
      <h3 class="document-settings-form__heading">{{ t('documentSettings.sections.text') }}</h3>
      <div class="document-settings-form__grid">
        <TepstSelect v-model="latinFont" :label="t('documentSettings.latinFont')" :options="latinFontOptions" />
        <TepstSelect v-model="cjkFont" :label="t('documentSettings.cjkFont')" :options="cjkFontOptions" />
        <TepstTextField
          v-model="textSize"
          :label="t('documentSettings.size')"
          :error="sizeError"
          @submit="handleSubmit"
        />
        <TepstTextField
          v-model="textLeading"
          :label="t('documentSettings.leading')"
          :error="leadingError"
          @submit="handleSubmit"
        />
        <TepstSelect v-model="textLang" :label="t('documentSettings.lang')" :options="langOptions" :error="langError" />
        <div class="document-settings-form__switch">
          <TepstSwitch v-model="textJustify" :label="t('documentSettings.justify')" />
        </div>
        <div class="document-settings-form__switch">
          <TepstSwitch
            :model-value="hasFirstLineIndent"
            :label="t('documentSettings.firstLineIndent')"
            @update:model-value="handleFirstLineIndentToggle"
          />
        </div>
        <TepstTextField
          v-if="hasFirstLineIndent"
          v-model="firstLineIndent"
          :label="t('documentSettings.firstLineIndentAmount')"
          :error="firstLineIndentError"
          @submit="handleSubmit"
        />
      </div>
    </section>

    <section class="document-settings-form__section">
      <h3 class="document-settings-form__heading">{{ t('documentSettings.sections.page') }}</h3>
      <div class="document-settings-form__grid">
        <TepstSelect v-model="paper" :label="t('documentSettings.paper')" :options="paperOptions" :error="paperError" />
        <TepstSelect
          :model-value="orientation"
          :label="t('documentSettings.orientation')"
          :options="orientationOptions"
          @update:model-value="handleOrientationUpdate"
        />
        <TepstTextField
          v-model="columnsText"
          :label="t('documentSettings.columns')"
          type="number"
          :error="columnsError"
          @submit="handleSubmit"
        />
        <TepstSelect
          v-model="headingNumbering"
          :label="t('documentSettings.headingNumbering')"
          :options="headingNumberingOptions"
          :error="headingNumberingError"
        />
      </div>
    </section>

    <section class="document-settings-form__section">
      <h3 class="document-settings-form__heading">{{ t('documentSettings.sections.margin') }}</h3>
      <div class="document-settings-form__grid">
        <TepstTextField
          v-model="marginTop"
          :label="t('documentSettings.marginTop')"
          :error="marginTopError"
          @submit="handleSubmit"
        />
        <TepstTextField
          v-model="marginBottom"
          :label="t('documentSettings.marginBottom')"
          :error="marginBottomError"
          @submit="handleSubmit"
        />
        <TepstTextField
          v-model="marginLeft"
          :label="t('documentSettings.marginLeft')"
          :error="marginLeftError"
          @submit="handleSubmit"
        />
        <TepstTextField
          v-model="marginRight"
          :label="t('documentSettings.marginRight')"
          :error="marginRightError"
          @submit="handleSubmit"
        />
      </div>
    </section>

    <section class="document-settings-form__section">
      <h3 class="document-settings-form__heading">{{ t('documentSettings.sections.math') }}</h3>
      <fieldset class="document-settings-form__fieldset">
        <legend class="document-settings-form__legend">{{ t('documentSettings.trailingPunctuation') }}</legend>
        <div class="document-settings-form__grid">
          <div v-for="ch in MATH_TRAILING_PUNCTUATION_OPTIONS" :key="ch" class="document-settings-form__switch">
            <TepstSwitch
              :model-value="trailingPunctuation.includes(ch)"
              :label="t(`documentSettings.punctuationNames.${PUNCTUATION_KEYS[ch]}`)"
              @update:model-value="toggleTrailingPunctuation(ch, $event)"
            />
          </div>
        </div>
        <p v-if="trailingPunctuationError !== undefined" class="document-settings-form__error" role="alert">
          {{ trailingPunctuationError }}
        </p>
      </fieldset>
    </section>

    <div v-if="!props.hideActions" class="document-settings-form__actions">
      <slot name="actions" :can-submit="canSubmit" :submit="handleSubmit">
        <TepstButton
          :icon="{
            name: 'check',
            label: t(props.isDefault ? 'settings.saveDocumentDefaults' : 'documentSettings.apply'),
          }"
          :disabled="!canSubmit"
          @click="handleSubmit"
        />
      </slot>
    </div>
  </form>
</template>

<style scoped>
.document-settings-form {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.document-settings-form__section {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
}

.document-settings-form__heading {
  margin: 0;
  font-size: var(--tepst-sys-typescale-title-small-size);
  font-weight: var(--tepst-sys-typescale-title-small-weight);
  line-height: var(--tepst-sys-typescale-title-small-line-height);
  color: var(--tepst-sys-color-on-surface-variant);
}

.document-settings-form__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.75rem;
  align-items: end;
}

.document-settings-form__switch {
  display: flex;
  align-items: center;
  min-height: 2.75rem;
}

.document-settings-form__fieldset {
  margin: 0;
  padding: 0;
  border: 0;
}

.document-settings-form__legend {
  margin-bottom: 0.25rem;
  font-size: var(--tepst-sys-typescale-body-medium-size);
  line-height: var(--tepst-sys-typescale-body-medium-line-height);
  color: var(--tepst-sys-color-on-surface-variant);
}

.document-settings-form__error {
  margin: 0.25rem 0 0;
  font-size: var(--tepst-sys-typescale-body-small-size);
  line-height: var(--tepst-sys-typescale-body-small-line-height);
  color: var(--tepst-sys-color-error);
}

.document-settings-form__actions {
  display: flex;
  gap: 0.5rem;
  justify-content: flex-end;
}
</style>
