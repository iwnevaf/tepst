// @vitest-environment happy-dom
// 初版: Claude Code / Opus 5.5 / 2026-11-28 (#382)
//
// 表の挿入・削除と、行・列の追加・削除の command（04 §4.7.6）。前後の形は §4.7.1 の記法で書き、`id` の規則（§4.7.5）は
// 記法の補助が振った `id` で確かめる。ランダムな表では、04 の規則をマス目の上でそのまま書いたオラクルと突き合わせる。

import { NodeSelection, TextSelection } from '@tiptap/pm/state'
import { CellSelection } from '@tiptap/pm/tables'
import fc from 'fast-check'
import { afterEach, describe, expect, it } from 'vitest'

import { isBlock } from './ast-nodes'
import { tableArbitrary } from './test-arbitraries'
import { createTestDocument } from './test-document'
import {
  cellsById,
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
  notationSelectionOf,
  placeCursorAtCellEnd,
  tableGrid,
} from './test-table-editor'
import { readTableNotation } from './test-table-notation'
import { TABLE_SHAPES, hasValidShape } from './test-table-shapes'
import { normalizeDocument } from './tiptap-adapter'

import type { MountedTableEditor, Table } from './test-table-editor'
import type { TableNotationSelection } from './test-table-notation'
import type { BlockNode, TepstDocument } from '@tepst/platform'

afterEach(destroyMountedEditors)

type StructureCommand =
  'addRowBefore' | 'addRowAfter' | 'addColumnBefore' | 'addColumnAfter' | 'deleteRow' | 'deleteColumn'

const STRUCTURE_COMMANDS: readonly StructureCommand[] = [
  'addRowBefore',
  'addRowAfter',
  'addColumnBefore',
  'addColumnAfter',
  'deleteRow',
  'deleteColumn',
]

/** 表の中でだけ実行できる command（#382 の分と #383 の分） */
type InTableCommand =
  'deleteTable' | StructureCommand | 'mergeCells' | 'splitCell' | 'toggleHeaderRow' | 'toggleHeaderColumn'

const IN_TABLE_COMMANDS: readonly InTableCommand[] = [
  'deleteTable',
  ...STRUCTURE_COMMANDS,
  'mergeCells',
  'splitCell',
  'toggleHeaderRow',
  'toggleHeaderColumn',
]

const paragraph = (id: string, text: string): BlockNode => ({
  type: 'paragraph',
  id,
  children: text === '' ? [] : [{ type: 'text', text }],
})

/** 記法の表（`id` は記法の補助が振ったもの） */
const tableOf = (...lines: string[]): Table => readTableNotation(lines.join('\n')).table

const tableIn = (document: TepstDocument): Table | undefined => {
  const table = document.body.find((block) => isBlock(block, 'table'))
  return table !== undefined && isBlock(table, 'table') ? table : undefined
}

/** 文書の直下のブロックの種類と文字を、読みやすい形にする（表は `table`） */
const outline = (document: TepstDocument): string[] =>
  document.body.map((block) => {
    if (isBlock(block, 'paragraph')) {
      return `p:${block.children.map((child) => (child.type === 'text' ? child.text : `<${child.type}>`)).join('')}`
    }
    return block.type
  })

/** 実行できないとき、`canRun` が `false` で、`run` も `false` を返し、文書も選択も変えない */
const expectRejected = ({ editor, handle }: MountedTableEditor, command: 'insertTable' | InTableCommand): void => {
  const doc = editor.state.doc
  const selection = editor.state.selection
  expect(handle.canRunCommand(command), command).toBe(false)
  expect(handle.runCommand(command === 'insertTable' ? { type: 'insertTable' } : command), command).toBe(false)
  expect(editor.state.doc.eq(doc), command).toBe(true)
  expect(editor.state.selection.eq(selection), command).toBe(true)
}

