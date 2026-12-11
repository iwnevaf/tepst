<!-- 初版: Claude Code / Opus 5.5 / 2026-11-16 (#114) -->
<!--
  ダイアログ（MD3 の Basic dialog）。
  props は Tepst で必要な分だけを自前で定義し、Vuetify の VDialog・VCard の props は外に出さない（ADR-0007）。
-->
<script setup lang="ts">
import { useId } from 'vue'
import { VCard, VCardActions, VCardText, VCardTitle } from 'vuetify/components/VCard'
import { VDialog } from 'vuetify/components/VDialog'

import type { TepstDialogEmits, TepstDialogProps, TepstDialogSlots } from './tepst-dialog'

defineOptions({ inheritAttrs: false })

const props = withDefaults(defineProps<TepstDialogProps>(), { wide: false })

const emit = defineEmits<TepstDialogEmits>()

defineSlots<TepstDialogSlots>()

// 見出しをダイアログの読み上げの名前にする（Vuetify の VDialog は role="dialog" を付けるが、見出しと結ばない）
const titleId = useId()

const handleUpdate = (isOpen: boolean): void => {
  if (!isOpen) {
    emit('close')
  }
}
</script>

<template>
  <VDialog
    :model-value="props.open"
    :aria-labelledby="titleId"
    :max-width="props.wide ? '38rem' : '28rem'"
    @update:model-value="handleUpdate"
  >
    <VCard class="tepst-dialog" rounded="xl">
      <VCardTitle :id="titleId" class="tepst-dialog__title">{{ props.title }}</VCardTitle>
      <VCardText class="tepst-dialog__body">
        <slot />
      </VCardText>
      <VCardActions>
        <slot name="actions" />
      </VCardActions>
    </VCard>
  </VDialog>
</template>

<style scoped>
.tepst-dialog {
  color: var(--tepst-sys-color-on-surface);
  background-color: var(--tepst-sys-color-surface-container-high);
}

.tepst-dialog__title {
  font-size: var(--tepst-sys-typescale-headline-small-size);
  font-weight: var(--tepst-sys-typescale-headline-small-weight);
  line-height: var(--tepst-sys-typescale-headline-small-line-height);
  white-space: normal;
}

.tepst-dialog__body {
  max-height: 70vh;
  overflow-y: auto;
}
</style>
