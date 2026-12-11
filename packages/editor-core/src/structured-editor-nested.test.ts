// 初版: Claude Code / claude-opus-5-5 / 2026-11-07 (#185)
// @vitest-environment happy-dom
// 入れ子のブロック（引用・箇条書きリスト）の編集と、分割・結合したときの `id` の規則（05 §4.3・04 §4.2）
import { Editor } from '@tiptap/core'
import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { isBlock, isInline } from './ast-nodes'
import { createDocStore } from './doc-store'
import { mountStructuredEditor } from './structured-editor'
import { createTestDocument } from './test-document'
import { LIST_ITEM } from './tiptap-block-keymap'
import { readId } from './tiptap-schema'

import type { DocStore } from './doc-store'
import type { StructuredEditor } from './structured-editor'
import type { BlockNode, ListItem, TepstDocument } from '@tepst/platform'

const DELAY_MS = 150

const editors: StructuredEditor[] = []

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
  editors.push(handle)
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!(editor instanceof Editor)) {
    throw new TypeError('Tiptap のエディタが取り付けられていない')
  }
  return { handle, store, element, editor }
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  for (const handle of editors.splice(0)) {
    handle.destroy()
  }
  window.document.body.innerHTML = ''
  vi.useRealTimers()
})

const paragraph = (id: string, text: string): BlockNode => ({
  type: 'paragraph',
  id,
  children: text === '' ? [] : [{ type: 'text', text }],
})

const item = (id: string, ...children: BlockNode[]): ListItem => ({ id, children })

const bulletList = (id: string, ...items: ListItem[]): BlockNode => ({ type: 'bulletList', id, items })

const blockquote = (id: string, ...children: BlockNode[]): BlockNode => ({ type: 'blockquote', id, children })

/** 中身が `text` のテキストブロックの、`offset` 文字目にカーソルを置く */
const placeCursor = (editor: Editor, text: string, offset = 0): void => {
  let position: number | undefined
  editor.state.doc.descendants((node, nodePosition) => {
    if (position === undefined && node.isTextblock && node.textContent === text) {
      position = nodePosition + 1 + offset
    }
    return position === undefined
  })
  if (position === undefined) {
    throw new Error(`「${text}」のテキストブロックが無い`)
  }
  editor.commands.setTextSelection(position)
}

const press = (editor: Editor, key: string, init: KeyboardEventInit = {}): void => {
  editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }))
}

const bodyOf = (store: DocStore): BlockNode[] => {
  vi.advanceTimersByTime(DELAY_MS)
  return store.getSnapshot().document.body
}

