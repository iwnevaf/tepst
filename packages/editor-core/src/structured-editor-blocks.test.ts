// 初版: Claude Code / claude-sonnet-5-5 / 2026-11-09 (#187)
// @vitest-environment happy-dom
// 番号付きリスト・見出し・コードブロック・水平線・改ページの編集と、見出しの分割・結合の `id` の規則、コードブロックのキー（04 §4.2）
import { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { isBlock, isListItem } from './ast-nodes'
import { createDocStore } from './doc-store'
import { mountStructuredEditor } from './structured-editor'
import { rawDocumentArbitrary } from './test-arbitraries'
import { createTestDocument } from './test-document'
import { readMathAttrs } from './tiptap-math'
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

const heading = (id: string, level: number, text: string): BlockNode => ({
  type: 'heading',
  id,
  level,
  children: text === '' ? [] : [{ type: 'text', text }],
})

const title = (id: string, text: string): BlockNode => ({
  type: 'title',
  id,
  children: text === '' ? [] : [{ type: 'text', text }],
})

const codeBlock = (id: string, src: string, language?: string): BlockNode => ({
  type: 'codeBlock',
  id,
  ...(language === undefined ? {} : { language }),
  src,
})

const item = (id: string, ...children: BlockNode[]): ListItem => ({ id, children })

const orderedList = (id: string, ...items: ListItem[]): BlockNode => ({ type: 'orderedList', id, items })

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

/** 最上位の `index` 番目のブロックの中（先頭）にカーソルを置く */
const placeInBlock = (editor: Editor, index: number): void => {
  let position = 0
  editor.state.doc.forEach((_node, offset, childIndex) => {
    if (childIndex === index) {
      position = offset + 1
    }
  })
  editor.commands.setTextSelection(position)
}

const press = (editor: Editor, key: string, init: KeyboardEventInit = {}): void => {
  editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }))
}

/** 1 文字ずつ、ブラウザの入力と同じく `handleTextInput`（入力規則）を通して打つ */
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

/** カーソルの前の 1 文字を消す（ブラウザの既定の Backspace に当たる。キーの `keydown` ではキーマップしか動かないため） */
const deleteBackward = (editor: Editor): void => {
  const { from } = editor.state.selection
  editor.commands.deleteRange({ from: from - 1, to: from })
}

const bodyOf = (store: DocStore): BlockNode[] => {
  vi.advanceTimersByTime(DELAY_MS)
  return store.getSnapshot().document.body
}

