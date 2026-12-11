// @vitest-environment happy-dom
// 初版: Claude Code / Opus 5.5 / 2026-11-28 (#436)
//
// ProseMirror が既定の動作を止めるキー（PC で Ctrl だけ、macOS で ⌘ だけを押した B・I・Y・Z。`captureKeyDown`）を、
// アプリのショートカット（app-core の `edit.*`。04 §5.7）に渡す。ProseMirror が既定の動作を止めると、アプリ全体のリスナーは
// ほかが扱ったキーとして何もしないので、エディタはこれらのキーを ProseMirror に渡さず、既定の動作も止めずに通す。
// 代わりに、ブラウザの既定の書式の入力（`beforeinput` の `format*`）を止める。
//
// ProseMirror に渡したかは、キーマップを呼ぶ `someProp('handleKeyDown')` が呼ばれたかで確かめる。

import { afterEach, describe, expect, it, vi } from 'vitest'

import { destroyMountedEditors, documentWithBody, mountEditor } from './test-table-editor'

import type { Editor } from '@tiptap/core'

afterEach(() => {
  vi.restoreAllMocks()
  destroyMountedEditors()
})

/** キーを押し、既定の動作を止めたかと、ProseMirror のキーマップ（`handleKeyDown`）まで渡したかを返す */
const press = (editor: Editor, init: KeyboardEventInit): { isPrevented: boolean; isPassedToProseMirror: boolean } => {
  const someProp = vi.spyOn(editor.view, 'someProp')
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  editor.view.dom.dispatchEvent(event)
  const isPassedToProseMirror = someProp.mock.calls.some(([name]) => name === 'handleKeyDown')
  someProp.mockRestore()
  return { isPrevented: event.defaultPrevented, isPassedToProseMirror }
}

const mount = (): Editor => {
  const { editor } = mountEditor(
    documentWithBody([{ type: 'paragraph', id: 'p', children: [{ type: 'text', text: 'abc' }] }]),
  )
  editor.commands.selectAll()
  return editor
}

/** 動いている OS を macOS にする（ProseMirror と同じく `navigator.platform` で見る） */
const useMacPlatform = (): void => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel')
}

