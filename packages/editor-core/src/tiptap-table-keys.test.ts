// @vitest-environment happy-dom
// 初版: Claude Code / Opus 5.5 / 2026-11-28 (#382)
//
// 表の中の Tab・Shift+Tab（04 §4.7.7）。ほかのキー（矢印・Backspace・Delete・セルの範囲の選択での入力）は #451 で扱う。

import { TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { isBlock } from './ast-nodes'
import {
  currentCellId,
  destroyMountedEditors,
  documentWithBody,
  documentWithTable,
  findCellPos,
  firstTable,
  mountEditor,
  mountNotation,
  notation,
  notationOf,
  placeCursorAtCellEnd,
} from './test-table-editor'
import { readTableNotation } from './test-table-notation'

import type { MountedTableEditor, Table } from './test-table-editor'
import type { BlockNode } from '@tepst/platform'
import type { Editor } from '@tiptap/core'

afterEach(destroyMountedEditors)

/** キーを押す。既定の動作を止めたか（ProseMirror がキーを扱ったか）を返す */
const press = (editor: Editor, key: string, init: KeyboardEventInit = {}): boolean => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
  editor.view.dom.dispatchEvent(event)
  return event.defaultPrevented
}

const tab = (editor: Editor): boolean => press(editor, 'Tab')
const shiftTab = (editor: Editor): boolean => press(editor, 'Tab', { shiftKey: true })

const paragraph = (id: string, text: string): BlockNode => ({
  type: 'paragraph',
  id,
  children: text === '' ? [] : [{ type: 'text', text }],
})

const tableOf = (...lines: string[]): Table => readTableNotation(lines.join('\n')).table

/** 選択がセルの中身を全部覆っているか（最初の文字ブロックの先頭から、最後の文字ブロックの末尾まで） */
const expectWholeCellSelected = ({ editor }: MountedTableEditor, cellId: string): void => {
  const { doc, selection } = editor.state
  const cellPos = findCellPos(doc, cellId)
  const cell = doc.nodeAt(cellPos)
  if (cell === null) throw new Error('セルが無い')
  let first: number | undefined
  let last: number | undefined
  cell.descendants((node, offset) => {
    if (!node.isTextblock) return true
    const start = cellPos + 1 + offset + 1
    first ??= start
    last = start + node.content.size
    return false
  })
  expect(selection).toBeInstanceOf(TextSelection)
  expect(currentCellId(editor)).toBe(cellId)
  expect([selection.from, selection.to]).toEqual([first, last])
}