describe('引用と箇条書きリストの表示と編集', () => {
  it('入れ子のリストと引用を表示し、項目の中で打った文字を AST に入れる', () => {
    const body = [
      bulletList('l-1', item('i-1', paragraph('p-1', 'a'), bulletList('l-2', item('i-2', paragraph('p-2', 'b'))))),
      blockquote('q-1', paragraph('p-3', 'c'), bulletList('l-3', item('i-3', paragraph('p-4', 'd')))),
    ]
    const { store, editor, element } = mount(body)
    expect(element.querySelectorAll('ul')).toHaveLength(3)
    expect(element.querySelectorAll('li')).toHaveLength(3)
    expect(element.querySelector('blockquote')?.textContent).toBe('cd')
    expect(element.querySelectorAll('.tepst-atom')).toHaveLength(0)

    placeCursor(editor, 'b', 1)
    editor.commands.insertContent('x')

    expect(bodyOf(store)).toEqual([
      bulletList('l-1', item('i-1', paragraph('p-1', 'a'), bulletList('l-2', item('i-2', paragraph('p-2', 'bx'))))),
      body[1],
    ])
  })

  it('標準のスキーマに合わない形（項目の無いリスト・空の項目・先頭が段落でない項目・空の引用）は atom として元のまま保つ', () => {
    const heading: BlockNode = { type: 'heading', id: 'h-1', level: 1, children: [] }
    const atoms: BlockNode[] = [
      bulletList('l-1'),
      bulletList('l-2', item('i-1', paragraph('p-1', 'a')), item('i-2')),
      bulletList('l-3', item('i-3', heading)),
      blockquote('q-1'),
    ]
    // 編集できるリストの中の、合わない形の入れ子のリストは、入れ子のリストだけを atom にする
    const nested = bulletList('l-4', item('i-4', paragraph('p-2', 'b'), bulletList('l-5')))
    const { store, editor, element } = mount([...atoms, nested])
    expect(element.querySelectorAll('.tepst-atom')).toHaveLength(5)

    placeCursor(editor, 'b', 1)
    editor.commands.insertContent('y')

    expect(bodyOf(store)).toEqual([...atoms, bulletList('l-4', item('i-4', paragraph('p-2', 'by'), bulletList('l-5')))])
  })

  it('toggleBulletList で段落を箇条書きにし、toggleBlockquote で引用にする。新しいノードには新しい id を振る', () => {
    const { handle, store, editor } = mount([paragraph('p-1', 'a'), paragraph('p-2', 'b')])

    placeCursor(editor, 'a')
    expect(handle.runCommand('toggleBulletList')).toBe(true)
    placeCursor(editor, 'b')
    expect(handle.runCommand('toggleBlockquote')).toBe(true)

    expect(bodyOf(store)).toEqual([
      bulletList('new-1', item('new-2', paragraph('p-1', 'a'))),
      blockquote('new-3', paragraph('p-2', 'b')),
    ])
  })

  it('入れ子の中で重複した id と、欠けた id を振り直す。重複したら先に現れたものが id を保つ', () => {
    const { store, editor } = mount([bulletList('l-1', item('i-1', paragraph('p-1', 'a')))])

    editor.commands.insertContentAt(editor.state.doc.content.size, {
      type: 'blockquote',
      attrs: { id: 'l-1' },
      content: [
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              attrs: { id: 'i-1' },
              content: [{ type: 'paragraph', attrs: { id: 'p-1' }, content: [{ type: 'text', text: 'b' }] }],
            },
          ],
        },
      ],
    })

    expect(bodyOf(store)).toEqual([
      bulletList('l-1', item('i-1', paragraph('p-1', 'a'))),
      blockquote('new-1', bulletList('new-2', item('new-3', paragraph('new-4', 'b')))),
    ])
  })
})