describe('ProseMirror が既定の動作を止めるキー（#436）', () => {
  it.each([
    ['Ctrl+B', { key: 'b', keyCode: 66, ctrlKey: true }],
    ['Ctrl+I', { key: 'i', keyCode: 73, ctrlKey: true }],
    ['Ctrl+Y', { key: 'y', keyCode: 89, ctrlKey: true }],
    ['Ctrl+Z', { key: 'z', keyCode: 90, ctrlKey: true }],
  ] as const)('PC の %s は、ProseMirror に渡さず、既定の動作も止めずにアプリのリスナーへ通す', (_name, init) => {
    const editor = mount()
    const { doc } = editor.state
    expect(press(editor, init)).toEqual({ isPrevented: false, isPassedToProseMirror: false })
    expect(editor.state.doc.eq(doc)).toBe(true)
  })

  it.each([
    ['⌘B', { key: 'b', keyCode: 66, metaKey: true }],
    ['⌘Z', { key: 'z', keyCode: 90, metaKey: true }],
  ] as const)('macOS の %s も、ProseMirror に渡さずに通す', (_name, init) => {
    useMacPlatform()
    const editor = mount()
    expect(press(editor, init).isPassedToProseMirror).toBe(false)
  })

  it('macOS の Ctrl+B（⌘ でない）は ProseMirror に渡す（ProseMirror が Emacs 風のカーソルの移動に使う）', () => {
    useMacPlatform()
    const editor = mount()
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- ProseMirror が keyCode で見るので、実際のキーと同じく付ける
    expect(press(editor, { key: 'b', keyCode: 66, ctrlKey: true }).isPassedToProseMirror).toBe(true)
  })

  it.each([
    ['Ctrl+Shift+B', { key: 'B', keyCode: 66, ctrlKey: true, shiftKey: true }],
    ['Ctrl+Alt+B', { key: 'b', keyCode: 66, ctrlKey: true, altKey: true }],
    ['PC の ⌘B（Meta）', { key: 'b', keyCode: 66, metaKey: true }],
  ] as const)('%s は、これまでどおり ProseMirror に渡す', (_name, init) => {
    const editor = mount()
    expect(press(editor, init).isPassedToProseMirror).toBe(true)
  })

  // Ctrl+Enter は、ProseMirror のキー（コードブロックを抜ける・選択中の RawTypst の後ろに段落を作る）が扱うときだけ ProseMirror に渡す。
  // それ以外では ProseMirror の `captureKeyDown` が Enter を止めてしまい、アプリ全体のリスナー（table.addRowAfter。04 §4.7.8）に届かない（#384）
  const ctrlEnter = { key: 'Enter', keyCode: 13, ctrlKey: true } as const

  it('Ctrl+Enter は、段落では ProseMirror に渡さず、既定の動作も止めずにアプリのリスナーへ通す（#384）', () => {
    const editor = mount()
    const { doc } = editor.state
    expect(press(editor, ctrlEnter)).toEqual({ isPrevented: false, isPassedToProseMirror: false })
    expect(editor.state.doc.eq(doc)).toBe(true)
  })

  it('Ctrl+Enter は、コードブロックの中では ProseMirror に渡して抜ける（#384）', () => {
    const { editor } = mountEditor(documentWithBody([{ type: 'codeBlock', id: 'c', src: 'abc' }]))
    editor.commands.setTextSelection(2)
    expect(press(editor, ctrlEnter)).toEqual({ isPrevented: true, isPassedToProseMirror: true })
    expect(editor.state.doc.childCount).toBe(2)
  })

  it('Ctrl+Enter は、段落とコードブロックにまたがる範囲では、選択の向きによらず同じく、アプリのリスナーへ通す（#384）', () => {
    // `exitCode` は選択の両端が同じコードブロックにあるときだけ動く。それ以外で ProseMirror に渡すと、`captureKeyDown` に止められて何も起きない
    const body = [
      { type: 'paragraph', id: 'p', children: [{ type: 'text', text: 'abc' }] },
      { type: 'codeBlock', id: 'c', src: 'xyz' },
    ] as const
    // 段落の途中（位置 2）から、コードブロックの途中（位置 8）まで
    for (const [anchor, head] of [
      [2, 8],
      [8, 2],
    ] as const) {
      const { editor } = mountEditor(documentWithBody([...body]))
      editor.commands.setTextSelection({ from: anchor, to: head })
      expect(editor.state.selection.$head.parent.type.name, `${String(anchor)}→${String(head)}`).toBe(
        anchor < head ? 'codeBlock' : 'paragraph',
      )
      expect(press(editor, ctrlEnter), `${String(anchor)}→${String(head)}`).toEqual({
        isPrevented: false,
        isPassedToProseMirror: false,
      })
    }
  })

  it('Ctrl+Enter は、選択中の RawTypst では ProseMirror に渡して後ろに段落を作る（#384）', () => {
    const { editor } = mountEditor(documentWithBody([{ type: 'rawTypst', id: 'x', src: '#a' }]))
    editor.commands.setNodeSelection(0)
    expect(press(editor, ctrlEnter)).toEqual({ isPrevented: true, isPassedToProseMirror: true })
    expect(editor.state.doc.childCount).toBe(2)
  })

  it.each(['formatBold', 'formatItalic', 'formatUnderline', 'formatStrikeThrough'])(
    'ブラウザの既定の書式の入力（beforeinput の %s）を止める',
    (inputType) => {
      const editor = mount()
      const event = new InputEvent('beforeinput', { inputType, bubbles: true, cancelable: true })
      editor.view.dom.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(true)
    },
  )
})