describe('Tab・Shift+Tab でセルを移る', () => {
  it('Tab で次のセルへ移り、その中身を全部選ぶ', () => {
    const context = mountNotation(notation('| *a | bc |', '| d | e |'))
    expect(tab(context.editor)).toBe(true)
    expectWholeCellSelected(context, 'c1-2')
    expect(
      context.editor.state.doc.textBetween(context.editor.state.selection.from, context.editor.state.selection.to),
    ).toBe('bc')
  })

  it('行の最後のセルの Tab で、次の行の最初のセルへ移る', () => {
    const context = mountNotation(notation('| a | *b |', '| cd | e |'))
    expect(tab(context.editor)).toBe(true)
    expectWholeCellSelected(context, 'c2-1')
  })

  it('移った先のセルが空なら、その段落にカーソルを置く', () => {
    const context = mountNotation(notation('| *a | _ |'))
    expect(tab(context.editor)).toBe(true)
    expect(context.editor.state.selection.empty).toBe(true)
    expect(currentCellId(context.editor)).toBe('c1-2')
  })

  it('結合したセルがあっても、文書の順（行ごとに左から）で移る', () => {
    const context = mountNotation(notation('| *a | b |', '| ^ | c |'))
    expect(tab(context.editor)).toBe(true)
    expect(currentCellId(context.editor)).toBe('c1-2')
    expect(tab(context.editor)).toBe(true)
    expect(currentCellId(context.editor)).toBe('c2-2')
  })

  it('Shift+Tab で前のセルへ移り、その中身を全部選ぶ', () => {
    const context = mountNotation(notation('| ab | c |', '| *d | e |'))
    expect(shiftTab(context.editor)).toBe(true)
    expectWholeCellSelected(context, 'c1-2')
  })

  it('セルの中身が複数のブロックなら、最初のブロックの先頭から最後のブロックの末尾までを選ぶ', () => {
    const context = mountEditor(
      documentWithTable({
        type: 'table',
        id: 't',
        rows: [
          {
            id: 'r',
            cells: [
              { id: 'c1', children: [paragraph('p1', 'a')] },
              { id: 'c2', children: [paragraph('p2', 'bc'), paragraph('p3', 'de')] },
            ],
          },
        ],
      }),
    )
    placeCursorAtCellEnd(context.editor, 'c1')
    expect(tab(context.editor)).toBe(true)
    expectWholeCellSelected(context, 'c2')
    const { from, to } = context.editor.state.selection
    expect(context.editor.state.doc.textBetween(from, to, '|')).toBe('bc|de')
  })

  it('セルの範囲の選択では、Tab は選んだ最後のセルの次へ、Shift+Tab は選んだ最初のセルの前へ移る', () => {
    const forward = mountNotation(notation('| a | [#b] | [@c] |', '| d | e | f |'))
    expect(tab(forward.editor)).toBe(true)
    expect(currentCellId(forward.editor)).toBe('c2-1')

    // 起点と終点が対角にあり、どちらも文書の順の端のセルでない範囲（レビューの指摘）
    const diagonal = mountNotation(notation('| [a] | [@b] | c |', '| [#d] | [e] | f |'))
    expect(tab(diagonal.editor)).toBe(true)
    expect(currentCellId(diagonal.editor)).toBe('c2-3')
    const diagonalBack = mountNotation(notation('| x | y | z |', '| [a] | [@b] | c |', '| [#d] | [e] | f |'))
    expect(shiftTab(diagonalBack.editor)).toBe(true)
    expect(currentCellId(diagonalBack.editor)).toBe('c1-3')
    // 最初のセルを含む範囲の Shift+Tab は扱わず、最後のセルを含む範囲の Tab は行を足す
    const fromFirst = mountNotation(notation('| [a] | [@b] | c |', '| [#d] | [e] | f |'))
    expect(shiftTab(fromFirst.editor)).toBe(false)
    const toLast = mountNotation(notation('| a | [b] | [@c] |', '| d | [#e] | [f] |'))
    expect(tab(toLast.editor)).toBe(true)
    expect(notationOf(toLast)).toBe(notation('| a | b | c |', '| d | e | f |', '| *_ | _ | _ |'))

    const backward = mountNotation(notation('| a | [#b] | [@c] |', '| d | e | f |'))
    expect(shiftTab(backward.editor)).toBe(true)
    expect(currentCellId(backward.editor)).toBe('c1-1')
  })
})

describe('表の端での Tab・Shift+Tab', () => {
  it('最後のセルの Tab は、表の末尾に行を足して、その行の最初のセルへ移る', () => {
    const context = mountNotation(notation('headerRows=1', '| A | B |', '| a | *b |'))
    expect(tab(context.editor)).toBe(true)
    expect(notationOf(context)).toBe(notation('headerRows=1', '| A | B |', '| a | b |', '| *_ | _ |'))
    const table = firstTable(context.store.getSnapshot().document)
    expect(table.rows[2]?.id).toMatch(/^new-/u)
    expect(table.rows[2]?.cells.every((cell) => cell.id.startsWith('new-'))).toBe(true)
  })

  it('全部の行が見出し行でも、足した行は本文の行になる', () => {
    const context = mountNotation(notation('headerRows=1', '| A | *B |'))
    expect(tab(context.editor)).toBe(true)
    expect(notationOf(context)).toBe(notation('headerRows=1', '| A | B |', '| *_ | _ |'))
  })

  it('最後の行がセルの無い行（上から縦に結合された行）でも、表の末尾に足す', () => {
    const context = mountNotation(notation('| a | *b |', '| ^ | ^ |'))
    expect(tab(context.editor)).toBe(true)
    expect(notationOf(context)).toBe(notation('| a | b |', '| ^ | ^ |', '| *_ | _ |'))
  })

  it('最後のセルの Tab で足した行は、Undo 1 回で消え、カーソルが最後のセルに戻る', () => {
    const context = mountNotation(notation('| a | *b |'))
    const documentBefore = context.store.getSnapshot().document
    const selectionBefore = context.editor.state.selection
    expect(tab(context.editor)).toBe(true)
    context.store.flush()
    const documentAfter = context.store.getSnapshot().document

    context.store.undo()
    expect(context.store.getSnapshot().document).toEqual(documentBefore)
    expect(context.editor.state.selection.eq(selectionBefore)).toBe(true)
    context.store.redo()
    expect(context.store.getSnapshot().document).toEqual(documentAfter)
    expect(currentCellId(context.editor)).toBe(firstTable(documentAfter).rows[1]?.cells[0]?.id)
  })

  it('最初のセルの Shift+Tab は扱わず、ブラウザの既定（フォーカスの移動）に任せる', () => {
    const context = mountNotation(notation('| *a | b |'))
    const doc = context.editor.state.doc
    const selection = context.editor.state.selection
    expect(shiftTab(context.editor)).toBe(false)
    expect(context.editor.state.doc.eq(doc)).toBe(true)
    expect(context.editor.state.selection.eq(selection)).toBe(true)
  })
})