describe('番号付きリスト・見出し・コードブロック・水平線・改ページの表示と編集', () => {
  it('それぞれの要素で表示し、中で打った文字を AST に入れる。atom にはならない', () => {
    const body = [
      heading('h-1', 1, 'a'),
      heading('h-2', 6, 'b'),
      orderedList('o-1', item('i-1', paragraph('p-1', 'c'))),
      codeBlock('c-1', 'x\ny', 'rust'),
      { type: 'horizontalRule', id: 'r-1' },
      { type: 'pageBreak', id: 'b-1' },
    ] satisfies BlockNode[]
    const { store, editor, element } = mount(body)
    expect(element.querySelector('h1')?.textContent).toBe('a')
    expect(element.querySelector('h6')?.textContent).toBe('b')
    expect(element.querySelector('ol li')?.textContent).toBe('c')
    expect(element.querySelector('pre')?.textContent).toBe('x\ny')
    expect(element.querySelectorAll('hr')).toHaveLength(1)
    expect(element.querySelectorAll('[data-tepst-page-break]')).toHaveLength(1)
    expect(element.querySelectorAll('.tepst-atom')).toHaveLength(0)
    // 取り付けただけでは文書を変えない
    expect(bodyOf(store)).toEqual(body)

    placeCursor(editor, 'b', 1)
    typeText(editor, '!')
    placeCursor(editor, 'x\ny', 1)
    typeText(editor, '#')
    placeCursor(editor, 'c', 1)
    typeText(editor, '*')
    expect(bodyOf(store)).toEqual([
      body[0],
      heading('h-2', 6, 'b!'),
      orderedList('o-1', item('i-1', paragraph('p-1', 'c*'))),
      codeBlock('c-1', 'x#\ny', 'rust'),
      body[4],
      body[5],
    ])
  })

  it('階層が範囲外の見出しと、形の壊れたコードブロック・水平線・改ページは atom として元のまま保つ', () => {
    const body: BlockNode[] = [
      heading('h-1', 7, 'a'),
      { type: 'heading', id: 'h-2', level: 1.5, children: [] },
      { type: 'codeBlock', id: 'c-1', src: 1 },
      { type: 'horizontalRule', id: 'r-1', style: 'dashed' },
      { type: 'pageBreak' },
      { type: 'orderedList', id: 'o-1', items: [] },
    ]
    const { store, element } = mount(body)
    expect(element.querySelectorAll('.tepst-atom')).toHaveLength(6)
    expect(bodyOf(store)).toEqual(body)
  })

  it('表のセルを編集でき、数式・図・atom はその周りを編集しても保たれる', () => {
    const atoms: BlockNode[] = [
      {
        type: 'paragraph',
        id: 'pm-1',
        children: [{ type: 'math', id: 'm-1', display: true, syntax: 'typst', src: 'a^2' }],
      },
      { type: 'figure', id: 'f-1', asset: 'assets/a.png', caption: [{ type: 'text', text: '図' }] },
      {
        type: 'table',
        id: 't-1',
        rows: [{ id: 'row-1', cells: [{ id: 'cell-1', children: [paragraph('cp-1', 'セル')] }] }],
      },
      { type: 'rawTypst', id: 'x-1', src: '#lorem(3)' },
      { type: 'pluginBlock', id: 'g-1', plugin: 'theorem-box', node: 'theorem', attrs: { n: 1 } },
      { type: 'futureBlock', id: 'u-1', payload: { a: [1] } },
    ]
    const { store, editor, element } = mount([heading('h-1', 2, 'a'), ...atoms, codeBlock('c-1', 'b')])
    // 数式の段落・図・表・RawTypst は atom にしない（図は #491 で編集できるノードにした）
    expect(element.querySelectorAll('.tepst-atom')).toHaveLength(atoms.length - 4)
    expect(element.querySelector('.tepst-figure__caption')?.textContent).toBe('図')
    expect(element.querySelector('table td')?.textContent).toBe('セル')
    expect(element.querySelector('.tepst-math--display')?.textContent).toBe('a^2')
    expect(element.querySelector('.tepst-raw-typst__source')?.textContent).toBe('#lorem(3)')

    placeCursor(editor, 'a', 1)
    typeText(editor, 'x')
    placeCursor(editor, 'b', 1)
    typeText(editor, 'y')

    placeCursor(editor, 'セル', 2)
    typeText(editor, '!')
    const body = bodyOf(store)
    expect(body).toEqual([
      heading('h-1', 2, 'ax'),
      ...atoms.map((block) =>
        block.type === 'table'
          ? { ...block, rows: [{ id: 'row-1', cells: [{ id: 'cell-1', children: [paragraph('cp-1', 'セル!')] }] }] }
          : block,
      ),
      codeBlock('c-1', 'by'),
    ])
  })
})

describe('入力規則（Tiptap の標準の拡張が持つもの）', () => {
  it('`# `〜`###### ` で見出し、`1. ` で番号付きリスト、`- ` で箇条書き、`> ` で引用にする', () => {
    const { store, editor } = mount([
      paragraph('p-1', 'w'),
      paragraph('p-2', 'x'),
      paragraph('p-3', 'y'),
      paragraph('p-4', 'z'),
    ])

    // 規則はカーソルの前の文字で判定するので、ブロックの先頭で打てば後ろの文字は残る
    for (const [index, value] of ['## a', '1. b', '- c', '> d'].entries()) {
      placeInBlock(editor, index)
      typeText(editor, value)
    }

    const body = bodyOf(store)
    expect(body.map((block) => block.type)).toEqual(['heading', 'orderedList', 'bulletList', 'blockquote'])
    expect(body[0]).toMatchObject({ level: 2, children: [{ type: 'text', text: 'aw' }] })
    expect(body[1]).toMatchObject({
      items: [{ children: [{ type: 'paragraph', children: [{ type: 'text', text: 'bx' }] }] }],
    })
  })

  it('`---` で水平線（後ろに空の段落ができる）、バッククォート 3 つ（言語は小文字の英字）でコードブロックにする。独自の規則（改ページ）は無い', () => {
    // ブロックの無い文書を開くと、空の段落が 1 つでき、選択はその中にある（#193 の決定 5）
    const { store, editor } = mount([])

    typeText(editor, '---')
    // 選択は水平線の後ろの段落にある
    typeText(editor, 'a')
    press(editor, 'Enter')
    typeText(editor, '```rust ')
    typeText(editor, 'fn')

    const body = bodyOf(store)
    expect(body.map((block) => block.type)).toEqual(['horizontalRule', 'paragraph', 'codeBlock'])
    expect(body[2]).toMatchObject({ language: 'rust', src: 'fn' })
  })

  it('コードブロックの中では入力規則を働かせない（マークの規則も、ブロックの規則も）', () => {
    const { store, editor } = mount([codeBlock('c-1', 'z')])

    editor.commands.setTextSelection(1)
    typeText(editor, '**a** `b`')

    expect(bodyOf(store)).toEqual([codeBlock('c-1', '**a** `b`z')])
  })
})