describe('Enter と id の規則', () => {
  it('段落の中ほどで分けると前の側が id を継ぎ、先頭（オフセット 0）で分けると元の文章の側が継ぐ', () => {
    const { store, editor } = mount([paragraph('p-1', 'ab'), paragraph('p-2', 'cd')])

    placeCursor(editor, 'ab', 1)
    press(editor, 'Enter')
    placeCursor(editor, 'cd')
    press(editor, 'Enter')
    // 先頭で分けると、選択は上にできた空の段落に移る（#193 の決裁 3）
    editor.commands.insertContent('x')

    expect(bodyOf(store)).toEqual([
      paragraph('p-1', 'a'),
      paragraph('new-1', 'b'),
      paragraph('new-2', 'x'),
      paragraph('p-2', 'cd'),
    ])
  })

  it('範囲を選んで Enter を押しても、選択を消した後の位置で同じ規則になる', () => {
    const { store, editor } = mount([paragraph('p-1', 'abc'), paragraph('p-2', 'de')])

    // 先頭から選ぶと、選択を消した後はオフセット 0 なので元の文章の側が継ぎ、選択は上の空の段落に移る
    editor.commands.setTextSelection({ from: 1, to: 2 })
    press(editor, 'Enter')
    editor.commands.insertContent('x')
    // 末尾まで選ぶと後ろに中身が残らないので、原則のとおり前の側が継ぐ
    placeCursor(editor, 'de', 1)
    const start = editor.state.selection.from
    editor.commands.setTextSelection({ from: start, to: start + 1 })
    press(editor, 'Enter')
    editor.commands.insertContent('y')

    expect(bodyOf(store)).toEqual([
      paragraph('new-1', 'x'),
      paragraph('p-1', 'bc'),
      paragraph('p-2', 'd'),
      paragraph('new-2', 'y'),
    ])
  })

  it('ブロックの中身をすべて選んで Enter を押すと、中身を消すだけで分けない（空のブロックが id を保つ）', () => {
    const { store, editor } = mount([paragraph('p-1', 'a'), paragraph('p-2', 'bc')])

    placeCursor(editor, 'bc')
    const start = editor.state.selection.from
    editor.commands.setTextSelection({ from: start, to: start + 2 })
    press(editor, 'Enter')
    expect(editor.state.doc.childCount).toBe(2)
    editor.commands.insertContent('x')

    expect(bodyOf(store)).toEqual([paragraph('p-1', 'a'), paragraph('p-2', 'x')])
  })

  it('引用の中の段落も同じ規則で分ける', () => {
    const { store, editor } = mount([blockquote('q-1', paragraph('p-1', 'ab'))])

    placeCursor(editor, 'ab')
    press(editor, 'Enter')
    editor.commands.insertContent('x')
    placeCursor(editor, 'ab', 2)
    press(editor, 'Enter')
    editor.commands.insertContent('y')

    expect(bodyOf(store)).toEqual([
      blockquote('q-1', paragraph('new-1', 'x'), paragraph('p-1', 'ab'), paragraph('new-2', 'y')),
    ])
  })

  it('空の段落で Enter を押しても何も起きない。文書の直下と引用の中で同じ（#193 の決裁 2）', () => {
    const body = [paragraph('p-1', 'a'), blockquote('q-1', paragraph('p-2', 'b'))]
    const { store, editor } = mount(body)
    const sizeBefore = editor.state.doc.content.size

    for (const text of ['a', 'b']) {
      placeCursor(editor, text, 1)
      press(editor, 'Enter')
      // 末尾で分けて空の段落ができる。そこでもう一度押しても、空の段落は増えない
      const sizeWithEmpty = editor.state.doc.content.size
      expect(sizeWithEmpty).toBe(sizeBefore + 2)
      press(editor, 'Enter')
      press(editor, 'Enter')
      expect(editor.state.doc.content.size).toBe(sizeWithEmpty)
    }
    // 選択が外へ出ると空の段落は消える。AST は空のブロックを持たないので、文書は変わらない
    placeCursor(editor, 'a')
    expect(editor.state.doc.content.size).toBe(sizeBefore)
    expect(bodyOf(store)).toEqual(body)
    expect(store.getSnapshot()).toMatchObject({ isDirty: false, canUndo: false })
  })

  it('項目の中ほどで分けると、前の項目と段落が id を継ぐ', () => {
    const { store, editor } = mount([bulletList('l-1', item('i-1', paragraph('p-1', 'ab')))])

    placeCursor(editor, 'ab', 1)
    press(editor, 'Enter')

    expect(bodyOf(store)).toEqual([
      bulletList('l-1', item('i-1', paragraph('p-1', 'a')), item('new-1', paragraph('new-2', 'b'))),
    ])
  })

  it('項目の末尾で分けると、新しい空の項目が後ろにでき、新しい id になる', () => {
    const { store, editor } = mount([bulletList('l-1', item('i-1', paragraph('p-1', 'ab')))])

    placeCursor(editor, 'ab', 2)
    press(editor, 'Enter')
    editor.commands.insertContent('x')

    expect(bodyOf(store)).toEqual([
      bulletList('l-1', item('i-1', paragraph('p-1', 'ab')), item('new-1', paragraph('new-2', 'x'))),
    ])
  })

  it('項目の先頭（オフセット 0）で分けると、元の文章の側の項目と段落が id を継ぎ、上の空の項目が新しい id になる', () => {
    const nested = bulletList('l-2', item('i-2', paragraph('p-2', 'c')))
    const { store, editor } = mount([bulletList('l-1', item('i-1', paragraph('p-1', 'ab'), nested))])

    placeCursor(editor, 'ab')
    press(editor, 'Enter')
    // 選択は上にできた空の項目に移る
    editor.commands.insertContent('x')

    expect(bodyOf(store)).toEqual([
      bulletList('l-1', item('new-1', paragraph('new-2', 'x')), item('i-1', paragraph('p-1', 'ab'), nested)),
    ])
  })

  it('項目の 2 つ目の段落の先頭で分けると、段落は元の文章の側が id を継ぎ、項目は前の側が継ぐ', () => {
    const { store, editor } = mount([bulletList('l-1', item('i-1', paragraph('p-1', 'a'), paragraph('p-2', 'b')))])

    placeCursor(editor, 'b')
    press(editor, 'Enter')
    editor.commands.insertContent('x')

    // 項目の中では先頭でないので、項目は原則のとおり前の側が継ぐ。段落は先頭で分けたので、上の空の段落が新しい id になる
    expect(bodyOf(store)).toEqual([
      bulletList(
        'l-1',
        item('i-1', paragraph('p-1', 'a'), paragraph('new-1', 'x')),
        item('new-2', paragraph('p-2', 'b')),
      ),
    ])
  })

  it('空の項目で Enter を押すとリストから抜け、後ろの項目は新しい id のリストに分かれる', () => {
    const { store, editor } = mount([
      bulletList('l-1', item('i-1', paragraph('p-1', 'a')), item('i-3', paragraph('p-3', 'c'))),
    ])

    // 項目の末尾で Enter を押して空の項目を作り、もう一度押す
    placeCursor(editor, 'a', 1)
    press(editor, 'Enter')
    press(editor, 'Enter')
    editor.commands.insertContent('x')

    expect(bodyOf(store)).toEqual([
      bulletList('l-1', item('i-1', paragraph('p-1', 'a'))),
      paragraph('new-2', 'x'),
      bulletList('new-3', item('i-3', paragraph('p-3', 'c'))),
    ])
  })

  it('入れ子の空の項目で Enter を押すと 1 段上がる', () => {
    const { store, editor } = mount([
      bulletList('l-1', item('i-1', paragraph('p-1', 'a'), bulletList('l-2', item('i-2', paragraph('p-2', 'b'))))),
    ])

    placeCursor(editor, 'b', 1)
    press(editor, 'Enter')
    press(editor, 'Enter')
    editor.commands.insertContent('x')

    expect(bodyOf(store)).toEqual([
      bulletList(
        'l-1',
        item('i-1', paragraph('p-1', 'a'), bulletList('l-2', item('i-2', paragraph('p-2', 'b')))),
        item('new-1', paragraph('new-2', 'x')),
      ),
    ])
  })
})

