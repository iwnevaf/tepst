// 初版: Claude Code / claude-opus-5-5 / 2026-11-10 (#113)
// @vitest-environment happy-dom
// Action から呼ぶ編集の command（editor-commands.ts）。型を替えても `id` を保つこと、キーと同じ動作になること（04 §4.2）
import { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { isBlock } from './ast-nodes'
import { createDocStore } from './doc-store'
import { mountStructuredEditor } from './structured-editor'
import { createTestDocument } from './test-document'

import type { DocStore } from './doc-store'
import type { StructuredEditor } from './structured-editor'
import type { BlockNode, InlineNode, ListItem, TepstDocument } from '@tepst/platform'

const DELAY_MS = 150

const handles: StructuredEditor[] = []

const documentOf = (body: BlockNode[]): TepstDocument => ({ ...createTestDocument([]), body })

const mount = (body: BlockNode[]) => {
  let nextId = 0
  const createBlockId = vi.fn(() => {
    nextId += 1
    return `new-${String(nextId)}`
  })
  const store = createDocStore({ document: documentOf(body) })
  const element = window.document.createElement('div')
  window.document.body.append(element)
  const handle = mountStructuredEditor(element, store, { createBlockId })
  handles.push(handle)
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!(editor instanceof Editor)) {
    throw new TypeError('Tiptap のエディタが取り付けられていない')
  }
  return { store, handle, editor }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  for (const handle of handles.splice(0)) {
    handle.destroy()
  }
  window.document.body.innerHTML = ''
  vi.useRealTimers()
})

const text = (value: string): InlineNode[] => (value === '' ? [] : [{ type: 'text', text: value }])

const paragraph = (id: string, value: string): BlockNode => ({ type: 'paragraph', id, children: text(value) })

const heading = (id: string, level: number, value: string): BlockNode => ({
  type: 'heading',
  id,
  level,
  children: text(value),
})

const title = (id: string, value: string): BlockNode => ({ type: 'title', id, children: text(value) })

const item = (id: string, ...children: BlockNode[]): ListItem => ({ id, children })

/** 中身が `value` のテキストブロックの、`offset` 文字目にカーソルを置く */
const placeCursor = (editor: Editor, value: string, offset = 0): void => {
  let position: number | undefined
  editor.state.doc.descendants((node, nodePosition) => {
    if (position === undefined && node.isTextblock && node.textContent === value) {
      position = nodePosition + 1 + offset
    }
    return position === undefined
  })
  if (position === undefined) {
    throw new Error(`「${value}」のテキストブロックが無い`)
  }
  editor.commands.setTextSelection(position)
}

/** 中身が `first` のテキストブロックの先頭から、`last` のテキストブロックの末尾までを選ぶ */
const selectBetween = (editor: Editor, first: string, last: string): void => {
  const positions = new Map<string, { readonly from: number; readonly to: number }>()
  editor.state.doc.descendants((node, position) => {
    if (node.isTextblock) {
      positions.set(node.textContent, { from: position + 1, to: position + node.nodeSize - 1 })
    }
    return true
  })
  const from = positions.get(first)?.from
  const to = positions.get(last)?.to
  if (from === undefined || to === undefined) {
    throw new Error('選ぶテキストブロックが無い')
  }
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)))
}

const bodyOf = (store: DocStore): BlockNode[] => {
  vi.advanceTimersByTime(DELAY_MS)
  return store.getSnapshot().document.body
}

