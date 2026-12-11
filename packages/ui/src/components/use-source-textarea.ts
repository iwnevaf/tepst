// 初版: Antigravity / Gemini 4 Neon / 2026-11-28 (#431)
//
// 数式と RawTypst の等幅ソース入力欄で共有する textarea・IME・CRLF 保持・ペースト・キー制御。

import { computed, onMounted, ref, useAttrs, watch } from 'vue'

import { preserveSourceLineEndings, replaceTextareaSelection, toTextareaSource } from './math-source-line-endings'

import type { TextareaEdit } from './math-source-line-endings'
import type { ComputedRef, Ref } from 'vue'
import type { VTextarea } from 'vuetify/components/VTextarea'

export interface UseSourceTextareaOptions {
  readonly src: () => string
  readonly sourceRef: Readonly<Ref<InstanceType<typeof VTextarea> | null>>
  readonly onEdit: (src: string, isComposing: boolean) => void
  readonly onSubmit: () => void
  readonly onCancel: () => void
}

export interface UseSourceTextareaResult {
  readonly inputAttrs: ComputedRef<Record<string, unknown>>
  readonly displaySource: Ref<string>
  readonly textareaElement: () => HTMLTextAreaElement | null
  readonly handleBeforeInput: (event: InputEvent) => void
  readonly handleInput: (event: Event) => void
  readonly handlePaste: (event: ClipboardEvent) => void
  readonly handleCompositionStart: () => void
  readonly handleCompositionEnd: () => void
  readonly handleSubmit: () => void
  readonly handleKeydown: (event: KeyboardEvent) => void
}

/**
 * `VTextarea` による複数行ソース入力欄の状態と IME・改行形式・キー操作をまとめて扱う。
 */
export const useSourceTextarea = (options: UseSourceTextareaOptions): UseSourceTextareaResult => {
  // 外から受け取って `<textarea>` に渡すのは、アクセシビリティと IME に関わる属性だけに絞る。Vuetify の props（variant・density など）は外に出さない（ADR-0007）。
  const attrs = useAttrs()
  const inputAttrs = computed(() =>
    Object.fromEntries(
      Object.entries(attrs).filter(([key]) =>
        /^(id|role|autocomplete|aria-[\w-]+|onComposition(start|update|end))$/.test(key),
      ),
    ),
  )

  const textareaElement = (): HTMLTextAreaElement | null => {
    const root: unknown = options.sourceRef.value?.$el
    return root instanceof HTMLElement ? root.querySelector('textarea') : null
  }

  const displaySource = ref(toTextareaSource(options.src()))

  let currentSource = options.src()
  let compositionStart: string | undefined
  let hasComposingEdit = false
  let finishedComposition: string | undefined
  let hasDeferredSource = false
  let pastedSource: string | undefined
  let pendingEdit: TextareaEdit | undefined

  const syncSource = (): void => {
    const input = textareaElement()
    if (compositionStart !== undefined || hasComposingEdit) {
      hasDeferredSource = true
      return
    }
    currentSource = options.src()
    // textarea は CRLF を LF として見せる。表示する文字が同じならカーソルを動かさない
    const text = toTextareaSource(currentSource)
    displaySource.value = text
    if (input !== null && input.value !== text) {
      input.value = text
    }
  }

  onMounted(() => {
    syncSource()
    textareaElement()?.focus()
  })
  watch(options.src, syncSource, { flush: 'post' })

  const handleCompositionStart = (): void => {
    compositionStart = currentSource
    hasComposingEdit = false
    finishedComposition = undefined
  }

  const emitEdit = (text: string, isComposing: boolean, previous: string, edit?: TextareaEdit): void => {
    currentSource = preserveSourceLineEndings(previous, text, edit)
    options.onEdit(currentSource, isComposing)
  }

  const handlePaste = (event: ClipboardEvent): void => {
    const input = textareaElement()
    const text = event.clipboardData?.getData('text/plain')
    finishedComposition = undefined
    // 既定の貼り付けをそのまま使い、input の通知用に正規化される前の文字列を控える
    pastedSource =
      input !== null && text
        ? replaceTextareaSelection(currentSource, input.selectionStart, input.selectionEnd, text)
        : undefined
  }

  const handleBeforeInput = (event: InputEvent): void => {
    const input = textareaElement()
    pendingEdit =
      input === null || event.isComposing || compositionStart !== undefined
        ? undefined
        : { start: input.selectionStart, end: input.selectionEnd, inputType: event.inputType }
  }

  const handleInput = (event: Event): void => {
    const src = textareaElement()?.value
    if (src === undefined) {
      return
    }
    displaySource.value = src
    const isComposing = compositionStart !== undefined || (event instanceof InputEvent && event.isComposing)
    const isCompositionEcho = !isComposing && finishedComposition === src
    const pasted =
      event instanceof InputEvent &&
      event.inputType === 'insertFromPaste' &&
      pastedSource !== undefined &&
      toTextareaSource(pastedSource) === src
        ? pastedSource
        : undefined
    pastedSource = undefined
    finishedComposition = undefined
    hasComposingEdit = isComposing
    const edit = event instanceof InputEvent && pendingEdit?.inputType === event.inputType ? pendingEdit : undefined
    pendingEdit = undefined
    if (!isCompositionEcho) {
      emitEdit(src, isComposing, compositionStart ?? pasted ?? currentSource, edit)
    }
  }

  const handleCompositionEnd = (): void => {
    const text = textareaElement()?.value
    const previous = compositionStart ?? currentSource
    const hasEdit = hasComposingEdit || (compositionStart !== undefined && toTextareaSource(compositionStart) !== text)
    const shouldSync = hasDeferredSource && !hasEdit
    compositionStart = undefined
    hasComposingEdit = false
    hasDeferredSource = false
    if (text !== undefined && hasEdit) {
      displaySource.value = text
      finishedComposition = text
      emitEdit(text, false, previous)
    } else if (shouldSync) {
      syncSource()
    }
  }

  const handleSubmit = (): void => {
    if (compositionStart === undefined && !hasComposingEdit) {
      options.onSubmit()
    }
  }

  const handleKeydown = (event: KeyboardEvent): void => {
    if (event.key !== 'Enter' && event.key !== 'Escape') {
      return
    }
    // 改行や IME の処理は入力欄に任せ、外側の編集部品にはこのキーを渡さない
    event.stopPropagation()
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari は変換の確定を keyCode 229 で出すことがある
    if (event.isComposing || event.keyCode === 229 || compositionStart !== undefined || hasComposingEdit) {
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      options.onCancel()
    } else if (event.ctrlKey || event.metaKey) {
      event.preventDefault()
      handleSubmit()
    }
  }

  return {
    inputAttrs,
    displaySource,
    textareaElement,
    handleBeforeInput,
    handleInput,
    handlePaste,
    handleCompositionStart,
    handleCompositionEnd,
    handleSubmit,
    handleKeydown,
  }
}