describe('Tab・Shift+Tab と id の規則', () => {
  it('Tab で前の項目の入れ子に下げ、Shift+Tab で戻す。項目と段落は id を保つ', () => {
    const { store, editor } = mount([
      bulletList('l-1', item('i-1', paragraph('p-1', 'a')), item('i-2', paragraph('p-2', 'b'))),
    ])

    placeCursor(editor, 'b')
    press(editor, 'Tab')
    expect(bodyOf(store)).toEqual([
      bulletList('l-1', item('i-1', paragraph('p-1', 'a'), bulletList('new-1', item('i-2', paragraph('p-2', 'b'))))),
    ])

    press(editor, 'Tab', { shiftKey: true })
    expect(bodyOf(store)).toEqual([
      bulletList('l-1', item('i-1', paragraph('p-1', 'a')), item('i-2', paragraph('p-2', 'b'))),
    ])
  })

  it('既に入れ子のある前の項目に下げると、その入れ子の末尾に入る', () => {
    const { store, editor } = mount([
      bulletList(
        'l-1',
        item('i-1', paragraph('p-1', 'a'), bulletList('l-2', item('i-2', paragraph('p-2', 'b')))),
        item('i-3', paragraph('p-3', 'c')),
      ),
    ])

    placeCursor(editor, 'c')
    press(editor, 'Tab')

    expect(bodyOf(store)).toEqual([
      bulletList(
        'l-1',
        item(
          'i-1',
          paragraph('p-1', 'a'),
          bulletList('l-2', item('i-2', paragraph('p-2', 'b')), item('i-3', paragraph('p-3', 'c'))),
        ),
      ),
    ])
  })

  it('最上位の項目で Shift+Tab を押すとリストから出て段落になる', () => {
    const { store, editor } = mount([
      bulletList('l-1', item('i-1', paragraph('p-1', 'a')), item('i-2', paragraph('p-2', 'b'))),
    ])

    placeCursor(editor, 'a')
    press(editor, 'Tab', { shiftKey: true })

    expect(bodyOf(store)).toEqual([paragraph('p-1', 'a'), bulletList('l-1', item('i-2', paragraph('p-2', 'b')))])
  })

  it('Enter で作った空の入れ子の項目を Shift+Tab で上げると、その id のまま後続の項目を引き取る', () => {
    const nested = bulletList('l-2', item('i-2', paragraph('p-2', 'b')))
    const body = [bulletList('l-1', item('i-1', paragraph('p-1', 'a'), nested))]
    const { store, editor } = mount(body)

    placeCursor(editor, 'b')
    press(editor, 'Enter')
    const { $from } = editor.state.selection
    const emptyItemId = readId($from.node(-1))
    const emptyParagraphId = readId($from.parent)
    expect($from.parent.textContent).toBe('')
    expect(bodyOf(store)).toEqual(body)

    press(editor, 'Tab', { shiftKey: true })

    expect(bodyOf(store)).toEqual([
      bulletList('l-1', item('i-1', paragraph('p-1', 'a')), item(emptyItemId, paragraph(emptyParagraphId, ''), nested)),
    ])
  })
})

