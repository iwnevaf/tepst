// 初版: Claude Code / Opus 5.5 / 2026-11-23 (#351)
// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createDocStore } from './doc-store'
import { HIDDEN_PUNCTUATION_CLASS, SELECTED_PUNCTUATION_CLASS, splitTrailingPunctuation } from './math-punctuation'
import { mountStructuredEditor } from './structured-editor'
import { createTestDocument } from './test-document'

import type { MathOpenRequest } from './math-editing'
import type { StructuredEditor } from './structured-editor'
import type { InlineNode, TepstDocument } from '@tepst/platform'

const editors: StructuredEditor[] = []

const display = { type: 'math', id: 'm-1', display: true, src: 'x = 1', syntax: 'typst' } as const

/** `a` + 別行数式 + `after` の段落 1 つ。数式は位置 2、直後の字は位置 3 から */
const withMath = (
  after: readonly InlineNode[],
  math: InlineNode = display,
  settings?: readonly string[],
): TepstDocument => {
  const base = createTestDocument([])
  return {
    ...base,
    settings:
      settings === undefined ? base.settings : { ...base.settings, math: { trailingPunctuation: [...settings] } },
    body: [{ type: 'paragraph', id: 'p-1', children: [{ type: 'text', text: 'a' }, math, ...after] }],
  }
}

const mount = (document: TepstDocument) => {
  const store = createDocStore({ document, now: () => 0 })
  const onMathOpen = vi.fn<(request: MathOpenRequest) => void>()
  const element = window.document.createElement('div')
  window.document.body.append(element)
  const handle = mountStructuredEditor(element, store, { onMathOpen, createBlockId: () => 'new-id' })
  editors.push(handle)
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!(editor instanceof Editor)) throw new TypeError('Tiptap のエディタが取り付けられていない')
  return { store, editor, handle, onMathOpen, element }
}

const KEY_CODES = new Map([
  ['Backspace', 8],
  ['ArrowLeft', 37],
  ['ArrowRight', 39],
] as const)

const press = (editor: Editor, key: 'Backspace' | 'ArrowLeft' | 'ArrowRight'): boolean => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
  Object.defineProperty(event, 'keyCode', { value: KEY_CODES.get(key) })
  editor.view.dom.dispatchEvent(event)
  return event.defaultPrevented
}

/** 本文で隠した字と、NodeView に描いた字 */
const shown = (element: HTMLElement) => ({
  hidden: [...element.querySelectorAll(`.${HIDDEN_PUNCTUATION_CLASS}`)].map((node) => node.textContent),
  projected: [...element.querySelectorAll('.tepst-math__punctuation')].map((node) => node.textContent),
})

