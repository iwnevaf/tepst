// 初版: Antigravity / Gemini 4 Neon / 2026-11-27 (#431)
// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createDocStore } from './doc-store'
import { mountStructuredEditor } from './structured-editor'
import { createTestDocument } from './test-document'

import type { RawTypstOpenRequest } from './raw-typst-editing'
import type { StructuredEditor } from './structured-editor'
import type { TepstDocument } from '@tepst/platform'

const editors: StructuredEditor[] = []
const EXISTING_ID = '019a3000-0000-7000-8000-000000000010'
const PARAGRAPH_ID = '019a3000-0000-7000-8000-000000000011'
const INITIAL_SRC = '  #let x = 1\n#x  '

const withRawTypst: TepstDocument = {
  ...createTestDocument([]),
  body: [
    { type: 'paragraph', id: PARAGRAPH_ID, children: [{ type: 'text', text: 'hello' }] },
    { type: 'rawTypst', id: EXISTING_ID, src: INITIAL_SRC },
  ],
}

const mount = (document: TepstDocument = withRawTypst) => {
  const store = createDocStore({ document, now: () => 0 })
  const commit = vi.spyOn(store, 'commit')
  const onRawTypstOpen = vi.fn<(request: RawTypstOpenRequest) => void>()
  let nextId = 0
  const createBlockId = vi.fn(() => `new-${String(++nextId)}`)
  const element = window.document.createElement('div')
  window.document.body.append(element)
  const handle = mountStructuredEditor(element, store, { onRawTypstOpen, createBlockId })
  editors.push(handle)
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!(editor instanceof Editor)) throw new TypeError('Tiptap のエディタが取り付けられていない')
  return { store, editor, handle, element, onRawTypstOpen, commit }
}

const pressEnter = (editor: Editor, init: KeyboardEventInit = {}): boolean => {
  const event = new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true, ...init })
  editor.view.dom.dispatchEvent(event)
  return event.defaultPrevented
}