describe('キーとリスト切り替え', () => {
  it('toggleOrderedList で段落を番号付きリストにし、もう一度実行すると段落に戻る。toggleBulletList で箇条書きに替える', () => {
    const { handle, store, editor } = mount([paragraph('p-1', 'a')])

    placeCursor(editor, 'a')
    expect(handle.runCommand('toggleOrderedList')).toBe(true)
    expect(bodyOf(store)).toEqual([orderedList('new-1', item('new-2', paragraph('p-1', 'a')))])

    expect(handle.runCommand('toggleBulletList')).toBe(true)
    expect(bodyOf(store).map((block) => block.type)).toEqual(['bulletList'])

    expect(handle.runCommand('toggleBulletList')).toBe(true)
    expect(bodyOf(store)).toEqual([paragraph('p-1', 'a')])
  })

  it('番号付きリストの項目でも、Enter・Tab・Shift+Tab は箇条書きと同じに動く', () => {
    const { store, editor } = mount([orderedList('o-1', item('i-1', paragraph('p-1', 'ab')))])

    placeCursor(editor, 'ab', 1)
    press(editor, 'Enter')
    press(editor, 'Tab')

    expect(bodyOf(store)).toEqual([
      orderedList(
        'o-1',
        item('i-1', paragraph('p-1', 'a'), {
          type: 'orderedList',
          id: 'new-3',
          items: [item('new-1', paragraph('new-2', 'b'))],
        }),
      ),
    ])
  })
})

describe('見出しの Enter・Backspace と id の規則', () => {
  it('中ほどで分けると前の側が id と階層を継ぎ、後ろの側は新しい id の見出しになる。末尾で分けると新しい段落ができる', () => {
    const { store, editor } = mount([heading('h-1', 2, 'abc')])

    placeCursor(editor, 'abc', 1)
    press(editor, 'Enter')
    placeCursor(editor, 'bc', 2)
    press(editor, 'Enter')
    typeText(editor, 'x')

    expect(bodyOf(store)).toEqual([heading('h-1', 2, 'a'), heading('new-1', 2, 'bc'), paragraph('new-2', 'x')])
  })

  it('先頭（オフセット 0）で分けると、元の文字のある側が id と階層を継ぎ、上にできる空のブロックは新しい id の段落になる（Tiptap の標準の動作）', () => {
    const { store, editor } = mount([heading('h-1', 3, 'ab')])

    placeCursor(editor, 'ab')
    press(editor, 'Enter')
    // 選択は上にできた空の段落に移る（#193 の決定 3）
    typeText(editor, 'x')

    expect(bodyOf(store)).toEqual([paragraph('new-1', 'x'), heading('h-1', 3, 'ab')])
  })

  it('空の見出し・空のコードブロックで Enter を押しても、何も起きない（#193 の決定 2）', () => {
    const body = [paragraph('p-1', 'a')]
    const { store, editor } = mount(body)

    placeCursor(editor, 'a', 1)
    press(editor, 'Enter')
    typeText(editor, '## ')
    const size = editor.state.doc.content.size
    press(editor, 'Enter')
    expect(editor.state.doc.content.size).toBe(size)
    expect(editor.state.doc.child(1).type.name).toBe('heading')
    typeText(editor, '``` ')
    press(editor, 'Enter')
    expect(editor.state.doc.content.size).toBe(size)
    expect(editor.state.doc.child(1).type.name).toBe('codeBlock')
    // 空のブロックは AST に無いので、文書は変わっていない
    expect(bodyOf(store)).toEqual(body)
    expect(store.getSnapshot()).toMatchObject({ isDirty: false, canUndo: false })

    typeText(editor, 'q')
    expect(bodyOf(store)).toEqual([paragraph('p-1', 'a'), codeBlock('new-1', 'q')])
  })

  it('先頭の Backspace は前の段落と結合し、前のブロックの id と型が残る', () => {
    const { store, editor } = mount([paragraph('p-1', 'a'), heading('h-1', 2, 'b')])

    placeCursor(editor, 'b')
    press(editor, 'Backspace')

    expect(bodyOf(store)).toEqual([paragraph('p-1', 'ab')])
  })

  it('見出しの後ろの段落の先頭の Backspace は、見出しの末尾に結合する', () => {
    const { store, editor } = mount([heading('h-1', 2, 'a'), paragraph('p-1', 'b')])

    placeCursor(editor, 'b')
    press(editor, 'Backspace')

    expect(bodyOf(store)).toEqual([heading('h-1', 2, 'ab')])
  })

  it('リストの項目の 2 つ目以降の見出しで Enter を押しても、項目は分けず、見出しの規則で分ける', () => {
    const { store, editor } = mount([
      { type: 'bulletList', id: 'l-1', items: [item('i-1', paragraph('p-1', 'a'), heading('h-1', 2, 'bc'))] },
    ])

    placeCursor(editor, 'bc', 1)
    press(editor, 'Enter')

    expect(bodyOf(store)).toEqual([
      {
        type: 'bulletList',
        id: 'l-1',
        items: [item('i-1', paragraph('p-1', 'a'), heading('h-1', 2, 'b'), heading('new-1', 2, 'c'))],
      },
    ])
  })
})