const openMath = (editor: Editor, onMathOpen: ReturnType<typeof mount>['onMathOpen']): MathOpenRequest => {
  editor.commands.setNodeSelection(2)
  const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
  Object.defineProperty(event, 'keyCode', { value: 13 })
  editor.view.dom.dispatchEvent(event)
  const request = onMathOpen.mock.calls.at(-1)?.[0]
  if (request === undefined) throw new Error('数式を開けなかった')
  return request
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  for (const handle of editors.splice(0)) handle.destroy()
  window.document.body.innerHTML = ''
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('splitTrailingPunctuation', () => {
  const list = [',', '.', '。']

  it.each([
    { src: 'x = 1,', body: 'x = 1', punctuation: ',' },
    { src: 'x = 1. \n', body: 'x = 1', punctuation: '.' },
    { src: 'x = 1 。', body: 'x = 1 ', punctuation: '。' },
    { src: 'x,,', body: 'x,', punctuation: ',' },
  ])('$src の末尾の句読点を分ける', ({ src, body, punctuation }) => {
    expect(splitTrailingPunctuation(src, list)).toEqual({ body, punctuation })
  })

  it.each([
    { src: 'x = 1', reason: '句読点で終わらない' },
    { src: 'a \\,', reason: '直前が \\（LaTeX の細い空白）' },
    { src: 'x、', reason: '設定に無い字' },
    { src: ' , ', reason: '句読点を除くと空' },
    { src: '', reason: '空の式' },
  ])('$src は分けない（$reason）', ({ src }) => {
    expect(splitTrailingPunctuation(src, list)).toBeUndefined()
  })

  it('設定が空なら分けない', () => {
    expect(splitTrailingPunctuation('x,', [])).toBeUndefined()
  })
})

describe('別行数式の直後の句読点の表示', () => {
  it('直後のテキストの先頭の 1 字を本文で隠し、数式の右端に描く。テキストは変えない', () => {
    const document = withMath([{ type: 'text', text: ', b' }])
    const { editor, element, store } = mount(document)

    expect(shown(element)).toEqual({ hidden: [','], projected: [','] })
    const math = editor.view.nodeDOM(2)
    if (!(math instanceof HTMLElement)) throw new TypeError('数式の要素が見つからない')
    expect(math.querySelector('.tepst-math__content')?.textContent).toBe('x = 1')
    expect(math.lastElementChild?.className).toBe('tepst-math__punctuation')
    expect(editor.state.doc.textBetween(3, 6)).toBe(', b')
    vi.advanceTimersByTime(1000)
    expect(store.getSnapshot().document).toBe(document)
  })

  it('太字の句読点も同じ行に描く', () => {
    const { element } = mount(withMath([{ type: 'text', text: '.', marks: ['bold'] }]))
    expect(shown(element)).toEqual({ hidden: ['.'], projected: ['.'] })
  })

  it.each([
    {
      name: 'インラインの数式',
      after: [{ type: 'text', text: ', b' }],
      math: { type: 'math', id: 'm-1', src: 'x', syntax: 'typst' },
    },
    { name: '空白を挟んだ句読点', after: [{ type: 'text', text: ' , b' }], math: display },
    { name: '設定に無い字', after: [{ type: 'text', text: '、b' }], math: display },
    {
      name: 'リンクのマークを持つ字',
      after: [{ type: 'link', url: 'https://example.com/', children: [{ type: 'text', text: ',' }] }],
      math: display,
    },
    { name: '直後が改行', after: [{ type: 'hardBreak' }, { type: 'text', text: ',' }], math: display },
  ] as const)('$name は同じ行に描かない', ({ after, math }) => {
    const { element } = mount(withMath(after, math))
    expect(shown(element)).toEqual({ hidden: [], projected: [] })
  })

  it('2 字目以降は元の場所に表示する', () => {
    const { element } = mount(withMath([{ type: 'text', text: ',.' }]))
    expect(shown(element)).toEqual({ hidden: [','], projected: [','] })
  })

  it('文書の設定が変わったら描き直し、組版結果の NodeView を作り直さない', () => {
    const document = withMath([{ type: 'text', text: '。b' }], display, [',', '.'])
    const { editor, element, store } = mount(document)
    const math = editor.view.nodeDOM(2)
    expect(shown(element)).toEqual({ hidden: [], projected: [] })

    store.commit({ ...document, settings: { ...document.settings, math: { trailingPunctuation: ['。'] } } })
    expect(shown(element)).toEqual({ hidden: ['。'], projected: ['。'] })
    expect(editor.view.nodeDOM(2)).toBe(math)

    store.undo()
    expect(shown(element)).toEqual({ hidden: [], projected: [] })
  })

  it('打った字や消した字に合わせて描き直す', () => {
    const { editor, element } = mount(withMath([{ type: 'text', text: 'b' }]))
    expect(shown(element)).toEqual({ hidden: [], projected: [] })

    editor.view.dispatch(editor.state.tr.insertText(',', 3))
    expect(shown(element)).toEqual({ hidden: [','], projected: [','] })
    // 数式と句読点の間に打つと、句読点は直後の字でなくなる
    editor.view.dispatch(editor.state.tr.insertText('c', 3))
    expect(shown(element)).toEqual({ hidden: [], projected: [] })
    editor.view.dispatch(editor.state.tr.delete(3, 4))
    expect(shown(element)).toEqual({ hidden: [','], projected: [','] })
  })

  it('範囲選択が句読点を含むときだけ、描いた字を選択の色にする', () => {
    const { editor } = mount(withMath([{ type: 'text', text: ', b' }]))
    const math = editor.view.nodeDOM(2)
    if (!(math instanceof HTMLElement)) throw new TypeError('数式の要素が見つからない')

    editor.commands.setTextSelection({ from: 3, to: 4 })
    expect(math.classList.contains(SELECTED_PUNCTUATION_CLASS)).toBe(true)
    editor.commands.setTextSelection({ from: 1, to: 3 })
    expect(math.classList.contains(SELECTED_PUNCTUATION_CLASS)).toBe(false)
    editor.commands.setTextSelection({ from: 1, to: 6 })
    expect(math.classList.contains(SELECTED_PUNCTUATION_CLASS)).toBe(true)
    editor.commands.setNodeSelection(2)
    expect(math.classList.contains(SELECTED_PUNCTUATION_CLASS)).toBe(false)
  })
})

describe('句読点のキャレットと編集', () => {
  it('式の直前と同じ行の句読点の直後にキャレットを描き、入力位置を保つ', () => {
    const { editor, element } = mount(withMath([{ type: 'text', text: '。b' }], display, ['。']))
    const caret = element.querySelector<HTMLElement>('.tepst-math-caret')
    const punctuation = element.querySelector('.tepst-math__punctuation')
    if (caret === null || punctuation === null) throw new TypeError('キャレットか句読点の要素が見つからない')
    vi.spyOn(element.ownerDocument, 'hasFocus').mockReturnValue(true)
    vi.spyOn(editor.view, 'hasFocus').mockReturnValue(true)
    const coords = vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ left: 30, right: 30, top: 10, bottom: 28 })
    vi.spyOn(punctuation, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 60, 12, 18))

    editor.commands.setTextSelection(2)
    expect(coords).toHaveBeenCalledWith(2, -1)
    expect(caret.hidden).toBe(false)
    expect([caret.style.left, caret.style.top, caret.style.height]).toEqual(['30px', '10px', '18px'])

    editor.commands.setTextSelection(4)
    expect(caret.hidden).toBe(false)
    expect([caret.style.left, caret.style.top, caret.style.height]).toEqual(['112px', '60px', '18px'])
    expect(editor.state.selection.head).toBe(4)
    editor.view.dispatch(editor.state.tr.insertText('追'))
    expect(editor.state.doc.textBetween(3, 6)).toBe('。追b')
    expect(caret.hidden).toBe(true)
  })

  it('範囲選択やフォーカスが外れたときは補助キャレットを消す', () => {
    const { editor, element } = mount(withMath([{ type: 'text', text: '。' }], display, ['。']))
    const caret = element.querySelector<HTMLElement>('.tepst-math-caret')
    if (caret === null) throw new TypeError('キャレットが見つからない')
    const documentFocus = vi.spyOn(element.ownerDocument, 'hasFocus').mockReturnValue(true)
    vi.spyOn(editor.view, 'hasFocus').mockReturnValue(true)
    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ left: 30, right: 30, top: 10, bottom: 28 })

    editor.commands.setTextSelection(2)
    expect(caret.hidden).toBe(false)
    editor.commands.setTextSelection({ from: 1, to: 2 })
    expect(caret.hidden).toBe(true)
    editor.commands.setTextSelection(2)
    expect(caret.hidden).toBe(false)

    editor.view.dom.dispatchEvent(new FocusEvent('blur'))
    expect(caret.hidden).toBe(true)
    editor.view.dom.dispatchEvent(new FocusEvent('focus'))
    expect(caret.hidden).toBe(false)

    documentFocus.mockReturnValue(false)
    window.dispatchEvent(new FocusEvent('blur'))
    editor.commands.setTextSelection(2)
    expect(caret.hidden).toBe(true)
    documentFocus.mockReturnValue(true)
    window.dispatchEvent(new FocusEvent('focus'))
    expect(caret.hidden).toBe(false)
  })

  it('数式内の横スクロールに追従し、句読点が枠の外に出たときは見せない', () => {
    const { editor, element } = mount(withMath([{ type: 'text', text: '。' }], display, ['。']))
    const caret = element.querySelector<HTMLElement>('.tepst-math-caret')
    const math = element.querySelector<HTMLElement>('.tepst-math--display')
    const punctuation = math?.querySelector('.tepst-math__punctuation')
    if (caret === null || math == null || punctuation == null) throw new TypeError('数式の表示が見つからない')
    vi.spyOn(element.ownerDocument, 'hasFocus').mockReturnValue(true)
    vi.spyOn(editor.view, 'hasFocus').mockReturnValue(true)
    vi.spyOn(math, 'clientWidth', 'get').mockReturnValue(100)
    vi.spyOn(math, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 18))
    vi.spyOn(punctuation, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(140 - math.scrollLeft, 0, 10, 18),
    )

    editor.commands.setTextSelection(4)
    expect(math.scrollLeft).toBe(51)
    expect(caret.style.left).toBe('99px')
    expect(caret.style.visibility).toBe('')

    math.scrollLeft = 60
    math.dispatchEvent(new Event('scroll'))
    expect(caret.style.left).toBe('90px')

    math.scrollLeft = 0
    math.dispatchEvent(new Event('scroll'))
    expect(math.scrollLeft).toBe(0)
    expect(caret.style.visibility).toBe('hidden')
  })

  it('compositionend が届かなくても、変換外の入力でキャレットを戻す', async () => {
    const { editor, element } = mount(withMath([{ type: 'text', text: '。' }], display, ['。']))
    const caret = element.querySelector<HTMLElement>('.tepst-math-caret')
    if (caret === null) throw new TypeError('キャレットが見つからない')
    vi.spyOn(element.ownerDocument, 'hasFocus').mockReturnValue(true)
    vi.spyOn(editor.view, 'hasFocus').mockReturnValue(true)
    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ left: 30, right: 30, top: 10, bottom: 28 })
    vi.spyOn(editor.view, 'composing', 'get').mockReturnValue(true)
    editor.commands.setTextSelection(2)
    expect(caret.hidden).toBe(false)

    editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart'))
    await Promise.resolve()
    expect(caret.hidden).toBe(true)

    editor.view.dom.dispatchEvent(new InputEvent('input', { isComposing: false }))
    await Promise.resolve()
    expect(caret.hidden).toBe(false)
  })

  const clickPunctuation = (editor: Editor, clientX: number, isShift = false): MouseEvent => {
    const glyph = editor.view.dom.querySelector('.tepst-math__punctuation')
    if (!(glyph instanceof HTMLElement)) throw new TypeError('句読点の要素が見つからない')
    vi.spyOn(glyph, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 10, 20))
    const event = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
      button: 0,
      clientX,
      shiftKey: isShift,
    })
    glyph.dispatchEvent(event)
    return event
  }

  it('描いた字の左半分のクリックで句読点の前、右半分で後ろにキャレットを置き、数式は開かない', () => {
    const { editor, onMathOpen } = mount(withMath([{ type: 'text', text: ', b' }]))

    expect(clickPunctuation(editor, 102).defaultPrevented).toBe(true)
    expect(editor.state.selection).toBeInstanceOf(TextSelection)
    expect([editor.state.selection.anchor, editor.state.selection.head]).toEqual([3, 3])

    clickPunctuation(editor, 108)
    expect([editor.state.selection.anchor, editor.state.selection.head]).toEqual([4, 4])
    expect(onMathOpen).not.toHaveBeenCalled()
  })

  it('Shift を押したクリックで選択を広げる', () => {
    const { editor } = mount(withMath([{ type: 'text', text: ', b' }]))
    editor.commands.setTextSelection(1)
    clickPunctuation(editor, 108, true)
    expect([editor.state.selection.anchor, editor.state.selection.head]).toEqual([1, 4])
  })

  it('左右キーで数式の選択と句読点の前後を行き来する', () => {
    const { editor } = mount(withMath([{ type: 'text', text: ', b' }]))
    vi.spyOn(editor.view, 'endOfTextblock').mockReturnValue(false)
    editor.commands.setTextSelection(2)
    press(editor, 'ArrowRight')
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    press(editor, 'ArrowRight')
    expect(editor.state.selection).toBeInstanceOf(TextSelection)
    expect(editor.state.selection.from).toBe(3)
    expect(press(editor, 'ArrowRight')).toBe(true)
    expect(editor.state.selection.head).toBe(4)
    expect(press(editor, 'ArrowRight')).toBe(false)
    expect(press(editor, 'ArrowLeft')).toBe(true)
    expect(editor.state.selection.head).toBe(3)
    press(editor, 'ArrowLeft')
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
  })

  it('句読点の直後の Backspace はエディタが受け取らず（ブラウザが句読点だけを消す）、数式の直後でもう 1 回押すと数式を消す', () => {
    const document = withMath([{ type: 'text', text: ', b' }])
    const { editor, element, handle, store } = mount(document)
    vi.spyOn(editor.view, 'endOfTextblock').mockReturnValue(false)
    editor.commands.setTextSelection(4)
    expect(press(editor, 'Backspace')).toBe(false)
    expect(editor.state.doc.textBetween(3, 6)).toBe(', b')

    // ブラウザが 1 字を消したのと同じ変更を入れる
    editor.view.dispatch(editor.state.tr.delete(3, 4))
    expect(shown(element)).toEqual({ hidden: [], projected: [] })
    expect(press(editor, 'Backspace')).toBe(true)
    expect(editor.state.doc.firstChild?.textContent).toBe('a b')

    store.flush()
    expect(handle.runCommand('undo')).toBe(true)
    expect(store.getSnapshot().document).toEqual(document)
    expect(shown(element)).toEqual({ hidden: [','], projected: [','] })
  })

  it('IME の確定で、数式と句読点の間・句読点の後に字が入り、文書を保つ', () => {
    const { editor, element, store } = mount(withMath([{ type: 'text', text: ', b' }]))
    const dom = editor.view.dom

    editor.commands.setTextSelection(3)
    dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))
    editor.view.dispatch(editor.state.tr.insertText('で', 3, 3))
    dom.dispatchEvent(new CompositionEvent('compositionend', { data: 'で' }))
    vi.advanceTimersByTime(1000)
    expect(shown(element)).toEqual({ hidden: [], projected: [] })

    editor.commands.setTextSelection(5)
    dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))
    editor.view.dispatch(editor.state.tr.insertText('す', 5, 5))
    dom.dispatchEvent(new CompositionEvent('compositionend', { data: 'す' }))
    vi.advanceTimersByTime(1000)

    expect(store.getSnapshot().document.body).toEqual([
      {
        type: 'paragraph',
        id: 'p-1',
        children: [{ type: 'text', text: 'a' }, display, { type: 'text', text: 'で,す b' }],
      },
    ])
  })

  it('句読点だけをコピーでき、式と句読点を選んだコピーにも句読点が入る', () => {
    const { editor } = mount(withMath([{ type: 'text', text: ', b' }]))
    expect(editor.view.serializeForClipboard(editor.state.doc.slice(3, 4)).text).toBe(',')
    // 数式はプレーンテキストに出さない（今の扱い）。句読点は本文の字なので、式と一緒に選んでもコピーに入る
    const copied = editor.view.serializeForClipboard(editor.state.doc.slice(2, 4))
    expect(copied.text).toBe(',')
    expect(copied.dom.textContent).toBe('x = 1,')
  })

  it('数式の直後に貼り付けた句読点を同じ行に描き、Undo 1 回で戻す', () => {
    const document = withMath([{ type: 'text', text: ' b' }])
    const { editor, element, handle, store } = mount(document)
    editor.commands.setTextSelection(3)
    expect(editor.view.pasteText('.')).toBe(true)
    expect(shown(element)).toEqual({ hidden: ['.'], projected: ['.'] })
    store.flush()
    expect(handle.runCommand('undo')).toBe(true)
    expect(store.getSnapshot().document).toEqual(document)
    expect(shown(element)).toEqual({ hidden: [], projected: [] })
  })
})

