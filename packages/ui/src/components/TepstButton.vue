<!-- 初版: Claude Code / claude-opus-5-5 / 2026-10-30 (#24) -->
<!--
  ボタン（MD3 の Common buttons）。
  props は Tepst で必要な分だけを自前で定義し、Vuetify の VBtn の props は外に出さない（ADR-0007）。
  中身を別の部品ライブラリに替えるときも、この props は変えない。
-->
<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'
import { VBtn } from 'vuetify/components/VBtn'
import { VIcon } from 'vuetify/components/VIcon'
import { VTooltip } from 'vuetify/components/VTooltip'

import { BUTTON_ICONS } from './button-icons'

import type { TepstButtonEmits, TepstButtonProps, TepstButtonSlots, TepstButtonVariant } from './tepst-button'

// 部品ライブラリの props や属性（color・size など）が素通りしないように、属性を引き継がない
defineOptions({ inheritAttrs: false })

const props = withDefaults(defineProps<TepstButtonProps>(), { variant: 'filled', disabled: false, pressed: undefined })

const emit = defineEmits<TepstButtonEmits>()

defineSlots<TepstButtonSlots>()

/** MD3 の種類 → VBtn の variant と色（色の名前はトークンから作った Vuetify の色。vuetify-theme.ts） */
const VUETIFY_BUTTONS = {
  filled: { variant: 'flat', color: 'primary' },
  tonal: { variant: 'flat', color: 'secondary-container' },
  outlined: { variant: 'outlined', color: 'primary' },
  text: { variant: 'text', color: 'primary' },
} as const satisfies Record<TepstButtonVariant, { variant: string; color: string }>

const appearance = computed(() => {
  const shouldFill = props.pressed === true && (!props.toolbar || !props.disabled)
  const buttonStyle = VUETIFY_BUTTONS[shouldFill ? 'filled' : props.variant]
  if (!props.toolbar) return buttonStyle
  const layout = { size: 'small', rounded: 'sm' }
  return shouldFill ? { ...layout, ...buttonStyle } : { ...layout, variant: buttonStyle.variant }
})

const icon = computed(() => (props.icon === undefined ? undefined : BUTTON_ICONS[props.icon.name]))
const tooltip = computed(() => props.tooltip ?? props.icon?.label)
const button = useTemplateRef<InstanceType<typeof VBtn>>('button')
const tooltipTarget = computed(() => {
  const element: unknown = button.value?.$el
  // ネイティブのモーダル内では、ツールチップもダイアログの最上位レイヤーに置く。
  return element instanceof HTMLElement ? (element.closest('dialog') ?? false) : false
})

const handleClick = (): void => {
  emit('click')
}
</script>

<template>
  <VBtn
    :id="props.id"
    ref="button"
    :class="{
      'tepst-button--toolbar': props.toolbar,
      'tepst-button--icon': props.icon !== undefined,
      'tepst-button--inline': props.inline,
    }"
    v-bind="appearance"
    :disabled="props.disabled"
    :icon="icon !== undefined"
    :aria-label="props.icon?.label"
    :aria-describedby="props.describedBy"
    :aria-pressed="props.pressed"
    @click="handleClick"
  >
    <VIcon v-if="icon !== undefined" :icon="icon" :size="props.toolbar ? '1.5rem' : 'default'" aria-hidden="true" />
    <slot v-else />
    <VTooltip
      v-if="tooltip !== undefined"
      activator="parent"
      :attach="tooltipTarget"
      :location="props.toolbar ? 'bottom' : 'top'"
      :text="tooltip"
      :eager="false"
      open-on-focus
    />
  </VBtn>
</template>

<style scoped>
.tepst-button--toolbar {
  color: var(--tepst-sys-color-on-surface);
  text-transform: none;
  letter-spacing: var(--tepst-sys-typescale-label-large-tracking);
}

.tepst-button--toolbar[aria-pressed='true']:enabled {
  color: var(--tepst-sys-color-on-primary);
}

.tepst-button--icon {
  min-inline-size: 2.5rem;
  min-block-size: 2.5rem;
}

.tepst-button--toolbar.tepst-button--icon {
  flex: none;
  inline-size: 2.25rem;
  block-size: 2.25rem;
  min-inline-size: 2.25rem;
  min-block-size: 2.25rem;
}

.tepst-button--icon:disabled {
  pointer-events: auto;
}

@media (pointer: coarse) {
  .tepst-button--icon,
  .tepst-button--toolbar.tepst-button--icon {
    min-inline-size: 3rem;
    min-block-size: 3rem;
  }
}

.tepst-button--inline {
  min-inline-size: 0;
  block-size: auto;
  min-block-size: 0;
  padding: 0;
  font: inherit;
  letter-spacing: inherit;
  vertical-align: baseline;
  text-decoration: underline;
  text-transform: none;
  user-select: none;
}
</style>