describe('表題の Enter・Backspace と id の規則', () => {
  it('中ほどで分けると前の側が id を継ぎ、後ろの側は新しい id の表題になる。末尾で分けると新しい段落ができる', () => {
    const { store, editor } = mount([title('t-1', 'abc')])

    placeCursor(editor, 'abc', 1)
    press(editor, 'Enter')
    placeCursor(editor, 'bc', 2)
    press(editor, 'Enter')
    typeText(editor, 'x')

    expect(bodyOf(store)).toEqual([title('t-1', 'a'), title('new-1', 'bc'), paragraph('new-2', 'x')])
  })

  it('先頭（オフセット 0）で分けると、元の文字のある側が id を継ぎ、上に新しい id の段落ができる', () => {
    const { store, editor } = mount([title('t-1', 'ab')])

    placeCursor(editor, 'ab')
    press(editor, 'Enter')
    typeText(editor, 'x')

    expect(bodyOf(store)).toEqual([paragraph('new-1', 'x'), title('t-1', 'ab')])
  })

  it('後ろの段落の先頭の Backspace は、表題の末尾に結合する', () => {
    const { store, editor } = mount([title('t-1', 'a'), paragraph('p-1', 'b')])

    placeCursor(editor, 'b')
    press(editor, 'Backspace')

    expect(bodyOf(store)).toEqual([title('t-1', 'ab')])
  })

  it('Shift+Enter で改行を入れられる', () => {
    const { store, editor } = mount([title('t-1', 'ab')])

    placeCursor(editor, 'ab', 1)
    press(editor, 'Shift-Enter')

    expect(bodyOf(store)).toEqual([
      {
        type: 'title',
        id: 't-1',
        children: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { type: 'text', text: 'b' }],
      },
    ])
  })

  it('文書の先頭の空の表題の Backspace は、id を保ったまま段落にする', () => {
    const { handle, store, editor } = mount([paragraph('p-1', 'b'), paragraph('p-2', 'a')])

    placeCursor(editor, 'b', 1)
    expect(handle.runCommand('toggleTitle')).toBe(true)
    deleteBackward(editor)
    expect(editor.state.doc.child(0).type.name).toBe('title')
    const { id } = editor.state.doc.child(0).attrs
    press(editor, 'Backspace')
    expect(editor.state.doc.child(0).type.name).toBe('paragraph')
    expect(editor.state.doc.child(0).attrs.id).toBe(id)
    typeText(editor, 'y')

    expect(bodyOf(store)[0]?.type).toBe('paragraph')
  })

  it('コピーして貼っても、表題は表題、見出し 1 は見出し 1 のままになる', () => {
    const { editor: source } = mount([title('t-1', 'b'), heading('h-1', 1, 'c')])
    const { dom } = source.view.serializeForClipboard(source.state.doc.slice(0, source.state.doc.content.size))
    const { store, editor } = mount([paragraph('p-1', 'a')])

    editor.commands.selectAll()
    editor.view.pasteHTML(dom.innerHTML)
    store.flush()

    expect(bodyOf(store)).toMatchObject([
      { type: 'title', children: [{ type: 'text', text: 'b' }] },
      { type: 'heading', children: [{ type: 'text', text: 'c' }] },
    ])
  })
})