describe('セルの中のリストと、リストの中の表', () => {
  const listCell = (): MountedTableEditor =>
    mountEditor(
      documentWithTable({
        type: 'table',
        id: 't',
        rows: [
          {
            id: 'r',
            cells: [
              {
                id: 'c1',
                children: [
                  {
                    type: 'bulletList',
                    id: 'l',
                    items: [
                      { id: 'i1', children: [paragraph('p1', 'x')] },
                      { id: 'i2', children: [paragraph('p2', 'y')] },
                    ],
                  },
                ],
              },
              { id: 'c2', children: [paragraph('p3', 'z')] },
            ],
          },
        ],
      }),
    )

  const placeIn = ({ editor }: MountedTableEditor, text: string): void => {
    let position: number | undefined
    editor.state.doc.descendants((node, pos) => {
      if (position === undefined && node.isTextblock && node.textContent === text)
        position = pos + 1 + node.content.size
      return position === undefined
    })
    if (position === undefined) throw new Error(`「${text}」が無い`)
    editor.commands.setTextSelection(position)
  }

  it('セルの中のリストの項目を下げられるなら、Tab はリストの規則を先に当てる（セルは移らない）', () => {
    const context = listCell()
    placeIn(context, 'y')
    expect(tab(context.editor)).toBe(true)
    expect(currentCellId(context.editor)).toBe('c1')
    context.store.flush()
    const [cell] = firstTable(context.store.getSnapshot().document).rows[0]?.cells ?? []
    const [list] = cell?.children ?? []
    expect(list !== undefined && isBlock(list, 'bulletList') && list.items.length).toBe(1)
  })

  it('セルの中のリストの項目を下げられなければ、Tab で次のセルへ移る', () => {
    const context = listCell()
    placeIn(context, 'x')
    expect(tab(context.editor)).toBe(true)
    expectWholeCellSelected(context, 'c2')
  })

  it('セルの中の最上位のリストの項目では、Shift+Tab はリストから抜け、前のセルへは移らない', () => {
    const context = listCell()
    placeIn(context, 'x')
    expect(shiftTab(context.editor)).toBe(true)
    expect(currentCellId(context.editor)).toBe('c1')
    expect(context.editor.state.selection.$from.parent.textContent).toBe('x')
    expect(context.editor.state.selection.$from.node(-1).type.name).toBe('tableCell')
  })

  it('リストの項目の中の表では、Tab・Shift+Tab はセルを移り、外のリストの項目を上げ下げしない', () => {
    const body: BlockNode[] = [
      {
        type: 'bulletList',
        id: 'l',
        items: [
          { id: 'i1', children: [paragraph('p0', 'first')] },
          { id: 'i2', children: [paragraph('p1', 'item'), tableOf('| a | b |')] },
        ],
      },
    ]
    const context = mountEditor(documentWithBody(body))
    const listBefore = (): unknown => context.store.getSnapshot().document.body[0]
    placeCursorAtCellEnd(context.editor, 'c1-1')

    // 最初のセルの Shift+Tab は扱わない。外の項目も上げない
    expect(shiftTab(context.editor)).toBe(false)
    context.store.flush()
    expect(context.store.getSnapshot().document.body).toEqual(body)

    expect(tab(context.editor)).toBe(true)
    expect(currentCellId(context.editor)).toBe('c1-2')
    expect(shiftTab(context.editor)).toBe(true)
    expect(currentCellId(context.editor)).toBe('c1-1')
    context.store.flush()
    expect(listBefore()).toEqual(body[0])
  })

  it('セルの中身（段落とリスト）を全部選んだ Shift+Tab は、外のリストを上げずに前のセルへ移る', () => {
    // 選択の終点はセルの中のリストの項目にあるが、始点はそのリストの外にある。リストの規則は選択全体を含むリスト
    // （ここでは表を含む外のリスト）を対象にするので、そのリストがセルの中に無いときは当てない（レビューの指摘）
    const body: BlockNode[] = [
      {
        type: 'bulletList',
        id: 'l',
        items: [
          { id: 'i1', children: [paragraph('p0', 'first')] },
          {
            id: 'i2',
            children: [
              paragraph('p1', 'item'),
              {
                type: 'table',
                id: 't',
                rows: [
                  {
                    id: 'r',
                    cells: [
                      { id: 'c1', children: [paragraph('pc1', 'a')] },
                      {
                        id: 'c2',
                        children: [
                          paragraph('pc2', 'b'),
                          { type: 'bulletList', id: 'inner', items: [{ id: 'ii', children: [paragraph('pc3', 'c')] }] },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ]
    const context = mountEditor(documentWithBody(body))
    placeCursorAtCellEnd(context.editor, 'c1')
    expect(tab(context.editor)).toBe(true)
    expectWholeCellSelected(context, 'c2')

    expect(shiftTab(context.editor)).toBe(true)
    expect(currentCellId(context.editor)).toBe('c1')
    context.store.flush()
    expect(context.store.getSnapshot().document.body).toEqual(body)
  })

  it('セルの中のリストの項目だけを選んだ Shift+Tab は、そのリストを上げる', () => {
    const context = mountEditor(
      documentWithTable({
        type: 'table',
        id: 't',
        rows: [
          {
            id: 'r',
            cells: [
              { id: 'c1', children: [paragraph('pc1', 'a')] },
              {
                id: 'c2',
                children: [{ type: 'bulletList', id: 'l', items: [{ id: 'i', children: [paragraph('pc2', 'xy')] }] }],
              },
            ],
          },
        ],
      }),
    )
    placeCursorAtCellEnd(context.editor, 'c1')
    expect(tab(context.editor)).toBe(true)
    expectWholeCellSelected(context, 'c2')
    expect(shiftTab(context.editor)).toBe(true)
    expect(currentCellId(context.editor)).toBe('c2')
    context.store.flush()
    expect(firstTable(context.store.getSnapshot().document).rows[0]?.cells[1]?.children).toEqual([
      paragraph('pc2', 'xy'),
    ])
  })
})

describe('IME の変換中と修飾キー', () => {
  it('IME の変換中は Tab・Shift+Tab を扱わず、IME に任せる', () => {
    for (const key of [tab, shiftTab]) {
      destroyMountedEditors()
      const context = mountNotation(notation('| a | *b |', '| c | d |'))
      vi.spyOn(context.editor.view, 'composing', 'get').mockReturnValue(true)
      const doc = context.editor.state.doc
      const selection = context.editor.state.selection
      expect(key(context.editor)).toBe(false)
      expect(context.editor.state.doc.eq(doc)).toBe(true)
      expect(context.editor.state.selection.eq(selection)).toBe(true)
    }
  })

  it('IME の打鍵（isComposing の keydown）では、最後のセルでも行を足さない', () => {
    const context = mountNotation(notation('| a | *b |'))
    const doc = context.editor.state.doc
    expect(press(context.editor, 'Tab', { isComposing: true })).toBe(false)
    expect(context.editor.state.doc.eq(doc)).toBe(true)
  })

  it.each([{ ctrlKey: true }, { altKey: true }, { metaKey: true }])('修飾キー付きの Tab（%o）は扱わない', (init) => {
    const context = mountNotation(notation('| *a | b |'))
    const selection = context.editor.state.selection
    press(context.editor, 'Tab', init)
    expect(context.editor.state.selection.eq(selection)).toBe(true)
  })
})

describe('表の外の Tab', () => {
  it('表の外では、これまでどおりリストの規則だけを当てる（段落では何もしない）', () => {
    const context = mountEditor(documentWithBody([paragraph('p', 'abc'), tableOf('| a |')]))
    context.editor.commands.setTextSelection(2)
    const selection = context.editor.state.selection
    expect(tab(context.editor)).toBe(false)
    expect(context.editor.state.selection.eq(selection)).toBe(true)
  })

  it('セルの範囲の選択の Tab が CellSelection を残さない', () => {
    const context = mountNotation(notation('| [a] | [b] |', '| c | d |'))
    expect(tab(context.editor)).toBe(true)
    expect(context.editor.state.selection).not.toBeInstanceOf(CellSelection)
  })
})