describe('見出し・段落・コードブロック', () => {
  it('段落を見出しにしても `id` を保ち、同じ段でもう一度実行すると段落に戻す', () => {
    const { store, handle, editor } = mount([paragraph('p-1', 'abc')])
    placeCursor(editor, 'abc', 1)

    expect(handle.runCommand('toggleHeading1')).toBe(true)
    expect(bodyOf(store)).toEqual([heading('p-1', 1, 'abc')])

    expect(handle.runCommand('toggleHeading1')).toBe(true)
    expect(bodyOf(store)).toEqual([paragraph('p-1', 'abc')])
  })

  it('見出しで別の段を実行すると、段落に戻さずに段を替える', () => {
    const { store, handle, editor } = mount([heading('h-1', 1, 'abc')])
    placeCursor(editor, 'abc')

    expect(handle.runCommand('toggleHeading2')).toBe(true)
    expect(bodyOf(store)).toEqual([heading('h-1', 2, 'abc')])
  })

  it('段落・見出しを表題にしても `id` を保ち、もう一度実行すると段落に戻す', () => {
    const { store, handle, editor } = mount([paragraph('p-1', 'abc'), heading('h-1', 2, 'def')])
    placeCursor(editor, 'abc', 1)

    expect(handle.runCommand('toggleTitle')).toBe(true)
    expect(handle.commandPressed('toggleTitle')).toBe(true)
    expect(handle.commandPressed('toggleHeading1')).toBe(false)
    placeCursor(editor, 'def', 1)
    expect(handle.runCommand('toggleTitle')).toBe(true)
    expect(bodyOf(store)).toEqual([title('p-1', 'abc'), title('h-1', 'def')])

    expect(handle.runCommand('toggleTitle')).toBe(true)
    placeCursor(editor, 'abc', 1)
    expect(handle.runCommand('toggleHeading1')).toBe(true)
    expect(bodyOf(store)).toEqual([heading('p-1', 1, 'abc'), paragraph('h-1', 'def')])
  })

  it('範囲にかかるブロックをすべて替え、それぞれの `id` を保つ', () => {
    const { store, handle, editor } = mount([paragraph('p-1', 'a'), heading('h-1', 2, 'b'), paragraph('p-2', 'c')])
    selectBetween(editor, 'a', 'c')

    expect(handle.runCommand('toggleHeading3')).toBe(true)
    expect(bodyOf(store)).toEqual([heading('p-1', 3, 'a'), heading('h-1', 3, 'b'), heading('p-2', 3, 'c')])
  })

  it('段落にする。`id` を保ち、すでに段落なら実行できない', () => {
    const { store, handle, editor } = mount([heading('h-1', 2, 'abc'), paragraph('p-1', 'def')])
    placeCursor(editor, 'abc')

    expect(handle.runCommand('setParagraph')).toBe(true)
    expect(bodyOf(store)).toEqual([paragraph('h-1', 'abc'), paragraph('p-1', 'def')])

    placeCursor(editor, 'def')
    expect(handle.canRunCommand('setParagraph')).toBe(false)
    expect(handle.runCommand('setParagraph')).toBe(false)
  })

  it('リストの項目の先頭の段落は見出しにできない（項目の先頭は段落だけ）', () => {
    const body: BlockNode[] = [{ type: 'bulletList', id: 'l-1', items: [item('i-1', paragraph('p-1', 'abc'))] }]
    const { store, handle, editor } = mount(body)
    placeCursor(editor, 'abc')

    expect(handle.canRunCommand('toggleHeading1')).toBe(false)
    expect(handle.runCommand('toggleHeading1')).toBe(false)
    expect(bodyOf(store)).toEqual(body)
  })

  it('コードブロックにして戻す。`id` を保ち、改行ノードと `\\n` を置き換える', () => {
    const { store, handle, editor } = mount([
      { type: 'paragraph', id: 'p-1', children: [...text('a'), { type: 'hardBreak' }, ...text('b')] },
    ])
    placeCursor(editor, 'ab')

    expect(handle.runCommand('toggleCodeBlock')).toBe(true)
    expect(bodyOf(store)).toEqual([{ type: 'codeBlock', id: 'p-1', src: 'a\nb' }])

    placeCursor(editor, 'a\nb')
    expect(handle.runCommand('toggleCodeBlock')).toBe(true)
    expect(bodyOf(store)).toEqual([
      { type: 'paragraph', id: 'p-1', children: [...text('a'), { type: 'hardBreak' }, ...text('b')] },
    ])
  })

  it('マークやリンクを含むテキストブロックはコードブロックにしない（中身を黙って捨てない）', () => {
    const body: BlockNode[] = [
      {
        type: 'paragraph',
        id: 'p-1',
        children: [
          { type: 'text', text: 'ab', marks: ['bold'] },
          { type: 'link', url: 'https://example.com', children: text('L') },
        ],
      },
    ]
    const { store, handle, editor } = mount(body)
    placeCursor(editor, 'abL')

    expect(handle.canRunCommand('toggleCodeBlock')).toBe(false)
    expect(handle.runCommand('toggleCodeBlock')).toBe(false)
    expect(bodyOf(store)).toEqual(body)
  })

  it('範囲の一部のブロックだけが替えられないときは、どれも替えない', () => {
    const body: BlockNode[] = [
      paragraph('p-1', 'a'),
      { type: 'paragraph', id: 'p-2', children: [{ type: 'text', text: 'b', marks: ['bold'] }] },
    ]
    const { store, handle, editor } = mount(body)
    selectBetween(editor, 'a', 'b')

    expect(handle.runCommand('toggleCodeBlock')).toBe(false)
    expect(bodyOf(store)).toEqual(body)
  })
})

