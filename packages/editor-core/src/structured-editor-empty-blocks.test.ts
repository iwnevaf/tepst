// 初版: Claude Code / Opus 5.5 / 2026-11-16 (#194)
// @vitest-environment happy-dom
// 空のブロックの扱い（#193 の決裁。04 §4.2・05 §4.2）: 空の文字ブロックは選択のある 1 つだけ、atom の後ろの Enter、
// 開いたときの選択、保存（AST）で落とすこと、Undo の履歴と未保存の判定
import { Editor } from '@tiptap/core'
import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { isBlock, isInline, isListItem } from './ast-nodes'
import { createDocStore, toSavedDocument } from './doc-store'
import { mountStructuredEditor } from './structured-editor'
import { createTestDocument } from './test-document'
import { fromProseMirror, normalizeDocument } from './tiptap-adapter'

import type { DocStore } from './doc-store'
import type { StructuredEditor } from './structured-editor'
import type { BlockNode, ListItem, TepstDocument } from '@tepst/platform'

const DELAY_MS = 150

const editors: StructuredEditor[] = []

const documentOf = (body: BlockNode[]): TepstDocument => ({ ...createTestDocument([]), body })

const attachWithHandle = (store: DocStore) => {
  let nextId = 0
  const createBlockId = vi.fn(() => {
    nextId += 1
    return `new-${String(nextId)}`
  })
  const element = window.document.createElement('div')
  window.document.body.append(element)
  const handle = mountStructuredEditor(element, store, { createBlockId })
  editors.push(handle)
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!(editor instanceof Editor)) {
    throw new TypeError('Tiptap のエディタが取り付けられていない')
  }
  return { editor, handle }
}

const attach = (store: DocStore) => attachWithHandle(store).editor

const mount = (body: BlockNode[]) => {
  const store = createDocStore({ document: documentOf(body) })
  return { store, ...attachWithHandle(store) }
}

const unmountAll = (): void => {
  for (const handle of editors.splice(0)) {
    handle.destroy()
  }
  window.document.body.innerHTML = ''
}

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  unmountAll()
  vi.useRealTimers()
})

const paragraph = (id: string, text: string): BlockNode => ({
  type: 'paragraph',
  id,
  children: text === '' ? [] : [{ type: 'text', text }],
})

const item = (id: string, ...children: BlockNode[]): ListItem => ({ id, children })

const press = (editor: Editor, key: string, init: KeyboardEventInit = {}): void => {
  editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }))
}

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

/** 最上位の `index` 番目のブロックをノードの選択で選ぶ */
const selectTopBlock = (editor: Editor, index: number): void => {
  let position = 0
  editor.state.doc.forEach((_node, offset, childIndex) => {
    if (childIndex === index) {
      position = offset
    }
  })
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, position)))
}

const bodyOf = (store: DocStore): BlockNode[] => {
  vi.advanceTimersByTime(DELAY_MS)
  return store.getSnapshot().document.body
}

/** 選択の無い空の文字ブロックの数。項目にほかの中身があるときの、項目の先頭の段落は数えない */
const strayEmptyTextblockCount = (editor: Editor): number => {
  const { anchor, head } = editor.state.selection
  let count = 0
  editor.state.doc.descendants((node, position, parent, index) => {
    if (!node.isTextblock) {
      return !node.isAtom
    }
    const isRequiredHead = parent?.type.name === 'listItem' && index === 0 && parent.childCount > 1
    const isSelected = [anchor, head].some((at) => at > position && at < position + node.nodeSize)
    const isOnlyBlock = editor.state.doc.childCount === 1 && parent === editor.state.doc
    if (node.content.size === 0 && !isRequiredHead && !isSelected && !isOnlyBlock) {
      count += 1
    }
    return false
  })
  return count
}