describe('コードブロックのキー', () => {
  it('Enter・Shift+Enter は改行になり、ブロックを分けない。id は変わらない', () => {
    const { store, editor } = mount([codeBlock('c-1', 'ab', 'typ')])

    placeCursor(editor, 'ab', 1)
    press(editor, 'Enter')
    press(editor, 'Enter', { shiftKey: true })

    expect(bodyOf(store)).toEqual([codeBlock('c-1', 'a\n\nb', 'typ')])
  })

  it('末尾で改行を 2 回続けた後に Enter を押すと、その改行を消して、後ろの新しい段落に抜ける', () => {
    const { store, editor } = mount([codeBlock('c-1', 'ab')])

    placeCursor(editor, 'ab', 2)
    press(editor, 'Enter')
    press(editor, 'Enter')
    press(editor, 'Enter')
    typeText(editor, 'x')

    expect(bodyOf(store)).toEqual([codeBlock('c-1', 'ab'), paragraph('new-1', 'x')])
  })

  it('先頭（またはブロック全体が空）の Backspace は、id を保ったまま段落にする。中身は残る', () => {
    const { store, editor } = mount([paragraph('p-1', 'x'), codeBlock('c-2', 'ab')])

    // 空のコードブロックを作る。入力規則の直後の Backspace は規則を取り消すので、1 文字打って消してから押す
    placeCursor(editor, 'x', 1)
    press(editor, 'Enter')
    typeText(editor, '``` a')
    deleteBackward(editor)
    press(editor, 'Backspace')
    typeText(editor, 'y')
    placeCursor(editor, 'ab')
    press(editor, 'Backspace')

    expect(bodyOf(store)).toEqual([paragraph('p-1', 'x'), paragraph('new-1', 'y'), paragraph('c-2', 'ab')])
  })

  it('コードブロックの直後の、マークの付いた文字を持つ段落の先頭の Backspace は何もしない（失敗してエディタを壊さない）', () => {
    const body: BlockNode[] = [
      codeBlock('c-1', 'a'),
      { type: 'paragraph', id: 'p-1', children: [{ type: 'text', text: 'b', marks: ['bold'] }] },
    ]
    const { store, editor } = mount(body)

    placeCursor(editor, 'b')
    press(editor, 'Backspace')

    expect(bodyOf(store)).toEqual(body)
  })

  it('コードブロックの直後の、マークの無いテキストだけの段落の先頭の Backspace は、コードブロックの末尾に結合する', () => {
    const { store, editor } = mount([codeBlock('c-1', 'a', 'typ'), paragraph('p-1', 'b')])

    placeCursor(editor, 'b')
    press(editor, 'Backspace')

    expect(bodyOf(store)).toEqual([codeBlock('c-1', 'ab', 'typ')])
  })

  it('マークを付ける command は、コードブロックの中では効かない。範囲が段落にまたがるときは段落の側にだけ付く', () => {
    const { store, editor } = mount([paragraph('p-1', 'a'), codeBlock('c-1', 'bc')])

    placeCursor(editor, 'bc')
    editor.commands.setTextSelection({ from: editor.state.selection.from, to: editor.state.selection.from + 2 })
    editor.commands.toggleMark('bold')
    editor.commands.setTextSelection({ from: 1, to: editor.state.doc.content.size - 1 })
    editor.commands.toggleMark('bold')

    expect(bodyOf(store)).toEqual([
      { type: 'paragraph', id: 'p-1', children: [{ type: 'text', text: 'a', marks: ['bold'] }] },
      codeBlock('c-1', 'bc'),
    ])
  })
})

