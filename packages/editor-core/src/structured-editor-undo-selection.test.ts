// 初版: Claude Code / Sonnet 5.5 / 2026-11-20 (#304)
// @vitest-environment happy-dom
// Undo/Redo の後の選択範囲（04 §4.2）: Undo は取り消した段の編集前の選択範囲、Redo は編集後の選択範囲に戻す
import { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createDocStore } from './doc-store'
import { mountStructuredEditor } from './structured-editor'
import { createTestDocument } from './test-document'

import type { MathOpenRequest } from './math-editing'
import type { StructuredEditor } from './structured-editor'
import type { TepstDocument } from '@tepst/platform'

const DELAY_MS = 150

const editors: StructuredEditor[] = []

const mount = (document: TepstDocument, onMathOpen?: (request: MathOpenRequest) => void) => {
  const store = createDocStore({ document })
  const element = window.document.createElement('div')
  window.document.body.append(element)
  let nextId = 0
  const handle = mountStructuredEditor(element, store, {
    createBlockId: () => `new-${String(++nextId)}`,
    ...(onMathOpen === undefined ? {} : { onMathOpen }),
  })
  editors.push(handle)
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!(editor instanceof Editor)) throw new TypeError('Tiptap のエディタが取り付けられていない')
  return { store, editor, handle }
}

/** 1 文字ずつ、選択範囲を置き換えて打つ */
const typeText = (editor: Editor, value: string): void => {
  for (const char of value) {
    const { from, to } = editor.state.selection
    editor.view.dispatch(editor.state.tr.insertText(char, from, to))
  }
}

/** カーソルの前（Backspace）か後ろ（Delete）の 1 文字を消す。段落をまたぐ結合は、キーの処理（keyboardShortcut）に任せる */
const erase = (editor: Editor, key: 'Backspace' | 'Delete'): void => {
  const { $from } = editor.state.selection
  const isBackspace = key === 'Backspace'
  const isInside = isBackspace ? $from.parentOffset > 0 : $from.pos < $from.end()
  if (!isInside) {
    editor.commands.keyboardShortcut(key)
    return
  }
  const [from, to] = isBackspace ? [$from.pos - 1, $from.pos] : [$from.pos, $from.pos + 1]
  editor.view.dispatch(editor.state.tr.delete(from, to))
}

