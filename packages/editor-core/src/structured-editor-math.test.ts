// 初版: Codex / GPT-6.2 Sol / 2026-11-19 (#282)
// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createDocStore } from './doc-store'
import { mountStructuredEditor } from './structured-editor'
import { createTestDocument } from './test-document'

import type { MathOpenRequest } from './math-editing'
import type { StructuredEditor } from './structured-editor'
import type { TepstDocument } from '@tepst/platform'

const editors: StructuredEditor[] = []
const inline = { type: 'math', id: 'm-inline', src: ' x ^ 2 ', syntax: 'latex-gui' } as const
const display = { type: 'math', id: 'm-1', display: true, src: 'sum_i i', syntax: 'typst' } as const
const withBothMaths: TepstDocument = {
  ...createTestDocument([]),
  body: [
    { type: 'paragraph', id: 'p-1', children: [{ type: 'text', text: 'a' }, inline, { type: 'text', text: 'b' }] },
    { type: 'paragraph', id: 'p-2', children: [display] },
  ],
}

const mount = (document: TepstDocument = withBothMaths) => {
  const store = createDocStore({ document, now: () => 0 })
  const commit = vi.spyOn(store, 'commit')
  const onMathOpen = vi.fn<(request: MathOpenRequest) => void>()
  let nextId = 0
  const createBlockId = vi.fn(() => `new-${String(++nextId)}`)
  const element = window.document.createElement('div')
  window.document.body.append(element)
  const handle = mountStructuredEditor(element, store, { onMathOpen, createBlockId })
  editors.push(handle)
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!(editor instanceof Editor)) throw new TypeError('Tiptap のエディタが取り付けられていない')
  return { store, editor, handle, onMathOpen, createBlockId, commit }
}

const KEY_CODES = new Map([
  ['Enter', 13],
  ['Backspace', 8],
  ['Delete', 46],
  ['ArrowLeft', 37],
  ['ArrowUp', 38],
  ['ArrowRight', 39],
  ['ArrowDown', 40],
] as const)

type EditorKey = Parameters<typeof KEY_CODES.get>[0]

const press = (editor: Editor, key: EditorKey, init: KeyboardEventInit = {}): boolean => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  Object.defineProperty(event, 'keyCode', { value: KEY_CODES.get(key) })
  editor.view.dom.dispatchEvent(event)
  return event.defaultPrevented
}

const typeText = (editor: Editor, value: string): void => {
  for (const char of value) {
    const { from, to } = editor.state.selection
    const insert = () => editor.state.tr.insertText(char, from, to)
    const isHandled = editor.view.someProp('handleTextInput', (handle) => handle(editor.view, from, to, char, insert))
    if (isHandled !== true) {
      editor.view.dispatch(editor.state.tr.insertText(char, from, to))
    }
  }
}

const click = (editor: Editor, position: number, button = 0): void => {
  const element = editor.view.nodeDOM(position)
  if (!(element instanceof HTMLElement)) throw new TypeError('数式の要素が見つからない')
  // happy-dom には座標からのヒットテストが無いので、ProseMirror がクリックしたノードを見つける結果を渡す
  const locate = vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: position, inside: position })
  element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button }))
  element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button }))
  locate.mockRestore()
}