describe('型を替えないブロックの属性', () => {
  it('段落にするとき、範囲の中の段落の `align` を消さない', () => {
    const { store, handle, editor } = mount([
      heading('h-1', 1, 'a'),
      { type: 'paragraph', id: 'p-1', align: 'center', children: text('b') },
    ])
    selectBetween(editor, 'a', 'b')

    expect(handle.runCommand('setParagraph')).toBe(true)
    expect(bodyOf(store)).toEqual([
      paragraph('h-1', 'a'),
      { type: 'paragraph', id: 'p-1', align: 'center', children: text('b') },
    ])
  })

  it('コードブロックにするとき、範囲の中のコードブロックの `language` を消さない', () => {
    const { store, handle, editor } = mount([
      { type: 'codeBlock', id: 'c-1', language: 'rust', src: 'x' },
      paragraph('p-1', 'y'),
    ])
    selectBetween(editor, 'x', 'y')

    expect(handle.runCommand('toggleCodeBlock')).toBe(true)
    expect(bodyOf(store)).toEqual([
      { type: 'codeBlock', id: 'c-1', language: 'rust', src: 'x' },
      { type: 'codeBlock', id: 'p-1', src: 'y' },
    ])
  })
})

describe('リスト・引用', () => {
  it('箇条書きにして外す。段落の `id` を保つ', () => {
    const { store, handle, editor } = mount([paragraph('p-1', 'abc')])
    placeCursor(editor, 'abc')

    expect(handle.runCommand('toggleBulletList')).toBe(true)
    expect(bodyOf(store)).toEqual([
      { type: 'bulletList', id: 'new-1', items: [item('new-2', paragraph('p-1', 'abc'))] },
    ])

    expect(handle.canRunCommand('toggleBulletList')).toBe(true)
    expect(handle.runCommand('toggleBulletList')).toBe(true)
    expect(bodyOf(store)).toEqual([paragraph('p-1', 'abc')])
  })

  it('箇条書きの中で番号付きリストを実行すると、リストの種類を替える', () => {
    const { store, handle, editor } = mount([
      {
        type: 'bulletList',
        id: 'l-1',
        items: [item('i-1', paragraph('p-1', 'a')), item('i-2', paragraph('p-2', 'b'))],
      },
    ])
    placeCursor(editor, 'b')

    expect(handle.runCommand('toggleOrderedList')).toBe(true)
    const [list] = bodyOf(store)
    // リストの `id` は Tiptap の `toggleList` の既定のまま新しくなる（Ctrl+Shift+7 と同じ。05 §4.3 の規則の対象外）
    expect(list?.type).toBe('orderedList')
    expect(list).toMatchObject({ items: [item('i-1', paragraph('p-1', 'a')), item('i-2', paragraph('p-2', 'b'))] })
  })

  it('見出しをリストにすると、見出しの `id` を保った段落を項目に入れる', () => {
    const viaAction = mount([heading('h-1', 2, 'abc')])
    placeCursor(viaAction.editor, 'abc')
    expect(viaAction.handle.runCommand('toggleBulletList')).toBe(true)

    const expected: BlockNode[] = [{ type: 'bulletList', id: 'new-1', items: [item('new-2', paragraph('h-1', 'abc'))] }]
    expect(bodyOf(viaAction.store)).toEqual(expected)
  })

  it('範囲が複数の見出しにかかるときも、見出しの `id` を保った段落を項目に入れる', () => {
    const body = [heading('h-1', 1, 'a'), heading('h-2', 2, 'b')]
    const viaAction = mount(body)
    selectBetween(viaAction.editor, 'a', 'b')
    expect(viaAction.handle.runCommand('toggleBulletList')).toBe(true)

    const paragraphIds = (blocks: BlockNode[]): unknown =>
      blocks.flatMap((block) =>
        isBlock(block, 'bulletList') ? block.items.flatMap((entry) => entry.children.map((child) => child.id)) : [],
      )
    expect(paragraphIds(bodyOf(viaAction.store))).toEqual(['h-1', 'h-2'])
  })

  it('引用で包んで外す。段落の `id` を保つ', () => {
    const { store, handle, editor } = mount([paragraph('p-1', 'abc')])
    placeCursor(editor, 'abc')

    expect(handle.runCommand('toggleBlockquote')).toBe(true)
    expect(bodyOf(store)).toEqual([{ type: 'blockquote', id: 'new-1', children: [paragraph('p-1', 'abc')] }])

    expect(handle.runCommand('toggleBlockquote')).toBe(true)
    expect(bodyOf(store)).toEqual([paragraph('p-1', 'abc')])
  })
})