const range = (editor: Editor): [number, number] => [editor.state.selection.from, editor.state.selection.to]

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  for (const handle of editors.splice(0)) handle.destroy()
  window.document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('Undo/Redo の後の選択範囲', () => {
  it('同じ文字の間で Backspace して Undo すると、カーソルは 2 つの文字の間に戻る（#304 の再現手順）', () => {
    const { store, editor } = mount(createTestDocument(['aa']))
    editor.commands.setTextSelection(2)
    erase(editor, 'Backspace')
    vi.advanceTimersByTime(DELAY_MS)
    expect(store.getSnapshot().document).toEqual(createTestDocument(['a']))

    store.undo()

    expect(store.getSnapshot().document).toEqual(createTestDocument(['aa']))
    expect(range(editor)).toEqual([2, 2])
  })

  it('本文の途中で打って Undo すると、末尾でなく編集した位置にカーソルがある', () => {
    const { store, editor } = mount(createTestDocument(['abc', 'def', 'ghi']))
    editor.commands.setTextSelection(7)
    typeText(editor, 'x')
    vi.advanceTimersByTime(DELAY_MS)

    store.undo()

    expect(store.getSnapshot().document).toEqual(createTestDocument(['abc', 'def', 'ghi']))
    expect(range(editor)).toEqual([7, 7])
  })

  it('最初の編集（履歴の最初の段）を Undo しても、末尾に飛ばない', () => {
    const { store, editor } = mount(createTestDocument(['abcdef']))
    editor.commands.setTextSelection(3)
    typeText(editor, 'x')
    vi.advanceTimersByTime(DELAY_MS)
    expect(store.getSnapshot().canUndo).toBe(true)

    store.undo()

    expect(store.getSnapshot()).toMatchObject({ canUndo: false, canRedo: true })
    expect(range(editor)).toEqual([3, 3])
  })

  it('編集の後でカーソルを動かしてから Undo しても、取り消した箇所に戻る', () => {
    const { store, editor } = mount(createTestDocument(['abcdef']))
    editor.commands.setTextSelection(3)
    typeText(editor, 'x')
    vi.advanceTimersByTime(DELAY_MS)
    editor.commands.setTextSelection(7)

    store.undo()

    expect(range(editor)).toEqual([3, 3])
  })

  it('Redo は、編集の後の選択範囲に戻る', () => {
    const { store, editor } = mount(createTestDocument(['abcdef']))
    editor.commands.setTextSelection(3)
    typeText(editor, 'xy')
    vi.advanceTimersByTime(DELAY_MS)
    editor.commands.setTextSelection(1)
    store.undo()

    store.redo()

    expect(store.getSnapshot().document).toEqual(createTestDocument(['abxycdef']))
    expect(range(editor)).toEqual([5, 5])
  })

  it('500ms 以内にまとめた段の Undo は、最初の打鍵の前の位置に戻る', () => {
    const { store, editor } = mount(createTestDocument(['abcdef']))
    editor.commands.setTextSelection(3)
    typeText(editor, 'x')
    vi.advanceTimersByTime(DELAY_MS)
    typeText(editor, 'y')
    vi.advanceTimersByTime(DELAY_MS)
    expect(store.getSnapshot().document).toEqual(createTestDocument(['abxycdef']))

    store.undo()

    expect(store.getSnapshot()).toMatchObject({ document: createTestDocument(['abcdef']), canUndo: false })
    expect(range(editor)).toEqual([3, 3])
  })

  it('範囲を選んで打ち換えた後の Undo は、その範囲を選択した状態に戻す', () => {
    const { store, editor } = mount(createTestDocument(['abcdef']))
    editor.commands.setTextSelection({ from: 2, to: 4 })
    typeText(editor, 'x')
    vi.advanceTimersByTime(DELAY_MS)
    expect(store.getSnapshot().document).toEqual(createTestDocument(['axdef']))

    store.undo()

    expect(range(editor)).toEqual([2, 4])
  })

  it.each([
    { name: '3 つ並ぶ文字の真ん中の Backspace', texts: ['aaa'], at: 2, key: 'Backspace' },
    { name: '同じ文字の前方削除（Delete）', texts: ['aaa'], at: 1, key: 'Delete' },
    { name: '改行をまたいで並ぶ文字（段落の結合）', texts: ['a', 'a'], at: 4, key: 'Backspace' },
    { name: '改行をまたいで並ぶ文字の前方削除', texts: ['a', 'a'], at: 2, key: 'Delete' },
  ] as const)('同じ文字が並んでも曖昧にならない: $name', ({ texts, at, key }) => {
    const { store, editor } = mount(createTestDocument(texts))
    editor.commands.setTextSelection(at)
    erase(editor, key)
    vi.advanceTimersByTime(DELAY_MS)
    expect(store.getSnapshot().canUndo).toBe(true)

    store.undo()

    expect(store.getSnapshot().document).toEqual(createTestDocument(texts))
    expect(range(editor)).toEqual([at, at])
  })

  it('数式の確定（updateMath）の Undo/Redo で、選択範囲が確定の前後に戻る', () => {
    const inline = { type: 'math', id: 'm-1', src: 'x', syntax: 'typst' } as const
    let opened: MathOpenRequest | undefined
    const document: TepstDocument = {
      ...createTestDocument([]),
      body: [
        { type: 'paragraph', id: 'p-1', children: [{ type: 'text', text: 'ab' }, inline, { type: 'text', text: 'c' }] },
      ],
    }
    const { store, editor, handle } = mount(document, (request) => {
      opened = request
    })
    editor.commands.setNodeSelection(3)
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    Object.defineProperty(enter, 'keyCode', { value: 13 })
    editor.view.dom.dispatchEvent(enter)
    if (opened === undefined) throw new Error('数式を開けなかった')
    const before = editor.state.selection
    expect(before).toBeInstanceOf(NodeSelection)
    expect(handle.updateMath(opened.target, { src: 'y', syntax: 'typst' })).toBe('updated')
    const after = editor.state.selection

    // カーソルを離れた位置に動かしてから、Undo は確定の直前、Redo は確定の直後の選択範囲に戻す
    editor.commands.setTextSelection(1)
    store.undo()
    expect(range(editor)).toEqual([before.from, before.to])
    editor.commands.setTextSelection(1)
    store.redo()
    expect(range(editor)).toEqual([after.from, after.to])
  })

  it('IME の確定 1 回の Undo は、変換の前の位置に戻る。変換中は Undo を実行しない', () => {
    const { store, editor, handle } = mount(createTestDocument(['abcd']))
    editor.commands.setTextSelection(3)
    const dom = editor.view.dom

    dom.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }))
    editor.view.dispatch(editor.state.tr.insertText('に', 3, 3))
    editor.view.dispatch(editor.state.tr.insertText('ほ', 4, 4))
    expect(handle.runCommand('undo')).toBe(false)
    vi.advanceTimersByTime(1000)
    expect(store.getSnapshot().canUndo).toBe(false)

    dom.dispatchEvent(new CompositionEvent('compositionend', { data: 'にほ' }))
    vi.advanceTimersByTime(1000)
    expect(store.getSnapshot().document).toEqual(createTestDocument(['abにほcd']))
    editor.commands.setTextSelection(1)

    store.undo()

    expect(store.getSnapshot().document).toEqual(createTestDocument(['abcd']))
    expect(range(editor)).toEqual([3, 3])
  })

  it('空の文字ブロックが残っていても、位置がずれない', () => {
    const { store, editor } = mount(createTestDocument(['ab', 'cd']))
    // 'ab' の末尾で Enter して空の段落を作る。本文は変わらないので履歴に残らない
    editor.commands.setTextSelection(3)
    editor.commands.keyboardShortcut('Enter')
    vi.advanceTimersByTime(1000)
    expect(store.getSnapshot().canUndo).toBe(false)

    // 空の段落の中から、その後ろの段落にまたがる範囲を選んで打ち換える。範囲の始点が空の段落の中にある
    const emptyStart = editor.state.selection.from
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, emptyStart, emptyStart + 4)),
    )
    typeText(editor, 'x')
    vi.advanceTimersByTime(DELAY_MS)
    expect(editor.state.doc.textBetween(0, editor.state.doc.content.size, '|')).toBe('ab|x')

    store.undo()

    // 空のブロックの無い文書の位置で、`cd` を選んだ状態に戻る
    expect(store.getSnapshot().document).toEqual(createTestDocument(['ab', 'cd']))
    const [from, to] = range(editor)
    expect(editor.state.doc.textBetween(from, to)).toBe('cd')
  })

  it('文書設定だけの変更を Undo しても、選択範囲は動かない', () => {
    const document = createTestDocument(['abcdef'])
    const { store, editor } = mount(document)
    editor.commands.setTextSelection({ from: 2, to: 5 })
    store.commit({ ...document, settings: { ...document.settings, heading: { numbering: '1' } } })
    expect(store.getSnapshot().canUndo).toBe(true)

    store.undo()

    expect(store.getSnapshot().document).toBe(document)
    expect(range(editor)).toEqual([2, 5])
  })
})
