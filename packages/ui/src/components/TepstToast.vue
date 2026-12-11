<!-- 初版: Codex / GPT-6.2 Sol / 2026-11-21 (#317) -->
<script setup lang="ts">
import { computed, useTemplateRef } from 'vue'

import TepstButton from './TepstButton.vue'

import type { TepstToastEmits, TepstToastProps } from './tepst-toast'

const props = defineProps<TepstToastProps>()
const emit = defineEmits<TepstToastEmits>()
const polite = computed(() => props.messages.filter((message) => message.severity !== 'error'))
const assertive = computed(() => props.messages.filter((message) => message.severity === 'error'))

const list = useTemplateRef<HTMLUListElement>('list')
let previousFocus: HTMLElement | null = null

const rememberFocus = (event: FocusEvent): void => {
  const { relatedTarget } = event
  if (relatedTarget instanceof HTMLElement && list.value?.contains(relatedTarget)) return
  previousFocus = relatedTarget instanceof HTMLElement ? relatedTarget : null
}

const dismiss = (id: number, index: number): void => {
  const buttons = Array.from(list.value?.querySelectorAll('button') ?? [])
  const button = buttons[index]
  if (button && button.ownerDocument.activeElement === button) {
    const target = buttons[index + 1] ?? buttons[index - 1] ?? previousFocus
    target?.focus()
    if (button.ownerDocument.activeElement === button) emit('restoreFocus')
  }
  emit('dismiss', id)
}

const dismissOnEscape = (event: KeyboardEvent, id: number, index: number): void => {
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari の IME 確定判定
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  event.stopPropagation()
  dismiss(id, index)
}
</script>

<template>
  <div class="tepst-toast">
    <div class="tepst-toast__live" aria-live="polite" aria-relevant="additions text">
      <div v-for="message in polite" :key="message.id">{{ message.text }}</div>
    </div>
    <div class="tepst-toast__live" aria-live="assertive" aria-relevant="additions text">
      <div v-for="message in assertive" :key="message.id">{{ message.text }}</div>
    </div>
    <ul v-if="props.messages.length" ref="list" class="tepst-toast__messages" @focusin="rememberFocus">
      <li
        v-for="(message, index) in props.messages"
        :key="message.id"
        class="tepst-toast__message"
        :class="'tepst-toast__message--' + message.severity"
        @keydown.esc="dismissOnEscape($event, message.id, index)"
      >
        <span aria-hidden="true">{{ message.text }}</span>
        <TepstButton
          variant="text"
          :icon="{ name: 'close', label: props.dismissLabel(message.text) }"
          @click="dismiss(message.id, index)"
        />
      </li>
    </ul>
  </div>
</template>

<style scoped>
.tepst-toast__live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}

.tepst-toast__messages {
  position: absolute;
  z-index: 1;
  inset-block-end: calc(100% + 0.5rem);
  inset-inline-end: 1rem;
  display: grid;
  gap: 0.5rem;
  box-sizing: border-box;
  max-block-size: 45vh;
  max-inline-size: min(28rem, calc(100vw - 2rem));
  padding: 0;
  margin: 0;
  overflow: auto;
  list-style: none;
}

.tepst-toast__message {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 0.5rem;
  align-items: center;
  padding: 0.25rem 0.5rem 0.25rem 1rem;
  overflow-wrap: anywhere;
  color: var(--tepst-sys-color-on-surface);
  background: var(--tepst-sys-color-surface-container-high);
  border: 1px solid var(--tepst-sys-color-outline);
  border-radius: 0.5rem;
}

.tepst-toast__message--warning {
  border-inline-start: 0.35rem solid var(--tepst-sys-color-tertiary);
}

.tepst-toast__message--error {
  border-inline-start: 0.35rem solid var(--tepst-sys-color-error);
}
</style>
