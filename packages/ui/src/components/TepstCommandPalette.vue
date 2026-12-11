<!-- 初版: Codex / Sol 6.1 / 2026-11-17 (#136) -->
<!--
  コマンドパレット。ダイアログは Vuetify の VDialog、候補の列は VList・VListItem で作る（#366）。
  props・emits は自前の型のままにし、Vuetify の props は外に出さない（ADR-0007）。
-->
<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, useId, useTemplateRef, watch } from 'vue'
import { VCard, VCardText, VCardTitle } from 'vuetify/components/VCard'
import { VDialog } from 'vuetify/components/VDialog'
import { VList, VListItem } from 'vuetify/components/VList'

import TepstButton from './TepstButton.vue'
import TepstTextField from './TepstTextField.vue'

import type { TepstCommandPaletteEmits, TepstCommandPaletteProps } from './tepst-command-palette'

const props = defineProps<TepstCommandPaletteProps>()
const emit = defineEmits<TepstCommandPaletteEmits>()
const field = useTemplateRef<{ inputElement: () => HTMLInputElement | null }>('field')
const inputElement = (): HTMLInputElement | null => field.value?.inputElement() ?? null
const titleId = useId()
const listId = useId()
// 候補の作り直しや並べ替えでは、ユーザーが選んだ Action を替えない。
// 選んだ項目が消えたときは未選択にし、Enter で別の操作を誤実行しない。
const activeId = ref<string>()
const active = computed(() => {
  if (activeId.value === undefined) return props.items.length === 0 ? -1 : 0
  return props.items.findIndex((item) => item.id === activeId.value)
})
const query = ref('')
let previousFocus: HTMLElement | null = null
let isComposing = false
// 閉じる処理を始めた後は、閉じるまでの間（props.open が false になるまで）もフォーカスを入力欄へ戻さない。
let isClosing = false

// VDialog は呼び出し元（activator）を持たないので、閉じたときのフォーカスの復帰は自前で行う。
const restoreFocus = (): void => {
  isClosing = true
  const target = previousFocus
  previousFocus = null
  if (target?.isConnected === true) target.focus()
}
watch(
  () => props.open,
  async (isOpen) => {
    if (isOpen) {
      previousFocus =
        globalThis.document.activeElement instanceof HTMLElement ? globalThis.document.activeElement : null
      isClosing = false
      query.value = ''
      activeId.value = undefined
      isComposing = false
      emit('search', '')
      await nextTick()
      focusInput()
    } else {
      restoreFocus()
    }
  },
  { flush: 'post', immediate: true },
)
onBeforeUnmount(restoreFocus)

// 開いている間、フォーカスは入力欄から外さない（キー入力が必ず入力欄に入るように）。
// VDialog の focus trap は、ここでは役に立たない。retain-focus は Tab の移動を扱うだけで（Tab はここで止める）、
// capture-focus は開いた後の最初の focusin を 1 回見るだけである。フォーカスの固定は、次の focusin・mousedown で自前で行う。
const focusInput = (): void => {
  if (props.open && !isClosing) inputElement()?.focus()
}
// VDialog の中身は、開いた後に作られる（閉じてからも、閉じる動きが終わると捨てられる）。入力欄ができたら、そこへフォーカスを移す。
watch(field, focusInput, { flush: 'post' })
const focusin = (event: FocusEvent): void => {
  if (event.target !== inputElement()) focusInput()
}
const mousedown = (event: MouseEvent): void => {
  // 入力欄以外（ボタン・リスト項目・余白・スクリム）のマウス押下ではフォーカスを動かさない。入力欄は文字の選択のため除く。
  // スクリムで押してパレットの中で離すと、外のクリックにならないまま、フォーカスだけが body へ外れてしまうため、スクリムも含める。
  if (event.target instanceof Node && inputElement()?.contains(event.target) !== true) event.preventDefault()
}
// ダイアログの外（スクリム）の左クリックで閉じる。VDialog は、外で押して外で離したときだけ知らせる
// （入力欄の文字選択のドラッグを外で離したときは閉じない）。VDialog は右クリック（contextmenu）・中クリック（auxclick）でも
// 知らせるが、それでは閉じない。
const clickOutside = (event: MouseEvent): void => {
  if (event.type === 'click' && props.open && !isClosing) emit('close')
}

