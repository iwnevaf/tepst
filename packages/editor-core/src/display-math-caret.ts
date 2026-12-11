// 初版: Codex / GPT-6.2 Sol / 2026-11-27 (#438)

import { TextSelection } from '@tiptap/pm/state'

import { isDisplayMath } from './math-vertical-navigation'

import type { Selection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

interface CaretRect {
  readonly left: number
  readonly top: number
  readonly bottom: number
  readonly isClipped?: boolean
}

const punctuationCaretRect = (
  view: EditorView,
  text: string,
  textStart: number,
  shouldReveal: boolean,
): CaretRect | undefined => {
  const math = view.state.doc.resolve(textStart).nodeBefore
  if (math === null || !isDisplayMath(math)) return undefined
  const element = view.nodeDOM(textStart - math.nodeSize)
  const elementType = view.dom.ownerDocument.defaultView?.HTMLElement
  if (elementType === undefined || !(element instanceof elementType)) return undefined
  const punctuation = element.querySelector(':scope > .tepst-math__punctuation')
  if (punctuation === null || punctuation.textContent !== text) return undefined
  let bounds = punctuation.getBoundingClientRect()
  const start = element.getBoundingClientRect().left + element.clientLeft
  const end = start + element.clientWidth
  // 字の右に描く 1 px まで、数式自身のスクロール枠に入れる。
  const overflow = (right: number): number => (right < start ? right - start : Math.max(0, right + 1 - end))
  if (shouldReveal && element.clientWidth > 0) {
    const distance = overflow(bounds.right)
    if (distance !== 0) {
      element.scrollLeft += distance
      bounds = punctuation.getBoundingClientRect()
    }
  }
  return {
    left: bounds.right,
    top: bounds.top,
    bottom: bounds.bottom,
    isClipped: element.clientWidth > 0 && Math.abs(overflow(bounds.right)) > 1,
  }
}

const caretRect = (view: EditorView, shouldReveal: boolean): CaretRect | undefined => {
  const { selection } = view.state
  if (!(selection instanceof TextSelection) || !selection.empty) return undefined
  const { $head } = selection
  const text = $head.nodeBefore?.text
  if (text === undefined) return undefined

  // 本文で隠した句読点の代わりに、NodeView が描いた字の末尾を使う。
  const punctuation = punctuationCaretRect(view, text, $head.pos - text.length, shouldReveal)
  if (punctuation !== undefined) return punctuation

  // 折り返しの境界では、式の左端ではなく手前の本文から座標を取る。
  return isDisplayMath($head.nodeAfter) ? view.coordsAtPos($head.pos, -1) : undefined
}

/** 選択と入力はブラウザに任せ、別行数式に隣接する位置だけキャレットの描画を補う。 */
export const mountDisplayMathCaret = (
  view: EditorView,
  isComposing: () => boolean,
): { readonly update: () => void; readonly destroy: () => void } => {
  const host = view.dom.parentElement
  const { ownerDocument } = view.dom
  const editorWindow = ownerDocument.defaultView
  if (host === null) return { update: () => undefined, destroy: () => undefined }

  const caret = ownerDocument.createElement('span')
  caret.className = 'tepst-math-caret'
  caret.setAttribute('aria-hidden', 'true')
  caret.hidden = true
  host.append(caret)

  let lastSelection: Selection | undefined
  const hide = (): void => {
    lastSelection = undefined
    caret.hidden = true
  }
  const updateCaret = (isLayoutChange: boolean): void => {
    const { selection } = view.state
    const isCurrentlyVisible = !caret.hidden && caret.style.visibility !== 'hidden'
    const shouldReveal =
      lastSelection === undefined || !selection.eq(lastSelection) || (isLayoutChange && isCurrentlyVisible)
    const rect =
      isComposing() || !ownerDocument.hasFocus() || !view.hasFocus() ? undefined : caretRect(view, shouldReveal)
    if (rect === undefined || rect.bottom <= rect.top) {
      hide()
      return
    }
    lastSelection = selection
    const origin = host.getBoundingClientRect()
    caret.style.left = `${String(rect.left - origin.left - host.clientLeft + host.scrollLeft)}px`
    caret.style.top = `${String(rect.top - origin.top - host.clientTop + host.scrollTop)}px`
    caret.style.height = `${String(rect.bottom - rect.top)}px`
    caret.style.visibility = rect.isClipped === true ? 'hidden' : ''
    caret.hidden = false
  }

  const update = (): void => {
    updateCaret(false)
  }
  const refreshLayout = (): void => {
    updateCaret(true)
  }

  // 数式の画像・フォントが読み込まれたり、本文の幅が変わったりすると選択が同じでも座標が動く。
  const resizeObserver = ownerDocument.defaultView?.ResizeObserver
  const resize = resizeObserver === undefined ? undefined : new resizeObserver(refreshLayout)
  resize?.observe(view.dom)
  view.dom.addEventListener('focus', update)
  view.dom.addEventListener('blur', hide)
  editorWindow?.addEventListener('focus', update)
  editorWindow?.addEventListener('blur', hide)
  view.dom.addEventListener('scroll', update, true)
  const mutationObserver = ownerDocument.defaultView?.MutationObserver
  const mutations =
    mutationObserver === undefined
      ? undefined
      : new mutationObserver(() => {
          if (!caret.hidden) refreshLayout()
        })
  mutations?.observe(view.dom, { childList: true, subtree: true })
  const fonts = Reflect.has(ownerDocument, 'fonts') ? ownerDocument.fonts : undefined
  fonts?.addEventListener('loadingdone', refreshLayout)
  update()

  return {
    update,
    destroy: () => {
      resize?.disconnect()
      view.dom.removeEventListener('focus', update)
      view.dom.removeEventListener('blur', hide)
      editorWindow?.removeEventListener('focus', update)
      editorWindow?.removeEventListener('blur', hide)
      view.dom.removeEventListener('scroll', update, true)
      mutations?.disconnect()
      fonts?.removeEventListener('loadingdone', refreshLayout)
      caret.remove()
    },
  }
}