describe('表の挿入（insertTable）', () => {
  it('文の途中では段落を分け、見出し行 1 行の 3 行 3 列の表を入れて、1 行目 1 列目にカーソルを移す', () => {
    const context = mountEditor(createTestDocument(['abcd']))
    context.editor.commands.setTextSelection(3)
    expect(context.handle.canRunCommand('insertTable')).toBe(true)
    expect(context.handle.commandPressed('insertTable')).toBeUndefined()
    expect(context.handle.runCommand({ type: 'insertTable' })).toBe(true)

    expect(notationOf(context)).toBe(notation('headerRows=1', '| *_ | _ | _ |', '| _ | _ | _ |', '| _ | _ | _ |'))
    expect(outline(context.store.getSnapshot().document)).toEqual(['p:ab', 'table', 'p:cd'])
    // 分けた前の側が段落の `id` を保つ（05 §4.3）
    expect(context.store.getSnapshot().document.body[0]?.id).toBe(createTestDocument(['abcd']).body[0]?.id)
  })

  it('空の段落では、段落を表で置き換える', () => {
    // 空の段落は読み込むと消える（05 §4.2）ので、エディタの上で作る。カーソルがある間は消えない（04 §4.2）
    const context = mountEditor(createTestDocument(['前', '後']))
    const { tr, schema } = context.editor.state
    const emptyParagraph = schema.nodes.paragraph?.create()
    if (emptyParagraph === undefined) throw new Error('段落が無い')
    tr.insert(3, emptyParagraph)
    context.editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, 4)))
    expect(context.editor.state.selection.$from.parent.content.size).toBe(0)
    expect(context.handle.runCommand({ type: 'insertTable' })).toBe(true)

    context.store.flush()
    expect(outline(context.store.getSnapshot().document)).toEqual(['p:前', 'table', 'p:後'])
    expect(currentCellId(context.editor)).toBe(firstTable(context.store.getSnapshot().document).rows[0]?.cells[0]?.id)
  })

  it('行と列の数を指定できる。表・行・セルの `id` はどれも新しく作り、重ならない', () => {
    const context = mountEditor(createTestDocument(['']))
    expect(context.handle.runCommand({ type: 'insertTable', rows: 2, columns: 4 })).toBe(true)

    expect(notationOf(context)).toBe(notation('headerRows=1', '| *_ | _ | _ | _ |', '| _ | _ | _ | _ |'))
    const table = firstTable(context.store.getSnapshot().document)
    const ids = [table.id, ...table.rows.flatMap((row) => [row.id, ...row.cells.map((cell) => cell.id)])]
    expect(ids.every((id) => id.startsWith('new-'))).toBe(true)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('1 行 1 列の表も入れられる', () => {
    const context = mountEditor(createTestDocument(['']))
    expect(context.handle.runCommand({ type: 'insertTable', rows: 1, columns: 1 })).toBe(true)
    expect(notationOf(context)).toBe(notation('headerRows=1', '| *_ |'))
  })

  it.each([
    [0, 3],
    [3, 0],
    [-1, 3],
    [1.5, 3],
    [3, 2.5],
    [Number.NaN, 3],
    [3, Number.POSITIVE_INFINITY],
  ])(
    '行か列が 1 未満か整数でなければ（%s 行 %s 列）、何もせず false を返す。canRun は大きさを見ない',
    (rows, columns) => {
      const context = mountEditor(createTestDocument(['abcd']))
      context.editor.commands.setTextSelection(3)
      const doc = context.editor.state.doc
      const selection = context.editor.state.selection
      expect(context.handle.canRunCommand('insertTable')).toBe(true)
      expect(context.handle.runCommand({ type: 'insertTable', rows, columns })).toBe(false)
      expect(context.editor.state.doc.eq(doc)).toBe(true)
      expect(context.editor.state.selection.eq(selection)).toBe(true)
    },
  )

  it('引用やリストの項目の中には入れられる', () => {
    const context = mountEditor(
      documentWithBody([
        { type: 'blockquote', id: 'q', children: [paragraph('qp', 'q')] },
        { type: 'bulletList', id: 'l', items: [{ id: 'i', children: [paragraph('ip', 'i')] }] },
      ]),
    )
    context.editor.commands.setTextSelection(3)
    expect(context.handle.runCommand({ type: 'insertTable', rows: 1, columns: 2 })).toBe(true)
    context.store.flush()
    const [quote] = context.store.getSnapshot().document.body
    expect(quote !== undefined && isBlock(quote, 'blockquote') && quote.children.map((child) => child.type)).toEqual([
      'paragraph',
      'table',
    ])

    const itemContext = mountEditor(
      documentWithBody([{ type: 'bulletList', id: 'l', items: [{ id: 'i', children: [paragraph('ip', 'i')] }] }]),
    )
    // 項目の段落の末尾から入れると、表は同じ項目の中に入り、カーソルは表の最初のセルに移る
    itemContext.editor.commands.setTextSelection(4)
    expect(itemContext.handle.canRunCommand('insertTable')).toBe(true)
    expect(itemContext.handle.runCommand({ type: 'insertTable', rows: 1, columns: 2 })).toBe(true)
    itemContext.store.flush()
    const [list] = itemContext.store.getSnapshot().document.body
    if (list === undefined || !isBlock(list, 'bulletList')) throw new Error('リストが無い')
    expect(list.items.map((item) => item.children.map((child) => child.type))).toEqual([['paragraph', 'table']])
    const insertedTable = list.items[0]?.children[1]
    expect(currentCellId(itemContext.editor)).toBe(
      insertedTable !== undefined && isBlock(insertedTable, 'table') ? insertedTable.rows[0]?.cells[0]?.id : undefined,
    )
    expect(itemContext.editor.state.selection.$from.node(-2).type.name).toBe('tableRow')
  })

  it('マスの数が配列で表せないほど大きい寸法では、例外にせず何もしない（列・行の数の上限は #170 で決める）', () => {
    const context = mountEditor(createTestDocument(['abcd']))
    context.editor.commands.setTextSelection(3)
    const doc = context.editor.state.doc
    for (const [rows, columns] of [
      [2 ** 32, 1],
      [1, 2 ** 32],
      [2 ** 16, 2 ** 16],
      [Number.MAX_SAFE_INTEGER + 1, 1],
    ] as const) {
      expect(() => context.handle.runCommand({ type: 'insertTable', rows, columns })).not.toThrow()
      expect(context.handle.runCommand({ type: 'insertTable', rows, columns })).toBe(false)
    }
    expect(context.editor.state.doc.eq(doc)).toBe(true)
  })

  it('表のセルの中（カーソル・セルの範囲の選択・セルの中のリスト）では実行できない', () => {
    expectRejected(mountNotation('| *a | b |'), 'insertTable')
    expectRejected(mountNotation('| [a] | [b] |'), 'insertTable')

    const nested = mountEditor(
      documentWithTable({
        type: 'table',
        id: 't',
        rows: [
          {
            id: 'r',
            cells: [
              {
                id: 'c',
                children: [{ type: 'bulletList', id: 'l', items: [{ id: 'i', children: [paragraph('p', 'x')] }] }],
              },
            ],
          },
        ],
      }),
    )
    placeCursorAtCellEnd(nested.editor, 'c')
    expect(nested.editor.state.selection.$from.parent.textContent).toBe('x')
    expectRejected(nested, 'insertTable')
  })

  it('コードブロックの中では実行できない', () => {
    const context = mountEditor(documentWithBody([{ type: 'codeBlock', id: 'code', src: 'let x' }]))
    context.editor.commands.setTextSelection(3)
    expect(context.editor.state.selection.$from.parent.type.name).toBe('codeBlock')
    expectRejected(context, 'insertTable')
  })
})

describe('表の削除（deleteTable）', () => {
  it('表を消し、後ろで最初に文字を打てる位置にカーソルを移す', () => {
    const context = mountEditor(documentWithBody([paragraph('p1', '前'), tableOf('| a | b |'), paragraph('p2', '後')]))
    placeCursorAtCellEnd(context.editor, 'c1-2')
    expect(context.handle.canRunCommand('deleteTable')).toBe(true)
    expect(context.handle.commandPressed('deleteTable')).toBeUndefined()
    expect(context.handle.runCommand('deleteTable')).toBe(true)

    context.store.flush()
    expect(outline(context.store.getSnapshot().document)).toEqual(['p:前', 'p:後'])
    expect(context.editor.state.selection.$from.parent.textContent).toBe('後')
    expect(context.editor.state.selection.$from.parentOffset).toBe(0)
  })

  it('後ろが文字を打てないブロックなら、その後ろの最初の文字の位置に移る', () => {
    const context = mountEditor(
      documentWithBody([tableOf('| a |'), { type: 'horizontalRule', id: 'hr' }, paragraph('p2', '後')]),
    )
    placeCursorAtCellEnd(context.editor, 'c1-1')
    expect(context.handle.runCommand('deleteTable')).toBe(true)
    context.store.flush()
    expect(outline(context.store.getSnapshot().document)).toEqual(['horizontalRule', 'p:後'])
    expect(context.editor.state.selection.$from.parent.textContent).toBe('後')
  })

  it('後ろに文字を打てる位置が無ければ、表を空の段落で置き換えてそこに移す', () => {
    const context = mountEditor(documentWithBody([paragraph('p1', '前'), tableOf('| a |')]))
    placeCursorAtCellEnd(context.editor, 'c1-1')
    expect(context.handle.runCommand('deleteTable')).toBe(true)
    context.store.flush()
    // 空の段落は AST に現れない（05 §4.2）
    expect(outline(context.store.getSnapshot().document)).toEqual(['p:前'])
    expect(context.editor.state.doc.childCount).toBe(2)
    expect(context.editor.state.selection.$from.parent.type.name).toBe('paragraph')
    expect(context.editor.state.selection.$from.parent.content.size).toBe(0)
    expect(context.editor.state.selection.from).toBe(context.editor.state.doc.content.size - 1)
  })

  it('文書が表だけでも消せ、空の段落が 1 つ残る', () => {
    const context = mountNotation('| [a] | [b] |')
    expect(context.handle.runCommand('deleteTable')).toBe(true)
    context.store.flush()
    expect(context.store.getSnapshot().document.body).toEqual([])
    expect(context.editor.state.doc.childCount).toBe(1)
    expect(context.editor.state.selection.$from.parent.type.name).toBe('paragraph')
  })

  it('引用の中の表を消しても、引用の外へは出ない', () => {
    const context = mountEditor(
      documentWithBody([{ type: 'blockquote', id: 'q', children: [paragraph('qp', 'q'), tableOf('| a |')] }]),
    )
    placeCursorAtCellEnd(context.editor, 'c1-1')
    expect(context.handle.runCommand('deleteTable')).toBe(true)
    context.store.flush()
    expect(outline(context.store.getSnapshot().document)).toEqual(['blockquote'])
    expect(context.editor.state.selection.$from.node(1).type.name).toBe('blockquote')
  })
})