describe('開いたとき（#193 の決裁 5）', () => {
  it('ブロックが無ければ空の段落を 1 つ作って選択する。AST は `body: []` のまま', () => {
    const { store, editor } = mount([])

    expect(editor.state.doc.childCount).toBe(1)
    expect(editor.state.selection.$from.parent.type.name).toBe('paragraph')
    expect(bodyOf(store)).toEqual([])
    expect(store.getSnapshot().isDirty).toBe(false)

    editor.commands.insertContent('a')
    expect(bodyOf(store)).toEqual([paragraph('new-1', 'a')])
  })

  it('空のブロックしか無い文書も、空の段落 1 つになる。編集した後の AST は `body: []` になる', () => {
    const { store, editor } = mount([
      paragraph('p-1', ''),
      { type: 'blockquote', id: 'q-1', children: [paragraph('p-2', '')] },
    ])

    expect(editor.state.doc.childCount).toBe(1)
    expect(editor.state.doc.textContent).toBe('')
    // 開いた文書と正規形で同じなので、未保存ではない
    expect(store.getSnapshot().isDirty).toBe(false)
    editor.commands.insertContent('a')
    expect(bodyOf(store)).toEqual([paragraph('new-1', 'a')])
    editor.commands.deleteRange({ from: 1, to: 2 })
    expect(bodyOf(store)).toEqual([])
    expect(store.getSnapshot().isDirty).toBe(false)
  })

  it('ブロックがあれば、選択は先頭に置く。開き直したときも同じ', () => {
    const { store, editor } = mount([paragraph('p-1', 'ab'), paragraph('p-2', 'cd')])
    expect(editor.state.selection.from).toBe(1)

    placeCursor(editor, 'cd', 2)
    store.load(documentOf([paragraph('p-3', 'ef'), paragraph('p-4', 'gh')]), null, null)

    expect(editor.state.selection.from).toBe(1)
    expect(editor.state.selection.$from.parent.textContent).toBe('ef')
  })

  it('空の文字ブロックは開いたときに表示しない。項目の先頭の段落は、項目にほかの中身があれば空でも残す', () => {
    const nested: BlockNode = { type: 'bulletList', id: 'l-2', items: [item('i-2', paragraph('p-3', 'b'))] }
    const body: BlockNode[] = [
      paragraph('p-0', ''),
      {
        type: 'bulletList',
        id: 'l-1',
        items: [item('i-1', paragraph('p-1', ''), nested), item('i-3', paragraph('p-4', ''))],
      },
      { type: 'codeBlock', id: 'c-1', src: '' },
      { type: 'heading', id: 'h-1', level: 1, children: [] },
    ]
    const { store, editor } = mount(body)

    expect(editor.state.doc.childCount).toBe(1)
    placeCursor(editor, 'b', 1)
    editor.commands.insertContent('x')

    expect(bodyOf(store)).toEqual([
      {
        type: 'bulletList',
        id: 'l-1',
        items: [
          item('i-1', paragraph('p-1', ''), {
            type: 'bulletList',
            id: 'l-2',
            items: [item('i-2', paragraph('p-3', 'bx'))],
          }),
        ],
      },
    ])
  })
})

describe('保存（#193 の決裁 5）', () => {
  it('開いた文書を編集せずに保存しても、書き出す文書は空の文字ブロックを持たない。未保存にもならない', () => {
    const body: BlockNode[] = [
      paragraph('p-1', ''),
      paragraph('p-2', 'a'),
      { type: 'blockquote', id: 'q-1', children: [paragraph('p-3', '')] },
    ]
    const { store, editor } = mount(body)
    placeCursor(editor, 'a', 1)
    vi.advanceTimersByTime(1000)

    store.flush()
    const saved = toSavedDocument(store.getSnapshot().document)
    store.markSaved({ id: 'file-1', name: 'a.tepst' }, saved, { id: 'assets' })

    expect(saved.body).toEqual([paragraph('p-2', 'a')])
    expect(store.getSnapshot()).toMatchObject({ isDirty: false, file: { id: 'file-1', name: 'a.tepst' } })
  })
})