describe('コードブロックの境界の Backspace・Delete で中身を捨てない（PR #196 のレビュー）', () => {
  /** `a`・改行ノード・`b` を持つ段落 */
  const textAndBreak = (id: string): BlockNode => ({
    type: 'paragraph',
    id,
    children: [{ type: 'text', text: 'a' }, { type: 'hardBreak' }, { type: 'text', text: 'b' }],
  })

  it.each<[string, BlockNode]>([
    ['マークの付いた文字', { type: 'paragraph', id: 'p-1', children: [{ type: 'text', text: 'b', marks: ['bold'] }] }],
    [
      'インラインの数式',
      {
        type: 'paragraph',
        id: 'p-1',
        children: [
          { type: 'text', text: 'a' },
          { type: 'math', id: 'm-1', src: 'x' },
        ],
      },
    ],
    [
      'リンク',
      {
        type: 'paragraph',
        id: 'p-1',
        children: [{ type: 'link', url: 'https://a.b', children: [{ type: 'text', text: 'l' }] }],
      },
    ],
    [
      '見出しのマークの付いた文字',
      { type: 'heading', id: 'h-1', level: 2, children: [{ type: 'text', text: 'b', marks: ['italic'] }] },
    ],
  ])('コードブロックの末尾の Delete・Ctrl+Delete は、次のブロックが%sを持つなら何もしない', (_label, next) => {
    const body: BlockNode[] = [codeBlock('c-1', 'x'), next]
    const { store, editor } = mount(body)

    placeCursor(editor, 'x', 1)
    press(editor, 'Delete')
    press(editor, 'Delete', { ctrlKey: true })

    expect(bodyOf(store)).toEqual(body)
  })

  it('コードブロックの末尾の Delete と、直後の段落の先頭の Backspace は、改行ノードを `\\n` にして結合する', () => {
    const { store, editor } = mount([
      codeBlock('c-1', 'x'),
      textAndBreak('p-1'),
      codeBlock('c-2', 'y'),
      textAndBreak('p-2'),
    ])

    placeCursor(editor, 'x', 1)
    press(editor, 'Delete')
    placeCursor(editor, 'y', 1)
    press(editor, 'Delete')

    expect(bodyOf(store)).toEqual([codeBlock('c-1', 'xa\nb'), codeBlock('c-2', 'ya\nb')])
  })

  it('直後の段落が改行ノードを持つとき、先頭の Backspace も `\\n` にして結合する', () => {
    const { store, editor } = mount([codeBlock('c-1', 'x'), textAndBreak('p-1')])

    // コードブロック（`x`）の後ろの段落の先頭
    editor.commands.setTextSelection(4)
    press(editor, 'Backspace')

    expect(bodyOf(store)).toEqual([codeBlock('c-1', 'xa\nb')])
  })

  it('コードブロックの先頭の Backspace で段落にすると、`\\n` は改行ノードになる。段落の末尾の Delete でつないだときも同じ', () => {
    const { store, editor } = mount([codeBlock('c-1', 'a\nb'), paragraph('p-1', 'x'), codeBlock('c-2', 'y\nz')])

    placeCursor(editor, 'a\nb')
    press(editor, 'Backspace')
    placeCursor(editor, 'x', 1)
    press(editor, 'Delete')

    expect(bodyOf(store)).toEqual([
      textAndBreak('c-1'),
      {
        type: 'paragraph',
        id: 'p-1',
        children: [{ type: 'text', text: 'xy' }, { type: 'hardBreak' }, { type: 'text', text: 'z' }],
      },
    ])
  })
})

describe('入力規則の直後の Backspace で、打った文字に戻す（PR #196 のレビュー）', () => {
  it.each(['- ', '1. ', '> ', '## ', '``` ', '~~~ ', '---'])('`%s`', (value) => {
    const { store, editor } = mount([paragraph('p-1', 'x')])

    placeCursor(editor, 'x', 1)
    press(editor, 'Enter')
    typeText(editor, value)
    expect(editor.state.doc.child(1).type.name).not.toBe('paragraph')
    vi.advanceTimersByTime(DELAY_MS)
    press(editor, 'Backspace')

    expect(bodyOf(store)).toEqual([paragraph('p-1', 'x'), paragraph('new-1', value)])
  })
})