describe('行の追加（addRowBefore・addRowAfter）', () => {
  it('足す位置を縦にまたぐセルは rowSpan を 1 増やし、新しい行には残りの位置のセルだけを作る（04 §4.7.6 の例）', () => {
    const context = mountNotation(notation('| a | b  |', '| ^ | *c |', '| d | e  |'))
    expect(context.handle.canRunCommand('addRowBefore')).toBe(true)
    expect(context.handle.commandPressed('addRowBefore')).toBeUndefined()
    expect(context.handle.runCommand('addRowBefore')).toBe(true)

    expect(notationOf(context)).toBe(notation('| a | b |', '| ^ | _ |', '| ^ | *c |', '| d | e |'))
    const table = firstTable(context.store.getSnapshot().document)
    expect(table.rows.map((row) => row.id)).toEqual(['r1', expect.stringMatching(/^new-/u), 'r2', 'r3'])
    expect(tableGrid(table)).toEqual([
      ['c1-1', 'c1-2'],
      ['c1-1', expect.stringMatching(/^new-/u)],
      ['c1-1', 'c2-2'],
      ['c3-1', 'c3-2'],
    ])
  })

  it('結合したセルの端に足すときは、そのセルをまたがないので rowSpan を変えない', () => {
    const context = mountNotation(notation('| a | b  |', '| ^ | *c |', '| d | e  |'))
    expect(context.handle.runCommand('addRowAfter')).toBe(true)
    expect(notationOf(context)).toBe(notation('| a | b |', '| ^ | *c |', '| _ | _ |', '| d | e |'))
  })

  it('最初の行の上と、最後の行の下に足せる', () => {
    const before = mountNotation(notation('| *a | b |', '| c | d |'))
    expect(before.handle.runCommand('addRowBefore')).toBe(true)
    expect(notationOf(before)).toBe(notation('| _ | _ |', '| *a | b |', '| c | d |'))

    const after = mountNotation(notation('| a | b |', '| c | *d |'))
    expect(after.handle.runCommand('addRowAfter')).toBe(true)
    expect(notationOf(after)).toBe(notation('| a | b |', '| c | *d |', '| _ | _ |'))
  })

  it('足した行の位置が足す前の headerRows より小さければ見出し行にする（04 §4.7.6 の見出し行の例）', () => {
    const top = mountNotation(notation('headerRows=1', '| *A | B |', '| a | b |'))
    expect(top.handle.runCommand('addRowBefore')).toBe(true)
    expect(notationOf(top)).toBe(notation('headerRows=2', '| _ | _ |', '| *A | B |', '| a | b |'))

    const body = mountNotation(notation('headerRows=1', '| A | B |', '| *a | b |'))
    expect(body.handle.runCommand('addRowBefore')).toBe(true)
    expect(notationOf(body)).toBe(notation('headerRows=1', '| A | B |', '| _ | _ |', '| *a | b |'))
  })

  it('見出し行と本文の行の境目に足した行は、どちらの command でも本文の行になる', () => {
    const after = mountNotation(notation('headerRows=1', '| *A | B |', '| a | b |'))
    expect(after.handle.runCommand('addRowAfter')).toBe(true)
    expect(notationOf(after)).toBe(notation('headerRows=1', '| *A | B |', '| _ | _ |', '| a | b |'))

    const inside = mountNotation(notation('headerRows=2', '| *A | B |', '| C | D |', '| a | b |'))
    expect(inside.handle.runCommand('addRowAfter')).toBe(true)
    expect(notationOf(inside)).toBe(notation('headerRows=3', '| *A | B |', '| _ | _ |', '| C | D |', '| a | b |'))
  })

  it('見出し行の中の縦の結合をまたいで足すと、見出し行が増え、形が正しいまま', () => {
    const context = mountNotation(notation('headerRows=2', '| A | B |', '| ^ | *C |', '| a | b |'))
    expect(context.handle.runCommand('addRowBefore')).toBe(true)
    expect(notationOf(context)).toBe(notation('headerRows=3', '| A | B |', '| ^ | _ |', '| ^ | *C |', '| a | b |'))
    expect(hasValidShape(firstTable(context.store.getSnapshot().document))).toBe(true)
  })

  it('セルの範囲の選択では、選んだセルの最も上・最も下の行を基準にし、選択（起点と終点の向き）を変えない', () => {
    const before = mountNotation(notation('| a | b |', '| [#c] | d |', '| [@e] | f |'))
    expect(before.handle.runCommand('addRowBefore')).toBe(true)
    expect(notationOf(before)).toBe(notation('| a | b |', '| _ | _ |', '| [#c] | d |', '| [@e] | f |'))
    expect(before.editor.state.selection).toBeInstanceOf(CellSelection)

    // 列の全部を選んでいても、足した行のセルを選択に入れない
    const column = mountNotation(notation('| [#a] | b |', '| [@c] | d |'))
    expect(column.handle.runCommand('addRowAfter')).toBe(true)
    expect(notationOf(column)).toBe(notation('| [#a] | b |', '| [@c] | d |', '| _ | _ |'))
  })

  it('選んだセルの中に、範囲より下へ伸びる結合したセルがあれば、その下端の下に足す', () => {
    const context = mountNotation(notation('| a | b | c |', '| d | ^ | f |', '| g | h | i |'))
    const { doc } = context.editor.state
    context.editor.view.dispatch(
      context.editor.state.tr.setSelection(
        CellSelection.create(doc, findCellPos(doc, 'c1-1'), findCellPos(doc, 'c1-3')),
      ),
    )
    expect(context.handle.runCommand('addRowAfter')).toBe(true)
    // 選んだセルのマスが矩形にならないので、記法の補助では読めない。書いた結果をそのまま比べる
    expect(notationOf(context)).toBe(
      ['| [a] | [b] | [c] |', '| d | ^ | f |', '| _ | _ | _ |', '| g | h | i |'].join('\n'),
    )
  })

  it('行の全部を選んだ範囲の選択でも、新しいセルに `id` を振った後に、選択が縦に結合したセルの行まで広がらない', () => {
    // prosemirror-tables の `CellSelection.map` は、表が変わると行の全部の選択を行の端のセルに置き直す。終点を c（1 行目から縦に結合）に
    // 置き直すと、1 行目まで選択が広がる（性質テストで見つかった例）
    const context = mountNotation(
      notation('headerRows=2', '| a | b | c | < |', '| d | e | ^ | ^ |', '| f | < | < | < |', '| g | < | h | i |'),
    )
    const { doc } = context.editor.state
    context.editor.view.dispatch(
      context.editor.state.tr.setSelection(
        CellSelection.create(doc, findCellPos(doc, 'c3-1'), findCellPos(doc, 'c2-1')),
      ),
    )
    expect(context.handle.runCommand('addRowAfter')).toBe(true)
    // 選んだセルのマスが矩形にならないので、記法の補助では読めない。書いた結果をそのまま比べる
    expect(notationOf(context)).toBe(
      [
        'headerRows=2',
        '| a | b | c | < |',
        '| [#d] | [e] | ^ | ^ |',
        '| [@f] | < | < | < |',
        '| _ | _ | _ | _ |',
        '| g | < | h | i |',
      ].join('\n'),
    )
  })

  it('既存の行とセルの `id` と中身は変わらない', () => {
    const context = mountNotation(notation('| a | *b |', '| c | d |'))
    const before = firstTable(context.store.getSnapshot().document)
    expect(context.handle.runCommand('addRowAfter')).toBe(true)
    context.store.flush()
    const after = firstTable(context.store.getSnapshot().document)
    expect(after.rows[0]).toEqual(before.rows[0])
    expect(after.rows[2]).toEqual(before.rows[1])
    expect(after.rows[1]?.cells.map((cell) => cell.children)).toEqual([[], []])
  })
})

