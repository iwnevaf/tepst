<!-- 初版: Claude Code / Opus 5.5 / 2026-11-24 (#319) -->
<!--
  画面内のメニューバー（04 §5.6）。WAI-ARIA APG の Menubar パターンに沿って
  トップレベルのメニュー項目を横に並べ、キーボードとポインターの両方で操作できるようにする。
  OS のメニューバーへの反映は #138 で行う。Vuetify の props は外に出さない（ADR-0007）。
-->
<script setup lang="ts">
import { onBeforeUnmount, onMounted, provide, ref, useId, useTemplateRef, watch } from 'vue'
import { useRtl } from 'vuetify'
import { VBtn } from 'vuetify/components/VBtn'

import { MENUBAR_CONTROLLER_KEY, focusMenuEntry, isMenuImeEvent } from './menu-navigation'
import TepstMenuList from './TepstMenuList.vue'
import TepstMenuPopup from './TepstMenuPopup.vue'

import type { TepstMenuBarEmits, TepstMenuBarProps } from './tepst-menu-bar'

defineOptions({ inheritAttrs: false })

const props = defineProps<TepstMenuBarProps>()
const emit = defineEmits<TepstMenuBarEmits>()
const baseId = useId()
const menubar = useTemplateRef<HTMLElement>('menubar')
const { isRtl } = useRtl()

const activeIndex = ref(0)
const openIndex = ref<number | null>(null)
const openFocusMode = ref<'menu' | 'first' | 'last'>('menu')

interface PopupRef {
  readonly focusEntry: (target: 'menu' | 'first' | 'last') => void
}
const isPopupRef = (value: unknown): value is PopupRef =>
  value !== null && typeof value === 'object' && 'focusEntry' in value && typeof value.focusEntry === 'function'

const popupRefs = new Map<number, PopupRef>()
const setPopupRef = (index: number, el: unknown): void => {
  if (isPopupRef(el)) {
    popupRefs.set(index, el)
  } else {
    popupRefs.delete(index)
  }
}

const topButtonEl = (index: number): HTMLElement | null =>
  menubar.value?.ownerDocument.getElementById(`${baseId}-${String(index)}`) ?? null

const setOpenIndex = (next: number | null, focusMode: 'menu' | 'first' | 'last' = 'menu'): void => {
  const prev = openIndex.value
  if (prev === next) {
    if (next !== null) {
      openFocusMode.value = focusMode
      popupRefs.get(next)?.focusEntry(focusMode)
    }
    return
  }
  openFocusMode.value = focusMode
  openIndex.value = next
  // 切替時は新メニューの開通知を先に出し、画面側の「開いているメニュー」を一瞬も空にしない。
  if (next !== null) {
    activeIndex.value = next
    emit('openChange', next, true)
  }
  if (prev !== null) {
    emit('openChange', prev, false)
  }
}

const handlePopupOpenChange = (index: number, isOpen: boolean): void => {
  if (!isOpen && openIndex.value === index) setOpenIndex(null)
}

const moveTopMenu = (step: -1 | 1): void => {
  const count = props.menus.length
  if (count === 0) return
  const base = openIndex.value ?? activeIndex.value
  const next = (base + step + count) % count
  activeIndex.value = next
  // 旧オーバーレイが閉じたときに旧ボタンへフォーカスを戻さないよう、先に次のボタンへ移す。
  topButtonEl(next)?.focus({ preventScroll: true })
  setOpenIndex(next, 'first')
}

const closeByEscape = (): void => {
  const current = openIndex.value ?? activeIndex.value
  setOpenIndex(null)
  topButtonEl(current)?.focus({ preventScroll: true })
}

const closeByTab = (): void => {
  const current = openIndex.value ?? activeIndex.value
  // ブラウザの既定 Tab 移動がトップレベルボタンを起点にメニューバーの前後へ進むように、先にボタンへ戻す。
  topButtonEl(current)?.focus({ preventScroll: true })
  setOpenIndex(null)
}

const closeBySelect = (): void => {
  setOpenIndex(null)
}

provide(MENUBAR_CONTROLLER_KEY, { moveTopMenu, closeByEscape, closeByTab, closeBySelect })

const handleTopClick = (index: number, event: MouseEvent): void => {
  event.stopPropagation()
  if (openIndex.value === index) {
    setOpenIndex(null)
    return
  }
  topButtonEl(index)?.focus({ preventScroll: true })
  setOpenIndex(index, 'menu')
}

const handleTopMouseEnter = (index: number): void => {
  if (openIndex.value === null || openIndex.value === index) return
  topButtonEl(index)?.focus({ preventScroll: true })
  setOpenIndex(index, 'menu')
}

const handleTopKeydown = (index: number, event: KeyboardEvent): void => {
  if (isMenuImeEvent(event)) {
    if (event.key === 'Escape' && openIndex.value !== null) event.stopPropagation()
    return
  }
  const count = props.menus.length
  if (count === 0) return

  const moveTo = (next: number): void => {
    activeIndex.value = next
    topButtonEl(next)?.focus({ preventScroll: true })
    if (openIndex.value !== null) setOpenIndex(next, 'first')
  }

  switch (event.key) {
    case 'ArrowRight':
    case 'ArrowLeft': {
      event.preventDefault()
      const step = (event.key === 'ArrowRight') !== isRtl.value ? 1 : -1
      moveTo((index + step + count) % count)
      break
    }
    case 'Home':
      event.preventDefault()
      moveTo(0)
      break
    case 'End':
      event.preventDefault()
      moveTo(count - 1)
      break
    case 'ArrowDown':
    case 'Enter':
    case ' ':
      event.preventDefault()
      setOpenIndex(index, 'first')
      break
    case 'ArrowUp':
      event.preventDefault()
      setOpenIndex(index, 'last')
      break
    case 'Escape':
      if (openIndex.value !== null) {
        event.preventDefault()
        event.stopPropagation()
        setOpenIndex(null)
        topButtonEl(index)?.focus({ preventScroll: true })
      }
      break
    case 'Tab':
      if (openIndex.value !== null) {
        topButtonEl(index)?.focus({ preventScroll: true })
        setOpenIndex(null)
      }
      break
  }
}

const handlePopupKeydownCapture = (event: KeyboardEvent): void => {
  if (isMenuImeEvent(event)) {
    if (event.key === 'Escape') event.stopPropagation()
    return
  }
  const target = event.target instanceof Element ? event.target : null
  if (target?.closest('[role="menu"]') !== null) return
  const content = event.currentTarget instanceof Element ? event.currentTarget : null
  const listEl = content?.querySelector<HTMLElement>('[role="menu"]') ?? null
  switch (event.key) {
    case 'ArrowDown':
    case 'Home':
      event.preventDefault()
      event.stopPropagation()
      if (listEl !== null) focusMenuEntry(listEl, 'first')
      break
    case 'ArrowUp':
    case 'End':
      event.preventDefault()
      event.stopPropagation()
      if (listEl !== null) focusMenuEntry(listEl, 'last')
      break
    case 'ArrowRight':
      event.preventDefault()
      event.stopPropagation()
      moveTopMenu(isRtl.value ? -1 : 1)
      break
    case 'ArrowLeft':
      event.preventDefault()
      event.stopPropagation()
      moveTopMenu(isRtl.value ? 1 : -1)
      break
    case 'Escape':
      event.preventDefault()
      event.stopPropagation()
      closeByEscape()
      break
    case 'Tab':
      event.stopPropagation()
      closeByTab()
      break
  }
}

watch(
  () => props.menus.length,
  (length) => {
    if (length === 0) {
      activeIndex.value = 0
      setOpenIndex(null)
      return
    }
    if (activeIndex.value >= length) activeIndex.value = length - 1
    if (openIndex.value !== null && openIndex.value >= length) setOpenIndex(null)
  },
)

const handleMenubarClick = (event: MouseEvent): void => {
  const bar = menubar.value
  if (bar === null || !(event.target instanceof Element)) return
  const item = event.target.closest<HTMLElement>('[role="menuitem"]')
  if (item === null || item.parentElement !== bar) return
  const rawIndex = item.dataset.topIndex
  if (rawIndex === undefined) return
  handleTopClick(Number(rawIndex), event)
}

onMounted(() => {
  menubar.value?.addEventListener('click', handleMenubarClick)
})

onBeforeUnmount(() => {
  menubar.value?.removeEventListener('click', handleMenubarClick)
  if (openIndex.value !== null) emit('openChange', openIndex.value, false)
})
</script>

<template>
  <div ref="menubar" class="tepst-menu-bar" role="menubar" aria-orientation="horizontal" :aria-label="props.label">
    <template v-for="(menu, index) in props.menus" :key="index">
      <VBtn
        :id="`${baseId}-${index}`"
        :data-top-index="index"
        variant="text"
        color="primary"
        role="menuitem"
        aria-haspopup="menu"
        :aria-expanded="String(openIndex === index)"
        :tabindex="activeIndex === index ? 0 : -1"
        @mouseenter="handleTopMouseEnter(index)"
        @focus="activeIndex = index"
        @keydown="handleTopKeydown(index, $event)"
      >
        {{ menu.label }}
      </VBtn>
      <TepstMenuPopup
        :ref="(el) => setPopupRef(index, el)"
        :activator="`#${baseId}-${index}`"
        :open="openIndex === index"
        :open-on-click="false"
        :open-on-arrow="false"
        :close-on-content-click="false"
        :focus-on-open="openIndex === index ? openFocusMode : 'none'"
        :on-content-keydown-capture="handlePopupKeydownCapture"
        @open-change="handlePopupOpenChange(index, $event)"
      >
        <TepstMenuList :label="menu.label" :items="menu.items" @select="emit('select', $event)" />
      </TepstMenuPopup>
    </template>
  </div>
</template>

<style scoped>
.tepst-menu-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 0.125rem;
  padding-inline: 0.5rem;
}
</style>