describe('選択が外へ出ると空のブロックは消える（#193 の決裁 1）', () => {
  it('ツールバーの操作（Action の command）では、選択が空のブロックの中に残るので消えない', () => {
    const { store, editor } = mount([paragraph('p-1', 'a')])
    const handle = editors.at(-1)

    placeCursor(editor, 'a', 1)
    press(editor, 'Enter')
    for (const command of ['toggleHeading2', 'toggleBold', 'toggleBlockquote', 'toggleBulletList'] as const) {
      expect(handle?.runCommand(command), command).toBe(true)
      expect(editor.state.doc.childCount, command).toBe(2)
    }
    editor.commands.insertContent('x')

    const [, created] = bodyOf(store)
    expect(created?.type).toBe('blockquote')
    expect(JSON.stringify(created)).toContain('"text":"x"')
  })

  it('改行（Shift+Enter）だけの段落も空と見なし、選択が出ると消えて AST にも入らない', () => {
    const body = [paragraph('p-1', 'a')]
    const { store, editor } = mount(body)
    const handle = editors.at(-1)

    placeCursor(editor, 'a', 1)
    press(editor, 'Enter')
    handle?.runCommand('setHardBreak')
    handle?.runCommand('setHardBreak')
    vi.advanceTimersByTime(DELAY_MS)
    expect(editor.state.doc.childCount).toBe(2)
    placeCursor(editor, 'a')

    expect(editor.state.doc.childCount).toBe(1)
    expect(bodyOf(store)).toEqual(body)
    expect(store.getSnapshot()).toMatchObject({ isDirty: false, canUndo: false })
  })

  it('ProseMirror の選択が動かなければ、フォーカスが外れても消えない', () => {
    const { editor } = mount([paragraph('p-1', 'a')])

    placeCursor(editor, 'a', 1)
    press(editor, 'Enter')
    editor.view.dom.dispatchEvent(new FocusEvent('blur'))

    expect(editor.state.doc.childCount).toBe(2)
  })

  it('空の項目は、選択が出ると項目ごと消える。最後の項目ならリストごと消える', () => {
    const { store, editor, handle } = mount([paragraph('p-1', 'a')])

    placeCursor(editor, 'a', 1)
    press(editor, 'Enter')
    expect(handle.runCommand('toggleBulletList')).toBe(true)
    expect(editor.state.doc.child(1).type.name).toBe('bulletList')
    placeCursor(editor, 'a')

    expect(editor.state.doc.childCount).toBe(1)
    expect(bodyOf(store)).toEqual([paragraph('p-1', 'a')])
  })

  it('空のブロックを作って消すだけの操作は、Undo の履歴に残らず、未保存にもならない（#193 の決裁 7）', () => {
    const { store, editor } = mount([paragraph('p-1', 'ab')])

    placeCursor(editor, 'ab', 2)
    press(editor, 'Enter')
    vi.advanceTimersByTime(1000)
    placeCursor(editor, 'ab')
    press(editor, 'Enter')
    vi.advanceTimersByTime(1000)
    placeCursor(editor, 'ab', 1)
    vi.advanceTimersByTime(1000)

    expect(editor.state.doc.childCount).toBe(1)
    expect(store.getSnapshot()).toMatchObject({ isDirty: false, canUndo: false })
  })

  it('打って消しただけの文書は、未保存でない（正規形で比べる）', () => {
    const { store, editor } = mount([paragraph('p-1', 'a')])

    placeCursor(editor, 'a', 1)
    editor.commands.insertContent('b')
    vi.advanceTimersByTime(DELAY_MS)
    expect(store.getSnapshot().isDirty).toBe(true)
    editor.commands.deleteRange({ from: 2, to: 3 })
    vi.advanceTimersByTime(DELAY_MS)

    expect(store.getSnapshot().isDirty).toBe(false)
  })

  it('Undo で戻す選択範囲（編集前）は、空のブロックを消した文書の位置で持つ', () => {
    const { store, editor } = mount([paragraph('p-1', 'ab'), paragraph('p-2', 'cdef')])

    placeCursor(editor, 'ab', 2)
    editor.commands.insertContent('x')
    press(editor, 'Enter')
    // 空の段落（選択の始点）から `cdef` の 2 文字目まで選んだまま、変更が DocStore に入る
    const anchor = editor.state.selection.from
    placeCursor(editor, 'cdef', 2)
    editor.view.dispatch(
      editor.state.tr.setSelection(TextSelection.create(editor.state.doc, anchor, editor.state.selection.from)),
    )
    vi.advanceTimersByTime(1000)
    // 空の段落の中から始まる範囲を打ち換える。編集前の選択範囲は、空の段落を消した位置で持つ
    editor.commands.insertContent('y')
    vi.advanceTimersByTime(1000)

    store.undo()

    const { from, to } = editor.state.selection
    expect(editor.state.doc.textBetween(from, to)).toBe('cd')
  })
})