describe('列の追加（addColumnBefore・addColumnAfter）', () => {
  it('足す位置を横にまたぐセルは colSpan を 1 増やし、ほかの行には中身の無いセルを足す', () => {
    const context = mountNotation(notation('| a  | < | c |', '| *d | e | f |'))
    expect(context.handle.canRunCommand('addColumnAfter')).toBe(true)
    expect(context.handle.commandPressed('addColumnAfter')).toBeUndefined()
    expect(context.handle.runCommand('addColumnAfter')).toBe(true)
    expect(notationOf(context)).toBe(notation('| a | < | < | c |', '| *d | _ | e | f |'))
    const table = firstTable(context.store.getSnapshot().document)
    expect(table.rows[0]?.cells).toEqual([
      { id: 'c1-1', colSpan: 3, children: [paragraph('p1-1', 'a')] },
      { id: 'c1-3', children: [paragraph('p1-3', 'c')] },
    ])
  })

  it('結合したセルの端に足すときは、colSpan を変えない', () => {
    const context = mountNotation(notation('| a | < | *c |', '| d | e | f |'))
    expect(context.handle.runCommand('addColumnBefore')).toBe(true)
    expect(notationOf(context)).toBe(notation('| a | < | _ | *c |', '| d | e | _ | f |'))
  })

  it('縦に結合したセルの右に足すと、その行の新しいセルは結合したセルの後ろに入る', () => {
    const context = mountNotation(notation('| *a | b |', '| ^ | c |'))
    expect(context.handle.runCommand('addColumnAfter')).toBe(true)
    expect(notationOf(context)).toBe(notation('| *a | _ | b |', '| ^ | _ | c |'))
    const table = firstTable(context.store.getSnapshot().document)
    expect(hasValidShape(table)).toBe(true)
    expect(table.rows[1]?.cells.map((cell) => cell.id)).toEqual([expect.stringMatching(/^new-/u), 'c2-2'])
  })

  it('最初の列の左と、最後の列の右に足せる', () => {
    const before = mountNotation(notation('| *a | b |'))
    expect(before.handle.runCommand('addColumnBefore')).toBe(true)
    expect(notationOf(before)).toBe(notation('| _ | *a | b |'))

    const after = mountNotation(notation('| a | *b |'))
    expect(after.handle.runCommand('addColumnAfter')).toBe(true)
    expect(notationOf(after)).toBe(notation('| a | *b | _ |'))
  })

  it('足した列の位置が足す前の headerColumns より小さければ見出し列にし、境目なら本文の列にする', () => {
    const left = mountNotation(notation('headerColumns=1', '| *A | b |'))
    expect(left.handle.runCommand('addColumnBefore')).toBe(true)
    expect(notationOf(left)).toBe(notation('headerColumns=2', '| _ | *A | b |'))

    const boundaryAfter = mountNotation(notation('headerColumns=1', '| *A | b |'))
    expect(boundaryAfter.handle.runCommand('addColumnAfter')).toBe(true)
    expect(notationOf(boundaryAfter)).toBe(notation('headerColumns=1', '| *A | _ | b |'))

    const boundaryBefore = mountNotation(notation('headerColumns=1', '| A | *b |'))
    expect(boundaryBefore.handle.runCommand('addColumnBefore')).toBe(true)
    expect(notationOf(boundaryBefore)).toBe(notation('headerColumns=1', '| A | _ | *b |'))
  })

  it('セルの範囲の選択では、選んだセルの最も左・最も右の列を基準にし、行の全部を選んでいても足した列を選択に入れない', () => {
    const context = mountNotation(notation('| [#a] | [@b] |', '| c | d |'))
    expect(context.handle.runCommand('addColumnAfter')).toBe(true)
    expect(notationOf(context)).toBe(notation('| [#a] | [@b] | _ |', '| c | d | _ |'))

    const before = mountNotation(notation('| a | [b] | [c] |'))
    expect(before.handle.runCommand('addColumnBefore')).toBe(true)
    expect(notationOf(before)).toBe(notation('| a | _ | [b] | [c] |'))
  })
})

