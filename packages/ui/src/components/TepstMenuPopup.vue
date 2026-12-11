<!-- 初版: Codex / GPT-6.2 Sol / 2026-11-26 (#326) -->
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { VMenu } from 'vuetify/components/VMenu'

import { focusMenuEntry, isMenuImeEvent } from './menu-navigation'

import type { MenuFocusTarget } from './menu-navigation'

const props = withDefaults(
  defineProps<{
    readonly activator: string
    readonly disabled?: boolean
    readonly open?: boolean | undefined
    readonly openOnClick?: boolean
    readonly openOnArrow?: boolean
    readonly closeOnContentClick?: boolean
    readonly focusOnOpen?: MenuFocusTarget
    readonly onContentKeydownCapture?: ((event: KeyboardEvent) => void) | undefined
  }>(),
  {
    disabled: false,
    open: undefined,
    openOnClick: true,
    openOnArrow: true,
    closeOnContentClick: true,
    focusOnOpen: 'content',
    onContentKeydownCapture: undefined,
  },
)
const emit = defineEmits<{ openChange: [open: boolean] }>()
const menu = useTemplateRef<InstanceType<typeof VMenu>>('menu')
const uncontrolledOpen = ref(false)
const isOpen = computed(() => props.open ?? uncontrolledOpen.value)
let openingFocus: Element | null | undefined

const updateOpen = (isNextOpen: boolean): void => {
  if (props.open === undefined) uncontrolledOpen.value = isNextOpen
  openingFocus = isNextOpen ? menu.value?.activatorEl?.ownerDocument.activeElement : undefined
  emit('openChange', isNextOpen)
}

watch(
  () => props.open,
  (isNextOpen, isPrevOpen) => {
    if (isNextOpen === true && isPrevOpen !== true) {
      openingFocus = menu.value?.activatorEl?.ownerDocument.activeElement
    } else if (isNextOpen !== true) {
      openingFocus = undefined
    }
  },
)

const focusMenu = (attempt = 0): void => {
  if (!isOpen.value || props.focusOnOpen === 'none') return
  const content = menu.value?.contentEl
  if (content === undefined || content.inert || content.style.display === 'none') {
    if (attempt < 10) {
      globalThis.requestAnimationFrame(() => {
        focusMenu(attempt + 1)
      })
    }
    return
  }
  const active = content.ownerDocument.activeElement
  // メニューの表示が終わるまで待つ。矢印キーで先に移動した場合や次のポップアップに移った場合は触らない。
  if (content.contains(active)) return
  if (openingFocus !== undefined && active !== openingFocus && active !== content.ownerDocument.body) return
  if (props.focusOnOpen === 'content') {
    content.focus({ preventScroll: true })
  } else {
    const listEl = content.querySelector<HTMLElement>('[role="menu"]')
    if (listEl !== null) {
      focusMenuEntry(listEl, props.focusOnOpen)
    } else {
      content.focus({ preventScroll: true })
    }
  }
  if (!content.contains(content.ownerDocument.activeElement) && attempt < 10) {
    globalThis.requestAnimationFrame(() => {
      focusMenu(attempt + 1)
    })
  }
}

watch(
  () => props.open,
  (isNextOpen, isPrevOpen) => {
    if (isNextOpen === true && isPrevOpen !== true) focusMenu()
  },
  { flush: 'post' },
)

const handleContentKeydownCapture = (event: KeyboardEvent): void => {
  if (props.onContentKeydownCapture !== undefined) {
    props.onContentKeydownCapture(event)
    return
  }
  if (props.open === undefined && event.key === 'Tab' && !isMenuImeEvent(event)) {
    const activator = menu.value?.activatorEl
    if (activator instanceof HTMLElement) activator.focus({ preventScroll: true })
    uncontrolledOpen.value = false
    emit('openChange', false)
    event.stopPropagation()
  }
}

const contentProps = computed(() => ({
  tabindex: -1,
  onKeydownCapture: handleContentKeydownCapture,
}))

const focusEntry = (target: 'menu' | 'first' | 'last'): void => {
  const content = menu.value?.contentEl
  if (!isOpen.value || content === undefined || content.inert || content.style.display === 'none') {
    focusMenu()
    return
  }
  if (target === 'menu') {
    content.focus({ preventScroll: true })
    return
  }
  const listEl = content.querySelector<HTMLElement>('[role="menu"]')
  if (listEl !== null) {
    focusMenuEntry(listEl, target)
  } else {
    content.focus({ preventScroll: true })
  }
}

defineExpose({ focusEntry })

onBeforeUnmount(() => {
  if (props.open === undefined && uncontrolledOpen.value) {
    uncontrolledOpen.value = false
    emit('openChange', false)
  }
})
</script>

<template>
  <VMenu
    ref="menu"
    :model-value="isOpen"
    :activator="props.activator"
    :disabled="props.disabled"
    :open-on-click="props.openOnClick"
    :open-on-arrow="props.openOnArrow"
    :close-on-content-click="props.closeOnContentClick"
    :content-props="contentProps"
    location="bottom start"
    @update:model-value="updateOpen"
    @after-enter="focusMenu"
  >
    <slot />
  </VMenu>
</template>