describe('Backspace と id の規則', () => {
  it('項目の先頭で押すと前の項目と結合し、前の項目と段落の id が残る。項目の残りのブロックは前の項目に移る', () => {
    const nested = bulletList('l-2', item('i-3', paragraph('p-3', 'c')))
    const { store, editor } = mount([
      bulletList('l-1', item('i-1', paragraph('p-1', 'a')), item('i-2', paragraph('p-2', 'b'), nested)),
    ])

    placeCursor(editor, 'b')
    press(editor, 'Backspace')

    expect(bodyOf(store)).toEqual([bulletList('l-1', item('i-1', paragraph('p-1', 'ab'), nested))])
  })

  it('前の項目の末尾が段落でなければ、結合せず 1 段上げる。先頭の項目の先頭で押すと、項目の中身がリストから出る', () => {
    const { store, editor } = mount([
      bulletList(
        'l-1',
        item('i-1', paragraph('p-1', 'a'), bulletList('l-2', item('i-2', paragraph('p-2', 'b')))),
        item('i-3', paragraph('p-3', 'c')),
      ),
    ])

    placeCursor(editor, 'c')
    press(editor, 'Backspace')
    placeCursor(editor, 'a')
    press(editor, 'Backspace')

    expect(bodyOf(store)).toEqual([
      paragraph('p-1', 'a'),
      bulletList('l-2', item('i-2', paragraph('p-2', 'b'))),
      paragraph('p-3', 'c'),
    ])
  })

  it('項目の 2 つ目の段落の先頭で押すと、同じ項目の前の段落と結合し、前の段落の id が残る', () => {
    const { store, editor } = mount([bulletList('l-1', item('i-1', paragraph('p-1', 'a'), paragraph('p-2', 'b')))])

    placeCursor(editor, 'b')
    press(editor, 'Backspace')

    expect(bodyOf(store)).toEqual([bulletList('l-1', item('i-1', paragraph('p-1', 'ab')))])
  })

  it('先頭で分けた後、選択を外へ出すか空のブロックで Delete を押すと、空のブロックが消えて元の id のまま戻る', () => {
    const body = [paragraph('p-1', 'a'), bulletList('l-1', item('i-1', paragraph('p-2', 'b')))]
    const { store, editor } = mount(body)
    const sizeBefore = editor.state.doc.content.size

    placeCursor(editor, 'a')
    press(editor, 'Enter')
    placeCursor(editor, 'a', 1)
    expect(editor.state.doc.content.size).toBe(sizeBefore)
    placeCursor(editor, 'b')
    press(editor, 'Enter')
    press(editor, 'Delete')
    expect(editor.state.doc.content.size).toBe(sizeBefore)

    expect(bodyOf(store)).toEqual(body)
  })

  it('項目の先頭の空の段落（項目にほかの中身があるので残るもの）の後ろで Backspace を押すと、空の段落が消えて後ろの id が残る', () => {
    const { store, editor } = mount([bulletList('l-1', item('i-1', paragraph('p-1', ''), paragraph('p-2', 'a')))])

    placeCursor(editor, 'a')
    press(editor, 'Backspace')

    expect(bodyOf(store)).toEqual([bulletList('l-1', item('i-1', paragraph('p-2', 'a')))])
  })

  it('リストの後ろの段落の先頭で押すと、段落は新しい項目に包まれてリストの末尾に入り、段落の id は残る', () => {
    const { store, editor } = mount([bulletList('l-1', item('i-1', paragraph('p-1', 'a'))), paragraph('p-2', 'b')])

    placeCursor(editor, 'b')
    press(editor, 'Backspace')

    expect(bodyOf(store)).toEqual([
      bulletList('l-1', item('i-1', paragraph('p-1', 'a')), item('new-1', paragraph('p-2', 'b'))),
    ])
  })

  it('引用の先頭で押すと段落を引用から出す。引用の後ろの段落の先頭で押すと引用の末尾に入り、もう一度押すと結合する', () => {
    const { store, editor } = mount([
      blockquote('q-1', paragraph('p-1', 'a'), paragraph('p-2', 'b')),
      paragraph('p-3', 'c'),
    ])

    placeCursor(editor, 'c')
    press(editor, 'Backspace')
    expect(bodyOf(store)).toEqual([
      blockquote('q-1', paragraph('p-1', 'a'), paragraph('p-2', 'b'), paragraph('p-3', 'c')),
    ])

    press(editor, 'Backspace')
    placeCursor(editor, 'a')
    press(editor, 'Backspace')
    expect(bodyOf(store)).toEqual([paragraph('p-1', 'a'), blockquote('q-1', paragraph('p-2', 'bc'))])
  })
})