describe('行の削除（deleteRow）', () => {
  it('上から縦にかかる結合したセルは rowSpan を縮め、カーソルは直後の行の同じ位置のセルに移る', () => {
    const context = mountNotation(notation('| a | b  |', '| ^ | *c |', '| d | e  |'))
    expect(context.handle.canRunCommand('deleteRow')).toBe(true)
    expect(context.handle.commandPressed('deleteRow')).toBeUndefined()
    expect(context.handle.runCommand('deleteRow')).toBe(true)
    expect(notationOf(context)).toBe(notation('| a | b |', '| d | *e |'))
    expect(firstTable(context.store.getSnapshot().document).rows[0]?.cells[0]).toEqual({
      id: 'c1-1',
      children: [paragraph('p1-1', 'a')],
    })
  })

  it('縦に結合したセルの起点の行を消すと、そのセルは `id` と中身を保って下の行へ移る', () => {
    const context = mountNotation(notation('| a | *b |', '| ^ | c |', '| d | e |'))
    expect(context.handle.runCommand('deleteRow')).toBe(true)
    expect(notationOf(context)).toBe(notation('| a | *c |', '| d | e |'))
    const table = firstTable(context.store.getSnapshot().document)
    expect(table.rows.map((row) => row.id)).toEqual(['r2', 'r3'])
    expect(table.rows[0]?.cells).toEqual([
      { id: 'c1-1', children: [paragraph('p1-1', 'a')] },
      { id: 'c2-2', children: [paragraph('p2-2', 'c')] },
    ])
  })

  it('下へ移るセルが行の途中に入るときも、置く順は左からの位置どおりになる', () => {
    // 対象は 1 行目だけにかかる a。b は 1 行目を起点に 2 行目へ伸びるので、2 行目の d と e の間へ移る
    const context = mountNotation(notation('| *a | b | c |', '| d | ^ | e |'))
    expect(context.handle.runCommand('deleteRow')).toBe(true)
    expect(notationOf(context)).toBe(notation('| *d | b | e |'))
    expect(firstTable(context.store.getSnapshot().document).rows[0]?.cells.map((cell) => cell.id)).toEqual([
      'c2-1',
      'c1-2',
      'c2-3',
    ])
  })

  it('最後の行を消すと、カーソルは直前の行の同じ位置のセルに移る', () => {
    const context = mountNotation(notation('| a | b |', '| c | *d |'))
    expect(context.handle.runCommand('deleteRow')).toBe(true)
    expect(notationOf(context)).toBe(notation('| a | *b |'))
  })

  it('セルの範囲の選択では、選んだセルがかかる行を全部消す。カーソルは範囲の左の列に移る', () => {
    const context = mountNotation(notation('| a | b | c |', '| d | [e] | [f] |', '| g | [h] | [i] |', '| j | k | l |'))
    expect(context.handle.runCommand('deleteRow')).toBe(true)
    expect(notationOf(context)).toBe(notation('| a | b | c |', '| j | *k | l |'))
  })

  it('見出し行を消すと、消した数だけ headerRows を減らす', () => {
    const context = mountNotation(notation('headerRows=2', '| A | B |', '| *C | D |', '| a | b |'))
    expect(context.handle.runCommand('deleteRow')).toBe(true)
    expect(notationOf(context)).toBe(notation('headerRows=1', '| A | B |', '| *a | b |'))

    const all = mountNotation(notation('headerRows=1', '| [A] | B |', '| [a] | b |', '| c | d |'))
    expect(all.handle.runCommand('deleteRow')).toBe(true)
    expect(notationOf(all)).toBe(notation('| *c | d |'))
  })

  it('全部の行を消すと、表を消す（deleteTable と同じ）', () => {
    const context = mountEditor(documentWithBody([tableOf('| a | b |', '| c | d |'), paragraph('p', '後')]))
    const { doc } = context.editor.state
    context.editor.view.dispatch(
      context.editor.state.tr.setSelection(
        CellSelection.create(doc, findCellPos(doc, 'c1-1'), findCellPos(doc, 'c2-1')),
      ),
    )
    expect(context.handle.runCommand('deleteRow')).toBe(true)
    context.store.flush()
    expect(outline(context.store.getSnapshot().document)).toEqual(['p:後'])
    expect(context.editor.state.selection.$from.parent.textContent).toBe('後')
  })
})

describe('列の削除（deleteColumn）', () => {
  it('横にかかる結合したセルは colSpan を縮め、カーソルは直後の列の同じ位置のセルに移る', () => {
    const context = mountNotation(notation('| a | <  | c |', '| d | *e | f |'))
    expect(context.handle.canRunCommand('deleteColumn')).toBe(true)
    expect(context.handle.commandPressed('deleteColumn')).toBeUndefined()
    expect(context.handle.runCommand('deleteColumn')).toBe(true)
    expect(notationOf(context)).toBe(notation('| a | c |', '| d | *f |'))
    expect(firstTable(context.store.getSnapshot().document).rows[0]?.cells[0]).toEqual({
      id: 'c1-1',
      children: [paragraph('p1-1', 'a')],
    })
  })

  it('最後の列を消すと、カーソルは直前の列の同じ位置のセルに移る', () => {
    const context = mountNotation(notation('| a | b |', '| c | *d |'))
    expect(context.handle.runCommand('deleteColumn')).toBe(true)
    expect(notationOf(context)).toBe(notation('| a |', '| *c |'))
  })

  it('行のセルが全部消えると、セルの無い行（上から縦に結合された行）が残る', () => {
    const context = mountNotation(notation('| a | b |', '| ^ | *c |'))
    expect(context.handle.runCommand('deleteColumn')).toBe(true)
    expect(notationOf(context)).toBe(notation('| *a |', '| ^ |'))
    const table = firstTable(context.store.getSnapshot().document)
    expect(table.rows.map((row) => row.cells.map((cell) => cell.id))).toEqual([['c1-1'], []])
    expect(hasValidShape(table)).toBe(true)
  })

  it('見出し列を消すと、消した数だけ headerColumns を減らす', () => {
    const context = mountNotation(notation('headerColumns=2', '| A | *B | c |'))
    expect(context.handle.runCommand('deleteColumn')).toBe(true)
    expect(notationOf(context)).toBe(notation('headerColumns=1', '| A | *c |'))
  })

  it('全部の列を消すと、表を消す（deleteTable と同じ）', () => {
    const context = mountEditor(documentWithBody([paragraph('p', '前'), tableOf('| a | b |')]))
    const { doc } = context.editor.state
    context.editor.view.dispatch(
      context.editor.state.tr.setSelection(
        CellSelection.create(doc, findCellPos(doc, 'c1-1'), findCellPos(doc, 'c1-2')),
      ),
    )
    expect(context.handle.runCommand('deleteColumn')).toBe(true)
    context.store.flush()
    expect(outline(context.store.getSnapshot().document)).toEqual(['p:前'])
    expect(context.editor.state.selection.$from.parent.content.size).toBe(0)
  })
})

