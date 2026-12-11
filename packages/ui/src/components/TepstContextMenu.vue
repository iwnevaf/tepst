<!-- 初版: Codex / 不明 / 2026-11-27 (#305) -->
<script setup lang="ts">
import { computed, useTemplateRef, watch } from 'vue'
import { VMenu } from 'vuetify/components/VMenu'

import TepstMenuList from './TepstMenuList.vue'

import type { TepstContextMenuEmits, TepstContextMenuProps } from './tepst-context-menu'

const props = defineProps<TepstContextMenuProps>()
const emit = defineEmits<TepstContextMenuEmits>()
const menu = useTemplateRef<InstanceType<typeof VMenu>>('menu')
const target = computed<[number, number] | undefined>(() => (props.position === null ? undefined : [...props.position]))

const focusableItems = (): HTMLElement[] => {
  const content = menu.value?.contentEl
  return [...(content?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])') ?? [])]
}

const focusFirstItem = (): void => {
  if (props.position === null) return
  const items = focusableItems()
  if (!items.some((item) => item === item.ownerDocument.activeElement)) {
    const fallback = menu.value?.contentEl?.querySelector<HTMLElement>('[role="menu"]')
    const first = items[0] ?? fallback
    first?.focus({ preventScroll: true })
  }
}

watch(() => props.position, focusFirstItem, { flush: 'post' })

const closeFromOutside = (event: MouseEvent): void => {
  // 本文が次のメニューを開いた右クリックでは、古いメニューへの外側クリック通知が遅れて届く。
  if (event.type === 'contextmenu' && event.defaultPrevented) return
  emit('close')
}

const handleKeys = (event: KeyboardEvent): void => {
  const { key } = event
  if (key === 'Tab') {
    // 閉じたあと、本文の選択にフォーカスを戻す。
    event.preventDefault()
    event.stopPropagation()
    emit('close')
    return
  }
  if (key !== 'ArrowUp' && key !== 'ArrowDown' && key !== 'Home' && key !== 'End') return

  event.preventDefault()
  event.stopPropagation()
  const items = focusableItems()
  if (items.length === 0) return
  const index = items.findIndex((item) => item === event.target)
  let targetIndex = 0
  switch (key) {
    case 'ArrowUp':
      targetIndex = index <= 0 ? items.length - 1 : index - 1
      break
    case 'ArrowDown':
      targetIndex = (index + 1) % items.length
      break
    case 'End':
      targetIndex = items.length - 1
      break
  }
  items[targetIndex]?.focus()
}
</script>

<template>
  <VMenu
    ref="menu"
    :model-value="props.position !== null"
    :target="target"
    context-menu
    persistent
    no-click-animation
    :close-on-back="false"
    :close-on-content-click="false"
    :content-props="{ onKeydownCapture: handleKeys }"
    location="bottom start"
    scroll-strategy="none"
    transition="fade-transition"
    @click:outside="closeFromOutside"
    @after-enter="focusFirstItem"
  >
    <TepstMenuList :label="props.label" :items="props.items" tabindex="-1" @select="emit('select', $event)" />
  </VMenu>
</template>