describe('ブロックの型を替えても id を保つ（05 §4.3）', () => {
  it('入力規則で見出し・コードブロックにしても、段落の id を保つ。後ろの文字も残る', () => {
    const { store, editor } = mount([paragraph('p-1', 'a'), paragraph('p-2', 'b')])

    placeCursor(editor, 'a')
    typeText(editor, '### ')
    placeCursor(editor, 'b')
    typeText(editor, '```typ ')

    expect(bodyOf(store)).toEqual([heading('p-1', 3, 'a'), codeBlock('p-2', 'b', 'typ')])
  })

  it('見出し・コードブロックで toggleOrderedList / toggleBulletList を実行すると、id を保ったまま段落にしてリストに入れる', () => {
    const { handle, store, editor } = mount([heading('h-1', 2, 'a'), codeBlock('c-1', 'b\nc')])

    placeCursor(editor, 'a')
    expect(handle.runCommand('toggleOrderedList')).toBe(true)
    placeCursor(editor, 'b\nc')
    expect(handle.runCommand('toggleBulletList')).toBe(true)

    expect(bodyOf(store)).toEqual([
      orderedList('new-1', item('new-2', paragraph('h-1', 'a'))),
      {
        type: 'bulletList',
        id: 'new-3',
        items: [
          item('new-4', {
            type: 'paragraph',
            id: 'c-1',
            children: [{ type: 'text', text: 'b' }, { type: 'hardBreak' }, { type: 'text', text: 'c' }],
          }),
        ],
      },
    ])
  })

  it('文書の先頭の空の見出しの Backspace は、id を保ったまま段落にする', () => {
    const { store, editor } = mount([paragraph('p-1', 'a')])

    // 文書の先頭に空の見出しを作る。入力規則の直後の Backspace は規則を取り消すので、1 文字打って消してから押す
    placeCursor(editor, 'a')
    press(editor, 'Enter')
    typeText(editor, '## b')
    deleteBackward(editor)
    expect(editor.state.doc.child(0).type.name).toBe('heading')
    press(editor, 'Backspace')
    typeText(editor, 'y')

    expect(bodyOf(store)).toEqual([paragraph('new-1', 'y'), paragraph('p-1', 'a')])
  })
})

describe('見出し・コードブロックの id', () => {
  it('重複した id を振り直す。重複したら先に現れたものが id を保つ', () => {
    const { store, editor } = mount([heading('h-1', 1, 'a'), codeBlock('c-1', 'b')])

    editor.commands.insertContentAt(editor.state.doc.content.size, {
      type: 'heading',
      attrs: { id: 'h-1', level: 2 },
      content: [{ type: 'text', text: 'c' }],
    })
    editor.commands.insertContentAt(editor.state.doc.content.size, {
      type: 'codeBlock',
      attrs: { id: 'c-1' },
      content: [{ type: 'text', text: 'd' }],
    })
    editor.commands.insertContentAt(editor.state.doc.content.size, { type: 'horizontalRule' })

    expect(bodyOf(store)).toEqual([
      heading('h-1', 1, 'a'),
      codeBlock('c-1', 'b'),
      heading('new-1', 2, 'c'),
      codeBlock('new-2', 'd'),
      { type: 'horizontalRule', id: 'new-3' },
    ])
  })
})