describe('表の外での実行', () => {
  it('insertTable のほかは、カーソルが表の外にあると実行できない', () => {
    const context = mountEditor(documentWithBody([paragraph('p', 'abc'), tableOf('| a |')]))
    context.editor.commands.setTextSelection(2)
    for (const command of IN_TABLE_COMMANDS) expectRejected(context, command)
  })

  it('表を atom として含むセルの外の表でも、atom の表の中身は対象にしない', () => {
    // 入れ子の表は外の表のセルの中で atom になる（04 §4.7.2）。外の表には対象のセルがある
    const context = mountEditor(
      documentWithTable({
        type: 'table',
        id: 'outer',
        rows: [
          {
            id: 'r',
            cells: [
              { id: 'c', children: [tableOf('| x |')] },
              { id: 'd', children: [paragraph('pd', 'd')] },
            ],
          },
        ],
      }),
    )
    placeCursorAtCellEnd(context.editor, 'd')
    expect(context.handle.runCommand('addColumnAfter')).toBe(true)
    context.store.flush()
    const table = firstTable(context.store.getSnapshot().document)
    expect(table.rows[0]?.cells.map((cell) => cell.id)).toEqual(['c', 'd', expect.stringMatching(/^new-/u)])
    expect(table.rows[0]?.cells[0]?.children).toEqual([tableOf('| x |')])
  })
})

describe('Undo・Redo', () => {
  // 通知の debounce の途中で続けて実行しても、command ごとに 1 段にする（04 §4.7.6。レビューの指摘）。
  // ほかのテストは command の直後に `store.flush()` を呼ぶので、この組み合わせを確かめていなかった
  it('表の command を続けて実行しても、Undo 1 回で戻るのは最後の 1 つだけ', () => {
    const context = mountNotation(notation('| *a | b |'))
    expect(context.handle.runCommand('addRowAfter')).toBe(true)
    expect(context.handle.runCommand('addRowAfter')).toBe(true)
    expect(context.handle.runCommand('toggleHeaderRow')).toBe(true)

    context.store.undo()
    expect(notationOf(context)).toBe(notation('| *a | b |', '| _ | _ |', '| _ | _ |'))
    context.store.undo()
    expect(notationOf(context)).toBe(notation('| *a | b |', '| _ | _ |'))
    context.store.undo()
    expect(notationOf(context)).toBe(notation('| *a | b |'))
    expect(context.store.getSnapshot().canUndo).toBe(false)
  })

  it('文字を打った直後に表の command を実行しても、Undo で戻るのは command だけで、打った文字は次の Undo で戻る', () => {
    const context = mountNotation(notation('| *a | b |'))
    context.editor.commands.insertContent('x')
    expect(context.handle.runCommand('addColumnAfter')).toBe(true)

    context.store.undo()
    expect(notationOf(context)).toBe(notation('| *ax | b |'))
    context.store.undo()
    expect(notationOf(context)).toBe(notation('| *a | b |'))
  })

  it('表の command の直後に打った文字は、command と別の段になる', () => {
    const context = mountNotation(notation('| *a | b |'))
    expect(context.handle.runCommand('addColumnAfter')).toBe(true)
    context.editor.commands.insertContent('x')

    context.store.undo()
    expect(notationOf(context)).toBe(notation('| *a | _ | b |'))
  })

  it('insertTable も、直前に打った文字と別の段になる', () => {
    const context = mountEditor(createTestDocument(['ab']))
    context.editor.commands.setTextSelection(3)
    context.editor.commands.insertContent('c')
    expect(context.handle.runCommand({ type: 'insertTable', rows: 1, columns: 1 })).toBe(true)

    context.store.undo()
    expect(outline(context.store.getSnapshot().document)).toEqual(['p:abc'])
  })

  it.each([
    ['addRowBefore', notation('| a | b  |', '| ^ | *c |', '| d | e  |')],
    ['addRowAfter', notation('| [#a] | b |', '| [@c] | d |')],
    ['addColumnBefore', notation('| a | < | *c |', '| d | e | f |')],
    ['addColumnAfter', notation('| [a] | [b] |', '| c | d |')],
    ['deleteRow', notation('| a | *b |', '| ^ | c |', '| d | e |')],
    ['deleteColumn', notation('| a | < | c |', '| d | *e | f |')],
    ['deleteTable', notation('| a | *b |')],
  ] as const)('%s は、Undo で前の文書と選択に戻り、Redo で後の文書と選択になる', (command, before) => {
    const context = mountNotation(before)
    const documentBefore = context.store.getSnapshot().document
    const selectionBefore = context.editor.state.selection

    expect(context.handle.runCommand(command)).toBe(true)
    context.store.flush()
    const documentAfter = context.store.getSnapshot().document
    const selectionAfter = context.editor.state.selection
    expect(documentAfter).not.toEqual(documentBefore)

    context.store.undo()
    expect(context.store.getSnapshot().document).toEqual(documentBefore)
    expect(context.editor.state.selection.eq(selectionBefore)).toBe(true)

    context.store.redo()
    expect(context.store.getSnapshot().document).toEqual(documentAfter)
    expect(context.editor.state.selection.eq(selectionAfter)).toBe(true)
  })

  it('insertTable は、Undo で前の文書とカーソルに戻り、Redo で表とセルの中のカーソルになる', () => {
    const context = mountEditor(createTestDocument(['abcd']))
    context.editor.commands.setTextSelection(3)
    const documentBefore = context.store.getSnapshot().document
    const selectionBefore = context.editor.state.selection

    expect(context.handle.runCommand({ type: 'insertTable', rows: 2, columns: 2 })).toBe(true)
    context.store.flush()
    const documentAfter = context.store.getSnapshot().document
    const selectionAfter = context.editor.state.selection

    context.store.undo()
    expect(context.store.getSnapshot().document).toEqual(documentBefore)
    expect(context.editor.state.selection.eq(selectionBefore)).toBe(true)

    context.store.redo()
    expect(context.store.getSnapshot().document).toEqual(documentAfter)
    expect(context.editor.state.selection.eq(selectionAfter)).toBe(true)
  })
})

// ---------------------------------------------------------------------------------------------------------------------
// オラクル: 04 §4.7.5・§4.7.6 の規則を、マス目（各マスを覆うセルの `id`）の上でそのまま書く。実装（TableMap と transaction）とは
// 独立に、結果の形・`id`・見出しの数・選択を決める。

const NEW = 'NEW'

interface Rect {
  readonly top: number
  readonly left: number
  readonly bottom: number
  readonly right: number
}