/** 本文のブロックとリストの項目の `id` を、文書の順に集める */
const collectIds = (blocks: readonly BlockNode[]): unknown[] =>
  blocks.flatMap((block): unknown[] => {
    if (isBlock(block, 'blockquote')) {
      return [block.id, ...collectIds(block.children)]
    }
    if (isBlock(block, 'bulletList')) {
      return [block.id, ...block.items.flatMap((listItem) => [listItem.id, ...collectIds(listItem.children)])]
    }
    return [block.id]
  })

/** 本文の中身のある段落とリストの項目の `id`（文書の順）と、テキストブロックの文字をつないだもの */
const summaryOf = (body: readonly BlockNode[]) => {
  const paragraphs: string[] = []
  const items: string[] = []
  const texts: string[] = []
  const visit = (blocks: readonly BlockNode[]): void => {
    for (const block of blocks) {
      if (isBlock(block, 'paragraph')) {
        const text = block.children.map((child) => (isInline(child, 'text') ? child.text : '')).join('')
        // 空の段落（項目の先頭の必須の段落）は、項目の付け外しで AST から消えることがあるので数えない
        if (text !== '') {
          paragraphs.push(block.id)
        }
        texts.push(text)
      } else if (isBlock(block, 'blockquote')) {
        visit(block.children)
      } else if (isBlock(block, 'bulletList')) {
        for (const listItem of block.items) {
          items.push(listItem.id)
          visit(listItem.children)
        }
      }
    }
  }
  visit(body)
  return { paragraphs, items, text: texts.join('') }
}

/**
 * 選択の無い空の文字ブロックの位置。項目にほかの中身があるときの、項目の先頭の段落は除く（#193 の決裁 1）
 */
const strayEmptyTextblocks = (editor: Editor): number[] => {
  const { anchor, head } = editor.state.selection
  const positions: number[] = []
  editor.state.doc.descendants((node, position, parent, index) => {
    if (!node.isTextblock) {
      return !node.isAtom
    }
    const isRequiredHead = parent?.type.name === 'listItem' && index === 0 && parent.childCount > 1
    const isSelected = [anchor, head].some((at) => at > position && at < position + node.nodeSize)
    if (node.content.size === 0 && !isRequiredHead && !isSelected) {
      positions.push(position)
    }
    return false
  })
  return positions
}

const isSubset = (a: readonly string[], b: readonly string[]): boolean => a.every((id) => b.includes(id))

/** AST では省かれる編集中の空の項目も含め、現在のエディタにある項目の id を集める */
const editorItemIds = (editor: Editor): string[] => {
  const ids: string[] = []
  editor.state.doc.descendants((node) => {
    if (node.type.name === LIST_ITEM) {
      ids.push(readId(node))
    }
    return !node.isTextblock && !node.isAtom
  })
  return ids
}

type Key = 'Enter' | 'Backspace' | 'Tab' | 'Shift-Tab' | 'toggleBulletList' | 'toggleBlockquote'