describe('どのブロックの組み合わせでも', () => {
  it('Enter・Backspace・Tab・Shift+Enter を続けて押しても失敗せず、id は重複しない', () => {
    const keys = ['Enter', 'Backspace', 'Tab', 'Shift-Tab', 'Shift-Enter', 'Delete'] as const
    fc.assert(
      fc.property(
        rawDocumentArbitrary,
        fc.array(fc.record({ key: fc.constantFrom(...keys), position: fc.nat(100) }), { maxLength: 12 }),
        (document, actions) => {
          const { store, editor } = mount(document.body)
          for (const { key, position } of actions) {
            const target = Math.min(position, editor.state.doc.content.size)
            editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(target), 1)))
            const modifiers: KeyboardEventInit = key.startsWith('Shift-') ? { shiftKey: true } : {}
            press(editor, key.replace('Shift-', ''), modifiers)
          }
          const ids: string[] = []
          const collect = (blocks: readonly BlockNode[]): void => {
            for (const block of blocks) {
              if (typeof block.id === 'string') {
                ids.push(block.id)
              }
              if (isBlock(block, 'blockquote')) {
                collect(block.children)
              }
              if (isBlock(block, 'bulletList') || isBlock(block, 'orderedList')) {
                for (const listItem of block.items) {
                  if (isListItem(listItem)) {
                    ids.push(listItem.id)
                    collect(listItem.children)
                  }
                }
              }
            }
          }
          collect(bodyOf(store))
          expect(new Set(ids).size).toBe(ids.length)
          for (const handle of editors.splice(0)) {
            handle.destroy()
          }
          window.document.body.innerHTML = ''
        },
      ),
      { numRuns: 150 },
    )
  }, 30_000)

  it('テキストブロックの先頭の Backspace・末尾の Delete（結合）では、文字・マーク・改行・インラインの atom を失わない', () => {
    /**
     * 文書のインラインの中身の数え上げ。改行ノードと文字の `\n` は同じ改行として数える（コードブロックとの結合で置き換わるため）。
     * ブロックの atom・水平線は数えない（テキストブロックの端の Backspace・Delete で隣のそれを消すのは ProseMirror の既定の動作で、
     * 文字を 1 つ消すのと同じ操作である）。改行だけの文字ブロックは中身が無いと見なし、選択が出ると消える（PR #247 のレビュー）ので、
     * その改行は `removableNewlines` に分けて数える（消えてもよく、結合で別のブロックに移ってもよい）
     */
    const contentsOf = (
      editor: Editor,
    ): { others: string[]; newlines: number; removableNewlines: number; nonParagraphDisplayMath: number } => {
      const others: string[] = []
      let newlines = 0
      let removableNewlines = 0
      let nonParagraphDisplayMath = 0
      editor.state.doc.descendants((node, _position, parent) => {
        const { linebreakReplacement } = node.type.schema
        if (
          node.isTextblock &&
          node.childCount > 0 &&
          node.children.every((child) => child.type === linebreakReplacement)
        ) {
          removableNewlines += node.childCount
          return false
        }
        if (node.isText) {
          const marks = JSON.stringify(node.marks.map((mark): unknown => mark.toJSON()))
          for (const char of node.text ?? '') {
            if (char === '\n') {
              newlines += 1
            } else {
              others.push(`${char}${marks}`)
            }
          }
        } else if (node.type === linebreakReplacement) {
          newlines += 1
        } else if (node.type.name === 'math') {
          const { display: isDisplay, src, syntax } = readMathAttrs(node)
          if (isDisplay && parent?.type.name !== 'paragraph') {
            nonParagraphDisplayMath += 1
          }
          // 段落から見出しに結合すると別行数式はインラインになる（04 §4.4）ので、式本体（id・src・syntax）を比べる
          others.push(JSON.stringify({ type: 'math', id: readId(node), src, syntax }))
        } else if (node.isInline) {
          others.push(JSON.stringify(node.toJSON()))
        }
        return true
      })
      return { others: others.sort(), newlines, removableNewlines, nonParagraphDisplayMath }
    }
    // 生成した文書のすべてのテキストブロックの先頭で Backspace を、末尾で Delete を押す（1 回ごとに文書を取り付け直す）
    fc.assert(
      fc.property(rawDocumentArbitrary, (document) => {
        const boundaries: { key: 'Backspace' | 'Delete'; position: number }[] = []
        const { editor: probe } = mount(document.body)
        probe.state.doc.descendants((node, position) => {
          if (node.isTextblock) {
            boundaries.push({ key: 'Backspace', position: position + 1 })
            boundaries.push({ key: 'Delete', position: position + 1 + node.content.size })
          }
          return !node.isTextblock && !node.isAtom
        })
        const unmountAll = (): void => {
          for (const handle of editors.splice(0)) {
            handle.destroy()
          }
          window.document.body.innerHTML = ''
        }
        unmountAll()
        for (const { key, position } of boundaries) {
          const { editor } = mount(document.body)
          editor.commands.setTextSelection(position)
          const before = contentsOf(editor)
          press(editor, key)
          const after = contentsOf(editor)
          expect(after.others).toEqual(before.others)
          expect(after.nonParagraphDisplayMath).toBe(0)
          // 中身のあるブロックの改行は失わない（コードブロックを段落にして改行だけの段落になったときは、改行だけのブロックの側に数える）。
          // 改行だけのブロックの改行は、消えてもよく、結合で中身のあるブロックに移ってもよい
          const afterAll = after.newlines + after.removableNewlines
          expect(afterAll).toBeGreaterThanOrEqual(before.newlines)
          expect(afterAll).toBeLessThanOrEqual(before.newlines + before.removableNewlines)
          unmountAll()
        }
      }),
      { numRuns: 100 },
    )
  }, 60_000)
})