describe('マーク・改行・リンク・水平線・改ページ', () => {
  it('マークを付け外しする。コードブロックの中では実行できない', () => {
    const { store, handle, editor } = mount([paragraph('p-1', 'abc'), { type: 'codeBlock', id: 'c-1', src: 'x' }])
    selectBetween(editor, 'abc', 'abc')

    expect(handle.runCommand('toggleStrike')).toBe(true)
    expect(bodyOf(store)[0]).toEqual({
      type: 'paragraph',
      id: 'p-1',
      children: [{ type: 'text', text: 'abc', marks: ['strike'] }],
    })

    placeCursor(editor, 'x')
    expect(handle.canRunCommand('toggleBold')).toBe(false)
  })

  it('改行は、段落では改行ノード、コードブロックでは `\\n` を入れる（Shift+Enter と同じ）', () => {
    const { store, handle, editor } = mount([paragraph('p-1', 'ab'), { type: 'codeBlock', id: 'c-1', src: 'xy' }])
    placeCursor(editor, 'ab', 1)
    expect(handle.runCommand('setHardBreak')).toBe(true)
    placeCursor(editor, 'xy', 1)
    expect(handle.runCommand('setHardBreak')).toBe(true)

    expect(bodyOf(store)).toEqual([
      { type: 'paragraph', id: 'p-1', children: [...text('a'), { type: 'hardBreak' }, ...text('b')] },
      { type: 'codeBlock', id: 'c-1', src: 'x\ny' },
    ])
  })

  it('リンクは範囲を選んでいるときだけ付けられ、許さない URL では何もしない', () => {
    const { store, handle, editor } = mount([paragraph('p-1', 'abc')])
    placeCursor(editor, 'abc', 1)
    expect(handle.canRunCommand('setLink')).toBe(false)
    expect(handle.runCommand({ type: 'setLink', url: 'https://example.com' })).toBe(false)

    selectBetween(editor, 'abc', 'abc')
    expect(handle.canRunCommand('setLink')).toBe(true)
    expect(handle.runCommand({ type: 'setLink', url: 'javascript:alert(1)' })).toBe(false)
    expect(bodyOf(store)).toEqual([paragraph('p-1', 'abc')])

    expect(handle.runCommand({ type: 'setLink', url: 'https://example.com' })).toBe(true)
    expect(bodyOf(store)).toEqual([
      { type: 'paragraph', id: 'p-1', children: [{ type: 'link', url: 'https://example.com', children: text('abc') }] },
    ])
  })

  it('カーソルがリンクの中にあれば、リンク全体を外す。リンクの外では実行できない', () => {
    const { store, handle, editor } = mount([
      {
        type: 'paragraph',
        id: 'p-1',
        children: [...text('x'), { type: 'link', url: 'https://example.com', children: text('abc') }],
      },
    ])
    placeCursor(editor, 'xabc', 0)
    expect(handle.canRunCommand('unsetLink')).toBe(false)

    placeCursor(editor, 'xabc', 2)
    expect(handle.canRunCommand('unsetLink')).toBe(true)
    expect(handle.runCommand('unsetLink')).toBe(true)
    expect(bodyOf(store)).toEqual([paragraph('p-1', 'xabc')])
  })

  it('水平線と改ページを入れ、後ろの段落にカーソルを移す（続けて打った文字で消さない）', () => {
    const { store, handle, editor } = mount([paragraph('p-1', 'abc'), paragraph('p-2', 'def')])
    placeCursor(editor, 'abc', 3)

    expect(handle.runCommand('insertHorizontalRule')).toBe(true)
    editor.commands.insertContent('x')
    placeCursor(editor, 'xdef', 4)
    expect(handle.runCommand('insertPageBreak')).toBe(true)
    editor.commands.insertContent('y')

    expect(bodyOf(store)).toEqual([
      paragraph('p-1', 'abc'),
      { type: 'horizontalRule', id: 'new-1' },
      paragraph('p-2', 'xdef'),
      { type: 'pageBreak', id: 'new-2' },
      paragraph('new-3', 'y'),
    ])
  })

  it('水平線の後ろがテキストブロック以外のブロックなら、その中の最初の文字の位置に移し、空の段落を足さない', () => {
    const list: BlockNode = { type: 'bulletList', id: 'l-1', items: [item('i-1', paragraph('p-2', 'def'))] }
    const { store, handle, editor } = mount([paragraph('p-1', 'abc'), list])
    placeCursor(editor, 'abc', 3)

    expect(handle.runCommand('insertHorizontalRule')).toBe(true)
    editor.commands.insertContent('x')

    expect(bodyOf(store)).toEqual([
      paragraph('p-1', 'abc'),
      { type: 'horizontalRule', id: 'new-1' },
      { type: 'bulletList', id: 'l-1', items: [item('i-1', paragraph('p-2', 'xdef'))] },
    ])
  })
})