const clickBlock = (editor: Editor, position: number, button = 0): void => {
  const element = editor.view.nodeDOM(position)
  if (!(element instanceof HTMLElement)) throw new TypeError('RawTypst の要素が見つからない')
  const locate = vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: position, inside: position })
  element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button }))
  element.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button }))
  locate.mockRestore()
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  for (const handle of editors.splice(0)) handle.destroy()
  window.document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('RawTypst の挿入と編集', () => {
  it('空の文書に RawTypst ブロックを挿入して選択し、内容と元の装飾・前後空白・# を更新して保持できる', () => {
    const emptyDoc: TepstDocument = { ...createTestDocument([]), body: [] }
    const { store, element, handle, onRawTypstOpen } = mount(emptyDoc)

    expect(handle.canInsertRawTypst()).toBe(true)
    const target = handle.insertRawTypst()
    expect(target).not.toBe(false)
    if (target === false) throw new Error('target expected')

    expect(onRawTypstOpen).not.toHaveBeenCalled()
    expect(handle.canOpenSelectedRawTypst()).toBe(true)
    vi.runAllTimers()
    expect(store.getSnapshot().document.body).toEqual([{ type: 'rawTypst', id: 'new-2', src: '' }])
    expect(element.querySelector('.tepst-raw-typst')?.classList.contains('tepst-raw-typst--empty')).toBe(true)

    const source = '  #let value = 42\r\n#value  \n'
    expect(handle.updateRawTypst(target, source)).toBe(true)
    expect(store.getSnapshot().document.body).toEqual([{ type: 'rawTypst', id: 'new-2', src: source }])
    expect(element.querySelector('.tepst-raw-typst__source')?.textContent).toBe(source)
    expect(element.querySelector('.tepst-raw-typst')?.classList.contains('tepst-raw-typst--empty')).toBe(false)
  })

  it('既存ブロックのクリック・Enter・openSelectedRawTypst で編集欄を開き、右クリックコンテキストにも反映する', () => {
    const { editor, handle, onRawTypstOpen } = mount()
    const rawPos = editor.state.doc.child(0).nodeSize

    clickBlock(editor, rawPos)
    expect(onRawTypstOpen).toHaveBeenCalledTimes(1)
    expect(onRawTypstOpen.mock.calls[0]?.[0].src).toBe(INITIAL_SRC)
    expect(editor.state.selection instanceof NodeSelection && editor.state.selection.from === rawPos).toBe(true)

    expect(pressEnter(editor)).toBe(true)
    expect(onRawTypstOpen).toHaveBeenCalledTimes(2)
    expect(handle.openSelectedRawTypst()).toBe(true)
    expect(onRawTypstOpen).toHaveBeenCalledTimes(3)

    const locate = vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: rawPos, inside: rawPos })
    const point = { left: 12, top: 24 }
    expect(handle.getContext(point)).toMatchObject({ point, isRawTypstSelected: true, isMathSelected: false })
    locate.mockRestore()
  })

  it('ダブルクリックでも同じブロックを開き、mousedown の既定の動作を止める', () => {
    const { editor, onRawTypstOpen } = mount()
    const rawPos = editor.state.doc.child(0).nodeSize
    clickBlock(editor, rawPos)

    const element = editor.view.nodeDOM(rawPos)
    const locate = vi.spyOn(editor.view, 'posAtCoords').mockReturnValue({ pos: rawPos, inside: rawPos })
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    element?.dispatchEvent(event)
    locate.mockRestore()

    expect(event.defaultPrevented).toBe(true)
    const targets = onRawTypstOpen.mock.calls.map(([request]) => request.target)
    expect(targets).toHaveLength(2)
    expect(targets[1]).toBe(targets[0])
  })

  it('既存の RawTypst ブロックを更新すると id を保ち、無変更の確定では AST と Undo 履歴を変えない', () => {
    const { store, editor, handle, commit, onRawTypstOpen } = mount()
    const rawPos = editor.state.doc.child(0).nodeSize

    clickBlock(editor, rawPos)
    const request = onRawTypstOpen.mock.calls[0]?.[0]
    if (request === undefined) throw new Error('open request expected')

    expect(handle.updateRawTypst(request.target, INITIAL_SRC)).toBe(true)
    expect(commit).not.toHaveBeenCalled()
    expect(store.getSnapshot().canUndo).toBe(false)

    const updated = '#lorem(3)\n#heading(numbering: none)[x]'
    expect(handle.updateRawTypst(request.target, updated)).toBe(true)
    expect(commit).toHaveBeenCalledTimes(1)
    expect(store.getSnapshot().document.body[1]).toEqual({ type: 'rawTypst', id: EXISTING_ID, src: updated })
    expect(store.getSnapshot().canUndo).toBe(true)

    expect(handle.runCommand('undo')).toBe(true)
    expect(store.getSnapshot().document.body[1]).toEqual({ type: 'rawTypst', id: EXISTING_ID, src: INITIAL_SRC })
    expect(handle.runCommand('redo')).toBe(true)
    expect(store.getSnapshot().document.body[1]).toEqual({ type: 'rawTypst', id: EXISTING_ID, src: updated })
  })

  it('段落の途中・引用・リスト項目・表のセルの中でも RawTypst を挿入できる', () => {
    const nestedDoc: TepstDocument = {
      ...createTestDocument([]),
      body: [
        { type: 'paragraph', id: 'p-split', children: [{ type: 'text', text: 'abcd' }] },
        {
          type: 'blockquote',
          id: 'q-1',
          children: [{ type: 'paragraph', id: 'qp-1', children: [{ type: 'text', text: 'quote' }] }],
        },
        {
          type: 'bulletList',
          id: 'l-1',
          items: [
            { id: 'i-1', children: [{ type: 'paragraph', id: 'lp-1', children: [{ type: 'text', text: 'item' }] }] },
          ],
        },
        {
          type: 'table',
          id: 't-1',
          rows: [
            {
              id: 'r-1',
              cells: [
                {
                  id: 'c-1',
                  children: [{ type: 'paragraph', id: 'tp-1', children: [{ type: 'text', text: 'cell' }] }],
                },
              ],
            },
          ],
        },
      ],
    }
    const { store, editor, handle } = mount(nestedDoc)

    // 段落 `abcd` の途中で挿入すると前後に分かれる
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 3)))
    expect(handle.insertRawTypst()).not.toBe(false)
    vi.runAllTimers()
    expect(store.getSnapshot().document.body.slice(0, 3)).toEqual([
      { type: 'paragraph', id: 'p-split', children: [{ type: 'text', text: 'ab' }] },
      { type: 'rawTypst', id: 'new-1', src: '' },
      { type: 'paragraph', id: 'new-2', children: [{ type: 'text', text: 'cd' }] },
    ])

    const findTextEnd = (targetText: string): number => {
      let found = -1
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === targetText) found = pos + node.text.length
      })
      if (found < 0) throw new Error(`テキスト ${targetText} が見つからない`)
      return found
    }

    // 引用の中でも挿入できる
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, findTextEnd('quote'))))
    expect(handle.canInsertRawTypst()).toBe(true)
    expect(handle.insertRawTypst()).not.toBe(false)
    vi.runAllTimers()
    expect(store.getSnapshot().document.body[3]).toEqual({
      type: 'blockquote',
      id: 'q-1',
      children: [
        { type: 'paragraph', id: 'qp-1', children: [{ type: 'text', text: 'quote' }] },
        { type: 'rawTypst', id: 'new-3', src: '' },
      ],
    })

    // リスト項目の中でも挿入できる
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, findTextEnd('item'))))
    expect(handle.canInsertRawTypst()).toBe(true)
    expect(handle.insertRawTypst()).not.toBe(false)
    vi.runAllTimers()
    expect(store.getSnapshot().document.body[4]).toEqual({
      type: 'bulletList',
      id: 'l-1',
      items: [
        {
          id: 'i-1',
          children: [
            { type: 'paragraph', id: 'lp-1', children: [{ type: 'text', text: 'item' }] },
            { type: 'rawTypst', id: 'new-4', src: '' },
          ],
        },
      ],
    })

    // 表のセルの中でも挿入できる
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, findTextEnd('cell'))))
    expect(handle.canInsertRawTypst()).toBe(true)
    expect(handle.insertRawTypst()).not.toBe(false)
    vi.runAllTimers()
    const table = store.getSnapshot().document.body[5]
    expect(table).toEqual({
      type: 'table',
      id: 't-1',
      rows: [
        {
          id: 'r-1',
          cells: [
            {
              id: 'c-1',
              children: [
                { type: 'paragraph', id: 'tp-1', children: [{ type: 'text', text: 'cell' }] },
                { type: 'rawTypst', id: 'new-5', src: '' },
              ],
            },
          ],
        },
      ],
    })
  })

  it('末尾の RawTypst を選択中に右・下矢印や Mod-Enter で後続段落へ進め、未入力なら空段落が残らない', () => {
    const pressKey = (editor: Editor, key: string, init: KeyboardEventInit = {}): boolean => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
      editor.view.dom.dispatchEvent(event)
      return event.defaultPrevented
    }

    // 空の文書に挿入した末尾の RawTypst から ArrowRight で後ろに段落を作れる
    const emptyDoc: TepstDocument = { ...createTestDocument([]), body: [] }
    const first = mount(emptyDoc)
    const target = first.handle.insertRawTypst()
    expect(target).not.toBe(false)
    if (target === false) throw new Error('target expected')
    expect(first.handle.updateRawTypst(target, '#let a = 1')).toBe(true)

    expect(pressKey(first.editor, 'ArrowRight')).toBe(true)
    expect(first.editor.state.selection.$from.parent.type.name).toBe('paragraph')

    // 何も打たずに RawTypst に戻ると空の段落は消えて AST に残らない
    first.editor.view.dispatch(first.editor.state.tr.setSelection(NodeSelection.create(first.editor.state.doc, 0)))
    vi.runAllTimers()
    expect(first.store.getSnapshot().document.body).toEqual([{ type: 'rawTypst', id: 'new-2', src: '#let a = 1' }])

    // 再度 ArrowDown で後ろに段落を作り、文字を入力すると新しい段落が追加される
    expect(pressKey(first.editor, 'ArrowDown')).toBe(true)
    first.editor.commands.insertContent('続きの本文')
    vi.runAllTimers()
    expect(first.store.getSnapshot().document.body).toEqual([
      { type: 'rawTypst', id: 'new-2', src: '#let a = 1' },
      { type: 'paragraph', id: expect.any(String) as string, children: [{ type: 'text', text: '続きの本文' }] },
    ])

    // 後ろに段落があるときは Mod-Enter で直後に新しい段落を挿入できる
    const followedDoc: TepstDocument = {
      ...createTestDocument([]),
      body: [
        { type: 'rawTypst', id: EXISTING_ID, src: '#let b = 2' },
        { type: 'paragraph', id: PARAGRAPH_ID, children: [{ type: 'text', text: 'after' }] },
      ],
    }
    const second = mount(followedDoc)
    second.editor.view.dispatch(second.editor.state.tr.setSelection(NodeSelection.create(second.editor.state.doc, 0)))
    expect(pressKey(second.editor, 'Enter', { ctrlKey: true })).toBe(true)
    second.editor.commands.insertContent('間の本文')
    vi.runAllTimers()
    expect(second.store.getSnapshot().document.body).toEqual([
      { type: 'rawTypst', id: EXISTING_ID, src: '#let b = 2' },
      { type: 'paragraph', id: expect.any(String) as string, children: [{ type: 'text', text: '間の本文' }] },
      { type: 'paragraph', id: PARAGRAPH_ID, children: [{ type: 'text', text: 'after' }] },
    ])
  })

  it('IME の変換中は挿入・クリック開封・更新を行わず、削除や load で対象が失効する', () => {
    const { store, editor, handle, onRawTypstOpen } = mount()
    const rawPos = editor.state.doc.child(0).nodeSize

    editor.view.dom.dispatchEvent(new Event('compositionstart'))
    expect(handle.canInsertRawTypst()).toBe(false)
    expect(handle.insertRawTypst()).toBe(false)
    clickBlock(editor, rawPos)
    expect(onRawTypstOpen).not.toHaveBeenCalled()

    editor.view.dom.dispatchEvent(new Event('compositionend'))
    clickBlock(editor, rawPos)
    const target = onRawTypstOpen.mock.calls[0]?.[0].target
    if (target === undefined) throw new Error('target expected')
    expect(handle.hasRawTypst(target)).toBe(true)

    editor.view.dispatch(editor.state.tr.delete(rawPos, rawPos + 1))
    expect(handle.hasRawTypst(target)).toBe(false)
    expect(handle.updateRawTypst(target, 'next')).toBe(false)

    // load で文書を作り直した後も、前の文書は元どおり
    store.load({ ...createTestDocument([]), body: [] }, null, null)
    expect(handle.hasRawTypst(target)).toBe(false)
  })
})