describe('atom を選択して Enter（#193 の決裁 4）', () => {
  it('後ろに空の段落を作って選択を移す。文書の先頭・続けて並んだ atom・文書の末尾でも同じ', () => {
    const rule: BlockNode = { type: 'horizontalRule', id: 'r-1' }
    const secondRule: BlockNode = { type: 'horizontalRule', id: 'r-2' }
    const pageBreak: BlockNode = { type: 'pageBreak', id: 'b-1' }
    const { store, editor } = mount([rule, secondRule, paragraph('p-1', 'a'), pageBreak])

    selectTopBlock(editor, 0)
    press(editor, 'Enter')
    editor.commands.insertContent('x')
    selectTopBlock(editor, 2)
    press(editor, 'Enter')
    editor.commands.insertContent('y')
    selectTopBlock(editor, 5)
    press(editor, 'Enter')
    editor.commands.insertContent('z')

    expect(bodyOf(store)).toEqual([
      rule,
      paragraph('new-1', 'x'),
      secondRule,
      paragraph('new-2', 'y'),
      paragraph('p-1', 'a'),
      pageBreak,
      paragraph('new-3', 'z'),
    ])
  })

  it('作った空の段落から選択を出すと消える', () => {
    const rule: BlockNode = { type: 'horizontalRule', id: 'r-1' }
    const body = [rule, paragraph('p-1', 'a')]
    const { store, editor } = mount(body)

    selectTopBlock(editor, 0)
    press(editor, 'Enter')
    expect(editor.state.doc.childCount).toBe(3)
    placeCursor(editor, 'a')

    expect(editor.state.doc.childCount).toBe(2)
    expect(bodyOf(store)).toEqual(body)
  })
})