describe('Undo・Redo', () => {
  it('打った直後（通知の debounce の途中）でも取り消せる', () => {
    const { store, handle, editor } = mount([paragraph('p-1', 'abc')])
    placeCursor(editor, 'abc', 3)
    editor.commands.insertContent('d')

    expect(store.getSnapshot().canUndo).toBe(false)
    expect(handle.canRunCommand('undo')).toBe(true)
    expect(handle.canRunCommand('redo')).toBe(false)
    expect(handle.runCommand('undo')).toBe(true)
    expect(bodyOf(store)).toEqual([paragraph('p-1', 'abc')])

    expect(handle.canRunCommand('redo')).toBe(true)
    expect(handle.runCommand('redo')).toBe(true)
    expect(bodyOf(store)).toEqual([paragraph('p-1', 'abcd')])
  })

  it('待っている変更があるときは、やり直せない（流すとやり直しの履歴が消えるため）', () => {
    const { store, handle, editor } = mount([paragraph('p-1', 'abc')])
    placeCursor(editor, 'abc', 3)
    editor.commands.insertContent('d')
    expect(handle.runCommand('undo')).toBe(true)
    expect(store.getSnapshot().canRedo).toBe(true)

    placeCursor(editor, 'abc', 3)
    editor.commands.insertContent('e')
    expect(store.getSnapshot().canRedo).toBe(true)
    expect(handle.canRunCommand('redo')).toBe(false)
    expect(handle.runCommand('redo')).toBe(false)
    expect(bodyOf(store)).toEqual([paragraph('p-1', 'abce')])
  })

  it('取り消すものが無ければ実行できない', () => {
    const { handle } = mount([paragraph('p-1', 'abc')])

    expect(handle.canRunCommand('undo')).toBe(false)
    expect(handle.runCommand('undo')).toBe(false)
    expect(handle.canRunCommand('redo')).toBe(false)
    expect(handle.runCommand('redo')).toBe(false)
  })
})