const select = (index: number): void => {
  const item = props.items[index]
  if (item === undefined || item.disabled) return
  // 閉じる際のフォーカス復元を、Action が開く別のダイアログやエディタの focus より先に済ませる。
  restoreFocus()
  emit('select', item.id)
}
const keydown = (event: KeyboardEvent): void => {
  // Safari の変換確定キーも処理しない。VDialog の Esc の処理（window の keydown）にも届かせない。
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari の IME 確定判定
  if (isComposing || event.isComposing || event.keyCode === 229) {
    event.stopPropagation()
    return
  }
  if (event.key === 'Tab') {
    // フォーカスは入力欄に固定する。VDialog の focus trap（document の keydown）にも渡さない。
    event.preventDefault()
    event.stopPropagation()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('close')
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const count = props.items.length
    if (count > 0) {
      const isDown = event.key === 'ArrowDown'
      let index = isDown ? 0 : count - 1
      if (active.value >= 0) index = (active.value + (isDown ? 1 : count - 1)) % count
      activeId.value = props.items[index]?.id
    }
    void nextTick(() =>
      globalThis.document.getElementById(`${listId}-${String(active.value)}`)?.scrollIntoView({ block: 'nearest' }),
    )
  } else if (event.key === 'Enter' && event.target === inputElement()) {
    event.preventDefault()
    select(active.value)
  }
}
// IME の変換中は検索しない（確定前の文字で絞り込まない）。確定したときに、その時点の入力で検索する。
const search = (value: string): void => {
  if (isComposing) return
  activeId.value = undefined
  emit('search', value)
}
const endComposition = (): void => {
  isComposing = false
  search(query.value)
}
</script>

<template>
  <!--
    persistent: Esc と外のクリックで VDialog が自分で閉じないようにし、閉じるのは呼ぶ側に任せる（IME の変換中の Esc を除くため）。
    外のクリックは click:outside で受け取る。
    mousedown は VDialog の一番外の要素（スクリムとパレットを含む）に付く。
  -->
  <VDialog
    :model-value="props.open"
    :aria-labelledby="titleId"
    max-width="32rem"
    persistent
    no-click-animation
    content-class="palette"
    @click:outside="clickOutside"
    @mousedown="mousedown"
  >
    <VCard class="palette__card" rounded="xl" @keydown="keydown" @focusin="focusin">
      <div class="palette__header">
        <VCardTitle :id="titleId" class="palette__title">{{ props.title }}</VCardTitle>
        <TepstButton variant="text" :icon="{ name: 'close', label: props.closeLabel }" @click="emit('close')" />
      </div>
      <VCardText class="palette__body">
        <TepstTextField
          :id="`${listId}-search`"
          ref="field"
          v-model="query"
          :label="props.searchLabel"
          role="combobox"
          autocomplete="off"
          aria-autocomplete="list"
          aria-expanded="true"
          :aria-controls="listId"
          :aria-activedescendant="active >= 0 ? `${listId}-${active}` : undefined"
          @update:model-value="search"
          @compositionstart="isComposing = true"
          @compositionend="endComposition"
        />
        <!-- フォーカスは入力欄に置いたままにするので、一覧と項目はフォーカスを受け取らない（tabindex="-1"） -->
        <VList :id="listId" class="palette__list" role="listbox" :aria-label="props.searchLabel" tabindex="-1">
          <VListItem
            v-for="(item, index) in props.items"
            :id="`${listId}-${index}`"
            :key="item.id"
            class="palette__item"
            role="option"
            tabindex="-1"
            :active="index === active"
            :aria-selected="index === active ? 'true' : 'false'"
            :aria-disabled="item.disabled ? 'true' : 'false'"
            :ripple="false"
            @click="select(index)"
          >
            <span>{{ item.label }}</span>
            <small class="palette__name">{{ item.name }}</small>
            <small v-if="item.disabled" class="palette__unavailable">{{ props.unavailableLabel }}</small>
            <template v-if="item.shortcut" #append>
              <kbd class="palette__shortcut">{{ item.shortcut }}</kbd>
            </template>
          </VListItem>
        </VList>
        <p v-if="props.items.length === 0" role="status">{{ props.emptyLabel }}</p>
      </VCardText>
    </VCard>
  </VDialog>
</template>

<style scoped>
.palette__card {
  max-height: 80vh;
  color: var(--tepst-sys-color-on-surface);
  background-color: var(--tepst-sys-color-surface-container-high);
}
.palette__header {
  display: flex;
  align-items: center;
  padding-inline-end: 0.5rem;
}
.palette__title {
  flex: 1;
  font-size: var(--tepst-sys-typescale-headline-small-size);
  font-weight: var(--tepst-sys-typescale-headline-small-weight);
  line-height: var(--tepst-sys-typescale-headline-small-line-height);
  white-space: normal;
}
.palette__list {
  max-height: 45vh;
  overflow: auto;
  background: transparent;
}
.palette__item :deep(.v-list-item__content) {
  display: flex;
  gap: 0.75rem;
  align-items: baseline;
}
.palette__item[aria-disabled='true'] {
  color: var(--tepst-sys-color-on-surface-variant);
}
.palette__name,
.palette__unavailable {
  color: var(--tepst-sys-color-on-surface-variant);
}
.palette__shortcut {
  margin-inline-start: 1.5rem;
  font-family: inherit;
  font-size: var(--tepst-sys-typescale-label-medium-size);
  color: var(--tepst-sys-color-on-surface-variant);
}
</style>