describe('updateMath の句読点の移動', () => {
  it.each([
    { name: '別行数式', isDisplay: true },
    { name: 'インラインの数式', isDisplay: false },
  ])('$name の末尾の句読点を直後へ移して続けて入力でき、確定は Undo 1 回で戻る', ({ isDisplay }) => {
    const document = withMath(
      [{ type: 'text', text: ' b' }],
      isDisplay ? display : { type: 'math', id: 'm-1', src: 'x = 1', syntax: 'typst' },
    )
    const { editor, handle, store, onMathOpen, element } = mount(document)
    const opened = openMath(editor, onMathOpen)

    expect(
      handle.updateMath(opened.target, { src: 'x = 2,', syntax: 'typst' }, { shouldMoveTrailingPunctuation: true }),
    ).toBe('updated')
    expect(store.getSnapshot().document.body).toEqual([
      {
        type: 'paragraph',
        id: 'p-1',
        children: [
          { type: 'text', text: 'a' },
          isDisplay ? { ...display, src: 'x = 2' } : { type: 'math', id: 'm-1', src: 'x = 2', syntax: 'typst' },
          { type: 'text', text: ', b' },
        ],
      },
    ])
    expect(shown(element).projected).toEqual(isDisplay ? [','] : [])
    expect(handle.hasMath(opened.target)).toBe(true)
    expect(editor.state.selection).toBeInstanceOf(TextSelection)
    expect(editor.state.selection).toMatchObject({ from: 4, to: 4 })

    expect(handle.runCommand('undo')).toBe(true)
    expect(store.getSnapshot().document).toEqual(document)
    expect(store.getSnapshot().canUndo).toBe(false)

    expect(handle.runCommand('redo')).toBe(true)
    editor.view.dispatch(editor.state.tr.insertText('追'))
    expect(editor.state.doc.textBetween(3, 7)).toBe(',追 b')
  })

  it('直後にテキストが無くても句読点をテキストにする', () => {
    const { editor, handle, store, onMathOpen } = mount(withMath([]))
    const opened = openMath(editor, onMathOpen)
    handle.updateMath(opened.target, { src: 'x.', syntax: 'latex' }, { shouldMoveTrailingPunctuation: true })
    expect(store.getSnapshot().document.body[0]).toMatchObject({
      children: [{ text: 'a' }, { src: 'x', syntax: 'latex' }, { type: 'text', text: '.' }],
    })
  })

  it.each([
    { name: '移す指定が無い', src: 'x = 2,', options: undefined },
    { name: '移さない指定', src: 'x = 2,', options: { shouldMoveTrailingPunctuation: false } },
    { name: '直前が \\', src: 'x \\,', options: { shouldMoveTrailingPunctuation: true } },
    { name: '設定に無い字', src: 'x = 2、', options: { shouldMoveTrailingPunctuation: true } },
  ])('$name なら句読点を式に残す', ({ src, options }) => {
    const { editor, handle, store, onMathOpen } = mount(withMath([{ type: 'text', text: ' b' }]))
    const opened = openMath(editor, onMathOpen)
    handle.updateMath(opened.target, { src, syntax: 'typst' }, options)
    expect(store.getSnapshot().document.body[0]).toMatchObject({
      children: [{ text: 'a' }, { src }, { text: ' b' }],
    })
  })

  it('src が同じでも、句読点を移すなら文書を変える', () => {
    const document = withMath([], { ...display, src: 'x,' })
    const { editor, handle, store, onMathOpen } = mount(document)
    const opened = openMath(editor, onMathOpen)
    expect(
      handle.updateMath(opened.target, { src: 'x,', syntax: 'typst' }, { shouldMoveTrailingPunctuation: false }),
    ).toBe('unchanged')
    expect(store.getSnapshot().canUndo).toBe(false)

    expect(
      handle.updateMath(opened.target, { src: 'x,', syntax: 'typst' }, { shouldMoveTrailingPunctuation: true }),
    ).toBe('updated')
    expect(store.getSnapshot().document.body[0]).toMatchObject({
      children: [{ text: 'a' }, { src: 'x' }, { type: 'text', text: ',' }],
    })
    expect(store.getSnapshot().canUndo).toBe(true)
  })
})