/** 続けてのクリックの mousedown だけを送る（ProseMirror は 500ms 以内の近いクリックをダブルクリック・トリプルクリックとして扱う） */
const repeatMousedown = (editor: Editor, position: number, init: MouseEventInit = {}): MouseEvent => {
  const element = editor.view.nodeDOM(position)
  if (!(element instanceof HTMLElement)) throw new TypeError('数式の要素が見つからない')
  const locate = vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: position, inside: position })
  const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true, ...init })
  element.dispatchEvent(event)
  locate.mockRestore()
  return event
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  for (const handle of editors.splice(0)) handle.destroy()
  window.document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('数式の編集', () => {
  it('編集記号で別行数式のあとに段落が続くかを示し、文書と選択範囲を保つ', () => {
    const text = (value: string) => ({ type: 'text', text: value }) as const
    const { editor, store, handle, commit } = mount({
      ...createTestDocument([]),
      body: [
        {
          type: 'paragraph',
          id: 'p-1',
          children: [inline, display, text(', 後続　本文'), { type: 'hardBreak' }, text('次の行')],
        },
        { type: 'paragraph', id: 'p-2', children: [{ ...display, id: 'm-2' }, text(',')] },
        { type: 'paragraph', id: 'p-3', children: [{ ...display, id: 'm-3' }] },
        { type: 'paragraph', id: 'p-4', children: [text('空白 　・·')] },
      ],
    })
    const textPosition = editor.state.doc.content.size - (editor.state.doc.lastChild?.nodeSize ?? 0) + 1
    editor.view.dispatch(
      editor.state.tr.setSelection(
        TextSelection.create(editor.state.doc, textPosition, textPosition + '空白 　・·'.length),
      ),
    )
    const { doc, selection } = editor.state
    const paragraphs = editor.view.dom.querySelectorAll('p')
    const paragraphEnd = '.tepst-editing-paragraph'
    const breakMark = '.tepst-editing-mark--break'
    const anyMark = `${paragraphEnd}, ${breakMark}, .tepst-editing-math`
    const mathEnd = '.tepst-editing-math--paragraph-end'
    expect(editor.view.dom.querySelector(paragraphEnd)).toBeNull()

    const selectedSlice = doc.slice(textPosition, textPosition + '空白 　・·'.length)
    const clipboardBefore = editor.view.serializeForClipboard(selectedSlice).text
    handle.setEditingMarksVisible(true)

    expect(paragraphs[0]?.querySelectorAll('.tepst-editing-math')).toHaveLength(2)
    expect(paragraphs[0]?.querySelector(mathEnd)).toBeNull()
    // 段落末の記号は段落の疑似要素で描き、本文の末尾に要素を置かない（#468）
    expect(paragraphs[0]?.matches(`${paragraphEnd}.tepst-editing-paragraph--text`)).toBe(true)
    expect(paragraphs[0]?.lastChild?.nodeName).toBe('#text')
    expect(paragraphs[0]?.lastChild?.textContent).toBe('次の行')
    expect(editor.view.dom.querySelector('[data-tepst-space]')).toBeNull()
    expect(paragraphs[0]?.querySelector(breakMark)?.nextElementSibling?.tagName).toBe('BR')
    expect(paragraphs[1]?.querySelector(`${mathEnd} .tepst-math__punctuation`)?.textContent).toBe(',')
    expect(paragraphs[2]?.querySelector(mathEnd)).not.toBeNull()
    expect(paragraphs[1]?.matches(paragraphEnd)).toBe(false)
    expect(paragraphs[2]?.matches(paragraphEnd)).toBe(false)

    const slice = doc.slice(1, doc.content.size - 1)
    const clipboard = editor.view.serializeForClipboard(slice)
    expect(clipboard.dom.querySelector(anyMark)).toBeNull()
    const textClipboard = editor.view.serializeForClipboard(selectedSlice)
    expect(textClipboard.text).toBe('空白 　・·')
    expect(textClipboard.text).toBe(clipboardBefore)
    expect(clipboard.text).not.toMatch(/[¶␣□↵]/u)

    handle.setEditingMarksVisible(false)
    expect(editor.view.serializeForClipboard(selectedSlice).text).toBe(clipboardBefore)
    vi.runAllTimers()
    expect(editor.view.dom.querySelector(anyMark)).toBeNull()
    expect(editor.state.doc).toBe(doc)
    expect(editor.state.selection.eq(selection)).toBe(true)
    expect(store.getSnapshot().canUndo).toBe(false)
    expect(commit).not.toHaveBeenCalled()
  })

  it('段落末の編集記号を、末尾の形に合わせて段落か末尾の atom に描く', () => {
    const { editor, handle } = mount({
      ...createTestDocument([]),
      body: [
        { type: 'paragraph', id: 'p-1', children: [{ type: 'text', text: '文字' }] },
        { type: 'paragraph', id: 'p-2', children: [{ type: 'text', text: '改行' }, { type: 'hardBreak' }] },
        { type: 'paragraph', id: 'p-3', children: [{ type: 'text', text: '式' }, inline] },
        { type: 'paragraph', id: 'p-4', children: [{ type: 'link', url: 'https://example.com/', children: [] }] },
      ],
    })
    handle.setEditingMarksVisible(true)
    const kinds = () =>
      [...editor.view.dom.querySelectorAll('p')].map((paragraph) => ({
        paragraph: [...paragraph.classList].find((name) => name.startsWith('tepst-editing-paragraph--')),
        isOnAtom: paragraph.querySelector('[class*="--paragraph-end"]') !== null,
      }))
    expect(kinds()).toEqual([
      { paragraph: 'tepst-editing-paragraph--text', isOnAtom: false },
      { paragraph: 'tepst-editing-paragraph--break', isOnAtom: false },
      { paragraph: undefined, isOnAtom: true },
      { paragraph: undefined, isOnAtom: true },
    ])
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 1)).delete(1, 3))
    expect(kinds()[0]).toEqual({ paragraph: 'tepst-editing-paragraph--empty', isOnAtom: false })
  })

  it('範囲に含まれる式だけを強調し、ノード選択へ移ると範囲の印を外す', () => {
    const { editor } = mount()
    const inlineMath = editor.view.nodeDOM(2)
    const displayMath = editor.view.nodeDOM(6)
    if (!(inlineMath instanceof HTMLElement) || !(displayMath instanceof HTMLElement)) {
      throw new TypeError('数式の要素が見つからない')
    }

    editor.commands.setTextSelection({ from: 2, to: 3 })
    expect(inlineMath.classList.contains('tepst-math--range-selected')).toBe(true)
    expect(displayMath.classList.contains('tepst-math--range-selected')).toBe(false)

    editor.commands.selectAll()
    expect(displayMath.classList.contains('tepst-math--range-selected')).toBe(true)

    editor.commands.setNodeSelection(2)
    expect(inlineMath.classList.contains('ProseMirror-selectednode')).toBe(true)
    expect(inlineMath.classList.contains('tepst-math--range-selected')).toBe(false)
    expect(displayMath.classList.contains('tepst-math--range-selected')).toBe(false)
  })

  it.each([
    { position: 2, mode: 'inline', value: inline },
    { position: 6, mode: 'display', value: display },
  ] as const)('クリックと Enter は同じ $mode の式を開き、文書を変えない', ({ position, mode, value }) => {
    const { editor, onMathOpen, store, commit } = mount()

    click(editor, position)
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    expect(editor.state.selection.from).toBe(position)
    press(editor, 'Enter')
    const first = onMathOpen.mock.calls[0]?.[0]
    expect(first).toMatchObject({ mode, src: value.src, syntax: value.syntax })
    expect(typeof first?.target).toBe('symbol')
    expect(onMathOpen.mock.calls).toEqual([[first], [first]])

    vi.advanceTimersByTime(1000)
    expect(store.getSnapshot().document).toBe(withBothMaths)
    expect(commit).not.toHaveBeenCalled()
    expect(editor.state.doc.childCount).toBe(2)
  })

  it('空の数式の枠をクリックすると、空のソースで編集を開く', () => {
    const { editor, onMathOpen } = mount({
      ...withBothMaths,
      body: [{ type: 'paragraph', id: 'p-1', children: [{ ...inline, src: '' }] }],
    })

    expect(editor.view.dom.querySelector('.tepst-math--empty > .tepst-math__content')).not.toBeNull()
    click(editor, 1)
    expect(onMathOpen).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mode: 'inline', src: '' }))
  })

  it('クリックで前の空段落が消えても、クリックした式を開く', () => {
    const document: TepstDocument = {
      ...createTestDocument([]),
      body: [
        { type: 'horizontalRule', id: 'rule' },
        ...['a', 'b', 'c'].map((src) => ({
          type: 'paragraph' as const,
          id: `p-${src}`,
          children: [{ ...display, id: `math-${src}`, src }],
        })),
      ],
    }
    const { editor, handle, onMathOpen, store } = mount(document)
    editor.commands.setNodeSelection(0)
    press(editor, 'Enter')
    expect(editor.state.doc.childCount).toBe(5)

    click(editor, 4)
    expect(editor.state.doc.childCount).toBe(4)
    expect(editor.state.selection.from).toBe(2)
    const opened = onMathOpen.mock.calls[0]?.[0]
    if (opened === undefined) throw new Error('数式を開けなかった')
    expect(opened.src).toBe('a')
    press(editor, 'Enter')
    expect(onMathOpen.mock.calls).toEqual([[opened], [opened]])
    expect(handle.updateMath(opened.target, { src: 'a^2', syntax: 'typst' })).toBe('updated')
    expect(store.getSnapshot().document.body).toEqual([
      document.body[0],
      { type: 'paragraph', id: 'p-a', children: [{ ...display, id: 'math-a', src: 'a^2' }] },
      ...document.body.slice(2),
    ])
  })

  it('主ボタン以外でクリックしても数式は開かない', () => {
    const { editor, onMathOpen } = mount()
    click(editor, 6, 2)
    click(editor, 2, 1)
    expect(onMathOpen).not.toHaveBeenCalled()
  })

  it('続けてのクリック（ダブルクリック・トリプルクリック）でも同じ式を開き、mousedown の既定の動作を止める', () => {
    const { editor, onMathOpen, commit } = mount()
    click(editor, 6)
    const target = onMathOpen.mock.calls[0]?.[0].target

    // 2 回目・3 回目は mousedown の時点で扱う。止めないと、本文にフォーカスが移って画面が編集を閉じる
    expect(repeatMousedown(editor, 6).defaultPrevented).toBe(true)
    expect(repeatMousedown(editor, 6).defaultPrevented).toBe(true)
    expect(onMathOpen.mock.calls.map(([request]) => request.target)).toEqual([target, target, target])
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    expect(editor.state.selection.from).toBe(6)
    expect(commit).not.toHaveBeenCalled()
  })

  it.each([
    { label: '主ボタン以外', init: { button: 2 } },
    { label: 'Shift を押した', init: { shiftKey: true } },
  ])('$label ダブルクリックでは開かない', ({ init }) => {
    const { editor, onMathOpen } = mount()
    repeatMousedown(editor, 6, init)
    vi.advanceTimersByTime(100)
    repeatMousedown(editor, 6, init)
    expect(onMathOpen).not.toHaveBeenCalled()
  })

  it('IME の変換中はダブルクリックでも開かない', () => {
    const { editor, onMathOpen } = mount()
    click(editor, 6)
    onMathOpen.mockClear()
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))

    repeatMousedown(editor, 6)
    expect(onMathOpen).not.toHaveBeenCalled()
  })

  it('IME の変換中はクリックと Enter で開かない', () => {
    const { editor, handle, onMathOpen, commit } = mount()
    editor.commands.setTextSelection(2)
    editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    expect(handle.isComposing()).toBe(true)

    click(editor, 6)
    expect(onMathOpen).not.toHaveBeenCalled()
    editor.commands.setNodeSelection(6)
    press(editor, 'Enter', { isComposing: true })
    expect(onMathOpen).not.toHaveBeenCalled()
    expect(editor.state.doc.childCount).toBe(2)
    expect(commit).not.toHaveBeenCalled()
  })

  it.each([
    { type: 'insertMathInline', display: false },
    { type: 'insertMathDisplay', display: true },
  ] as const)('$type が空の式を選択し、返した対象で更新できる', ({ type, display: isDisplay }) => {
    const { editor, handle, store, createBlockId, onMathOpen } = mount(createTestDocument(['ab']))
    editor.commands.setTextSelection(2)
    expect(handle.canRunCommand(type)).toBe(true)
    expect(createBlockId).not.toHaveBeenCalled()
    const target = handle.runCommand({ type, syntax: 'latex' })
    if (target === false) throw new Error('数式を挿入できなかった')
    const selected = editor.state.selection
    expect(selected).toBeInstanceOf(NodeSelection)
    expect(editor.state.doc.nodeAt(selected.from)).toMatchObject({
      type: { name: 'math' },
      attrs: { id: 'new-1', display: isDisplay, src: '', syntax: 'latex' },
    })
    expect(editor.state.doc.childCount).toBe(1)
    expect(editor.state.doc.firstChild?.content.content.map((node) => node.type.name)).toEqual(['text', 'math', 'text'])
    press(editor, 'Enter')
    expect(onMathOpen.mock.calls[0]?.[0].target).toBe(target)

    expect(handle.updateMath(target, { src: 'y^3', syntax: 'typst' })).toBe('updated')
    // 確定すると、キャレットを式の後ろへ移す（続けて打った字で式を置き換えない。#639）
    expect(editor.state.selection).toBeInstanceOf(TextSelection)
    expect(editor.state.selection).toMatchObject({ from: selected.to, to: selected.to })
    expect(editor.state.doc.nodeAt(selected.from)).toMatchObject({ attrs: { src: 'y^3', syntax: 'typst' } })
    expect(store.getSnapshot().canUndo).toBe(true)
    expect(handle.runCommand('undo')).toBe(true)
    expect(editor.state.doc.nodeAt(selected.from)).toMatchObject({ attrs: { src: '', syntax: 'latex' } })
    expect(handle.runCommand('undo')).toBe(true)
    expect(store.getSnapshot().document).toEqual(createTestDocument(['ab']))
  })

  it('選択した式の display だけを切り替え、同じ段落と選択を保って Undo できる', () => {
    const { editor, handle, store } = mount()
    expect(handle.canRunCommand('toggleMathDisplay')).toBe(false)
    editor.commands.setNodeSelection(2)
    expect(handle.canRunCommand('toggleMathDisplay')).toBe(true)
    expect(handle.commandPressed('toggleMathDisplay')).toBe(false)
    expect(handle.runCommand('toggleMathDisplay')).toBe(true)
    expect(handle.commandPressed('toggleMathDisplay')).toBe(true)
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    expect(editor.state.selection.from).toBe(2)
    const element = editor.view.nodeDOM(2)
    expect(element).toBeInstanceOf(HTMLSpanElement)
    expect(element instanceof Element && element.classList.contains('tepst-math--display')).toBe(true)
    store.flush()
    expect(store.getSnapshot().document.body[0]).toEqual({
      type: 'paragraph',
      id: 'p-1',
      children: [
        { type: 'text', text: 'a' },
        { ...inline, display: true },
        { type: 'text', text: 'b' },
      ],
    })
    expect(handle.runCommand('undo')).toBe(true)
    expect(store.getSnapshot().document).toEqual(withBothMaths)
    expect(handle.runCommand('redo')).toBe(true)
    expect(editor.state.doc.nodeAt(2)?.attrs).toMatchObject({ display: true })
    editor.commands.setNodeSelection(2)
    expect(handle.runCommand('toggleMathDisplay')).toBe(true)
    store.flush()
    expect(store.getSnapshot().document).toEqual(withBothMaths)
  })

  it('見出しでは別行数式を挿入できず、見出しの式は別行にできない', () => {
    const { editor, handle } = mount({
      ...createTestDocument([]),
      body: [{ type: 'heading', id: 'h-1', level: 1, children: [inline] }],
    })
    editor.commands.setNodeSelection(1)
    expect(handle.canRunCommand('toggleMathDisplay')).toBe(false)
    expect(handle.runCommand('toggleMathDisplay')).toBe(false)
    expect(handle.canRunCommand('insertMathDisplay')).toBe(false)
    expect(handle.runCommand({ type: 'insertMathDisplay', syntax: 'typst' })).toBe(false)
    expect(handle.canRunCommand('insertMathInline')).toBe(true)
  })

  it('リンクの途中にカーソルがあってもリンクの外に別行数式を挿入し、前後のリンクを保つ', () => {
    const url = 'https://example.com'
    const link = (text: string) => ({ type: 'link', url, children: [{ type: 'text', text }] })
    const body = [{ type: 'paragraph', id: 'p-1', children: [link('ab')] }]
    const { editor, handle, store } = mount({ ...createTestDocument([]), body })
    editor.commands.setTextSelection(2)
    expect(handle.canRunCommand('insertMathDisplay')).toBe(true)
    expect(handle.runCommand({ type: 'insertMathDisplay', syntax: 'typst' })).not.toBe(false)
    expect(editor.state.doc.nodeAt(2)?.marks).toEqual([])
    store.flush()
    expect(store.getSnapshot().document.body).toEqual([
      {
        type: 'paragraph',
        id: 'p-1',
        children: [link('a'), { type: 'math', id: 'new-1', display: true, src: '', syntax: 'typst' }, link('b')],
      },
    ])
  })

  it('別行数式を含む範囲にリンクを付けても数式の別行の書式を保つ', () => {
    const document = {
      ...createTestDocument([]),
      body: [
        { type: 'paragraph', id: 'p-1', children: [{ type: 'text', text: 'a' }, display, { type: 'text', text: 'b' }] },
      ],
    } satisfies TepstDocument
    const { editor, handle, store } = mount(document)
    editor.commands.setTextSelection({ from: 1, to: 4 })
    expect(handle.runCommand({ type: 'setLink', url: 'https://example.com' })).toBe(true)
    expect(editor.state.doc.nodeAt(2)?.marks).toEqual([])
    store.flush()
    expect(store.getSnapshot().document.body[0]).toMatchObject({
      children: [
        { type: 'link', children: [{ type: 'text', text: 'a' }] },
        display,
        { type: 'link', children: [{ type: 'text', text: 'b' }] },
      ],
    })
    expect(handle.runCommand('undo')).toBe(true)
    expect(store.getSnapshot().document).toEqual(document)
  })

  it('編集対象を取得した式の別行属性を切り替えても、同じ対象で式を更新できる', () => {
    const { editor, handle, onMathOpen, store } = mount()
    editor.commands.setNodeSelection(2)
    press(editor, 'Enter')
    const opened = onMathOpen.mock.calls[0]?.[0]
    if (opened === undefined) throw new Error('数式を開けなかった')
    expect(opened.mode).toBe('inline')

    expect(handle.runCommand('toggleMathDisplay')).toBe(true)
    expect(handle.hasMath(opened.target)).toBe(true)
    press(editor, 'Enter')
    expect(onMathOpen.mock.calls[1]?.[0]).toMatchObject({ target: opened.target, mode: 'display' })
    expect(handle.updateMath(opened.target, { src: 'y', syntax: 'latex' })).toBe('updated')
    expect(store.getSnapshot().document.body[0]).toMatchObject({
      children: [
        { text: 'a' },
        { type: 'math', id: inline.id, display: true, src: 'y', syntax: 'latex' },
        { text: 'b' },
      ],
    })
  })

  it('数式の欠けた ID と、前の段落や式と重複する ID を付け直す', () => {
    const { editor, store } = mount(withBothMaths)
    editor.commands.insertContentAt(7, [
      { type: 'math', attrs: { display: true } },
      { type: 'math', attrs: { id: 'p-1', display: true } },
      { type: 'math', attrs: { id: display.id, display: true } },
    ])
    store.flush()
    expect(store.getSnapshot().document.body[1]).toMatchObject({
      children: [{ id: display.id }, { id: 'new-1' }, { id: 'new-2' }, { id: 'new-3' }],
    })
  })

  it('通知待ちの前の編集と数式の確定を別の Undo にし、Undo・Redo が対象を失効させる', () => {
    const { editor, handle, store, onMathOpen, commit } = mount()
    editor.commands.setNodeSelection(2)
    press(editor, 'Enter')
    const opened = onMathOpen.mock.calls[0]?.[0]
    if (opened === undefined) throw new Error('数式を開けなかった')
    editor.view.dispatch(editor.state.tr.insertText('x', 1))

    expect(handle.updateMath(opened.target, { src: 'b^2', syntax: 'latex' })).toBe('updated')
    expect(commit).toHaveBeenCalledTimes(2)
    expect(commit.mock.calls[1]?.[1]?.isIsolated).toBe(true)
    const modified = store.getSnapshot().document
    expect(modified.body[0]).toMatchObject({ children: [{ text: 'xa' }, { src: 'b^2' }, { text: 'b' }] })

    expect(handle.hasMath(opened.target)).toBe(true)
    expect(handle.runCommand('undo')).toBe(true)
    expect(handle.hasMath(opened.target)).toBe(false)
    expect(handle.updateMath(opened.target, opened)).toBe('invalid')
    expect(store.getSnapshot().document.body[0]).toMatchObject({ children: [{ text: 'xa' }, inline, { text: 'b' }] })
    editor.commands.setNodeSelection(3)
    press(editor, 'Enter')
    const afterUndo = onMathOpen.mock.calls[1]?.[0]
    if (afterUndo === undefined) throw new Error('Undo の後で数式を開けなかった')

    expect(handle.runCommand('redo')).toBe(true)
    expect(handle.updateMath(afterUndo.target, afterUndo)).toBe('invalid')
    expect(store.getSnapshot().document).toBe(modified)
  })

  it('同じ位置の数式への置換と、同じ文書の load でも元の対象は失効する', () => {
    const { editor, handle, store, onMathOpen, commit } = mount()
    editor.commands.setNodeSelection(2)
    press(editor, 'Enter')
    const opened = onMathOpen.mock.calls[0]?.[0]
    if (opened === undefined) throw new Error('数式を開けなかった')
    const replacement = editor.state.schema.nodes.math?.create({
      id: 'rep-1',
      display: false,
      src: 'replacement',
      syntax: 'latex',
    })
    if (replacement === undefined) throw new Error('数式のノード型が無い')
    editor.view.dispatch(editor.state.tr.replaceWith(2, 3, replacement))
    expect(handle.hasMath(opened.target)).toBe(false)
    expect(handle.updateMath(opened.target, opened)).toBe('invalid')
    expect(commit).not.toHaveBeenCalled()

    editor.commands.setNodeSelection(2)
    press(editor, 'Enter')
    const replaced = onMathOpen.mock.calls[1]?.[0]
    if (replaced === undefined) throw new Error('置換後の数式を開けなかった')
    store.flush()
    const current = store.getSnapshot().document
    store.load(current, null, null)
    expect(handle.hasMath(replaced.target)).toBe(false)
    expect(handle.updateMath(replaced.target, replaced)).toBe('invalid')
    expect(store.getSnapshot().document).toBe(current)
    expect(commit).toHaveBeenCalledOnce()
  })

  it('updateMath は同じ値では履歴を作らず unchanged を返し、IME 変換中は invalid を返す', () => {
    const { editor, handle, store, onMathOpen, commit } = mount()
    editor.commands.setNodeSelection(2)
    press(editor, 'Enter')
    const opened = onMathOpen.mock.calls[0]?.[0]
    if (opened === undefined) throw new Error('数式を開けなかった')

    expect(handle.updateMath(opened.target, { src: opened.src, syntax: opened.syntax })).toBe('unchanged')
    expect(store.getSnapshot().canUndo).toBe(false)
    expect(commit).not.toHaveBeenCalled()

    editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    expect(handle.updateMath(opened.target, { src: 'z', syntax: 'typst' })).toBe('invalid')
    expect(commit).not.toHaveBeenCalled()
  })

  it('式を選択したままフォーカスを戻し、右矢印で式の後ろへ進める', () => {
    const { editor, handle, store, commit } = mount()
    editor.commands.setNodeSelection(2)
    handle.focus()
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    press(editor, 'ArrowRight')
    expect(editor.state.selection).toBeInstanceOf(TextSelection)
    expect(editor.state.selection.from).toBe(3)

    editor.commands.setNodeSelection(6)
    press(editor, 'ArrowRight')
    expect(editor.state.selection).toBeInstanceOf(TextSelection)
    expect(editor.state.selection.from).toBe(7)
    expect(editor.state.selection.$from.parent.type.name).toBe('paragraph')
    store.flush()
    expect(commit).not.toHaveBeenCalled()
  })

  it('段落内の display: true 数式が見出しに入ると、id・src・syntax を保ったままインラインにする', () => {
    const expectedInlineMath = { type: 'math', id: 'm-1', src: 'sum_i i', syntax: 'typst' }

    // (1) ブロック変換コマンドで見出しにする
    const byCommand = mount({
      ...createTestDocument([]),
      body: [{ type: 'paragraph', id: 'p-1', children: [display] }],
    })
    byCommand.editor.commands.setTextSelection(1)
    expect(byCommand.handle.runCommand('toggleHeading1')).toBe(true)
    byCommand.store.flush()
    expect(byCommand.store.getSnapshot().document.body).toEqual([
      { type: 'heading', id: 'p-1', level: 1, children: [expectedInlineMath] },
    ])

    // (2) 段落先頭の `# ` 入力規則で見出しにする（直後の Backspace で規則を取り消すと display: true も戻る）
    const byInputRule = mount({
      ...createTestDocument([]),
      body: [{ type: 'paragraph', id: 'p-1', children: [display] }],
    })
    byInputRule.editor.commands.setTextSelection(1)
    typeText(byInputRule.editor, '# ')
    byInputRule.store.flush()
    expect(byInputRule.store.getSnapshot().document.body).toEqual([
      { type: 'heading', id: 'p-1', level: 1, children: [expectedInlineMath] },
    ])
    press(byInputRule.editor, 'Backspace')
    byInputRule.store.flush()
    expect(byInputRule.store.getSnapshot().document.body).toEqual([
      { type: 'paragraph', id: 'p-1', children: [{ type: 'text', text: '# ' }, display] },
    ])
    expect(byInputRule.editor.state.doc.nodeAt(3)?.attrs).toMatchObject({ id: 'm-1', display: true })

    // (3) 見出し直後の段落先頭の Backspace で見出しに結合する
    const byBackspace = mount({
      ...createTestDocument([]),
      body: [
        { type: 'heading', id: 'h-1', level: 1, children: [{ type: 'text', text: '題' }] },
        { type: 'paragraph', id: 'p-2', children: [display] },
      ],
    })
    byBackspace.editor.commands.setTextSelection(4)
    press(byBackspace.editor, 'Backspace')
    byBackspace.store.flush()
    expect(byBackspace.store.getSnapshot().document.body).toEqual([
      { type: 'heading', id: 'h-1', level: 1, children: [{ type: 'text', text: '題' }, expectedInlineMath] },
    ])
  })
})

