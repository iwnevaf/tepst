<!-- 初版: Antigravity / Gemini 4 Neon / 2026-11-20 (#133) -->
<!--
  選択欄（MD3 の Filled select）。Vuetify の VSelect で作る（#365）。
  props・emits は Tepst で必要な分だけを自前で定義し、Vuetify の VSelect の props は外に出さない（ADR-0007）。
-->
<script setup lang="ts">
import { computed, nextTick, onMounted, useId, useTemplateRef } from 'vue'
import { VSelect } from 'vuetify/components/VSelect'

import type { TepstSelectEmits, TepstSelectProps } from './tepst-select'

defineOptions({ inheritAttrs: false })

const props = withDefaults(defineProps<TepstSelectProps>(), { disabled: false, autofocus: false })

const emit = defineEmits<TepstSelectEmits>()

// VSelect の items は書き換えられる配列を受け取るので、読み取り専用の props から写す
const items = computed(() => props.options.map((option) => ({ title: option.label, value: option.value })))

// Vuetify 4.3.1 の VSelect は、ダイアログ（オーバーレイ）の中では、メニューを閉じたときにフォーカスを選択欄へ戻さない
// （閉じたメニューが inert になり、項目にあったフォーカスが body に落ちる。VOverlay は、呼び出し元がオーバーレイの中にあると
// サブメニューとみなして戻さない）。そのままだと、キーボードで選んだ後や Esc の後に、フォーカスがダイアログの外へ出てしまう。
// メニューの中にフォーカスがあるまま閉じたとき（キーボード・マウスで項目を選んだ・Esc）だけ、選択欄へ戻す。
// 外をクリックして閉じたときは、フォーカスは既にクリックした先にあるので動かさない。
const menuClass = `tepst-select__menu-${useId()}`
const select = useTemplateRef<{ focus: () => void }>('select')
const handleMenu = (isOpen: boolean): void => {
  if (isOpen) return
  const active = globalThis.document.activeElement
  // useId の値は、createApp の idPrefix によってはセレクタに使えない文字を含みうるので、エスケープする
  if (active instanceof Element && active.closest(`.${CSS.escape(menuClass)}`) !== null) {
    void nextTick(() => {
      select.value?.focus()
    })
  }
}

// VSelect の autofocus は、画面に入ったこと（IntersectionObserver）を待ってからフォーカスするので、取り付けたときに自分で当てる
onMounted(() => {
  if (props.autofocus) select.value?.focus()
})

const handleUpdate = (value: unknown): void => {
  if (typeof value === 'string') {
    emit('update:modelValue', value)
  }
}
</script>

<template>
  <!-- aria-invalid: VSelect は誤りがあっても入力欄に付けないので、自前で渡す（VSelect は class・style・id 以外の属性を入力欄に付ける） -->
  <VSelect
    ref="select"
    :model-value="props.modelValue"
    :items="items"
    :label="props.label"
    :hint="props.hint"
    :error-messages="props.error ?? null"
    :persistent-hint="props.hint !== undefined && props.error === undefined"
    :disabled="props.disabled"
    :aria-invalid="props.error !== undefined ? 'true' : undefined"
    hide-details="auto"
    variant="filled"
    color="primary"
    :menu-props="{ contentClass: menuClass }"
    @update:menu="handleMenu"
    @update:model-value="handleUpdate"
  />
</template>