const rectOf = (grid: readonly (readonly string[])[], id: string): Rect => {
  let rect: Rect | undefined
  for (const [y, row] of grid.entries()) {
    for (const [x, slot] of row.entries()) {
      if (slot !== id) continue
      rect =
        rect === undefined
          ? { top: y, left: x, bottom: y + 1, right: x + 1 }
          : {
              top: Math.min(rect.top, y),
              left: Math.min(rect.left, x),
              bottom: Math.max(rect.bottom, y + 1),
              right: Math.max(rect.right, x + 1),
            }
    }
  }
  if (rect === undefined) throw new Error(`セル ${id} がマス目に無い`)
  return rect
}

const union = (a: Rect, b: Rect): Rect => ({
  top: Math.min(a.top, b.top),
  left: Math.min(a.left, b.left),
  bottom: Math.max(a.bottom, b.bottom),
  right: Math.max(a.right, b.right),
})

/**
 * 「対象のセル」（04 §4.7.6）の外接矩形。セルの範囲の選択は、起点と終点のセルの外接矩形に左上のマスがあるセル全部である
 * （prosemirror-tables の `CellSelection` と同じ）。そのセルが矩形の外まで伸びるなら、伸びた先まで含める
 */
const targetRect = (grid: readonly (readonly string[])[], selection: TableNotationSelection): Rect => {
  if (selection.kind === 'cursor') return rectOf(grid, selection.cellId)
  const outer = union(rectOf(grid, selection.anchor), rectOf(grid, selection.head))
  let result = outer
  for (const id of new Set(grid.flat())) {
    const rect = rectOf(grid, id)
    if (rect.top >= outer.top && rect.top < outer.bottom && rect.left >= outer.left && rect.left < outer.right) {
      result = union(result, rect)
    }
  }
  return result
}

interface Expected {
  /** 表が消えるなら `undefined` */
  readonly grid: readonly (readonly string[])[] | undefined
  readonly rowIds: readonly string[]
  readonly headerRows: number
  readonly headerColumns: number
  /** 実行後のカーソルのマス（削除だけ。追加では選択は変わらない） */
  readonly cursorSlot?: { readonly y: number; readonly x: number }
}

const crossesRowBoundary = (grid: readonly (readonly string[])[], y: number, x: number): boolean =>
  y > 0 && y < grid.length && grid[y - 1]?.[x] === grid[y]?.[x]

const crossesColumnBoundary = (grid: readonly (readonly string[])[], y: number, x: number): boolean =>
  x > 0 && x < (grid[y]?.length ?? 0) && grid[y]?.[x - 1] === grid[y]?.[x]

const countBelow = (start: number, end: number, limit: number): number => Math.max(0, Math.min(end, limit) - start)

const expectedAfter = (command: StructureCommand, table: Table, selection: TableNotationSelection): Expected => {
  const grid = tableGrid(table)
  const width = grid[0]?.length ?? 0
  const rect = targetRect(grid, selection)
  const headerRows = table.headerRows ?? 0
  const headerColumns = table.headerColumns ?? 0
  const rowIds = table.rows.map((row) => row.id)
  switch (command) {
    case 'addRowBefore':
    case 'addRowAfter': {
      const y = command === 'addRowBefore' ? rect.top : rect.bottom
      const added = Array.from({ length: width }, (_, x) =>
        crossesRowBoundary(grid, y, x) ? (grid[y - 1]?.[x] ?? '') : NEW,
      )
      return {
        grid: [...grid.slice(0, y), added, ...grid.slice(y)],
        rowIds: [...rowIds.slice(0, y), NEW, ...rowIds.slice(y)],
        headerRows: y < headerRows ? headerRows + 1 : headerRows,
        headerColumns,
      }
    }
    case 'addColumnBefore':
    case 'addColumnAfter': {
      const x = command === 'addColumnBefore' ? rect.left : rect.right
      return {
        grid: grid.map((row, y) => [
          ...row.slice(0, x),
          crossesColumnBoundary(grid, y, x) ? (row[x - 1] ?? '') : NEW,
          ...row.slice(x),
        ]),
        rowIds,
        headerRows,
        headerColumns: x < headerColumns ? headerColumns + 1 : headerColumns,
      }
    }
    case 'deleteRow': {
      const rest = grid.filter((_, y) => y < rect.top || y >= rect.bottom)
      return {
        grid: rest.length === 0 ? undefined : rest,
        rowIds: rowIds.filter((_, y) => y < rect.top || y >= rect.bottom),
        headerRows: headerRows - countBelow(rect.top, rect.bottom, headerRows),
        headerColumns,
        cursorSlot: { y: rect.top < rest.length ? rect.top : rect.top - 1, x: rect.left },
      }
    }
    case 'deleteColumn': {
      const rest = grid.map((row) => row.filter((_, x) => x < rect.left || x >= rect.right))
      const restWidth = rest[0]?.length ?? 0
      return {
        grid: restWidth === 0 ? undefined : rest,
        rowIds,
        headerRows,
        headerColumns: headerColumns - countBelow(rect.left, rect.right, headerColumns),
        cursorSlot: { y: rect.top, x: rect.left < restWidth ? rect.left : rect.left - 1 },
      }
    }
  }
}