describe('先頭のブロック atom の前に入力する（#249）', () => {
  it.each(['ArrowLeft', 'ArrowUp'])('文書の先頭で %s を押すと前に入力でき、Undo で元に戻る', (key) => {
    const rule: BlockNode = { type: 'horizontalRule', id: 'r-1' }
    const { store, editor } = mount([rule])
    selectTopBlock(editor, 0)

    press(editor, key)
    expect(editor.state.selection).toBeInstanceOf(TextSelection)
    expect(editor.state.selection.from).toBe(1)
    expect(bodyOf(store)).toEqual([rule])
    expect(store.getSnapshot().canUndo).toBe(false)

    editor.commands.insertContent('前')
    expect(bodyOf(store)).toEqual([paragraph('new-1', '前'), rule])
    store.undo()
    expect(bodyOf(store)).toEqual([rule])
  })

  it('引用の先頭にある RawTypst の前へ、引用の中でカーソルを移す', () => {
    const raw: BlockNode = { type: 'rawTypst', id: 'r-1', src: 'a' }
    const quote: BlockNode = { type: 'blockquote', id: 'q-1', children: [raw] }
    const list: BlockNode = { type: 'bulletList', id: 'l-1', items: [item('i-1', paragraph('p-1', '項目'), quote)] }
    const { editor, store } = mount([list])
    editor.state.doc.descendants((node, position) => {
      if (node.type.name === 'rawTypst') editor.commands.setNodeSelection(position)
    })

    press(editor, 'ArrowUp')
    expect(editor.state.selection.$from.node(-1).type.name).toBe('blockquote')
    editor.commands.insertContent('前')
    expect(bodyOf(store)).toEqual([
      {
        ...list,
        items: [item('i-1', paragraph('p-1', '項目'), { ...quote, children: [paragraph('new-1', '前'), raw] })],
      },
    ])
  })

  it('項目の先頭が段落でないリストは atom のデータを保ち、その前に入力できる', () => {
    const atom: BlockNode = { type: 'bulletList', id: 'l-1', items: [item('i-1', { type: 'pageBreak', id: 'b-1' })] }
    const { editor, store } = mount([atom])
    selectTopBlock(editor, 0)

    press(editor, 'ArrowLeft')
    expect(editor.state.doc.childCount).toBe(2)
    selectTopBlock(editor, 1)
    expect(editor.state.doc.childCount).toBe(1)
    expect(bodyOf(store)).toEqual([atom])
    expect(store.getSnapshot().canUndo).toBe(false)

    press(editor, 'ArrowLeft')
    editor.commands.insertContent('前')
    expect(bodyOf(store)).toEqual([
      expect.objectContaining({ type: 'paragraph', children: [{ type: 'text', text: '前' }] }),
      atom,
    ])
  })

  it.each(['ArrowLeft', 'ArrowUp'])('前に段落がある atom で %s を押しても段落を作らない', (key) => {
    const body: BlockNode[] = [paragraph('p-1', '前'), { type: 'horizontalRule', id: 'r-1' }]
    const { editor, store } = mount(body)
    selectTopBlock(editor, 1)
    const { doc } = editor.state

    press(editor, key)
    expect(editor.state.doc.eq(doc)).toBe(true)
    expect(bodyOf(store)).toEqual(body)
    expect(store.getSnapshot().canUndo).toBe(false)
  })

  it('先頭の atom でも修飾キー付きの矢印や IME の変換中は段落を作らない', () => {
    const { editor } = mount([{ type: 'pageBreak', id: 'b-1' }])
    selectTopBlock(editor, 0)
    press(editor, 'ArrowLeft', { shiftKey: true })
    expect(editor.state.doc.childCount).toBe(1)

    editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    press(editor, 'ArrowUp')
    expect(editor.state.doc.childCount).toBe(1)
  })
})