const pressKey = (editor: Editor, handle: StructuredEditor, key: Key): void => {
  switch (key) {
    case 'Shift-Tab': {
      press(editor, 'Tab', { shiftKey: true })
      break
    }
    case 'toggleBulletList':
    case 'toggleBlockquote': {
      handle.runCommand(key)
      break
    }
    default: {
      press(editor, key)
    }
  }
}

describe('分割・結合・入れ子の上げ下げを続けても', () => {
  it('どのブロックと項目も重複しない id を持ち、操作ごとに残るべき id が残り、文字は変わらない', () => {
    const body = [
      paragraph('p-0', 'xy'),
      paragraph('p-7', 'z'),
      bulletList(
        'l-1',
        item('i-1', paragraph('p-1', 'ab'), bulletList('l-2', item('i-2', paragraph('p-2', 'cd')))),
        item('i-3', paragraph('p-3', 'ef'), blockquote('q-1', paragraph('p-4', 'gh'))),
        item('i-5', paragraph('p-8', 'w')),
      ),
      blockquote('q-2', paragraph('p-5', 'ij'), bulletList('l-3', item('i-4', paragraph('p-6', 'kl')))),
    ]
    const action = fc.record({
      key: fc.constantFrom<Key>('Enter', 'Backspace', 'Tab', 'Shift-Tab', 'toggleBulletList', 'toggleBlockquote'),
      block: fc.nat(),
      offset: fc.nat({ max: 2 }),
    })
    fc.assert(
      fc.property(fc.array(action, { maxLength: 12 }), (actions) => {
        const { handle, store, editor } = mount(body)
        let before = summaryOf(bodyOf(store))
        for (const { key, block, offset } of actions) {
          const starts: { position: number; size: number }[] = []
          editor.state.doc.descendants((node, position) => {
            if (node.isTextblock) {
              starts.push({ position: position + 1, size: node.content.size })
            }
            return !node.isTextblock
          })
          const target = starts[block % starts.length]
          if (target !== undefined) {
            // Backspace はオフセット 0 だけにする（ほかの位置では文字を消すので、文字の不変条件が成り立たない）
            const at = key === 'Backspace' ? 0 : Math.min(offset, target.size)
            editor.commands.setTextSelection(target.position + at)
          }
          const editorItemsBefore = key === 'Shift-Tab' ? editorItemIds(editor) : []
          pressKey(editor, handle, key)
          const after = summaryOf(bodyOf(store))
          const context = JSON.stringify({ key, before, after })

          // 文字はどの操作でも変わらない
          expect(after.text, context).toBe(before.text)
          // 分割は段落を足すだけ、結合は段落を減らすだけで、残った段落は id を保つ（空の段落は AST に無いので数えない）
          if (key === 'Enter') {
            expect(isSubset(before.paragraphs, after.paragraphs), context).toBe(true)
            expect(after.paragraphs.length - before.paragraphs.length, context).toBeLessThanOrEqual(1)
          } else if (key === 'Backspace') {
            expect(isSubset(after.paragraphs, before.paragraphs), context).toBe(true)
            expect(before.paragraphs.length - after.paragraphs.length, context).toBeLessThanOrEqual(1)
          } else {
            // 入れ子の上げ下げ・リストと引用の付け外しは、段落を作りも消しもしない
            expect(after.paragraphs, context).toEqual(before.paragraphs)
          }
          // Tab は項目を動かすだけ
          if (key === 'Tab') {
            expect(after.items, context).toEqual(before.items)
          }
          if (key === 'Shift-Tab') {
            // 空の項目が後続の項目を引き取ると、同じ id のまま AST に現れる。項目を新設していないことはエディタ上で確かめる
            expect(isSubset(editorItemIds(editor), editorItemsBefore), context).toBe(true)
          }
          // 空の文字ブロックは、選択のある 1 つ（と、項目の先頭の必須の段落）だけ
          expect(strayEmptyTextblocks(editor), context).toEqual([])
          before = after
        }
        const ids = collectIds(bodyOf(store))
        expect(ids.every((id) => typeof id === 'string')).toBe(true)
        expect(new Set(ids).size).toBe(ids.length)
        for (const handle of editors.splice(0)) {
          handle.destroy()
        }
      }),
      { numRuns: 100 },
    )
  }, 30_000)
})