/** 実行した結果を、オラクルの期待と突き合わせる */
const checkAgainstOracle = (context: MountedTableEditor, command: StructureCommand): void => {
  const before = firstTable(context.store.getSnapshot().document)
  const documentBefore = context.store.getSnapshot().document
  const selectionBefore = notationSelectionOf(context.editor)
  const editorSelectionBefore = context.editor.state.selection
  if (selectionBefore === undefined) throw new Error('選択がセルの中に無い')
  const cursorOffset = cursorOffsetInCell(context)
  const expected = expectedAfter(command, before, selectionBefore)

  expect(context.handle.canRunCommand(command), command).toBe(true)
  expect(context.handle.runCommand(command), command).toBe(true)
  context.store.flush()
  const documentAfter = context.store.getSnapshot().document
  const after = tableIn(documentAfter)

  if (expected.grid === undefined) {
    expect(after, `${command}: 表が残っている`).toBeUndefined()
  } else {
    if (after === undefined) throw new Error(`${command}: 表が無い`)
    expect(hasValidShape(after), `${command}: 形が正しくない`).toBe(true)

    // 形と `id`: 新しいセル・行は、元に無い `id` を持ち、互いに重ならない。新しいセルは 1×1
    const original = cellsById(before)
    const resultGrid = tableGrid(after)
    const newCells = new Set(resultGrid.flat().filter((id) => !original.has(id)))
    expect(
      resultGrid.map((row) => row.map((id) => (original.has(id) ? id : NEW))),
      command,
    ).toEqual(expected.grid)
    expect(newCells.size, `${command}: 新しいセルが 1×1 でない`).toBe(
      expected.grid.flat().filter((id) => id === NEW).length,
    )
    const originalRows = new Set(before.rows.map((row) => row.id))
    expect(
      after.rows.map((row) => (originalRows.has(row.id) ? row.id : NEW)),
      command,
    ).toEqual(expected.rowIds)

    // 中身: 残ったセルは中身を保ち、新しいセルは中身を持たない
    for (const cell of after.rows.flatMap((row) => row.cells)) {
      expect(cell.children, `${command}: ${cell.id} の中身`).toEqual(original.get(cell.id)?.children ?? [])
    }
    expect(after.headerRows ?? 0, `${command}: headerRows`).toBe(expected.headerRows)
    expect(after.headerColumns ?? 0, `${command}: headerColumns`).toBe(expected.headerColumns)

    // 選択: 追加では変わらない。削除では、消した位置の直後（無ければ直前）の同じ位置のセルに移る。
    // 行・列の全部を選んだセルの範囲の選択は、表が変わる transaction（新しいセルに `id` を振るものを含む）のたびに、prosemirror-tables が
    // 起点と終点を行・列の端のセルに置き直す（`CellSelection.map`）。選ぶセルは同じなので、セルの範囲の選択は選んだセルで比べる
    // （起点と終点の向きは、例のテストで確かめる）
    const selectionAfter = notationSelectionOf(context.editor)
    if (expected.cursorSlot === undefined) {
      if (selectionBefore.kind === 'cells') {
        expect(selectionAfter?.kind, `${command}: 選択`).toBe('cells')
        expect(
          selectionAfter?.kind === 'cells' ? [...selectionAfter.cells].sort() : [],
          `${command}: 選んだセル`,
        ).toEqual([...selectionBefore.cells].sort())
      } else {
        expect(selectionAfter, `${command}: 選択`).toEqual(selectionBefore)
      }
      expect(cursorOffsetInCell(context), `${command}: セルの中の位置`).toEqual(cursorOffset)
    } else {
      const cellId = resultGrid[expected.cursorSlot.y]?.[expected.cursorSlot.x]
      expect(selectionAfter, `${command}: 選択`).toEqual({ kind: 'cursor', cellId })
      // 編集できないブロックを選んだままにしない（次に打った文字で消えるため）。文字を打てる位置が無いセルだけ、ノードの選択になる
      if (context.editor.state.selection instanceof NodeSelection) {
        expect(context.editor.state.selection.$from.parent.textContent, `${command}: 文字を打てる位置`).toBe('')
      }
    }
  }

  // Undo・Redo。DocStore の履歴は、ノードの選択（セルの中の編集できないブロックを選んだ状態）を文字の選択として戻すので
  // （structured-editor.ts の `restoreSelection`。#382 より前からの動作）、そのときは選択を比べない
  const editorSelectionAfter = context.editor.state.selection
  context.store.undo()
  expect(context.store.getSnapshot().document, `${command}: Undo`).toEqual(documentBefore)
  if (!(editorSelectionBefore instanceof NodeSelection)) {
    expect(context.editor.state.selection.eq(editorSelectionBefore), `${command}: Undo の選択`).toBe(true)
  }
  context.store.redo()
  expect(context.store.getSnapshot().document, `${command}: Redo`).toEqual(documentAfter)
  if (!(editorSelectionAfter instanceof NodeSelection)) {
    expect(context.editor.state.selection.eq(editorSelectionAfter), `${command}: Redo の選択`).toBe(true)
  }
}

/** カーソル（または範囲）の、そのセルの先頭からの位置。セルの範囲の選択なら `undefined` */
const cursorOffsetInCell = ({ editor }: MountedTableEditor): readonly [number, number] | undefined => {
  const { selection } = editor.state
  if (selection instanceof CellSelection) return undefined
  const { $from } = selection
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    if ($from.node(depth).type.name === 'tableCell') {
      const start = $from.start(depth)
      return [selection.anchor - start, selection.head - start]
    }
  }
  return undefined
}

/** 表のセルの選び方: カーソル（セルの番号）か、セルの範囲の選択（起点と終点の番号） */
const targetArbitrary = fc.oneof(
  fc.record({ kind: fc.constant('cursor' as const), cell: fc.nat() }),
  fc.record({ kind: fc.constant('cells' as const), anchor: fc.nat(), head: fc.nat() }),
)

type Target = typeof targetArbitrary extends fc.Arbitrary<infer T> ? T : never

/** 選びを置く。カーソルがそのセルの中に置けなければ（中身が選べない atom だけなど）`false` */
const applyTarget = (context: MountedTableEditor, table: Table, target: Target): boolean => {
  const ids = table.rows.flatMap((row) => row.cells.map((cell) => cell.id))
  const pick = (index: number): string => ids[index % ids.length] ?? ''
  if (target.kind === 'cursor') {
    placeCursorAtCellEnd(context.editor, pick(target.cell))
    return currentCellId(context.editor) === pick(target.cell)
  }
  const { doc } = context.editor.state
  context.editor.view.dispatch(
    context.editor.state.tr.setSelection(
      CellSelection.create(doc, findCellPos(doc, pick(target.anchor)), findCellPos(doc, pick(target.head))),
    ),
  )
  return true
}

describe('ランダムな表での行・列の追加と削除（オラクルとの突き合わせ）', () => {
  it.each(STRUCTURE_COMMANDS)(
    '%s は、形・`id`・中身・見出し・選択・Undo/Redo が 04 の規則どおりになる',
    (command) => {
      fc.assert(
        fc.property(tableArbitrary, targetArbitrary, (table, target) => {
          destroyMountedEditors()
          const document = normalizeDocument(documentWithTable(table))
          const normalized = tableIn(document)
          if (normalized === undefined) return
          const context = mountEditor(document)
          fc.pre(applyTarget(context, normalized, target))
          checkAgainstOracle(context, command)
        }),
        { numRuns: 40 },
      )
    },
    60_000,
  )

  it.each(STRUCTURE_COMMANDS)(
    '%s は、fixtures/table-shapes.json の有効な標本の最初と最後のセルからも規則どおりになる',
    (command) => {
      for (const shape of TABLE_SHAPES.filter((shape) => shape.valid && shape.canonical !== false)) {
        for (const isLast of [false, true]) {
          destroyMountedEditors()
          const document = normalizeDocument(documentWithTable(shape.table))
          const normalized = tableIn(document)
          if (normalized === undefined) continue
          const ids = normalized.rows.flatMap((row) => row.cells.map((cell) => cell.id))
          const cellId = isLast ? ids.at(-1) : ids[0]
          if (cellId === undefined) continue
          const context = mountEditor(document)
          placeCursorAtCellEnd(context.editor, cellId)
          if (currentCellId(context.editor) !== cellId) continue
          checkAgainstOracle(context, command)
        }
      }
    },
    60_000,
  )
})