// 確定・取り消しの後のキャレット（04 §4.4 の「確定後のキャレット」。iwnevaf 決定 / 2026-12-11 / 会話、#639）
describe('確定後のキャレット', () => {
  const inline = { type: 'math', id: 'm-1', src: 'x = 1', syntax: 'typst' } as const

  it.each([
    { name: '別行数式', math: display },
    { name: 'インラインの数式', math: inline },
  ])(
    '$name: 確定でキャレットを式の後ろへ移し、続けて打った字は式の後ろに入る。確定は Undo の 1 段で、Redo は式の後ろに戻る',
    ({ math }) => {
      const document = withMath([{ type: 'text', text: ' b' }], math)
      const { editor, handle, store, onMathOpen } = mount(document)
      const opened = openMath(editor, onMathOpen)

      expect(handle.updateMath(opened.target, { src: 'y', syntax: 'typst' })).toBe('updated')
      expect(editor.state.selection).toBeInstanceOf(TextSelection)
      expect(editor.state.selection).toMatchObject({ from: 3, to: 3 })
      editor.view.dispatch(editor.state.tr.insertText('追'))
      expect(editor.state.doc.nodeAt(2)).toMatchObject({ type: { name: 'math' }, attrs: { src: 'y' } })
      expect(editor.state.doc.textBetween(3, 6)).toBe('追 b')

      store.flush()
      // 1 回目の Undo は打った字だけを戻し、確定は残る。2 回目で確定の前に戻る（確定とキャレットの移動は 1 つの段）
      expect(handle.runCommand('undo')).toBe(true)
      expect(editor.state.doc.nodeAt(2)).toMatchObject({ attrs: { src: 'y' } })
      expect(editor.state.doc.textBetween(3, 5)).toBe(' b')
      expect(handle.runCommand('undo')).toBe(true)
      expect(store.getSnapshot().document).toEqual(document)
      // Undo は確定の前の選択（式を選んだ範囲）に戻す（04 §4.2 の「Undo/Redo の後の選択範囲」）
      expect(editor.state.selection).toMatchObject({ from: 2, to: 3 })
      // Redo は確定の後の選択（式の後ろ）に戻す
      expect(handle.runCommand('redo')).toBe(true)
      expect(editor.state.doc.nodeAt(2)).toMatchObject({ attrs: { src: 'y' } })
      expect(editor.state.selection).toBeInstanceOf(TextSelection)
      expect(editor.state.selection).toMatchObject({ from: 3, to: 3 })
    },
  )

  it.each([
    { name: '別行数式', math: display },
    { name: 'インラインの数式', math: inline },
  ])('$name: 式の直後に句読点があれば、その後ろへ移す', ({ math }) => {
    const { editor, handle, onMathOpen } = mount(withMath([{ type: 'text', text: '. b' }], math))
    const opened = openMath(editor, onMathOpen)
    expect(handle.updateMath(opened.target, { src: 'y', syntax: 'typst' })).toBe('updated')
    expect(editor.state.selection).toMatchObject({ from: 4, to: 4 })
  })

  it('句読点を移す確定の間に選択が替わっていたら、その選択を保つ（確定を待つ間のクリック）', () => {
    const { editor, handle, store, onMathOpen } = mount(withMath([{ type: 'text', text: ' b' }]))
    const opened = openMath(editor, onMathOpen)
    editor.commands.setTextSelection(1)
    expect(
      handle.updateMath(opened.target, { src: 'y,', syntax: 'typst' }, { shouldMoveTrailingPunctuation: true }),
    ).toBe('updated')
    expect(store.getSnapshot().document.body[0]).toMatchObject({
      children: [{ text: 'a' }, { src: 'y' }, { text: ', b' }],
    })
    expect(editor.state.selection).toMatchObject({ from: 1, to: 1 })
  })

  it('shouldPreserveSelection なら、式が選ばれていても選択を保つ（本文のクリックでの確定・別の式を開く）', () => {
    const { editor, handle, onMathOpen } = mount(withMath([{ type: 'text', text: ' b' }]))
    const opened = openMath(editor, onMathOpen)
    expect(handle.updateMath(opened.target, { src: 'y', syntax: 'typst' }, { shouldPreserveSelection: true })).toBe(
      'updated',
    )
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
  })

  it('本文のクリックの mousedown の中で確定して文書が替わっても、クリックした位置にキャレットを置く', () => {
    const { editor, handle, onMathOpen } = mount(withMath([{ type: 'text', text: ' bc' }]))
    const opened = openMath(editor, onMathOpen)
    // happy-dom には配置が無いので、クリックの座標が指す位置を差し替える（`b` と `c` の間。式の直後に 1 字足した後は 6）
    const posAtCoords = vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 5, inside: 0 })
    const dom = editor.view.dom
    dom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, detail: 1, clientX: 10, clientY: 5 }))
    expect(
      handle.updateMath(
        opened.target,
        { src: 'y,', syntax: 'typst' },
        { shouldMoveTrailingPunctuation: true, shouldPreserveSelection: true, shouldPlaceAtClick: true },
      ),
    ).toBe('updated')
    expect(posAtCoords).toHaveBeenCalledWith({ left: 10, top: 5 })
    expect(editor.state.selection).toBeInstanceOf(TextSelection)
    expect(editor.state.selection).toMatchObject({ from: 6, to: 6 })
    window.document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })

  it.each([
    { name: '式（atom）のクリック', inside: 2, down: { button: 0, detail: 1 } },
    { name: 'Shift を押したクリック', inside: 0, down: { button: 0, detail: 1, shiftKey: true } },
    { name: '続けてのクリック', inside: 0, down: { button: 0, detail: 2 } },
    { name: '放した後', inside: 0, down: undefined, release: 'mouseup' },
    // HTML5 のドラッグでは mouseup が来ない（Chromium）。押下の記録を残さない
    { name: 'ドラッグを始めた後', inside: 0, down: undefined, release: 'dragstart' },
    { name: 'ドラッグを終えた後', inside: 0, down: undefined, release: 'dragend' },
    { name: 'キーを押した後', inside: 0, down: undefined, release: 'keydown' },
  ])('$name では、確定でクリックの位置へ移さない', ({ inside, down, release }) => {
    const { editor, handle, onMathOpen } = mount(withMath([{ type: 'text', text: ' bc' }]))
    const opened = openMath(editor, onMathOpen)
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 5, inside })
    const dom = editor.view.dom
    dom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, ...(down ?? { button: 0, detail: 1 }) }))
    if (release !== undefined) window.document.dispatchEvent(new Event(release, { bubbles: true }))
    // Shift・続けてのクリック・atom のクリックも、押している間はクリックとして扱う（本文へのフォーカスをキーボードと分ける）
    expect(handle.isPointerPressed()).toBe(release === undefined)
    handle.updateMath(
      opened.target,
      { src: 'y', syntax: 'typst' },
      { shouldPreserveSelection: true, shouldPlaceAtClick: true },
    )
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    window.document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
  })

  it('クリックの途中でも、shouldPlaceAtClick の無い確定（文書全体の Action など）はクリックの位置へ移さない', () => {
    const { editor, handle, onMathOpen } = mount(withMath([{ type: 'text', text: ' bc' }]))
    const opened = openMath(editor, onMathOpen)
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: 5, inside: 0 })
    editor.view.dom.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, detail: 1 }))
    expect(handle.isPointerPressed()).toBe(true)
    handle.updateMath(opened.target, { src: 'y', syntax: 'typst' }, { shouldPreserveSelection: true })
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    window.document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    expect(handle.isPointerPressed()).toBe(false)
  })

  it('placeCaretAfterMath は、式が選ばれているときだけ後ろ（句読点の後ろ）へ移し、文書と履歴を変えない', () => {
    const document = withMath([{ type: 'text', text: ', b' }])
    const { editor, handle, store, onMathOpen } = mount(document)
    const opened = openMath(editor, onMathOpen)

    expect(handle.placeCaretAfterMath(opened.target)).toBe(true)
    expect(editor.state.selection).toMatchObject({ from: 4, to: 4 })
    vi.advanceTimersByTime(1000)
    expect(store.getSnapshot().document).toEqual(document)
    expect(store.getSnapshot().canUndo).toBe(false)

    // 選択がほかへ移っていたら動かさない
    editor.commands.setTextSelection(1)
    expect(handle.placeCaretAfterMath(opened.target)).toBe(false)
    expect(editor.state.selection).toMatchObject({ from: 1, to: 1 })
  })

  it('placeCaretAfterMath は、段落の末尾の式では段落の末尾へ移し、IME の変換中は何もしない', () => {
    const { editor, handle, onMathOpen } = mount(withMath([]))
    const opened = openMath(editor, onMathOpen)
    const dom = editor.view.dom
    dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))
    expect(handle.placeCaretAfterMath(opened.target)).toBe(false)
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    dom.dispatchEvent(new CompositionEvent('compositionend', { data: '' }))
    vi.advanceTimersByTime(1000)

    expect(handle.placeCaretAfterMath(opened.target)).toBe(true)
    expect(editor.state.selection).toMatchObject({ from: 3, to: 3 })
    expect(editor.state.selection.$from.parentOffset).toBe(editor.state.selection.$from.parent.content.size)
  })
})
