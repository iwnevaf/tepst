// 初版: Claude Code / Opus 5.5 / 2026-12-02 (#378)
// @vitest-environment happy-dom
// カーソルがある段落の範囲（04 §5.6）: 選択の先端の段落だけにクラスを付け、別行数式とその前後の文が同じ段落なら一続きになる
import { Editor } from '@tiptap/core'
import { AllSelection, NodeSelection, TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { afterEach, describe, expect, it } from 'vitest'

import { createDocStore } from './doc-store'
import { mountStructuredEditor } from './structured-editor'
import { createTestDocument } from './test-document'

import type { StructuredEditor } from './structured-editor'
import type { BlockNode, InlineNode } from '@tepst/platform'

const editors: StructuredEditor[] = []

afterEach(() => {
  for (const handle of editors.splice(0)) handle.destroy()
  window.document.body.innerHTML = ''
})

const text = (value: string): InlineNode => ({ type: 'text', text: value })
const paragraph = (id: string, ...children: InlineNode[]): BlockNode => ({ type: 'paragraph', id, children })
const displayMath: InlineNode = { type: 'math', id: 'm-1', display: true, syntax: 'typst', src: 'x^2' }

const mount = (body: BlockNode[]) => {
  const store = createDocStore({ document: { ...createTestDocument([]), body } })
  const element = window.document.createElement('div')
  window.document.body.append(element)
  const handle = mountStructuredEditor(element, store)
  editors.push(handle)
  const editor: unknown = Reflect.get(element.querySelector('.ProseMirror') ?? {}, 'editor')
  if (!(editor instanceof Editor)) throw new TypeError('Tiptap のエディタが取り付けられていない')
  return { editor, element, store }
}

/** 中身に `value` を含む文字ブロックの `offset` 文字目の位置 */
const positionIn = (editor: Editor, value: string, offset = 0): number => {
  let position: number | undefined
  editor.state.doc.descendants((node, nodePosition) => {
    if (position === undefined && node.isTextblock && node.textContent.includes(value)) {
      position = nodePosition + 1 + node.textContent.indexOf(value) + offset
    }
    return position === undefined
  })
  if (position === undefined) throw new Error(`「${value}」が無い`)
  return position
}

const select = (editor: Editor, anchor: number, head = anchor): void => {
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, anchor, head)))
}

/** 印の付いた要素の中身 */
const marked = (element: HTMLElement): string[] =>
  [...element.querySelectorAll('.tepst-current-paragraph')].map((node) => node.textContent)

describe('カーソルがある段落', () => {
  it('カーソルのある段落だけに印を付け、別の段落へ移すと追従する', () => {
    const { editor, element } = mount([paragraph('p-1', text('一つ目')), paragraph('p-2', text('二つ目'))])
    select(editor, positionIn(editor, '一つ目', 1))
    expect(marked(element)).toEqual(['一つ目'])
    select(editor, positionIn(editor, '二つ目', 2))
    expect(marked(element)).toEqual(['二つ目'])
  })

  it('別行数式とその前後の文が同じ段落なら一続きの範囲にし、段落が切り替われば次の段落には付けない', () => {
    const { editor, element } = mount([
      paragraph('p-1', text('前の文'), displayMath, text('同じ段落の続き')),
      paragraph('p-2', text('新しい段落')),
    ])
    select(editor, positionIn(editor, '同じ段落の続き', 1))
    const [current] = element.querySelectorAll('.tepst-current-paragraph')
    expect(element.querySelectorAll('.tepst-current-paragraph')).toHaveLength(1)
    expect(current?.textContent).toContain('前の文')
    expect(current?.textContent).toContain('同じ段落の続き')
    expect(current?.querySelector('.tepst-math--display')).not.toBeNull()
    expect(current?.textContent).not.toContain('新しい段落')
  })

  it('段落の中の数式を選んだときは、その段落に付ける', () => {
    const { editor, element } = mount([paragraph('p-1', text('前'), displayMath), paragraph('p-2', text('後'))])
    let mathPosition = -1
    editor.state.doc.descendants((node, position) => {
      if (node.type.name === 'math') mathPosition = position
      return true
    })
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, mathPosition)))
    expect(marked(element)).toHaveLength(1)
    expect(marked(element)[0]).toContain('前')
  })

  it('範囲を選んだときは、動かしている側（先端）の段落に付ける', () => {
    const { editor, element } = mount([paragraph('p-1', text('上')), paragraph('p-2', text('下'))])
    select(editor, positionIn(editor, '上'), positionIn(editor, '下', 1))
    expect(marked(element)).toEqual(['下'])
    select(editor, positionIn(editor, '下', 1), positionIn(editor, '上'))
    expect(marked(element)).toEqual(['上'])
  })

  it('見出し・コードブロックと、ブロックの選択・セルの範囲の選択には付けない', () => {
    const { editor, element } = mount([
      { type: 'heading', id: 'h-1', level: 1, children: [text('見出し')] },
      { type: 'codeBlock', id: 'c-1', src: 'code' },
      { type: 'horizontalRule', id: 'r-1' },
      {
        type: 'table',
        id: 't-1',
        rows: [
          {
            id: 'row-1',
            cells: [
              { id: 'cell-1', children: [paragraph('cp-1', text('セル1'))] },
              { id: 'cell-2', children: [paragraph('cp-2', text('セル2'))] },
            ],
          },
        ],
      },
    ])
    select(editor, positionIn(editor, '見出し', 1))
    expect(marked(element)).toEqual([])
    select(editor, positionIn(editor, 'code', 1))
    expect(marked(element)).toEqual([])
    let rulePosition = -1
    const cells: number[] = []
    editor.state.doc.descendants((node, position) => {
      if (node.type.name === 'horizontalRule') rulePosition = position
      if (node.type.name === 'tableCell') cells.push(position)
      return true
    })
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, rulePosition)))
    expect(marked(element)).toEqual([])

    // セルの中の段落には付ける
    select(editor, positionIn(editor, 'セル1', 1))
    expect(marked(element)).toEqual(['セル1'])
    const [first, second] = cells
    if (first === undefined || second === undefined) throw new Error('セルが無い')
    editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc, first, second)))
    expect(marked(element)).toEqual([])
  })

  it('文書全体の選択には付けない', () => {
    const { editor, element } = mount([paragraph('p-1', text('一')), paragraph('p-2', text('二'))])
    select(editor, positionIn(editor, '一', 1))
    editor.view.dispatch(editor.state.tr.setSelection(new AllSelection(editor.state.doc)))
    expect(marked(element)).toEqual([])
  })

  it('印は文書（AST）にも、コピーする HTML にも含めない', () => {
    const body = [paragraph('p-1', text('本文'))]
    const { editor, element, store } = mount(body)
    select(editor, positionIn(editor, '本文', 1))
    expect(marked(element)).toEqual(['本文'])
    expect(editor.getHTML()).not.toContain('tepst-current-paragraph')
    expect(JSON.stringify(store.getSnapshot().document)).not.toContain('tepst-current-paragraph')
    expect(store.getSnapshot().document.body).toEqual(body)
  })
})