describe('段落の中の別行数式のキー操作', () => {
  const paragraph = (before: string, after: string, hasAdjacent = false): TepstDocument => ({
    ...createTestDocument([]),
    body: [
      {
        type: 'paragraph',
        id: 'p-1',
        children: [
          ...(before === '' ? [] : [{ type: 'text', text: before }]),
          display,
          ...(hasAdjacent ? [{ ...display, id: 'm-2' }] : []),
          ...(after === '' ? [] : [{ type: 'text', text: after }]),
        ],
      },
    ],
  })

  const placements = [
    { name: '先頭', before: '', after: 'b' },
    { name: '途中', before: 'a', after: 'b' },
    { name: '末尾', before: 'a', after: '' },
    { name: '数式だけ', before: '', after: '' },
    { name: '連続', before: 'a', after: 'b', hasAdjacent: true },
  ]

  it.each(placements)('$name で別行表示を保ち、左右の移動と範囲選択ができる', ({ before, after, hasAdjacent }) => {
    const { editor } = mount(paragraph(before, after, hasAdjacent))
    const from = before.length + 1
    const element = editor.view.nodeDOM(from)
    expect(element instanceof HTMLSpanElement && element.classList.contains('tepst-math--display')).toBe(true)
    vi.spyOn(editor.view, 'endOfTextblock').mockReturnValue(false)
    editor.commands.setTextSelection(from)
    press(editor, 'ArrowRight')
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    expect(editor.state.selection.from).toBe(from)
    press(editor, 'ArrowRight')
    expect(editor.state.selection).toBeInstanceOf(TextSelection)
    expect(editor.state.selection.from).toBe(from + 1)
    press(editor, 'ArrowLeft')
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    press(editor, 'ArrowLeft')
    expect(editor.state.selection).toBeInstanceOf(TextSelection)
    expect(editor.state.selection.from).toBe(from)
    press(editor, 'ArrowRight', { shiftKey: true })
    expect(editor.state.selection.to).toBe(from + 1)
    expect(element instanceof Element && element.classList.contains('tepst-math--range-selected')).toBe(true)
  })

  const deletionCases = placements.flatMap((placement) => [
    { ...placement, key: 'Delete', offset: 0 } as const,
    { ...placement, key: 'Backspace', offset: 1 } as const,
  ])
  it.each(deletionCases)(
    '$name で $key を押すと隣の式だけが消え、Undo で同じ位置に戻す',
    ({ before, after, hasAdjacent, key, offset }) => {
      const document = paragraph(before, after, hasAdjacent)
      const { editor, handle, store } = mount(document)
      vi.spyOn(editor.view, 'endOfTextblock').mockReturnValue(false)
      const cursor = before.length + 1 + offset
      editor.commands.setTextSelection(cursor)
      expect(press(editor, key)).toBe(true)
      expect(editor.state.doc.firstChild?.textContent).toBe(before + after)
      expect(editor.view.dom.querySelectorAll('.tepst-math--display')).toHaveLength(hasAdjacent === true ? 1 : 0)
      if (hasAdjacent === true) expect(editor.state.doc.nodeAt(before.length + 1)?.attrs).toMatchObject({ id: 'm-2' })
      expect(handle.runCommand('undo')).toBe(true)
      expect(editor.state.selection.from).toBe(cursor)
      expect(store.getSnapshot().document).toEqual(document)
    },
  )

  const splitCases = placements.flatMap((placement) =>
    Array.from({ length: placement.hasAdjacent === true ? 3 : 2 }, (_item, offset) => ({ ...placement, offset })),
  )
  it.each(splitCases)(
    '$name で数式付近の位置 $offset から Enter で段落を分ける',
    ({ before, after, hasAdjacent, offset }) => {
      const document = paragraph(before, after, hasAdjacent)
      const { editor, handle, store } = mount(document)
      const cursor = before.length + 1 + offset
      const contentSize = editor.state.doc.firstChild?.content.size
      editor.commands.setTextSelection(cursor)
      press(editor, 'Enter')
      store.flush()
      if (cursor === 1 || cursor - 1 === contentSize) {
        // 空の段落を足しただけなら正本は変わらず、履歴に残らない（#193）。
        expect(store.getSnapshot().document.body).toHaveLength(1)
        expect(handle.canRunCommand('undo')).toBe(false)
      } else {
        expect(editor.state.doc.firstChild?.content.size).toBe(cursor - 1)
        expect(store.getSnapshot().document.body).toHaveLength(2)
        expect(handle.runCommand('undo')).toBe(true)
      }
      expect(store.getSnapshot().document).toEqual(document)
    },
  )

  it.each([
    { name: '先頭', before: '', after: 'b', from: 1, key: 'ArrowDown', next: 2 },
    { name: '末尾', before: 'a', after: '', from: 3, key: 'ArrowUp', next: 2 },
  ] as const)('$name の別行数式も上下キーで選び、隣のテキストへ進める', ({ before, after, from, key, next }) => {
    const { editor } = mount(paragraph(before, after))
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue(null)
    editor.commands.setTextSelection(from)
    press(editor, key)
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    expect(editor.state.selection.from).toBe(before.length + 1)
    press(editor, key)
    expect(editor.state.selection).toBeInstanceOf(TextSelection)
    expect(editor.state.selection.from).toBe(next)
  })

  it('長い文書の途中でも、高い複数行の式を飛ばさず、式の前の横位置を次の行へ引き継ぐ', () => {
    const before = 'before'
    const source = 'a+b\nc+d\ne+f'
    const padding = createTestDocument(Array.from({ length: 1000 }, () => '本文'))
    const { editor } = mount({
      ...padding,
      body: [
        ...padding.body,
        {
          type: 'paragraph',
          id: 'large',
          children: [
            { type: 'text', text: before },
            { ...display, src: source },
            { type: 'text', text: 'after' },
          ],
        },
      ],
    })
    const from = editor.state.doc.content.size - (1 + 1 + 'after'.length)
    const element = editor.view.nodeDOM(from)
    if (!(element instanceof HTMLElement)) throw new Error('数式が見つからない')
    vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 50, 650, 420))
    const coords = vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ top: 30, bottom: 50, left: 75, right: 75 })
    const hit = vi.spyOn(editor.view, 'posAtCoords').mockImplementation(({ top }) => {
      if (top >= 50 && top <= 470) return null
      return { pos: top < 50 ? from - 2 : from + 3, inside: from - before.length - 1 }
    })

    editor.commands.setTextSelection(from)
    press(editor, 'ArrowDown')
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    expect(editor.state.selection.from).toBe(from)
    expect(coords).toHaveBeenCalledWith(from, -1)
    press(editor, 'ArrowDown')
    expect(hit).toHaveBeenLastCalledWith({ left: 75, top: 474 })
    expect(editor.state.selection).toBeInstanceOf(TextSelection)
    expect(editor.state.selection.from).toBe(from + 3)

    editor.commands.setTextSelection(from + 1)
    press(editor, 'ArrowUp')
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    press(editor, 'ArrowUp')
    expect(hit).toHaveBeenLastCalledWith({ left: 75, top: 46 })
    expect(editor.state.selection.from).toBe(from - 2)

    // 数式の手前の行が画面外なら、手前の別段落に飛ばず同じ段落の端に置く。
    editor.commands.setNodeSelection(from)
    hit.mockReturnValue({ pos: from - before.length - 2, inside: from - before.length - 4 })
    press(editor, 'ArrowUp')
    expect(editor.state.selection).toBeInstanceOf(TextSelection)
    expect(editor.state.selection.from).toBe(from)
  })

  it('連続した別行数式を順に選択し、画面外にある段落にも進める', () => {
    const { editor } = mount({
      ...createTestDocument([]),
      body: [
        { type: 'paragraph', id: 'p-0', children: [{ ...display, id: 'm-0' }] },
        ...paragraph('', '', true).body,
        { type: 'paragraph', id: 'p-2', children: [{ type: 'text', text: '後' }] },
      ],
    })
    vi.spyOn(editor.view, 'posAtCoords').mockReturnValue(null)
    editor.commands.setTextSelection(1)
    for (const position of [1, 4, 5]) {
      press(editor, 'ArrowDown')
      expect(editor.state.selection).toBeInstanceOf(NodeSelection)
      expect(editor.state.selection.from).toBe(position)
    }
    press(editor, 'ArrowDown')
    expect(editor.state.selection).toBeInstanceOf(TextSelection)
    expect(editor.state.selection.from).toBe(8)
    editor.commands.setNodeSelection(4)
    press(editor, 'ArrowUp')
    expect(editor.state.selection).toBeInstanceOf(NodeSelection)
    expect(editor.state.selection.from).toBe(1)
  })
})