describe('操作を続けても（Enter・Backspace・Delete・打鍵・選択の移動、保存と開き直し）', () => {
  type Action =
    | { readonly kind: 'move'; readonly block: number; readonly offset: number }
    | { readonly kind: 'select'; readonly block: number }
    | { readonly kind: 'key'; readonly key: 'Enter' | 'Backspace' | 'Delete' | 'Tab' }
    | { readonly kind: 'type' }

  const actionArbitrary: fc.Arbitrary<Action> = fc.oneof(
    fc.record({ kind: fc.constant('move'), block: fc.nat(), offset: fc.nat({ max: 3 }) }),
    fc.record({ kind: fc.constant('select'), block: fc.nat() }),
    fc.record({ kind: fc.constant('key'), key: fc.constantFrom('Enter', 'Backspace', 'Delete', 'Tab') }),
    fc.record({ kind: fc.constant('type') }),
  )

  const run = (editor: Editor, action: Action): void => {
    switch (action.kind) {
      case 'move': {
        const starts: { position: number; size: number }[] = []
        editor.state.doc.descendants((node, position) => {
          if (node.isTextblock) {
            starts.push({ position: position + 1, size: node.content.size })
          }
          return !node.isTextblock && !node.isAtom
        })
        const target = starts[action.block % starts.length]
        if (target !== undefined) {
          editor.commands.setTextSelection(target.position + Math.min(action.offset, target.size))
        }
        break
      }
      case 'select': {
        selectTopBlock(editor, action.block % editor.state.doc.childCount)
        break
      }
      case 'key': {
        press(editor, action.key)
        break
      }
      case 'type': {
        editor.commands.insertContent('a')
        break
      }
    }
  }

  it('空の文字ブロックは選択のある 1 つだけで、AST は空のブロックを持たず、保存して開き直すと同じ文書になる', () => {
    const body: BlockNode[] = [
      paragraph('p-1', 'ab'),
      { type: 'horizontalRule', id: 'r-1' },
      {
        type: 'bulletList',
        id: 'l-1',
        items: [item('i-1', paragraph('p-2', 'cd')), item('i-2', paragraph('p-3', 'e'))],
      },
      { type: 'blockquote', id: 'q-1', children: [paragraph('p-4', 'f')] },
      { type: 'heading', id: 'h-1', level: 2, children: [{ type: 'text', text: 'gh' }] },
      {
        type: 'paragraph',
        id: 'pm-1',
        children: [{ type: 'math', id: 'm-1', display: true, syntax: 'typst', src: 'x' }],
      },
    ]
    fc.assert(
      fc.property(fc.array(actionArbitrary, { maxLength: 15 }), (actions) => {
        const { store, editor } = mount(body)
        for (const action of actions) {
          run(editor, action)
          const context = JSON.stringify(action)
          expect(strayEmptyTextblockCount(editor), context).toBe(0)
          const document = store.getSnapshot().document
          vi.advanceTimersByTime(DELAY_MS)
          const committed = store.getSnapshot().document
          // AST は正規形（空の文字ブロックを持たない）。開いた文書のままなら正規形でなくてもよい
          if (committed !== document || committed.body !== body) {
            expect(normalizeDocument(committed), context).toEqual(committed)
          }
        }

        // 保存して開き直す
        store.flush()
        const saved = toSavedDocument(store.getSnapshot().document)
        expect(normalizeDocument(saved)).toEqual(saved)
        // `display: true` の数式が段落の直下以外に漏れていない（見出し等に入ると `tepst-model` で拒否される）
        const nonParagraphDisplayMath = (blocks: readonly BlockNode[]): number =>
          blocks.reduce((count, block) => {
            if (isBlock(block, 'paragraph')) return count
            if (isBlock(block, 'heading') || isBlock(block, 'title')) {
              return count + block.children.filter((child) => isInline(child, 'math') && child.display === true).length
            }
            if (isBlock(block, 'blockquote')) {
              return count + nonParagraphDisplayMath(block.children)
            }
            if (isBlock(block, 'bulletList') || isBlock(block, 'orderedList')) {
              return (
                count +
                block.items.reduce(
                  (sum, item) => sum + (isListItem(item) ? nonParagraphDisplayMath(item.children) : 0),
                  0,
                )
              )
            }
            return count
          }, 0)
        expect(nonParagraphDisplayMath(saved.body)).toBe(0)
        store.markSaved({ id: 'file-1', name: 'a.tepst' }, saved, { id: 'assets' })
        expect(store.getSnapshot().isDirty).toBe(false)
        const reopened = createDocStore({ document: saved })
        const reopenedEditor = attach(reopened)
        expect(reopenedEditor.state.doc.textContent).toBe(editor.state.doc.textContent)
        // 開き直したエディタの内容を AST に戻すと、保存した文書と同じになる（構造・`id`・マークまで）
        expect(fromProseMirror(reopenedEditor.state.doc, saved)).toEqual(saved)
        // 保存したときのエディタの内容（空のブロックを消したもの）とも同じになる
        expect(fromProseMirror(editor.state.doc, saved)).toEqual(saved)
        expect(reopened.getSnapshot().isDirty).toBe(false)
        unmountAll()
      }),
      { numRuns: 150 },
    )
  }, 30_000)
})
