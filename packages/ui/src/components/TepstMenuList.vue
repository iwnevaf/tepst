<!-- 初版: Claude Code / Opus 5.5 / 2026-11-24 (#319) -->
<!--
  メニューの中身（TepstMenuBar の内部の部品。公開しない）。サブメニューは自分自身を入れ子にして出す。
  Vuetify の props は外に出さない（ADR-0007）。
-->
<script setup lang="ts">
import { inject, ref, useId, useTemplateRef, watch } from 'vue'
import { useRtl } from 'vuetify'
import { VDivider } from 'vuetify/components/VDivider'
import { VList, VListItem } from 'vuetify/components/VList'
import { VMenu } from 'vuetify/components/VMenu'

import { MENUBAR_CONTROLLER_KEY, focusMenuEntry, isMenuImeEvent, moveMenuFocus } from './menu-navigation'

import type { TepstMenuEntry } from './tepst-menu-bar'

defineOptions({ name: 'TepstMenuList' })

const props = withDefaults(
  defineProps<{ readonly label: string; readonly items: readonly TepstMenuEntry[]; readonly submenu?: boolean }>(),
  { submenu: false },
)
const emit = defineEmits<{ select: [id: string]; closeSubmenu: [] }>()
const baseId = useId()
const list = useTemplateRef<InstanceType<typeof VList>>('list')
const menubar = inject(MENUBAR_CONTROLLER_KEY, null)
const { isRtl } = useRtl()

interface SubmenuRef {
  readonly contentEl?: HTMLElement | undefined
}
const isSubmenuRef = (value: unknown): value is SubmenuRef =>
  value !== null && typeof value === 'object' && 'contentEl' in value

const submenuMenus = new Map<number, SubmenuRef>()
const setSubmenuRef = (index: number, el: unknown): void => {
  if (isSubmenuRef(el)) {
    submenuMenus.set(index, el)
  } else {
    submenuMenus.delete(index)
  }
}

const openSubmenuIndex = ref<number | null>(null)
const submenuFocusMode = ref<'menu' | 'first' | 'none'>('none')

const listElement = (): HTMLElement | null => {
  const el: unknown = list.value?.$el
  return el instanceof HTMLElement ? el : null
}

const openSubmenu = (index: number, mode: 'menu' | 'first'): void => {
  const item = props.items[index]
  if (item?.type !== 'submenu' || item.disabled === true) return
  const isAlreadyOpen = openSubmenuIndex.value === index
  submenuFocusMode.value = mode
  openSubmenuIndex.value = index
  if (isAlreadyOpen) focusOpenSubmenu(index)
}

const handleSubmenuItemClick = (index: number, item: TepstMenuEntry): void => {
  if (item.type !== 'submenu' || item.disabled === true) return
  if (openSubmenuIndex.value !== index) openSubmenu(index, 'menu')
}

const handleSubmenuModelUpdate = (index: number, isOpen: boolean): void => {
  if (isOpen) {
    if (openSubmenuIndex.value !== index) {
      submenuFocusMode.value = 'none'
      openSubmenuIndex.value = index
    }
  } else if (openSubmenuIndex.value === index) {
    openSubmenuIndex.value = null
  }
}

const focusOpenSubmenu = (index: number, attempt = 0): void => {
  if (openSubmenuIndex.value !== index || submenuFocusMode.value === 'none') return
  const content = submenuMenus.get(index)?.contentEl
  if (content === undefined || content.inert || content.style.display === 'none') {
    if (attempt < 10) {
      globalThis.requestAnimationFrame(() => {
        focusOpenSubmenu(index, attempt + 1)
      })
    }
    return
  }
  const submenuEl = content.querySelector<HTMLElement>('[role="menu"]')
  if (submenuEl === null) return
  const active = submenuEl.ownerDocument.activeElement
  if (submenuEl.contains(active)) return
  focusMenuEntry(submenuEl, submenuFocusMode.value)
  if (!submenuEl.contains(submenuEl.ownerDocument.activeElement) && attempt < 10) {
    globalThis.requestAnimationFrame(() => {
      focusOpenSubmenu(index, attempt + 1)
    })
  }
}

watch(
  openSubmenuIndex,
  (index) => {
    if (index !== null) focusOpenSubmenu(index)
  },
  { flush: 'post' },
)

const closeCurrentSubmenu = (shouldRestoreFocus: boolean): void => {
  const prev = openSubmenuIndex.value
  openSubmenuIndex.value = null
  submenuFocusMode.value = 'none'
  if (shouldRestoreFocus && prev !== null) {
    const itemEl = listElement()?.ownerDocument.getElementById(`${baseId}-${String(prev)}`)
    itemEl?.focus({ preventScroll: true })
  }
}

watch(
  () => props.items,
  (items) => {
    const index = openSubmenuIndex.value
    if (index === null) return
    const entry = items[index]
    if (entry?.type !== 'submenu' || entry.disabled === true) {
      openSubmenuIndex.value = null
      submenuFocusMode.value = 'none'
    }
  },
)

const selectItem = (id: string): void => {
  menubar?.closeBySelect()
  emit('select', id)
}

const handleLeafClick = (item: TepstMenuEntry): void => {
  if (item.type !== 'item' || item.disabled === true) return
  selectItem(item.id)
}

const handleKeydownCapture = (event: KeyboardEvent): void => {
  if (isMenuImeEvent(event)) {
    // VListItem の Enter/Space 実行や VOverlay の Escape 閉じが IME 変換中に発火しないよう止める。
    if (event.key === 'Enter' || event.key === ' ' || (event.key === 'Escape' && (menubar !== null || props.submenu))) {
      event.stopPropagation()
    }
    return
  }
  const listEl = listElement()
  if (listEl === null) return
  const target = event.target instanceof Element ? event.target : null
  const rawItem = target?.closest<HTMLElement>('[role^="menuitem"]') ?? null
  const targetItem = rawItem?.parentElement === listEl ? rawItem : null
  if (target !== listEl && targetItem === null) return

  const rawIndex = targetItem?.dataset.menuIndex
  const entryIndex = rawIndex === undefined ? -1 : Number(rawIndex)
  const entry = entryIndex >= 0 ? props.items[entryIndex] : undefined
  const openSubmenuKey = isRtl.value ? 'ArrowLeft' : 'ArrowRight'
  const closeSubmenuKey = isRtl.value ? 'ArrowRight' : 'ArrowLeft'

  if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
    if (menubar === null && !props.submenu) return
    event.preventDefault()
    event.stopPropagation()
    openSubmenuIndex.value = null
    moveMenuFocus(listEl, targetItem ?? event.target, event.key)
    return
  }

  if (event.key === 'Enter' || event.key === ' ') {
    if (menubar === null && !props.submenu) {
      if (entry === undefined || (entry.type !== 'separator' && entry.disabled === true)) {
        event.preventDefault()
        event.stopPropagation()
      }
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (entry === undefined || entry.type === 'separator' || entry.disabled === true) return
    if (entry.type === 'submenu') {
      openSubmenu(entryIndex, 'first')
    } else {
      selectItem(entry.id)
    }
    return
  }

  if (event.key === openSubmenuKey) {
    if (menubar === null && !props.submenu) return
    event.preventDefault()
    event.stopPropagation()
    if (entry?.type === 'submenu') {
      if (entry.disabled !== true) openSubmenu(entryIndex, 'first')
    } else {
      menubar?.moveTopMenu(isRtl.value ? -1 : 1)
    }
    return
  }

  if (event.key === closeSubmenuKey) {
    if (props.submenu) {
      event.preventDefault()
      event.stopPropagation()
      emit('closeSubmenu')
    } else if (menubar !== null) {
      event.preventDefault()
      event.stopPropagation()
      menubar.moveTopMenu(isRtl.value ? 1 : -1)
    }
    return
  }

  if (event.key === 'Escape') {
    if (props.submenu) {
      event.preventDefault()
      event.stopPropagation()
      emit('closeSubmenu')
    } else if (menubar !== null) {
      event.preventDefault()
      event.stopPropagation()
      menubar.closeByEscape()
    }
    return
  }

  if (event.key === 'Tab') {
    if (menubar !== null) {
      event.stopPropagation()
      menubar.closeByTab()
    } else if (props.submenu) {
      event.stopPropagation()
      emit('closeSubmenu')
    }
  }
}
</script>

<template>
  <VList
    ref="list"
    class="tepst-menu-list"
    :aria-label="props.label"
    density="compact"
    role="menu"
    tabindex="-1"
    @keydown.capture="handleKeydownCapture"
  >
    <template v-for="(item, index) in props.items" :key="index">
      <VDivider v-if="item.type === 'separator'" role="separator" />
      <template v-else-if="item.type === 'submenu'">
        <!-- link: 選んで開く項目なので、キーボードの移動の対象にする -->
        <VListItem
          :id="`${baseId}-${index}`"
          :data-menu-index="index"
          role="menuitem"
          aria-haspopup="menu"
          :aria-expanded="String(openSubmenuIndex === index)"
          :title="item.label"
          :disabled="item.disabled === true"
          :aria-disabled="item.disabled === true ? 'true' : undefined"
          tabindex="-1"
          append-icon="$next"
          link
          @click.stop="handleSubmenuItemClick(index, item)"
        />
        <VMenu
          :ref="(el) => setSubmenuRef(index, el)"
          :model-value="openSubmenuIndex === index"
          :activator="`#${baseId}-${index}`"
          location="end top"
          :open-on-click="false"
          open-on-hover
          :open-on-focus="false"
          :open-on-arrow="false"
          :close-on-content-click="false"
          submenu
          :disabled="item.disabled === true"
          :content-props="{ tabindex: -1 }"
          @update:model-value="handleSubmenuModelUpdate(index, $event)"
          @after-enter="focusOpenSubmenu(index)"
        >
          <TepstMenuList
            :label="item.label"
            :items="item.items"
            submenu
            @select="emit('select', $event)"
            @close-submenu="closeCurrentSubmenu(true)"
          />
        </VMenu>
      </template>
      <VListItem
        v-else
        :data-menu-index="index"
        :role="item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'"
        :aria-checked="item.checked"
        :title="item.label"
        :disabled="item.disabled === true"
        :aria-disabled="item.disabled === true ? 'true' : undefined"
        tabindex="-1"
        :prepend-icon="item.checked === true ? '$complete' : undefined"
        @click="handleLeafClick(item)"
      >
        <template v-if="item.shortcut" #append>
          <kbd class="tepst-menu-list__shortcut">{{ item.shortcut }}</kbd>
        </template>
      </VListItem>
    </template>
  </VList>
</template>

<style scoped>
.tepst-menu-list {
  min-width: 14rem;
}

.tepst-menu-list__shortcut {
  margin-inline-start: 1.5rem;
  font-family: inherit;
  font-size: var(--tepst-sys-typescale-label-medium-size);
  color: var(--tepst-sys-color-on-surface-variant);
}
</style>
